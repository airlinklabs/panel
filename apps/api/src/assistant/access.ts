import { sql } from 'kysely'
import { decrypt } from '../core/crypto.ts'
import { ApiError } from '../core/errors.ts'
import { type Actor, setAssistantGate } from '../core/policy.ts'
import { getSetting, type SettingValue } from '../core/settings.ts'
import { db } from '../db/index.ts'
import type { Model } from './llm.ts'

type Settings = SettingValue<'assistant'>
export const keyContext = (id: string) => `ai_models:key_enc:${id}`
export type Purpose = 'chat' | 'repair' | 'check'

const loadModels = () =>
  db.selectFrom('ai_models').selectAll().where('enabled', '=', true).orderBy('created_at').execute()
export const efforts = ['low', 'medium', 'high'] as const
/** What the person picked in a conversation. */
export interface Choice {
  model_id: string | null
  effort: string | null
}
export const asModel = (r: Awaited<ReturnType<typeof loadModels>>[number]): Model => ({
  id: r.id,
  name: r.name,
  url: r.url,
  model: r.model,
  key: r.key_enc ? decrypt(r.key_enc, keyContext(r.id)) : null,
  context: r.context,
  extra: { ...(r.extra as Record<string, unknown>) },
})
const rolesOf = async (userId: string) =>
  new Set(
    (await db.selectFrom('user_roles').select('role_id').where('user_id', '=', userId).execute()).map(
      (r) => r.role_id,
    ),
  )
interface Place {
  id: string
  node_id: string
  image_version_id: string | null
}
const imageOf = async (p: Place | null) =>
  p?.image_version_id
    ? ((
        await db
          .selectFrom('image_versions')
          .select('image_id')
          .where('id', '=', p.image_version_id)
          .executeTakeFirst()
      )?.image_id ?? null)
    : null
/** The first rule that fits. Rules about places do not count where no place is named. */
async function rule(s: Settings, place: Place | null, roles: Set<string> | null) {
  if (!s.rules.length) return undefined
  const image = s.rules.some((r) => r.type === 'image') ? await imageOf(place) : null
  return s.rules.find((r) =>
    r.type === 'role'
      ? roles?.has(r.id)
      : r.id === (r.type === 'server' ? place?.id : r.type === 'node' ? place?.node_id : image),
  )
}

/** Whether this person has an assistant at all. */
export async function available(a: Actor): Promise<boolean> {
  const s = await getSetting('assistant')
  if (!s.enabled || (s.audience === 'admins' && !a.grants.length)) return false
  if ((await rule(s, null, await rolesOf(a.userId)))?.model === null) return false
  return !!(await db
    .selectFrom('ai_models')
    .select('id')
    .where('enabled', '=', true)
    .limit(1)
    .executeTakeFirst())
}
setAssistantGate(async (server, permissions) => {
  if (permissions && !permissions.has('server.assistant.use')) throw new ApiError(403, 'assistant_off')
  if ((await rule(await getSetting('assistant'), server, null))?.model === null)
    throw new ApiError(403, 'assistant_off')
})

/** Models a person may pick. Administrators see all of them. */
export const choices = async (a: Actor) => (await loadModels()).filter((m) => m.choice || a.grants.length)
export async function pickModel(
  a: Actor,
  place: Place | null,
  purpose: Purpose,
  choice?: Choice,
): Promise<Model> {
  const s = await getSetting('assistant')
  const list = await loadModels()
  const by = (id: string | null | undefined) => (id ? list.find((m) => m.id === id) : undefined)
  const own = by(choice?.model_id)
  const usual =
    by((await rule(s, place, await rolesOf(a.userId)))?.model) ??
    (own && (own.choice || a.grants.length) ? own : undefined) ??
    (purpose === 'repair' ? by(s.repairModel) : undefined) ??
    (a.grants.length ? by(s.adminModel) : undefined) ??
    by(s.model) ??
    list[0]
  const m = purpose === 'check' ? (by(s.checkModel) ?? usual) : usual
  if (!m) throw new ApiError(409, 'assistant_no_model')
  const r = asModel(m)
  if (purpose !== 'check' && m.effort && choice?.effort) r.extra.reasoning_effort = choice.effort
  return r
}
export const placeOf = async (serverId: string | null | undefined) =>
  serverId
    ? ((await db
        .selectFrom('servers')
        .select(['id', 'node_id', 'image_version_id'])
        .where('id', '=', serverId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst()) ?? null)
    : null

export async function count(
  userId: string,
  model: string,
  n: { messages?: number; input?: number; output?: number },
) {
  await db
    .insertInto('ai_usage')
    .values({
      user_id: userId,
      day: sql<Date>`current_date`,
      model,
      messages: n.messages ?? 0,
      requests: n.messages ? 0 : 1,
      input_tokens: n.input ?? 0,
      output_tokens: n.output ?? 0,
    })
    .onConflict((c) =>
      c.columns(['user_id', 'day', 'model']).doUpdateSet({
        messages: sql`ai_usage.messages + excluded.messages`,
        requests: sql`ai_usage.requests + excluded.requests`,
        input_tokens: sql`ai_usage.input_tokens + excluded.input_tokens`,
        output_tokens: sql`ai_usage.output_tokens + excluded.output_tokens`,
      }),
    )
    .execute()
}
export async function today(userId: string) {
  const r = await db
    .selectFrom('ai_usage')
    .select([
      sql<number>`coalesce(sum(messages), 0)::int`.as('messages'),
      sql<number>`coalesce(sum(input_tokens + output_tokens), 0)::float8`.as('tokens'),
    ])
    .where('user_id', '=', userId)
    .where('day', '=', sql<Date>`current_date`)
    .executeTakeFirstOrThrow()
  return r
}
/** Refuses when the share of this person for today is used up. Administrators pay for it, so they have none. */
export async function assertShare(a: Actor, newMessage: boolean) {
  if (a.grants.length) return
  const s = await getSetting('assistant')
  const t = await today(a.userId)
  if (newMessage && s.dailyMessages && t.messages >= s.dailyMessages)
    throw new ApiError(429, 'assistant_messages_used', { limit: s.dailyMessages })
  if (s.dailyTokens && t.tokens >= s.dailyTokens) throw new ApiError(429, 'assistant_tokens_used')
}

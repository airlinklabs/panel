import { changeOf } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import {
  asModel,
  assertShare,
  available,
  choices,
  count,
  efforts,
  keyContext,
  pickModel,
  today,
} from '../assistant/access.ts'
import { find } from '../assistant/catalog.ts'
import { complete, endpoint } from '../assistant/llm.ts'
import { changed, go, loadChat, type MessageMeta, partial, ROLE } from '../assistant/run.ts'
import { facts } from '../assistant/tools.ts'
import { audit, diff } from '../core/audit.ts'
import { encrypt, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, isUnique, notFound } from '../core/errors.ts'
import { iso, page, pageQuery, paginate, router } from '../core/http.ts'
import { cancel } from '../core/jobs.ts'
import { type Actor, serverAccess } from '../core/policy.ts'
import { getSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'

const mode = z.enum(['auto', 'ask', 'plan'])
/** Null: what the administrator chose. */
const choice = { modelId: z.uuid().nullable().optional(), effort: z.enum(efforts).nullable().optional() }
const chatView = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(['chat', 'repair']),
  mode,
  modelId: z.string().nullable(),
  effort: z.enum(efforts).nullable(),
  status: z.enum(['idle', 'running', 'waiting']),
  serverId: z.string().nullable(),
  error: z.string().nullable(),
  errorParams: z.record(z.string(), z.any()),
  updatedAt: iso,
})
const actionView = z.object({
  id: z.string(),
  tool: z.string(),
  input: z.any(),
  changes: z.boolean(),
  sensitive: z.boolean(),
  /** The own rights of the person are not enough. It would use their administrator role. */
  admin: z.boolean(),
  status: z.enum(['queued', 'waiting', 'approved', 'running', 'done', 'failed', 'denied', 'skipped']),
  /** Why a person has to decide, in the words of the model. */
  reason: z.string().nullable(),
  result: z.string().nullable(),
})
const messageView = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  page: z.string().nullable(),
  crash: z.boolean(),
  stopped: z.boolean(),
  createdAt: iso,
  actions: z.array(actionView),
})
type Chat = Awaited<ReturnType<typeof loadChat>> & {}
const view = (c: Chat) => ({
  id: c.id,
  title: c.title,
  kind: c.kind as 'chat',
  mode: c.mode as 'auto',
  modelId: c.model_id,
  effort: c.effort as 'low' | null,
  status: c.status as 'idle',
  serverId: c.server_id,
  error: c.error,
  errorParams: c.error_params as Record<string, unknown>,
  updatedAt: c.updated_at,
})
/** Conversations are private, also from administrators who act as somebody else. */
function person(a: Actor) {
  if (a.impersonatorId) throw new ApiError(403, 'impersonating')
  return a
}
async function mine(a: Actor, id: string) {
  const c = await loadChat(id)
  if (!c || c.user_id !== person(a).userId) throw notFound('conversation')
  return c
}
async function usable(a: Actor) {
  if (!(await available(person(a)))) throw new ApiError(403, 'assistant_unavailable')
}
/** What is left open is answered with a no. */
const turnDown = (chatId: string, result: string) =>
  db
    .updateTable('ai_actions')
    .set((e) => ({
      status: e.case().when('status', '=', 'waiting').then('denied').else('skipped').end(),
      result,
      finished_at: new Date(),
    }))
    .where('chat_id', '=', chatId)
    .where('status', 'in', ['waiting', 'queued', 'approved'])
    .execute()

const own = { user: true, noApiKey: true } as const
export default function assistant(app: FastifyInstance) {
  const route = router(app, '/assistant', 'Assistant')
  route('GET /', {
    summary: 'Whether the assistant is there for you, and what is left for today',
    policy: own,
    response: z.object({
      available: z.boolean(),
      auto: z.boolean(),
      messages: z.object({ used: z.number(), limit: z.number() }).nullable(),
      /** Conversations that wait for you. */
      waiting: z.number(),
      /** What you can choose from. Empty when the administrator decides. */
      models: z.array(z.object({ id: z.string(), name: z.string(), effort: z.boolean() })),
      /** The one that is used without a choice. */
      usual: z.object({ id: z.string(), effort: z.boolean() }).nullable(),
    }),
    handler: async ({ actor }) => {
      const s = await getSetting('assistant')
      if (actor.impersonatorId || !(await available(actor)))
        return { available: false, auto: false, messages: null, waiting: 0, models: [], usual: null }
      const w = await db
        .selectFrom('ai_chats')
        .select((e) => e.fn.countAll<string>().as('n'))
        .where('user_id', '=', actor.userId)
        .where('status', '=', 'waiting')
        .executeTakeFirstOrThrow()
      const usual = await pickModel(actor, null, 'chat')
      const efforted = await db
        .selectFrom('ai_models')
        .select('effort')
        .where('id', '=', usual.id)
        .executeTakeFirst()
      const list = await choices(actor)
      return {
        available: true,
        models: list.map((m) => ({ id: m.id, name: m.name, effort: m.effort })),
        usual: { id: usual.id, effort: !!efforted?.effort },
        auto: s.auto,
        messages:
          actor.grants.length || !s.dailyMessages
            ? null
            : { used: (await today(actor.userId)).messages, limit: s.dailyMessages },
        waiting: Number(w.n),
      }
    },
  })
  route('GET /chats', {
    summary: 'Your conversations with the assistant',
    policy: own,
    query: pageQuery.extend({ search: z.string().max(100).optional(), serverId: z.uuid().optional() }),
    response: page(chatView),
    handler: async ({ actor, query: q }) => {
      let b = db.selectFrom('ai_chats').selectAll().where('user_id', '=', person(actor).userId)
      if (q.search) b = b.where('title', 'ilike', `%${q.search.replace(/[\\%_]/g, '\\$&')}%`)
      if (q.serverId) b = b.where('server_id', '=', q.serverId)
      if (q.cursor) b = b.where('id', '<', q.cursor)
      const list = await b
        .orderBy('id', 'desc')
        .limit(q.limit + 1)
        .execute()
      return paginate(list.map(view), q.limit, (r) => r.id)
    },
  })
  route('GET /chats/:chatId', {
    summary: 'One conversation with everything the assistant did',
    policy: own,
    response: chatView.extend({
      messages: z.array(messageView),
      /** What it is writing right now. */
      partial: z.string(),
      /** What can be undone: the state of a server before the work that one message led to. */
      versions: z.array(
        z.object({ id: z.string(), serverId: z.string(), messageId: z.string(), undone: z.boolean() }),
      ),
    }),
    handler: async ({ actor, params }) => {
      const c = await mine(actor, (params as any).chatId)
      const [messages, actions, versions] = await Promise.all([
        db.selectFrom('ai_messages').selectAll().where('chat_id', '=', c.id).orderBy('id').execute(),
        db.selectFrom('ai_actions').selectAll().where('chat_id', '=', c.id).orderBy('id').execute(),
        db
          .selectFrom('server_versions as v')
          .innerJoin('backups as b', 'b.id', 'v.backup_id')
          .select(['v.id', 'v.server_id', 'v.message_id', 'v.undone_by'])
          .where('v.chat_id', '=', c.id)
          .where('b.status', '=', 'ready')
          .orderBy('v.id')
          .execute(),
      ])
      return {
        ...view(c),
        partial: partial(c.id),
        versions: versions.map((v) => ({
          id: v.id,
          serverId: v.server_id,
          messageId: v.message_id ?? '',
          undone: !!v.undone_by,
        })),
        messages: messages.map((m) => {
          const meta = m.meta as MessageMeta
          return {
            id: m.id,
            role: m.role as 'user',
            content: m.content,
            page: meta.page ?? null,
            crash: !!meta.crash,
            stopped: !!meta.stopped,
            createdAt: m.created_at,
            actions: actions
              .filter((x) => x.message_id === m.id)
              .map((x) => ({
                id: x.id,
                tool: x.tool,
                input: x.input,
                changes: x.changes,
                sensitive: x.sensitive,
                admin: x.admin,
                status: x.status as 'done',
                reason: x.reason,
                result: x.result && x.result.length > 4000 ? `${x.result.slice(0, 4000)}…` : x.result,
              })),
          }
        }),
      }
    },
  })
  const text = z.object({
    text: z.string().trim().min(1).max(20_000),
    /** Address and title of the open page, so "this server" means something. */
    page: z.string().max(2000).default(''),
    /** The id of the server, or the short one from its address. */
    serverId: z
      .string()
      .regex(/^[0-9a-f]{8}((-[0-9a-f]{4}){3}-[0-9a-f]{12})?$/i)
      .nullable()
      .default(null),
    mode: mode.optional(),
    ...choice,
  })
  /** A model that this person may not use is refused and not silently replaced. */
  async function chosen(actor: Actor, b: { modelId?: string | null; effort?: string | null }) {
    if (b.modelId && !(await choices(actor)).some((m) => m.id === b.modelId)) throw notFound('model')
    return {
      ...(b.modelId !== undefined ? { model_id: b.modelId } : {}),
      ...(b.effort !== undefined ? { effort: b.effort } : {}),
    }
  }
  async function say(actor: Actor, chatId: string | null, b: z.output<typeof text>) {
    await usable(actor)
    await assertShare(actor, true)
    const busy = await db
      .selectFrom('ai_chats')
      .select('id')
      .where('user_id', '=', actor.userId)
      .where('status', '=', 'running')
      .execute()
    if (busy.length >= 3) throw new ApiError(429, 'assistant_busy', { max: 3 })
    // A server this person cannot see is not worth an error: the page may belong to an add-on.
    const server = b.serverId ? ((await serverAccess(actor, b.serverId))?.server.id ?? null) : null
    const use = await chosen(actor, b)
    let c: Chat
    if (chatId) {
      c = await mine(actor, chatId)
      if (c.status === 'running') throw conflict('assistant_running')
      // Two windows may send at the same moment. Only one of them goes on.
      const r = await db
        .updateTable('ai_chats')
        .set({
          status: 'running',
          ...(b.mode ? { mode: b.mode } : {}),
          ...use,
          ...(server ? { server_id: c.kind === 'repair' ? c.server_id : server } : {}),
        })
        .where('id', '=', c.id)
        .where('status', '<>', 'running')
        .executeTakeFirst()
      if (!r.numUpdatedRows) throw conflict('assistant_running')
      await turnDown(c.id, 'The person did not allow this and wrote something else instead.')
    } else
      c = await db
        .insertInto('ai_chats')
        .values({
          id: uuidv7(),
          user_id: actor.userId,
          server_id: server,
          title: b.text.replace(/\s+/g, ' ').slice(0, 60),
          mode: b.mode ?? 'auto',
          ...use,
          status: 'running',
        })
        .returningAll()
        .executeTakeFirstOrThrow()
    const known = server ? await facts({ ...actor, assistant: { chatId: c.id } }, server) : undefined
    await db
      .insertInto('ai_messages')
      .values({
        id: uuidv7(),
        chat_id: c.id,
        role: 'user',
        content: b.text.replaceAll('\0', ''),
        meta: JSON.stringify({
          ...(b.page ? { page: b.page.replaceAll('\0', '') } : {}),
          serverId: server,
          ...(known ? { facts: known } : {}),
        } satisfies MessageMeta),
      })
      .execute()
    await count(actor.userId, '', { messages: 1 })
    await go(c)
    return { id: c.id }
  }
  const started = z.object({ id: z.string() })
  route('POST /chats', {
    summary: 'Start a conversation with the assistant',
    policy: own,
    rate: 30,
    body: text,
    response: started,
    status: 201,
    handler: ({ actor, body }) => say(actor, null, body),
  })
  route('POST /chats/:chatId/messages', {
    summary: 'Write to the assistant. Open questions are answered with no.',
    policy: own,
    rate: 30,
    body: text,
    response: started,
    handler: ({ actor, params, body }) => say(actor, (params as any).chatId, body),
  })
  route('PATCH /chats/:chatId', {
    summary: 'Rename a conversation, or change its model and what the assistant may do alone',
    policy: own,
    body: z.object({ title: z.string().trim().min(1).max(80).optional(), mode: mode.optional(), ...choice }),
    handler: async ({ actor, params, body }) => {
      const c = await mine(actor, (params as any).chatId)
      const { modelId: _, effort: _e, ...rest } = body
      const set = { ...rest, ...(await chosen(actor, body)) }
      if (Object.keys(set).length) await db.updateTable('ai_chats').set(set).where('id', '=', c.id).execute()
      changed(c)
    },
  })
  route('DELETE /chats/:chatId', {
    summary: 'Delete a conversation',
    policy: own,
    handler: async ({ actor, params }) => {
      const c = await mine(actor, (params as any).chatId)
      if (c.status === 'running' && c.job_id) await cancel(c.job_id).catch(() => {})
      await db.deleteFrom('ai_chats').where('id', '=', c.id).execute()
      changed(c)
    },
  })
  route('POST /chats/:chatId/stop', {
    summary: 'Stop the assistant',
    policy: own,
    handler: async ({ actor, params }) => {
      const c = await mine(actor, (params as any).chatId)
      if (c.status === 'running' && c.job_id) return void (await cancel(c.job_id).catch(() => {}))
      if (c.status !== 'waiting') return
      await turnDown(c.id, 'The person stopped the work.')
      await db.updateTable('ai_chats').set({ status: 'idle' }).where('id', '=', c.id).execute()
      changed(c)
    },
  })
  route('POST /chats/:chatId/continue', {
    summary: 'Let the assistant go on after an error',
    policy: own,
    rate: 30,
    handler: async ({ actor, params }) => {
      await usable(actor)
      const c = await mine(actor, (params as any).chatId)
      const r = await db
        .updateTable('ai_chats')
        .set({ status: 'running' })
        .where('id', '=', c.id)
        .where('status', '=', 'idle')
        .executeTakeFirst()
      if (!r.numUpdatedRows) throw conflict('assistant_running')
      await go(c)
    },
  })
  route('POST /chats/:chatId/decide', {
    summary: 'Allow or deny what the assistant wants to do',
    policy: own,
    body: z.object({
      actions: z.array(z.uuid()).min(1).max(40),
      allow: z.boolean(),
      /** Also allow the same kind of action for the rest of this conversation, or the use of the administrator role. */
      always: z.boolean().default(false),
      /** With a plan: you have read and accept the EULA of Minecraft. */
      eula: z.boolean().default(false),
    }),
    handler: async ({ actor, params, body }) => {
      await usable(actor)
      const c = await mine(actor, (params as any).chatId)
      const open = await db
        .selectFrom('ai_actions')
        .selectAll()
        .where('chat_id', '=', c.id)
        .where('status', '=', 'waiting')
        .orderBy('id')
        .execute()
      const list = open.filter((x) => body.actions.includes(x.id))
      if (c.status !== 'waiting' || !list.length) throw conflict('assistant_decided')
      if (body.allow) {
        const strict = (x: (typeof list)[number]) => {
          const i = x.input as { method?: string; path?: string }
          const p = x.tool === 'call_api' ? find(actor, i.method ?? '', i.path ?? '')?.policy : null
          return !!p && 'elevated' in p && !!p.elevated
        }
        if (list.some(strict) && !actor.elevated) throw new ApiError(403, 'elevation_required')
        const kinds = body.always
          ? list.flatMap((x) =>
              // Then the role may be used. What is done with it is still looked at each time.
              x.admin ? [ROLE] : !x.sensitive && x.kind ? [x.kind] : [],
            )
          : []
        await db.transaction().execute(async (trx) => {
          for (const x of list)
            await trx
              .updateTable('ai_actions')
              .set({
                status: 'approved',
                elevated: strict(x),
                reason: null,
                accepted: body.eula && x.tool === 'propose_plan',
              })
              .where('id', '=', x.id)
              .where('status', '=', 'waiting')
              .execute()
          if (kinds.length)
            await trx
              .updateTable('ai_chats')
              .set({ allowed: [...new Set([...c.allowed, ...kinds])] })
              .where('id', '=', c.id)
              .execute()
        })
        await audit(actor, {
          action: 'assistant.allow',
          targetType: 'assistant',
          targetId: c.id,
          serverId: c.server_id,
          changes: {
            actions: list.map((x) => x.kind || x.tool),
            always: body.always,
            ...(body.eula ? { eula: true } : {}),
          },
        })
      } else {
        await db
          .updateTable('ai_actions')
          .set({ status: 'denied', result: 'The person denied this.', finished_at: new Date() })
          .where(
            'id',
            'in',
            list.map((x) => x.id),
          )
          .where('status', '=', 'waiting')
          .execute()
        // What came after it was planned with it.
        await db
          .updateTable('ai_actions')
          .set({
            status: 'skipped',
            result: 'Not done, because the person denied an action before it.',
            finished_at: new Date(),
          })
          .where('chat_id', '=', c.id)
          .where('id', '>', list.at(-1)!.id)
          .where('status', 'in', ['queued', 'approved'])
          .execute()
      }
      const left = await db
        .selectFrom('ai_actions')
        .select('id')
        .where('chat_id', '=', c.id)
        .where('status', '=', 'waiting')
        .executeTakeFirst()
      // It goes on when everything is decided, so the cards do not move under the hand of the person.
      if (left) return changed(c)
      const r = await db
        .updateTable('ai_chats')
        .set({ status: 'running' })
        .where('id', '=', c.id)
        .where('status', '=', 'waiting')
        .executeTakeFirst()
      if (r.numUpdatedRows) await go(c)
    },
  })

  // ── Models ──────────────────────────────────────────────────────────────
  const adm = router(app, '/admin/assistant', 'Assistant')
  const modelBody = z.object({
    name: z.string().trim().min(1).max(60),
    url: z.url({ protocol: /^https?$/ }).max(500),
    model: z.string().trim().min(1).max(200),
    /** Null for services without a key. */
    key: z.string().max(2000).nullable().default(null),
    context: z.number().int().min(8000).max(10_000_000).default(128_000),
    extra: z.record(z.string(), z.any()).default({}),
    enabled: z.boolean().default(true),
    /** Everybody who may use the assistant can pick it in the chat. Administrators can always. */
    choice: z.boolean().default(false),
    /** It understands `reasoning_effort`, so how long it thinks can be picked too. */
    effort: z.boolean().default(false),
  })
  const modelView = modelBody.omit({ key: true }).extend({
    id: z.string(),
    hasKey: z.boolean(),
    lastError: z.string().nullable(),
  })
  adm('GET /models', {
    summary: 'Models of the assistant',
    policy: { admin: 'admin.settings.read' },
    response: z.array(modelView),
    handler: async () =>
      (await db.selectFrom('ai_models').selectAll().orderBy('created_at').execute()).map((m) => ({
        id: m.id,
        name: m.name,
        url: m.url,
        model: m.model,
        context: m.context,
        extra: m.extra as Record<string, unknown>,
        enabled: m.enabled,
        choice: m.choice,
        effort: m.effort,
        hasKey: !!m.key_enc,
        lastError: m.last_error,
      })),
  })
  adm('POST /models', {
    summary: 'Add a model',
    policy: { admin: 'admin.settings.manage', elevated: true },
    body: modelBody,
    response: z.object({ id: z.string() }),
    status: 201,
    handler: async ({ actor, body: { key, extra, ...b } }) => {
      const id = uuidv7()
      try {
        await db
          .insertInto('ai_models')
          .values({
            id,
            ...b,
            extra: JSON.stringify(extra),
            key_enc: key ? encrypt(key, keyContext(id)) : null,
          })
          .execute()
      } catch (e) {
        if (isUnique(e)) throw conflict('name_taken')
        throw e
      }
      await audit(actor, {
        action: 'assistant.model.create',
        targetType: 'assistant_model',
        targetId: id,
        changes: b,
      })
      return { id }
    },
  })
  adm('PATCH /models/:modelId', {
    summary: 'Change a model',
    policy: { admin: 'admin.settings.manage', elevated: true },
    body: changeOf(modelBody),
    handler: async ({ actor, params, body: { key, extra, ...b } }) => {
      const id = (params as any).modelId
      const before = await db.selectFrom('ai_models').selectAll().where('id', '=', id).executeTakeFirst()
      if (!before) throw notFound('model')
      // A stored key goes only to the service it was entered for.
      const moved = b.url !== undefined && endpoint(b.url) !== endpoint(before.url)
      const set = {
        ...b,
        ...(extra ? { extra: JSON.stringify(extra) } : {}),
        ...(key !== undefined
          ? { key_enc: key ? encrypt(key, keyContext(id)) : null }
          : moved
            ? { key_enc: null }
            : {}),
        last_error: null,
      }
      try {
        await db.updateTable('ai_models').set(set).where('id', '=', id).execute()
      } catch (e) {
        if (isUnique(e)) throw conflict('name_taken')
        throw e
      }
      await audit(actor, {
        action: 'assistant.model.update',
        targetType: 'assistant_model',
        targetId: id,
        changes: { ...diff(before as any, b), ...(key !== undefined ? { keyChanged: true } : {}) },
      })
    },
  })
  adm('DELETE /models/:modelId', {
    summary: 'Remove a model',
    policy: { admin: 'admin.settings.manage' },
    handler: async ({ actor, params }) => {
      const id = (params as any).modelId
      const m = await db.deleteFrom('ai_models').where('id', '=', id).returning('name').executeTakeFirst()
      if (!m) throw notFound('model')
      await audit(actor, {
        action: 'assistant.model.delete',
        targetType: 'assistant_model',
        targetId: id,
        changes: { name: m.name },
      })
    },
  })
  adm('POST /models/:modelId/test', {
    summary: 'Ask a model for a short answer and a tool call',
    policy: { admin: 'admin.settings.manage' },
    rate: 10,
    response: z.object({
      ok: z.boolean(),
      /** Without tools the assistant can only talk. */
      tools: z.boolean(),
      ms: z.number(),
      code: z.string().nullable(),
      params: z.record(z.string(), z.any()),
    }),
    handler: async ({ params }) => {
      const id = (params as any).modelId
      const m = await db.selectFrom('ai_models').selectAll().where('id', '=', id).executeTakeFirst()
      if (!m) throw notFound('model')
      const at = Date.now()
      let out: { ok: boolean; tools: boolean; code: string | null; params: Record<string, unknown> }
      try {
        const r = await complete(asModel(m), {
          signal: AbortSignal.timeout(60_000),
          messages: [{ role: 'user', content: 'Call the tool "ping" with the text "hello".' }],
          tools: [
            {
              name: 'ping',
              description: 'Checks the connection.',
              parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
            },
          ],
        })
        out = { ok: true, tools: r.calls.some((c) => c.name === 'ping'), code: null, params: {} }
      } catch (e) {
        if (!(e instanceof ApiError)) throw e
        const slow = e.code === 'cancelled'
        out = {
          ok: false,
          tools: false,
          code: slow ? 'assistant_unreachable' : e.code,
          params: slow ? { model: m.name, message: 'timeout' } : e.params,
        }
      }
      await db
        .updateTable('ai_models')
        .set({ last_error: out.ok ? null : String(out.params.message ?? out.code).slice(0, 400) })
        .where('id', '=', id)
        .execute()
      return { ...out, ms: Date.now() - at }
    },
  })
  adm('GET /usage', {
    summary: 'How much the assistant was used',
    policy: { admin: 'admin.settings.read' },
    query: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
    response: z.object({
      people: z.array(
        z.object({ id: z.string(), username: z.string(), messages: z.number(), tokens: z.number() }),
      ),
      models: z.array(
        z.object({ name: z.string(), requests: z.number(), input: z.number(), output: z.number() }),
      ),
    }),
    handler: async ({ query }) => {
      const since = sql<Date>`current_date - ${query.days - 1}::int`
      const [people, models] = await Promise.all([
        db
          .selectFrom('ai_usage')
          .innerJoin('users', 'users.id', 'user_id')
          .select([
            'users.id',
            'users.username',
            sql<number>`sum(messages)::int`.as('messages'),
            sql<number>`sum(input_tokens + output_tokens)::float8`.as('tokens'),
          ])
          .where('day', '>=', since)
          .groupBy(['users.id', 'users.username'])
          .orderBy('tokens', 'desc')
          .limit(20)
          .execute(),
        db
          .selectFrom('ai_usage')
          .select([
            'model as name',
            sql<number>`sum(requests)::int`.as('requests'),
            sql<number>`sum(input_tokens)::float8`.as('input'),
            sql<number>`sum(output_tokens)::float8`.as('output'),
          ])
          .where('day', '>=', since)
          .where('model', '<>', '')
          .groupBy('model')
          .orderBy('input', 'desc')
          .execute(),
      ])
      return { people, models }
    },
  })
}

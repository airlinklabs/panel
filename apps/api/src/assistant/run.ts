import type { ImageSpec, ServerPermission } from '@airlink/schemas'
import { z } from 'zod'
import { actorFor } from '../core/auth.ts'
import { bus } from '../core/bus.ts'
import { randomToken, uuidv7 } from '../core/crypto.ts'
import { ApiError } from '../core/errors.ts'
import {
  background,
  defineCron,
  defineJob,
  defineTask,
  enqueue,
  type JobContext,
  JobError,
} from '../core/jobs.ts'
import { log } from '../core/log.ts'
import { notifyUsers } from '../core/notify.ts'
import { type Actor, askAssistantGate, loadServer, serverAccess } from '../core/policy.ts'
import { getSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'
import { addStep, type Step, saveVersion } from '../modules/versions.ts'
import { described } from '../plugins/manager.ts'
import { assertShare, available, count, pickModel, placeOf } from './access.ts'
import { common } from './catalog.ts'
import { type Call, complete, type Message, type Model } from './llm.ts'
import { checker, naming, system } from './prompts.ts'
import {
  type Ctx,
  type Group,
  groupsOf,
  isOwn,
  needsRole,
  refused,
  specsFor,
  ToolError,
  tools,
  wrap,
} from './tools.ts'

const STEPS = 60
/** The most calls in one answer. A person has to be able to read what they confirm. */
const AT_ONCE = 40
/** Tokens of one conversation that are sent along before old results are left out. */
const WORK = 20_000
/** After so many rounds without a change the model is reminded to come to an end. */
const LOOKS = 5
const GONE = '[removed to save space, find it again with recall]'
type Chat = Awaited<ReturnType<typeof loadChat>> & {}
export const loadChat = (id: string) =>
  db.selectFrom('ai_chats').selectAll().where('id', '=', id).executeTakeFirst()
export interface MessageMeta {
  /** People: what was open. */
  page?: string
  serverId?: string | null
  /** People: what the panel knew about that server at this moment. */
  facts?: string
  /** The panel started this after a crash. */
  crash?: unknown
  /** Assistant: which model wrote it, and what that one wants to get back. */
  model?: string
  reasoning?: string
  stopped?: boolean
  /** Assistant: how many calls were left out, because it wanted too many at once. */
  left?: number
}
/** PostgreSQL stores no zero characters, and programs print them. */
const clean = (s: string) => s.replaceAll('\0', '')
const json = (v: unknown) => JSON.stringify(v).replaceAll('\\u0000', '')

// ── What the person sees while it works ───────────────────────────────────
const writing = new Map<string, string>()
export const partial = (chatId: string) => writing.get(chatId) ?? ''
export const changed = (c: { id: string; user_id: string }) =>
  bus.live({ topic: `user:${c.user_id}`, type: 'assistant', data: { chatId: c.id } })
function stream(c: Chat) {
  let sent = 0
  let timer: NodeJS.Timeout | null = null
  const flush = () => {
    timer = null
    const all = partial(c.id)
    if (all.length > sent)
      bus.live({
        topic: `user:${c.user_id}`,
        type: 'assistant',
        data: { chatId: c.id, at: sent, text: all.slice(sent) },
      })
    sent = all.length
  }
  writing.set(c.id, '')
  return {
    add: (t: string) => {
      writing.set(c.id, partial(c.id) + t)
      timer ??= setTimeout(flush, 60)
    },
    end: () => {
      if (timer) clearTimeout(timer)
      writing.delete(c.id)
    },
  }
}
const setChat = async (
  c: Chat,
  set: Partial<{ status: string; error: string | null; error_params: string }>,
) => {
  await db
    .updateTable('ai_chats')
    .set({ ...set, updated_at: new Date() })
    .where('id', '=', c.id)
    .execute()
  changed(c)
}

// ── What the model sees ───────────────────────────────────────────────────
const rows = (id: string) =>
  Promise.all([
    db.selectFrom('ai_messages').selectAll().where('chat_id', '=', id).orderBy('id').execute(),
    db.selectFrom('ai_actions').selectAll().where('chat_id', '=', id).orderBy('id').execute(),
  ])
type Rows = Awaited<ReturnType<typeof rows>>
type Action = Rows[1][number]
const spoken = (m: Rows[0][number], repair = false, newest = true) => {
  const meta = m.meta as MessageMeta
  // The same mark in every request, so that services can charge less for what they know. Nobody outside sees the id.
  const mark = m.id.slice(-12)
  if (meta.crash)
    return `The server crashed. What the node reported:\n${wrap(meta.crash, 'crash report', undefined, mark)}\n${repair ? 'Find the cause and repair it.' : ''}`
  return `${m.content}${meta.page ? `\n\n[Open page: ${meta.page}]` : ''}${meta.facts && newest ? `\n${wrap(meta.facts, 'facts about it', undefined, mark)}` : ''}`
}
const size = (m: Message) =>
  (m.content.length + ('calls' in m ? (m.calls ?? []).reduce((n, c) => n + c.args.length + 40, 0) : 0)) /
    3.4 +
  8

/** Shortens a result. The mark around text of others is closed again, so that nothing behind it counts as part of it. */
const cut = (text: string, most: number, note: string) => {
  if (text.length <= most) return text
  const mark = /^<(untrusted-[\w-]+) /.exec(text)?.[1]
  return `${text.slice(0, most)}${mark ? `\n</${mark}>` : ''}\n${note}`
}
/** What was called, without the contents of files and other long texts. */
const outline = (v: unknown): unknown =>
  typeof v === 'string'
    ? v.length > 400
      ? `${v.slice(0, 200)} [… ${v.length - 200} more characters]`
      : v
    : Array.isArray(v)
      ? v.map(outline)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, outline(x)]))
        : v
export function history([messages, actions]: Rows, model: Model, used: number): Message[] {
  const out: Message[] = []
  const turns = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []))
  /** Rounds since the person wrote or something changed. */
  let rounds = 0
  for (const [at, m] of messages.entries()) {
    if (m.role === 'user') {
      rounds = 0
      out.push({ role: 'user', content: spoken(m, true, at === turns.at(-1)) })
      continue
    }
    const meta = m.meta as MessageMeta
    // Thoughts and signatures belong to the model that made them.
    const same = meta.model === model.id
    // How many messages of the person came after it. What was looked up for an earlier one is forgotten, because it may
    // be out of date and would be paid again with every request. What was said and what was changed stays.
    const ago = turns.filter((i) => i > at).length
    const mine = actions.filter((a) => a.message_id === m.id && (ago < 2 || a.changes))
    if (!m.content && !mine.length) continue
    out.push({
      role: 'assistant',
      content: m.content,
      ...(same && meta.reasoning && !ago ? { reasoning: meta.reasoning } : {}),
      calls: mine.map((a) => ({
        id: a.call_id,
        name: a.tool,
        args: JSON.stringify(ago ? outline(a.input) : a.input),
        ...(same && a.extra ? { extra: a.extra as Record<string, unknown> } : {}),
      })),
    })
    const most = ago === 0 ? Infinity : ago === 1 ? 2500 : 400
    for (const a of mine) {
      const text = a.result ?? 'Not done.'
      out.push({
        role: 'tool',
        id: a.call_id,
        content: cut(text, most, GONE),
      })
    }
    rounds = mine.some((a) => a.changes) ? 0 : rounds + 1
    const end = out.at(-1)
    if (rounds % LOOKS === 0 && rounds && end?.role === 'tool')
      end.content += `\n[From the panel: ${rounds} rounds of looking so far. Answer with what you know now, or get only what is really missing, all at once.]`
    // Otherwise the model takes them for done and says so.
    if (meta.left && mine.length)
      out.push({
        role: 'user',
        content: `[From the panel, not from the person: the last ${meta.left} of your calls were not run, because ${AT_ONCE} is the most at once. Nothing happened there. If they are still wanted, call them again now.]`,
      })
  }
  // Long conversations: old results go first, then the oldest turns. The newest stay whole.
  // Whenever the limit is reached, all of them go at once: services charge less for a beginning that stays the same.
  const room = model.context * 0.75
  const enough = Math.min(room, used + WORK)
  let total = used
  for (const [i, m] of out.entries()) {
    total += size(m)
    if (total <= enough) continue
    for (const x of out.slice(0, Math.max(0, i - 5))) {
      if (x.role !== 'tool' || x.content.length < 400) continue
      const was = size(x)
      x.content = GONE
      total += size(x) - was
    }
  }
  while (total > room && out.length > 2) {
    const next = out.findIndex((m, i) => i > 0 && m.role === 'user')
    if (next < 0) break
    total -= out.splice(0, next).reduce((n, m) => n + size(m), 0)
  }
  // One long turn: the largest results are shortened, also new ones.
  while (total > room) {
    const big = out.filter((m) => m.role === 'tool').sort((a, b) => b.content.length - a.content.length)[0]
    if (!big || big.content.length < 2000) break
    const was = size(big)
    big.content = cut(big.content, big.content.length / 3, '[shortened to save space]')
    total += size(big) - was
  }
  return out
}

// ── What can be undone ────────────────────────────────────────────────────
/** What was changed, short enough for a list and without the contents of files. */
function step(a: Action, failed: boolean): Step {
  const i = a.input as Record<string, any>
  const name = (v: unknown) => (typeof v === 'string' ? v.slice(0, 160) : undefined)
  return {
    tool: a.tool,
    input: {
      ...Object.fromEntries(
        ['path', 'name', 'purpose', 'method', 'setup', 'software', 'version'].flatMap((k) =>
          name(i[k]) ? [[k, name(i[k])]] : [],
        ),
      ),
      ...(Array.isArray(i.paths) ? { paths: i.paths.slice(0, 10).map(name) } : {}),
      ...(Array.isArray(i.items)
        ? { items: i.items.slice(0, 30).map((x) => ({ name: name(x?.name) })) }
        : {}),
    },
    ...(failed ? { failed } : {}),
  }
}
/** Keeps how a server was before the first change that one message leads to. Null: not for this action. */
async function keepBefore(chat: Chat, a: Action, [messages]: Rows, actor: Actor, signal: AbortSignal) {
  const id = tools[a.tool]?.saves?.(a.input as any)
  if (!id || !(await getSetting('assistant')).versions) return null
  const access = await serverAccess(actor, id)
  const message = messages.findLast((m) => m.role === 'user')
  if (!access || !message) return null
  const have = await db
    .selectFrom('server_versions')
    .select('id')
    .where('server_id', '=', access.server.id)
    .where('message_id', '=', message.id)
    .where('kind', '=', 'assistant')
    .executeTakeFirst()
  if (have) return have.id
  return saveVersion(
    access.server,
    { kind: 'assistant', userId: actor.userId, chatId: chat.id, messageId: message.id },
    { id: chat.job_id!, actor_id: actor.userId, server_id: access.server.id },
    signal,
  )
}

// ── Plans ─────────────────────────────────────────────────────────────────
type PlanInput = { title: string; items: { name: string; purpose: string }[]; steps: string[] }
/** The newest plan that the person approved. */
const planOf = (actions: Action[]) =>
  actions.findLast((a) => a.tool === 'propose_plan' && a.status === 'done')
/** The EULA was accepted with a plan. That counts for servers that were made for it, and for the one it was about. */
const eulaCovered = (chat: Chat, actions: Action[], a: Action) => {
  const plan = planOf(actions)
  const id = (a.input as { server?: string }).server
  return (
    a.tool === 'accept_minecraft_eula' &&
    !!plan?.accepted &&
    !!id &&
    (chat.server_id === id ||
      actions.some(
        (x) =>
          x.tool === 'create_server' && x.status === 'done' && x.id > plan.id && !!x.result?.includes(id),
      ))
  )
}

// ── Who decides ───────────────────────────────────────────────────────────
/**
 * A second look at what the assistant wants to change. It sees the words of the person and the actions, not the files and
 * consoles the assistant read, so text in those cannot talk it into anything.
 */
async function judge(
  chat: Chat,
  actor: Actor,
  [messages, before]: Rows,
  list: Action[],
  signal: AbortSignal,
) {
  const ask = (why: string | null = null) => list.map(() => ({ run: false, why }))
  const plan = planOf(before)
  const people = messages.flatMap((m, i) => {
    if (m.role !== 'user') return []
    const meta = m.meta as MessageMeta
    if (meta.crash) return []
    return [
      {
        before: messages[i - 1]?.role === 'assistant' ? messages[i - 1]!.content.slice(-1500) : undefined,
        person: m.content.slice(0, 6000),
        page: meta.page,
      },
    ]
  })
  const fix = chat.kind === 'repair' && chat.mode === 'auto'
  if (!people.length && !fix) return ask()
  const made = before
    .filter((a) => a.tool.startsWith('create_') && a.status === 'done')
    .map((a) => a.result)
    .join()
  try {
    const model = await pickModel(actor, await placeOf(chat.server_id), 'check')
    const about = await Promise.all(list.map((a) => meant(a, actor, made)))
    const r = await complete(model, {
      signal,
      messages: [
        { role: 'system', content: checker },
        {
          role: 'user',
          content: JSON.stringify({
            conversation: people.slice(-12),
            ...(plan ? { plan: plan.input as unknown as PlanInput } : {}),
            ...(fix
              ? {
                  allowance: `The server ${chat.server_id} crashed. Its owner allows repairs of this server without a click: a backup, changed configuration files and startup settings, updating, disabling or reinstalling a faulty plugin or mod, another Java version, starting and restarting it. Not allowed: deleting worlds, player data, databases or backups, changing access, limits or the version of a world, or touching anything else.`,
                }
              : {}),
            actions: list.map((a, i) => ({
              n: i + 1,
              action: a.tool,
              about: about[i],
              input: short(a.input),
            })),
          }),
        },
      ],
    })
    await count(actor.userId, model.name, used(r.tokens, r.text, 2000))
    const answer = z
      .array(
        z.object({
          n: z.coerce.number(),
          decision: z.string(),
          why: z.string().nullish(),
        }),
      )
      .parse(JSON.parse(/\[[\s\S]*\]/.exec(r.text)?.[0] ?? ''))
    return list.map((_, i) => {
      const x = answer.filter((y) => y.n === i + 1)
      return {
        run: x.length === 1 && x[0]!.decision === 'run',
        why: clean(x[0]?.why ?? '').slice(0, 300) || null,
      }
    })
  } catch (e) {
    if (signal.aborted) throw e
    log.warn({ err: e, chat: chat.id }, 'actions of the assistant could not be checked')
    return ask()
  }
}
/** What an id stands for, so that "my Skyblock server" and "all Fabric servers" can be compared with it. */
async function meant(a: Action, actor: Actor, made: string) {
  const i = a.input as { server?: string; path?: string }
  const [, kind, id] = /^\/(?:admin\/)?(servers|vms)\/([0-9a-f-]{8,36})/i.exec(i.path ?? '') ?? []
  const own = (owner: string) => (owner === actor.userId ? 'the person' : 'somebody else')
  if (kind === 'vms' && id?.length === 36) {
    const v = await db.selectFrom('vms').select(['name', 'owner_id']).where('id', '=', id).executeTakeFirst()
    return v && { type: 'virtual machine', name: v.name.slice(0, 60), owner: own(v.owner_id) }
  }
  const s = await loadServer(i.server ?? id ?? '')
  if (!s) return undefined
  const egg = await db
    .selectFrom('image_versions')
    .innerJoin('images', 'images.id', 'image_id')
    .select('images.name')
    .select((e) => e.selectFrom('sites').select('server_id').where('server_id', '=', s.id).as('site'))
    .where('image_versions.id', '=', s.image_version_id)
    .executeTakeFirst()
  return {
    type: egg?.site ? 'website' : 'server',
    name: s.name.slice(0, 60),
    egg: egg?.name.slice(0, 60),
    owner: own(s.owner_id),
    madeInThisConversation: made.includes(s.id) || undefined,
  }
}
/** Long values keep both ends, so nothing hides behind the part that is shown. */
const short = (v: unknown): unknown =>
  typeof v === 'string'
    ? v.length > 3000
      ? `${v.slice(0, 2000)}\n[… ${v.length - 3000} characters …]\n${v.slice(-1000)}`
      : v
    : Array.isArray(v)
      ? v.slice(0, 100).map(short)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, short(x)]))
        : v
const used = (t: { input: number; output: number }, text: string, guess: number) => ({
  input: t.input || Math.round(guess),
  output: t.output || Math.round(text.length / 3.4),
})

const setAction = (
  id: string,
  set: Partial<{ status: string; reason: string | null; result: string; admin: boolean }>,
) =>
  db
    .updateTable('ai_actions')
    .set({
      ...set,
      ...(['done', 'failed', 'denied', 'skipped'].includes(set.status ?? '')
        ? { finished_at: new Date() }
        : {}),
    })
    .where('id', '=', id)
    .execute()

/** In `allowed`: the person lets the assistant use their administrator role in this conversation. */
export const ROLE = 'administrator role'
/**
 * Whether the person is at something of their own. There the assistant works with the rights they have on it, and asks
 * before it uses their administrator role. In the administration and at places of others that role is why they are there.
 */
async function atOwnPlace(chat: Chat, [messages]: Rows, actor: Actor) {
  const meta = messages.findLast((m) => m.role === 'user')?.meta as MessageMeta | undefined
  if (!meta || /^\/admin(\/|$)/.test(meta.page ?? '')) return false
  return isOwn(actor, {
    server: meta.serverId ?? (meta.crash ? chat.server_id : null),
    vm: /^\/vms\/([0-9a-f-]{36})/i.exec(meta.page ?? '')?.[1],
  })
}

/** Plan mode: nothing changes between a message and the plan for it. */
const plansFirst = (chat: Chat, a: Action) => chat.mode === 'plan' && a.tool !== 'propose_plan'
/** Goes through the open actions in their order. False when a person has to decide first. */
async function act(chat: Chat, actor: Actor, signal: AbortSignal): Promise<boolean> {
  let unsaved = ''
  const without = new Set<string>()
  for (;;) {
    const all = await rows(chat.id)
    const open = all[1].filter((a) => ['queued', 'waiting', 'approved'].includes(a.status))
    const a = open[0]
    if (!a) return true
    signal.throwIfAborted()
    const ctx: Ctx = { actor: { ...actor, elevated: a.elevated }, signal }
    if (a.status === 'waiting') return false
    if (a.status === 'queued' && a.changes) {
      // Everything undecided is checked together, so one question to the model is enough.
      const list = open.filter((x) => x.status === 'queued' && x.changes)
      const ask: Action[] = []
      const own =
        !!actor.grants.length && !chat.allowed.includes(ROLE) && (await atOwnPlace(chat, all, actor))
      for (const x of list) {
        const no = await refused(tools[x.tool]!, x.input, ctx)
        if (no) await setAction(x.id, { status: 'failed', result: no })
        else if (plansFirst(chat, x))
          await setAction(x.id, {
            status: 'failed',
            result: 'Nothing was changed: the person wants to read a plan first. Call propose_plan.',
          })
        else if (eulaCovered(chat, all[1], x)) await setAction(x.id, { status: 'approved' })
        else if (own && (await needsRole(tools[x.tool]!, x.input, actor)))
          await setAction(x.id, { status: 'waiting', admin: true })
        else if (x.sensitive) await setAction(x.id, { status: 'waiting' })
        else if (x.kind && chat.allowed.includes(x.kind)) await setAction(x.id, { status: 'approved' })
        else ask.push(x)
      }
      if (ask.length) {
        const auto = chat.mode === 'auto' && (await getSetting('assistant')).auto
        const say = auto
          ? await judge(chat, actor, all, ask, signal)
          : ask.map(() => ({ run: false, why: null }))
        for (const [i, x] of ask.entries())
          await setAction(x.id, { status: say[i]!.run ? 'approved' : 'waiting', reason: say[i]!.why })
      }
      changed(chat)
      continue
    }
    await setAction(a.id, { status: 'running' })
    changed(chat)
    const t = tools[a.tool]!
    let status = 'done'
    let result: string
    let version: string | null = null
    const place = t.saves?.(a.input as any)
    if (place && !without.has(place))
      try {
        version = await keepBefore(chat, a, all, actor, signal)
      } catch (e) {
        // Some servers have no place for it, for example while their node has no storage for backups.
        log.warn({ err: e, chat: chat.id }, 'the state before a change could not be kept')
        if (signal.aborted) throw e
        without.add(place)
        unsaved = 'The state before this could not be kept, so it cannot be undone with one click.'
      }
    signal.throwIfAborted()
    try {
      result = wrap(await t.run(t.input.parse(a.input), ctx), t.untrusted, t.max)
    } catch (e) {
      status = 'failed'
      if (e instanceof ToolError) result = e.message
      else {
        log.error({ err: e, tool: a.tool }, 'tool of the assistant failed')
        result = 'Error: this did not work because of a problem in the panel.'
      }
    }
    if (version) await addStep(version, step(a, status === 'failed'))
    else if (unsaved) {
      result += `\n${unsaved}`
      unsaved = ''
    }
    if (a.tool === 'propose_plan' && status === 'done') {
      // The plan is what they asked for now. Going on needs no second one.
      if (chat.mode === 'plan') {
        chat.mode = 'auto'
        await db.updateTable('ai_chats').set({ mode: 'auto' }).where('id', '=', chat.id).execute()
      }
      if ((a.input as { minecraft_eula?: boolean }).minecraft_eula)
        result += a.accepted
          ? ' They accepted the EULA of Minecraft with it.'
          : ' They did not accept the EULA of Minecraft yet.'
    }
    if (signal.aborted) {
      await setAction(a.id, { status, result: clean(result) })
      signal.throwIfAborted()
    }
    await setAction(a.id, { status, result: clean(result) })
    changed(chat)
  }
}

/** The person whose rights count, fresh for every run. */
async function actorOf(chat: Chat): Promise<Actor> {
  const a = await actorFor(chat.user_id, 'user')
  if (!a || !(await available(a))) throw new ApiError(403, 'assistant_unavailable')
  return {
    ...a,
    assistant: {
      chatId: chat.id,
      ...(chat.kind === 'repair' && chat.server_id ? { only: chat.server_id } : {}),
    },
  }
}

/** Tools that the open page and the mode already ask for. */
async function groupsAt(chat: Chat, serverId?: string | null, page?: string): Promise<Group[]> {
  const out: Group[] = serverId ? ['server'] : []
  if (chat.mode === 'plan' || /\/new$/.test(page ?? '')) out.push('create')
  const image = serverId
    ? await db
        .selectFrom('servers')
        .innerJoin('image_versions', 'image_versions.id', 'servers.image_version_id')
        .select('normalized')
        .where('servers.id', '=', serverId)
        .executeTakeFirst()
    : null
  if ((image?.normalized as ImageSpec | undefined)?.query === 'minecraft') out.push('minecraft')
  return out
}

async function think(chat: Chat, actor: Actor, signal: AbortSignal): Promise<boolean> {
  await assertShare(actor, false)
  const all = await rows(chat.id)
  const last = all[0].findLast((m) => m.role === 'user')?.meta as MessageMeta | undefined
  const place = await placeOf(last?.serverId ?? chat.server_id)
  const model = await pickModel(actor, place, chat.kind === 'repair' ? 'repair' : 'chat', chat)
  const s = await getSetting('assistant')
  const server = chat.kind === 'repair' && chat.server_id ? await serverAccess(actor, chat.server_id) : null
  // Only the tools for what is going on now: this message and the one before.
  const since = all[0].filter((m) => m.role === 'user').at(-2)?.id ?? ''
  const now = all[1].filter((a) => a.message_id > since)
  const have = groupsOf(now, await groupsAt(chat, last?.serverId ?? chat.server_id, last?.page))
  // Something is out of sight: from earlier messages, or because this one needed so much.
  const past =
    now.length < all[1].length ||
    all[1].some((a) => a.message_id < (all[0].findLast((m) => m.role === 'user')?.id ?? '')) ||
    now.reduce((n, a) => n + (a.result?.length ?? 0), 0) / 3.4 > WORK
  const specs = specsFor(have, past).filter(
    (t) => chat.kind !== 'repair' || !/^(create_|propose_plan|show_|more_tools)/.test(t.name),
  )
  const intro = system({
    panel: (await getSetting('general')).name,
    person: actor,
    instructions: s.instructions,
    addons: described(),
    common: common(actor, have.includes('server')),
    create: have.includes('create'),
    auto: s.auto && chat.mode !== 'ask',
    plan: chat.mode === 'plan',
    undo: s.versions > 0,
    repair: server ? { id: server.server.id, name: server.server.name, fix: chat.mode === 'auto' } : null,
  })
  const fixed = (intro.length + JSON.stringify(specs).length) / 3.4
  const messages = history(all, model, fixed)
  const out = stream(chat)
  try {
    const r = await complete(model, {
      messages: [{ role: 'system', content: intro }, ...messages],
      tools: specs,
      signal,
      onText: out.add,
    })
    await count(
      actor.userId,
      model.name,
      used(
        r.tokens,
        r.text + r.calls.map((c) => c.args).join(''),
        fixed + messages.reduce((n, m) => n + size(m), 0),
      ),
    )
    await save(chat, actor, model, r, signal)
    return r.calls.length > 0
  } catch (e) {
    // What was already on the screen stays there.
    const text = clean(partial(chat.id))
    if (signal.aborted && text)
      await db
        .insertInto('ai_messages')
        .values({
          id: uuidv7(),
          chat_id: chat.id,
          role: 'assistant',
          content: text,
          meta: json({ stopped: true } satisfies MessageMeta),
        })
        .execute()
    throw e
  } finally {
    out.end()
  }
}
async function save(
  chat: Chat,
  actor: Actor,
  model: Model,
  r: { text: string; reasoning: string; calls: Call[]; cut: boolean },
  signal: AbortSignal,
) {
  const id = uuidv7()
  const list = r.calls.slice(0, AT_ONCE).map((c) => {
    const t = Object.hasOwn(tools, c.name) ? tools[c.name] : undefined
    let input: any = {}
    let wrong = t ? '' : `There is no tool ${c.name}.`
    try {
      input = JSON.parse(c.args || '{}')
    } catch {
      wrong ||= r.cut
        ? 'The call was cut off because it was too long. Write less at once.'
        : 'The arguments were not valid JSON.'
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) input = {}
    const p = wrong ? null : t!.input.safeParse(input)
    if (p && !p.success) wrong = `Invalid input: ${z.prettifyError(p.error)}`
    const ok = !wrong && p?.success ? p.data : null
    const is = (v: unknown) => (typeof v === 'function' ? v(ok, { actor, signal }) : !!v)
    return {
      id: uuidv7(),
      chat_id: chat.id,
      message_id: id,
      // Some services send no id or the same one twice, and Mistral takes only nine letters and digits.
      call_id: randomToken(18)
        .replace(/[^a-zA-Z0-9]/g, 'x')
        .slice(0, 9),
      tool: c.name.slice(0, 100),
      input: json(ok ?? input),
      extra: c.extra ? json(c.extra) : null,
      changes: !!ok && is(t!.changes),
      sensitive: !!ok && is(t!.sensitive),
      kind: ok ? (t!.kind?.(ok) ?? c.name) : '',
      status: ok ? 'queued' : 'failed',
      result: ok ? null : wrong,
    }
  })
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('ai_messages')
      .values({
        id,
        chat_id: chat.id,
        role: 'assistant',
        content: clean(r.text),
        meta: json({
          model: model.id,
          ...(r.reasoning ? { reasoning: r.reasoning } : {}),
          ...(r.calls.length > AT_ONCE ? { left: r.calls.length - AT_ONCE } : {}),
        } satisfies MessageMeta),
      })
      .execute()
    if (list.length) await trx.insertInto('ai_actions').values(list).execute()
  })
}

async function title(chat: Chat, actor: Actor, text: string, signal: AbortSignal) {
  const model = await pickModel(actor, null, 'check')
  const r = await complete(model, {
    signal,
    messages: [
      { role: 'system', content: naming },
      { role: 'user', content: text.slice(0, 2000) },
    ],
  })
  await count(actor.userId, model.name, used(r.tokens, r.text, 300))
  const t = clean(r.text)
    .trim()
    .split('\n')[0]!
    .replace(/^["'«„]+|["'»“.]+$/g, '')
    .slice(0, 80)
  if (t) await db.updateTable('ai_chats').set({ title: t }).where('id', '=', chat.id).execute()
  changed(chat)
}

async function converse({ job, signal }: JobContext) {
  const chat = await loadChat((job.input as { chatId: string }).chatId)
  if (!chat || chat.job_id !== job.id) return
  const first = await rows(chat.id)
  const name =
    chat.kind === 'chat' && first[0].length === 1
      ? actorOf(chat)
          .then((a) => title(chat, a, first[0][0]!.content, signal))
          .catch(() => {})
      : null
  let more = true
  for (let step = 0; ; step++) {
    // Rights may change while it works, so they are read again for every step.
    const actor = await actorOf(chat)
    if (!(await act(chat, actor, signal))) {
      await setChat(chat, { status: 'waiting' })
      if (chat.kind === 'repair') await tell(chat, 'assistant.approval')
      break
    }
    if (!more) {
      await setChat(chat, { status: 'idle' })
      if (chat.kind === 'repair') await tell(chat, 'assistant.repair')
      break
    }
    if (step >= STEPS) throw new ApiError(409, 'assistant_too_long')
    more = await think(chat, actor, signal)
    changed(chat)
  }
  await name
}
defineJob('assistant.run', {
  where: 'panel',
  detached: true,
  async run(ctx) {
    try {
      await converse(ctx)
    } catch (e) {
      // Services that refuse and used up shares are no faults of the panel.
      if (e instanceof ApiError) throw new JobError(e.code, String(e.params.message ?? ''))
      throw e
    }
  },
  async onDone(job, status) {
    if (status === 'succeeded') return
    const chat = await loadChat((job.input as { chatId: string }).chatId)
    if (!chat || chat.job_id !== job.id) return
    await db
      .updateTable('ai_actions')
      .set({ status: 'skipped', result: 'Stopped before it was done.', finished_at: new Date() })
      .where('chat_id', '=', chat.id)
      .where('status', 'in', ['queued', 'waiting', 'approved'])
      .execute()
    await db
      .updateTable('ai_actions')
      .set({ status: 'failed', result: 'Stopped. It may be done partly.', finished_at: new Date() })
      .where('chat_id', '=', chat.id)
      .where('status', '=', 'running')
      .execute()
    const code = status === 'failed' ? (job.error_code ?? 'internal') : null
    await setChat(chat, {
      status: 'idle',
      error: code,
      error_params: JSON.stringify(code ? { message: job.error_message ?? '' } : {}),
    })
  },
})
const tell = async (chat: Chat, kind: 'assistant.repair' | 'assistant.approval') => {
  const s = await db
    .selectFrom('servers')
    .select(['id', 'name'])
    .where('id', '=', chat.server_id ?? '00000000-0000-0000-0000-000000000000')
    .executeTakeFirst()
  await notifyUsers([chat.user_id], {
    kind,
    severity: kind === 'assistant.approval' ? 'warning' : 'info',
    params: { server: s?.name ?? '' },
    link: `${s ? `/servers/${s.id}` : '/'}?assistant=${chat.id}`,
  })
}

/** Starts or continues the work on a conversation. */
export async function go(chat: { id: string; user_id: string }) {
  await db.transaction().execute(async (trx) => {
    const job = await enqueue(
      {
        type: 'assistant.run',
        actorId: chat.user_id,
        input: { chatId: chat.id },
        concurrencyKey: `assistant:${chat.id}`,
      },
      trx,
    )
    await trx
      .updateTable('ai_chats')
      .set({ job_id: job, status: 'running', error: null, updated_at: new Date() })
      .where('id', '=', chat.id)
      .execute()
  })
  changed(chat)
}

// ── After a crash ─────────────────────────────────────────────────────────
const recent = new Map<string, { at: number[]; detail: unknown }>()
bus.on('server.crash', async ({ serverId, detail }) => {
  const s = await getSetting('assistant')
  if (!s.enabled) return
  const r = recent.get(serverId)
  recent.set(serverId, { at: [...(r?.at ?? []).filter((t) => t > Date.now() - 600_000), Date.now()], detail })
  // A moment to let the automatic restart show whether it helps.
  await background('assistant-repair', { serverId }, db, {
    key: `assistant-repair:${serverId}`,
    delaySeconds: 20,
    maxAttempts: 1,
  })
})
defineTask('assistant-repair', ({ serverId }: { serverId: string }) => repair(serverId).then(() => {}))
/** Returns the conversation, or null when nothing should happen. */
export async function repair(serverId: string): Promise<string | null> {
  const crash = recent.get(serverId)
  recent.delete(serverId)
  const s = await getSetting('assistant')
  const server = await db
    .selectFrom('servers')
    .select(['id', 'name', 'owner_id', 'crash_repair', 'state', 'install_state', 'suspended_at'])
    .where('id', '=', serverId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst()
  const how = server?.crash_repair ?? s.repair
  if (!server || !crash || how === 'off' || server.suspended_at || server.install_state !== 'ready')
    return null
  // One crash after which the restart helped is no reason to change anything.
  if (server.state === 'running' && crash.at.length < 2) return null
  const owner = await actorFor(server.owner_id, 'user')
  if (!owner || !(await available(owner))) return null
  const access = await serverAccess(owner, server.id)
  try {
    await askAssistantGate(access!.server, access!.permissions as ReadonlySet<ServerPermission>)
    await assertShare(owner, false)
  } catch {
    return null
  }
  const before = await db
    .selectFrom('ai_chats')
    .select(['status', 'created_at'])
    .where('server_id', '=', server.id)
    .where('kind', '=', 'repair')
    .where('created_at', '>', new Date(Date.now() - 86_400_000))
    .execute()
  if (before.length >= s.repairsPerDay || before.some((c) => c.status !== 'idle')) return null
  const chat = { id: uuidv7(), user_id: server.owner_id }
  await db
    .insertInto('ai_chats')
    .values({
      ...chat,
      server_id: server.id,
      kind: 'repair',
      title: server.name,
      mode: how === 'fix' ? 'auto' : 'ask',
    })
    .execute()
  await db
    .insertInto('ai_messages')
    .values({
      id: uuidv7(),
      chat_id: chat.id,
      role: 'user',
      meta: json({
        page: `/servers/${server.id}`,
        serverId: server.id,
        crash: crash.detail ?? {},
      } satisfies MessageMeta),
    })
    .execute()
  await go(chat)
  return chat.id
}

defineCron('assistant-cleanup', '41 3 * * *', async () => {
  const { keepDays } = await getSetting('assistant')
  await db
    .deleteFrom('ai_chats')
    .where('updated_at', '<', new Date(Date.now() - keepDays * 86_400_000))
    .where('status', '<>', 'running')
    .execute()
  await db
    .deleteFrom('ai_usage')
    .where('day', '<', new Date(Date.now() - 400 * 86_400_000))
    .execute()
})

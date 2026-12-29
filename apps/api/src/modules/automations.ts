import {
  type AutomationAction,
  type AutomationGraph,
  type AutomationTrigger,
  automationGraph,
  type ImageSpec,
  type ServerPermission,
} from '@airlink/schemas'
import { Cron } from 'croner'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit, diff } from '../core/audit.ts'
import { bus } from '../core/bus.ts'
import { config } from '../core/config.ts'
import { hashToken, randomToken, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, forbidden, invalid, notFound } from '../core/errors.ts'
import { serverFiles } from '../core/files.ts'
import { command, isOnline } from '../core/gateway.ts'
import { iso, page, pageQuery, paginate, rateLimit, router, routes } from '../core/http.ts'
import { background, defineCron, defineTask, enqueue, getJob } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import { safeFetch } from '../core/net.ts'
import { personId } from '../core/nobody.ts'
import { notifyUsers, serverAudience } from '../core/notify.ts'
import { extendSpec } from '../core/spec.ts'
import { db } from '../db/index.ts'
import { createBackup } from './backups.ts'
import { assertIdle, touchServer, usage } from './servers.ts'

/** Actions added by plugins, keyed by `<plugin>:<name>`. */
export const pluginActions = new Map<
  string,
  (serverId: string, input: Record<string, unknown>) => Promise<string | undefined>
>()

interface Auto {
  id: string
  serverId: string
  name: string
  graph: AutomationGraph
  timezone: string
}
interface Context {
  type: string
  line?: string
  player?: string
  body?: string
  state?: string
  chain?: string[]
  manual?: string
}
interface Step {
  type: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
  tries: number
  error?: string
  jobId?: string
  at?: string
  detail?: string
}

const MAX_DEPTH = 5
const MAX_PER_MINUTE = 30
const cache = new Map<string, Auto[]>()
const recent = new Map<string, number[]>()
const watch = new Map<string, number | boolean>()
async function load(serverId?: string) {
  const rows = await db
    .selectFrom('automations')
    .selectAll()
    .where('enabled', '=', true)
    .$if(!!serverId, (q) => q.where('server_id', '=', serverId!))
    .execute()
  if (serverId) cache.delete(serverId)
  else cache.clear()
  for (const r of rows) {
    const g = automationGraph.safeParse(r.graph)
    if (!g.success) continue
    const a = { id: r.id, serverId: r.server_id, name: r.name, graph: g.data, timezone: r.timezone }
    cache.set(r.server_id, [...(cache.get(r.server_id) ?? []), a])
  }
}
export const consolePattern = (t: Extract<AutomationTrigger, { type: 'console' }>) =>
  t.regex ? `regex:${t.pattern}` : t.pattern
extendSpec(async (id, spec) => {
  const p = (
    await db
      .selectFrom('automations')
      .select('graph')
      .where('server_id', '=', id)
      .where('enabled', '=', true)
      .execute()
  ).flatMap((a) =>
    (a.graph as unknown as AutomationGraph).triggers.filter((t) => t.type === 'console').map(consolePattern),
  )
  spec.consolePatterns = [...new Set([...spec.consolePatterns, ...p])]
})

export function nextRun(g: AutomationGraph, timezone: string, from = new Date()): Date | null {
  const next = g.triggers.flatMap((t) => {
    if (t.type !== 'cron') return []
    const n = new Cron(t.expression, { timezone, legacyMode: true }).nextRun(from)
    return n ? [n] : []
  })
  return next.sort((a, b) => a.getTime() - b.getTime())[0] ?? null
}
const compare = (left: string | number, op: string, right: string) => {
  const [a, b] = [Number(left), Number(right)]
  const numeric = left !== '' && right !== '' && !Number.isNaN(a) && !Number.isNaN(b)
  switch (op) {
    case '=':
      return numeric ? a === b : String(left) === right
    case '!=':
      return numeric ? a !== b : String(left) !== right
    case '>':
      return numeric && a > b
    case '>=':
      return numeric && a >= b
    case '<':
      return numeric && a < b
    case '<=':
      return numeric && a <= b
    case 'contains':
      return String(left).toLowerCase().includes(right.toLowerCase())
    // User patterns run only in the daemon's linear-time engine. Here `*` is the only wildcard.
    case 'matches':
      return new RegExp(
        `^${right
          .split('*')
          .map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*')}$`,
        'i',
      ).test(String(left).slice(0, 2000))
    default:
      return false
  }
}
async function facts(a: Auto, c: Context): Promise<Record<string, string | number>> {
  const s = await db
    .selectFrom('servers')
    .select(['state', 'limits', 'name'])
    .where('id', '=', a.serverId)
    .executeTakeFirstOrThrow()
  const u = usage.get(a.serverId)
  const l = s.limits as { memory: number; disk: number; cpu: number }
  const local = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: a.timezone,
      hour: 'numeric',
      hourCycle: 'h23',
      weekday: 'short',
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  )
  return {
    'server.name': s.name,
    'server.state': s.state,
    players: u?.players ?? 0,
    cpu: Math.round(u?.cpu ?? 0),
    memory: l.memory && u ? Math.round((u.memory / l.memory) * 100) : 0,
    disk: l.disk && u ? Math.round((u.disk / l.disk) * 100) : 0,
    'time.hour': Number(local.hour),
    'time.weekday': ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(local.weekday!),
    'trigger.line': c.line ?? '',
    'trigger.player': c.player ?? '',
    'trigger.body': c.body ?? '',
  }
}
/** Text from players or the internet may end up in a command. It can never contain a second one. */
export const fillText = (text: string, f: Record<string, string | number>, oneLine: boolean) =>
  text.replace(/\{(player|line|body|players|server|state|cpu|memory|disk)\}/g, (_, k) => {
    const v = String(
      f[
        {
          player: 'trigger.player',
          line: 'trigger.line',
          body: 'trigger.body',
          server: 'server.name',
          state: 'server.state',
        }[k as string] ?? k
      ] ?? '',
    )
    return (oneLine ? v.replace(/[\r\n\0]+/g, ' ') : v).slice(0, 2000)
  })

export async function start(a: Auto, c: Context, depth = 0): Promise<string | null> {
  const id = uuidv7()
  const skip = async (status: string) => {
    await db
      .insertInto('automation_runs')
      .values({ id, automation_id: a.id, trigger: JSON.stringify(c), status, depth, finished_at: new Date() })
      .execute()
    await db
      .updateTable('automations')
      .set({ last_run_at: new Date(), last_status: status })
      .where('id', '=', a.id)
      .execute()
    return null
  }
  if (depth > MAX_DEPTH || c.chain?.includes(a.id)) return skip('loop')
  const now = Date.now()
  const times = (recent.get(a.id) ?? []).filter((t) => t > now - 60_000)
  if (!c.manual && times.length >= MAX_PER_MINUTE) {
    // Something keeps triggering this, most likely its own result. Switch it off and say so.
    recent.delete(a.id)
    await db.updateTable('automations').set({ enabled: false }).where('id', '=', a.id).execute()
    await load(a.serverId)
    const to = await serverAudience(a.serverId, 'server.automations.manage')
    await notifyUsers(to.users, {
      kind: 'automation.failed',
      severity: 'warning',
      params: { server: to.name, automation: a.name, reason: `> ${MAX_PER_MINUTE}/min` },
      link: `/servers/${a.serverId}/automations`,
    })
    return skip('loop')
  }
  recent.set(a.id, [...times, now])
  if (!c.manual && a.graph.conditions.length) {
    const f = await facts(a, c)
    const ok = a.graph.conditions[a.graph.match === 'all' ? 'every' : 'some']((x) =>
      compare(f[x.field] ?? '', x.op, x.value),
    )
    if (!ok) return null
  }
  const s = await db
    .selectFrom('servers')
    .select('suspended_at')
    .where('id', '=', a.serverId)
    .executeTakeFirst()
  if (!s || s.suspended_at) return null
  const steps: Step[] = a.graph.actions.map((x) => ({ type: x.action.type, status: 'pending', tries: 0 }))
  await db
    .insertInto('automation_runs')
    .values({
      id,
      automation_id: a.id,
      trigger: JSON.stringify(c),
      status: 'running',
      steps: JSON.stringify(steps),
      depth,
    })
    .execute()
  await db
    .updateTable('automations')
    .set({ last_run_at: new Date(), last_status: 'running' })
    .where('id', '=', a.id)
    .execute()
  await background('automation', { run: id, step: 0 }, db, { maxAttempts: 3 })
  live(a.serverId, a.id)
  return id
}
const live = (serverId: string, id: string) =>
  bus.live({ topic: `server:${serverId}`, type: 'automation', data: { id } })

class Wait extends Error {
  seconds: number
  constructor(seconds: number) {
    super()
    this.seconds = seconds
  }
}
async function act(
  a: Auto,
  x: AutomationAction,
  c: Context,
  step: Step,
  depth: number,
  _runId: string,
): Promise<string | undefined> {
  const s = await db.selectFrom('servers').selectAll().where('id', '=', a.serverId).executeTakeFirstOrThrow()
  const f = await facts(a, c)
  switch (x.type) {
    case 'power':
      await assertIdle(s.id)
      await command(s.node_id, { case: 'power', value: { serverId: s.id, action: x.action } }, undefined, {
        type: 'automation',
        userId: '',
        username: a.name,
        locale: 'en',
      })
      await audit(null, {
        action: `server.power.${x.action}`,
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: { automation: a.name },
      })
      return
    case 'command':
      await command(s.node_id, {
        case: 'sendCommand',
        value: { serverId: s.id, command: fillText(x.command, f, true) },
      })
      return
    case 'delay':
      if (step.tries) return
      step.tries = 1
      throw new Wait(x.seconds)
    case 'backup': {
      if (!step.jobId) {
        step.jobId = (
          await createBackup(null, s, {
            name: x.name ? fillText(x.name, f, true) : a.name,
            ignore: x.ignore,
            automatic: true,
          })
        ).jobId
        throw new Wait(3)
      }
      const j = await getJob(step.jobId)
      if (j?.status === 'succeeded') return
      if (!j || j.status === 'failed' || j.status === 'cancelled')
        throw new Error(j?.error_message || 'backup failed')
      throw new Wait(5)
    }
    case 'file': {
      const io = serverFiles(s)
      if (x.op === 'delete') await io.remove([x.path])
      else if (x.op === 'move') await io.move(x.path, x.target, true)
      else if (x.op === 'write') await io.write(x.path, fillText(x.content, f, false))
      else {
        if (!step.jobId) {
          step.jobId = await enqueue({
            type: 'files.copy',
            serverId: s.id,
            nodeId: s.node_id,
            input: { root: '', paths: [x.path], target: x.target },
          })
          throw new Wait(1)
        }
        const j = await getJob(step.jobId)
        if (j?.status === 'failed') throw new Error(j.error_message ?? 'copy failed')
        if (j?.status !== 'succeeded') throw new Wait(2)
      }
      return
    }
    case 'notify': {
      const to = await serverAudience(s.id, 'server.automations.read')
      await notifyUsers(to.users, {
        kind: 'automation.message',
        params: { server: to.name, message: fillText(x.message, f, false) },
        link: `/servers/${s.id}`,
      })
      return
    }
    case 'webhook': {
      const body = x.body
        ? fillText(
            x.body,
            Object.fromEntries(
              Object.entries(f).map(([k, v]) => [k, JSON.stringify(String(v)).slice(1, -1)]),
            ),
            false,
          )
        : JSON.stringify({ automation: a.name, server: { id: s.id, name: s.name }, trigger: c })
      const r = await safeFetch(x.url, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json' },
        timeout: 10_000,
        maxBytes: 100_000,
      })
      if (r.status >= 300) throw new Error(`HTTP ${r.status}`)
      return `HTTP ${r.status}`
    }
    case 'automation': {
      const o = await db
        .selectFrom('automations')
        .selectAll()
        .where('id', '=', x.automationId)
        .where('server_id', '=', s.id)
        .executeTakeFirst()
      if (!o) throw new Error('automation not found')
      await start(
        {
          id: o.id,
          serverId: s.id,
          name: o.name,
          graph: automationGraph.parse(o.graph),
          timezone: o.timezone,
        },
        { ...c, type: 'automation', chain: [...(c.chain ?? []), a.id] },
        depth + 1,
      )
      return
    }
    default: {
      const p = x as unknown as { type: 'plugin'; name: string; input: Record<string, unknown> }
      const fn = pluginActions.get(p.name)
      if (!fn) throw new Error(`action ${p.name} is not available`)
      return fn(s.id, p.input)
    }
  }
}
/** Every step is its own queue entry, so long delays need no running process and survive restarts. */
defineTask('automation', async ({ run, step }: { run: string; step: number }) => {
  const r = await db
    .selectFrom('automation_runs as r')
    .innerJoin('automations as a', 'a.id', 'r.automation_id')
    .selectAll('r')
    .select(['a.server_id', 'a.name', 'a.graph', 'a.timezone'])
    .where('r.id', '=', run)
    .executeTakeFirst()
  if (r?.status !== 'running') return
  const g = automationGraph.parse(r.graph)
  const steps = r.steps as unknown as Step[]
  const a: Auto = { id: r.automation_id, serverId: r.server_id, name: r.name, graph: g, timezone: r.timezone }
  const st = steps[step]
  const x = g.actions[step]
  const save = async (extra: object = {}) => {
    await db
      .updateTable('automation_runs')
      .set({ steps: JSON.stringify(steps), ...extra })
      .where('id', '=', run)
      .execute()
    live(a.serverId, a.id)
  }
  const end = async (status: 'succeeded' | 'failed') => {
    await save({ status, finished_at: new Date() })
    await db.updateTable('automations').set({ last_status: status }).where('id', '=', a.id).execute()
    if (status === 'failed') {
      const to = await serverAudience(a.serverId, 'server.automations.manage')
      await notifyUsers(to.users, {
        kind: 'automation.failed',
        severity: 'warning',
        params: { server: to.name, automation: a.name, reason: steps.find((s) => s.error)?.error ?? '' },
        link: `/servers/${a.serverId}/automations`,
      })
    }
  }
  if (!st || !x) return end(steps.some((s) => s.status === 'failed') ? 'failed' : 'succeeded')
  st.status = 'running'
  st.at ??= new Date().toISOString()
  try {
    st.detail = await act(a, x.action, r.trigger as unknown as Context, st, r.depth, run)
    st.status = 'succeeded'
    delete st.error
  } catch (e) {
    if (e instanceof Wait) {
      await save()
      return void (await background('automation', { run, step }, db, {
        maxAttempts: 3,
        delaySeconds: e.seconds,
      }))
    }
    st.error = e instanceof ApiError ? e.code : (e as Error).message.slice(0, 500)
    delete st.jobId
    const tries = (st.tries += 1)
    if (tries <= x.retries) {
      await save()
      return void (await background('automation', { run, step }, db, {
        maxAttempts: 3,
        delaySeconds: 10 * 2 ** (tries - 1),
      }))
    }
    st.status = 'failed'
    if (!x.continueOnError) {
      for (const s of steps.slice(step + 1)) s.status = 'skipped'
      return end('failed')
    }
  }
  await save()
  await background('automation', { run, step: step + 1 }, db, { maxAttempts: 3 })
})

// ── Triggers ──────────────────────────────────────────────────────────────
const fire = (serverId: string, pick: (t: AutomationTrigger, a: Auto, i: number) => boolean, c: Context) => {
  for (const a of cache.get(serverId) ?? [])
    if (a.graph.triggers.some((t, i) => pick(t, a, i)))
      start(a, c).catch((err) => log.error({ err, automation: a.id }, 'automation could not start'))
}
bus.on('server.state', (e) =>
  fire(e.serverId, (t) => t.type === 'state' && t.states.includes(e.state as 'running'), {
    type: 'state',
    state: e.state,
  }),
)
bus.on('server.crash', (e) =>
  fire(e.serverId, (t) => t.type === 'crash', { type: 'crash', line: String(e.detail?.reason ?? '') }),
)
bus.on('server.player', (e) =>
  fire(e.serverId, (t) => t.type === `player_${e.kind}`, { type: `player_${e.kind}`, player: e.player }),
)
bus.on('server.console', (e) =>
  fire(e.serverId, (t) => t.type === 'console' && consolePattern(t) === e.pattern, {
    type: 'console',
    line: e.line,
  }),
)
bus.on('job.finished', (e) => {
  if (e.type === 'backup.create' && e.serverId && e.status !== 'cancelled')
    fire(e.serverId, (t) => t.type === 'backup' && (t.result === 'any' || t.result === e.status), {
      type: 'backup',
      state: e.status,
    })
})
bus.on('node.status', async (e) => {
  for (const s of await db.selectFrom('servers').select('id').where('node_id', '=', e.nodeId).execute())
    if (cache.has(s.id))
      fire(s.id, (t) => t.type === 'node' && t.event === e.status, { type: 'node', state: e.status })
})
bus.on('server.metrics', async (e) => {
  const mine = cache
    .get(e.serverId)
    ?.filter((a) => a.graph.triggers.some((t) => t.type === 'resource' || t.type === 'player_count'))
  if (!mine?.length) return
  const l = (await db.selectFrom('servers').select('limits').where('id', '=', e.serverId).executeTakeFirst())
    ?.limits as { memory: number; disk: number; cpu: number } | undefined
  if (!l) return
  const value = {
    cpu: e.cpu,
    memory: l.memory ? (e.mem / l.memory) * 100 : 0,
    disk: l.disk ? (e.disk / l.disk) * 100 : 0,
  }
  // Fires once when a limit is crossed and again only after the value was back to normal.
  fire(
    e.serverId,
    (t, a, i) => {
      const key = `${a.id}:${i}`
      if (t.type === 'player_count') {
        if (e.players === null) return false
        const hit = compare(e.players, t.op, String(t.value))
        const was = watch.get(key)
        watch.set(key, hit)
        return hit && was === false
      }
      if (t.type !== 'resource') return false
      if (!compare(value[t.metric], t.op, String(t.value))) {
        watch.delete(key)
        return false
      }
      const since = watch.get(key)
      if (since === true) return false
      if (since === undefined) watch.set(key, Date.now())
      if (Date.now() - ((since as number) ?? Date.now()) < t.forMinutes * 60_000) return false
      watch.set(key, true)
      return true
    },
    { type: 'metrics' },
  )
})
defineCron('automations', '* * * * *', async () => {
  const now = new Date()
  for (const r of await db
    .selectFrom('automations')
    .innerJoin('servers', 'servers.id', 'server_id')
    .selectAll('automations')
    .select(['servers.state', 'servers.node_id'])
    .where('enabled', '=', true)
    .where('next_run_at', '<=', now)
    .execute()) {
    const g = automationGraph.parse(r.graph)
    const due = r.next_run_at!
    await db
      .updateTable('automations')
      .set({ next_run_at: nextRun(g, r.timezone, now) })
      .where('id', '=', r.id)
      .execute()
    // After a long outage missed runs are not made up for: nobody wants last night's restart at noon.
    if (now.getTime() - due.getTime() > 10 * 60_000) continue
    const cron = g.triggers.find(
      (t) =>
        t.type === 'cron' &&
        new Cron(t.expression, { timezone: r.timezone, legacyMode: true })
          .nextRun(new Date(due.getTime() - 1000))
          ?.getTime() === due.getTime(),
    )
    if (cron?.type === 'cron' && cron.onlyWhenOnline && !['running', 'starting'].includes(r.state)) continue
    if (!isOnline(r.node_id)) continue
    await start(
      { id: r.id, serverId: r.server_id, name: r.name, graph: g, timezone: r.timezone },
      { type: 'cron' },
    )
  }
})
defineCron(
  'automation-runs',
  '50 3 * * *',
  async () =>
    void (await sql`delete from automation_runs where started_at < now() - interval '30 days'`.execute(db)),
)

const needs = (a: AutomationAction): ServerPermission[] =>
  a.type === 'power'
    ? [`server.power.${a.action}`]
    : a.type === 'command'
      ? ['server.console.send']
      : a.type === 'backup'
        ? ['server.backups.create']
        : a.type === 'file'
          ? [a.op === 'delete' ? 'server.files.delete' : 'server.files.write']
          : []
/** Nobody can give an automation more power than they have themselves. */
function check(g: AutomationGraph, permissions: ReadonlySet<string>, timezone: string) {
  for (const { action } of g.actions)
    for (const p of needs(action)) if (!permissions.has(p)) throw forbidden(p)
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone })
  } catch {
    throw invalid('invalid_timezone')
  }
  for (const t of g.triggers) {
    if (t.type === 'cron') {
      try {
        const c = new Cron(t.expression, { timezone, legacyMode: true })
        const n = c.nextRuns(2)
        if (n.length === 2 && n[1]!.getTime() - n[0]!.getTime() < 60_000) throw new Error()
      } catch {
        throw invalid('invalid_cron', { expression: t.expression })
      }
    }
    if (t.type === 'console' && t.regex) {
      try {
        new RegExp(t.pattern)
      } catch {
        throw invalid('invalid_regex', { pattern: t.pattern })
      }
    }
  }
}
const cron = (expression: string): AutomationTrigger => ({ type: 'cron', expression, onlyWhenOnline: true })
const step = (action: AutomationAction, continueOnError = false) => ({ action, continueOnError, retries: 0 })
/** Starting points. Names and descriptions are translated by id in the web app. With `game`, only for eggs of this game. */
export const automationTemplates: {
  id: string
  game?: ImageSpec['query']
  graph: z.input<typeof automationGraph>
}[] = [
  {
    id: 'daily_restart',
    graph: { triggers: [cron('0 5 * * *')], actions: [step({ type: 'power', action: 'restart' })] },
  },
  {
    id: 'restart_with_warning',
    game: 'minecraft',
    graph: {
      triggers: [cron('55 4 * * *')],
      actions: [
        step({ type: 'command', command: 'say Restart in 5 minutes' }),
        step({ type: 'delay', seconds: 240 }),
        step({ type: 'command', command: 'say Restart in 1 minute' }),
        step({ type: 'delay', seconds: 60 }),
        step({ type: 'power', action: 'restart' }),
      ],
    },
  },
  {
    id: 'nightly_backup',
    graph: {
      triggers: [{ type: 'cron', expression: '30 3 * * *', onlyWhenOnline: false }],
      actions: [{ action: { type: 'backup', name: '', ignore: [] }, continueOnError: false, retries: 2 }],
    },
  },
  {
    id: 'welcome',
    game: 'minecraft',
    graph: {
      triggers: [{ type: 'player_join' }],
      actions: [step({ type: 'command', command: 'tell {player} Welcome!' })],
    },
  },
  {
    id: 'crash_notice',
    graph: {
      triggers: [{ type: 'crash' }],
      actions: [step({ type: 'notify', message: '{server} crashed: {line}' })],
    },
  },
  {
    id: 'memory_restart',
    graph: {
      triggers: [{ type: 'resource', metric: 'memory', op: '>', value: 95, forMinutes: 10 }],
      conditions: [{ field: 'players', op: '=', value: '0' }],
      actions: [step({ type: 'power', action: 'restart' })],
    },
  },
  {
    id: 'stop_when_empty',
    game: 'minecraft',
    graph: {
      triggers: [{ type: 'cron', expression: '*/30 * * * *', onlyWhenOnline: true }],
      conditions: [{ field: 'players', op: '=', value: '0' }],
      actions: [step({ type: 'power', action: 'stop' })],
    },
  },
]

export default function automations(app: FastifyInstance) {
  const route = router(app, '/servers/:serverId/automations', 'Automations')
  const view = z.object({
    id: z.string(),
    name: z.string(),
    enabled: z.boolean(),
    timezone: z.string(),
    graph: z.any(),
    nextRunAt: iso.nullable(),
    lastRunAt: iso.nullable(),
    lastStatus: z.string().nullable(),
    hasHook: z.boolean(),
    createdAt: iso,
  })
  const body = z.object({
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean().default(true),
    timezone: z.string().max(60).default('UTC'),
    graph: automationGraph,
  })
  const find = async (serverId: string, id: string) =>
    (await db
      .selectFrom('automations')
      .selectAll()
      .where('server_id', '=', serverId)
      .where('id', '=', id)
      .executeTakeFirst()) ??
    (() => {
      throw notFound('automation')
    })()
  const changed = async (serverId: string) => {
    await load(serverId)
    await touchServer(serverId)
    live(serverId, '')
  }
  route('GET /', {
    summary: 'List automations',
    policy: { server: 'server.automations.read' },
    response: z.array(view),
    handler: async ({ access }) =>
      (
        await db
          .selectFrom('automations')
          .selectAll()
          .where('server_id', '=', access.server.id)
          .orderBy('name')
          .execute()
      ).map((a) => ({
        id: a.id,
        name: a.name,
        enabled: a.enabled,
        timezone: a.timezone,
        graph: a.graph,
        nextRunAt: a.enabled ? a.next_run_at : null,
        lastRunAt: a.last_run_at,
        lastStatus: a.last_status,
        hasHook: !!a.hook_hash,
        createdAt: a.created_at,
      })),
  })
  route('GET /templates', {
    summary: 'Ready-made automations',
    policy: { server: 'server.automations.read' },
    response: z.array(z.object({ id: z.string(), game: z.string().optional(), graph: z.any() })),
    handler: async ({ access }) => {
      const { normalized } = await db
        .selectFrom('image_versions')
        .select('normalized')
        .where('id', '=', access.server.image_version_id)
        .executeTakeFirstOrThrow()
      const game = (normalized as unknown as ImageSpec).query
      return automationTemplates
        .filter((t) => !t.game || t.game === game)
        .map((t) => {
          const graph = automationGraph.parse(t.graph)
          // Without a game nobody plays, so there is nothing to wait for.
          if (game === 'none') graph.conditions = graph.conditions.filter((c) => c.field !== 'players')
          return { ...t, graph }
        })
    },
  })
  route('POST /', {
    summary: 'Create an automation',
    policy: { server: 'server.automations.manage' },
    status: 201,
    body,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, access, body: b }) => {
      check(b.graph, access.permissions, b.timezone)
      const n = await db
        .selectFrom('automations')
        .select((e) => e.fn.countAll<number>().as('n'))
        .where('server_id', '=', access.server.id)
        .executeTakeFirstOrThrow()
      if (Number(n.n) >= 100) throw conflict('automation_limit')
      const id = uuidv7()
      await db
        .insertInto('automations')
        .values({
          id,
          server_id: access.server.id,
          name: b.name,
          enabled: b.enabled,
          timezone: b.timezone,
          graph: JSON.stringify(b.graph),
          creator_id: personId(actor.userId),
          next_run_at: nextRun(b.graph, b.timezone),
        })
        .execute()
      await audit(actor, {
        action: 'server.automation.create',
        targetType: 'automation',
        targetId: id,
        serverId: access.server.id,
        changes: { name: b.name },
      })
      await changed(access.server.id)
      return { id }
    },
  })
  route('PUT /:automationId', {
    summary: 'Change an automation',
    policy: { server: 'server.automations.manage' },
    body,
    handler: async ({ actor, access, params, body: b }) => {
      const a = await find(access.server.id, (params as any).automationId)
      check(b.graph, access.permissions, b.timezone)
      await db
        .updateTable('automations')
        .set({
          name: b.name,
          enabled: b.enabled,
          timezone: b.timezone,
          graph: JSON.stringify(b.graph),
          next_run_at: nextRun(b.graph, b.timezone),
        })
        .where('id', '=', a.id)
        .execute()
      await audit(actor, {
        action: 'server.automation.update',
        targetType: 'automation',
        targetId: a.id,
        serverId: access.server.id,
        changes: diff({ name: a.name, enabled: a.enabled, timezone: a.timezone, graph: a.graph }, b),
      })
      await changed(access.server.id)
    },
  })
  route('PATCH /:automationId', {
    summary: 'Switch on or off',
    policy: { server: 'server.automations.manage' },
    body: z.object({ enabled: z.boolean() }),
    handler: async ({ actor, access, params, body }) => {
      const a = await find(access.server.id, (params as any).automationId)
      const g = automationGraph.parse(a.graph)
      if (body.enabled) check(g, access.permissions, a.timezone)
      await db
        .updateTable('automations')
        .set({ enabled: body.enabled, next_run_at: nextRun(g, a.timezone) })
        .where('id', '=', a.id)
        .execute()
      await audit(actor, {
        action: 'server.automation.update',
        targetType: 'automation',
        targetId: a.id,
        serverId: access.server.id,
        changes: { name: a.name, enabled: body.enabled },
      })
      await changed(access.server.id)
    },
  })
  route('DELETE /:automationId', {
    summary: 'Delete an automation',
    policy: { server: 'server.automations.manage' },
    handler: async ({ actor, access, params }) => {
      const a = await find(access.server.id, (params as any).automationId)
      await db.deleteFrom('automations').where('id', '=', a.id).execute()
      await audit(actor, {
        action: 'server.automation.delete',
        targetType: 'automation',
        targetId: a.id,
        serverId: access.server.id,
        changes: { name: a.name },
      })
      await changed(access.server.id)
    },
  })
  route('POST /:automationId/run', {
    summary: 'Run now, ignoring triggers and conditions',
    policy: { server: 'server.automations.manage' },
    rate: 30,
    response: z.object({ runId: z.string() }),
    handler: async ({ actor, access, params }) => {
      const a = await find(access.server.id, (params as any).automationId)
      const g = automationGraph.parse(a.graph)
      check(g, access.permissions, a.timezone)
      const id = await start(
        { id: a.id, serverId: a.server_id, name: a.name, graph: g, timezone: a.timezone },
        { type: 'manual', manual: actor.username },
      )
      if (!id) throw conflict('server_suspended')
      await audit(actor, {
        action: 'server.automation.run',
        targetType: 'automation',
        targetId: a.id,
        serverId: access.server.id,
        changes: { name: a.name },
      })
      return { runId: id }
    },
  })
  const run = z.object({
    id: z.string(),
    trigger: z.any(),
    status: z.string(),
    steps: z.any(),
    startedAt: iso,
    finishedAt: iso.nullable(),
  })
  route('GET /:automationId/runs', {
    summary: 'Run history',
    policy: { server: 'server.automations.read' },
    query: pageQuery,
    response: page(run),
    handler: async ({ access, params, query }) => {
      const a = await find(access.server.id, (params as any).automationId)
      const rows = await db
        .selectFrom('automation_runs')
        .selectAll()
        .where('automation_id', '=', a.id)
        .$if(!!query.cursor, (q) => q.where('id', '<', query.cursor!))
        .orderBy('id', 'desc')
        .limit(query.limit + 1)
        .execute()
      const p = paginate(rows, query.limit, (r) => r.id)
      return {
        nextCursor: p.nextCursor,
        items: p.items.map((r) => ({
          id: r.id,
          trigger: r.trigger,
          status: r.status,
          steps: r.steps,
          startedAt: r.started_at,
          finishedAt: r.finished_at,
        })),
      }
    },
  })
  route('POST /:automationId/runs/:runId/cancel', {
    summary: 'Stop a run',
    policy: { server: 'server.automations.manage' },
    handler: async ({ access, params }) => {
      const a = await find(access.server.id, (params as any).automationId)
      const r = await db
        .updateTable('automation_runs')
        .set({ status: 'cancelled', finished_at: new Date() })
        .where('id', '=', (params as any).runId)
        .where('automation_id', '=', a.id)
        .where('status', '=', 'running')
        .returning('id')
        .executeTakeFirst()
      if (!r) throw conflict('run_not_active')
      await db.updateTable('automations').set({ last_status: 'cancelled' }).where('id', '=', a.id).execute()
      live(access.server.id, a.id)
    },
  })
  route('POST /:automationId/hook', {
    summary: 'Create a new webhook address. The old one stops working.',
    policy: { server: 'server.automations.manage' },
    secret: true,
    response: z.object({ url: z.string() }),
    handler: async ({ actor, access, params }) => {
      const a = await find(access.server.id, (params as any).automationId)
      const token = randomToken(24)
      await db
        .updateTable('automations')
        .set({ hook_hash: hashToken(token) })
        .where('id', '=', a.id)
        .execute()
      await audit(actor, {
        action: 'server.automation.hook',
        targetType: 'automation',
        targetId: a.id,
        serverId: access.server.id,
      })
      return { url: new URL(`/api/hooks/automation/${token}`, config.url).href }
    },
  })
  route('POST /import', {
    summary: 'Import a Pterodactyl schedule',
    policy: { server: 'server.automations.manage' },
    status: 201,
    body: z.object({
      schedules: z.array(pterodactylSchedule).min(1).max(50),
      timezone: z.string().default('UTC'),
    }),
    response: z.object({ ids: z.array(z.string()) }),
    handler: async ({ actor, access, body: b }) => {
      const ids: string[] = []
      for (const s of b.schedules) {
        const { graph, ...rest } = fromPterodactyl(s)
        check(graph, access.permissions, b.timezone)
        const id = uuidv7()
        await db
          .insertInto('automations')
          .values({
            id,
            server_id: access.server.id,
            ...rest,
            timezone: b.timezone,
            graph: JSON.stringify(graph),
            creator_id: personId(actor.userId),
            next_run_at: nextRun(graph, b.timezone),
          })
          .execute()
        await audit(actor, {
          action: 'server.automation.create',
          targetType: 'automation',
          targetId: id,
          serverId: access.server.id,
          changes: { name: rest.name, imported: true },
        })
        ids.push(id)
      }
      await changed(access.server.id)
      return { ids }
    },
  })
  routes.push({
    method: 'POST',
    url: '/api/hooks/automation/:token',
    policy: { public: 'The address contains a random token that belongs to one automation.' },
  })
  app.post(
    '/api/hooks/automation/:token',
    { schema: { hide: true } as any, bodyLimit: 64_000 },
    async (req, reply) => {
      rateLimit(`hook:${req.ip}`, 60, reply)
      const a = await db
        .selectFrom('automations')
        .selectAll()
        .where('hook_hash', '=', hashToken((req.params as { token: string }).token))
        .where('enabled', '=', true)
        .executeTakeFirst()
      const g = a && automationGraph.parse(a.graph)
      if (!a || !g?.triggers.some((t) => t.type === 'webhook')) throw notFound('hook')
      await start(
        { id: a.id, serverId: a.server_id, name: a.name, graph: g, timezone: a.timezone },
        {
          type: 'webhook',
          body: (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? '')).slice(0, 10_000),
        },
      )
      return reply.code(202).send({ accepted: true })
    },
  )
  app.addHook('onReady', async () => {
    await load()
  })
}
/** The shape of Pterodactyl's API. Pelican's export has the times on the top level as `cron_minute` and so on. */
export const pterodactylSchedule = z.preprocess(
  (x: any) => {
    if (!x || typeof x !== 'object' || x.cron || x.cron_minute === undefined) return x
    const cron = Object.fromEntries(
      ['minute', 'hour', 'day_of_month', 'month', 'day_of_week'].map((k) => [k, x[`cron_${k}`]]),
    )
    return { ...x, cron }
  },
  z.object({
    name: z.string().min(1).max(191),
    is_active: z.coerce.boolean().default(true),
    only_when_online: z.coerce.boolean().default(false),
    cron: z.object({
      minute: z.string(),
      hour: z.string(),
      day_of_month: z.string(),
      month: z.string(),
      day_of_week: z.string(),
    }),
    tasks: z.array(
      z.object({
        sequence_id: z.number().default(0),
        action: z.enum(['command', 'power', 'backup']),
        payload: z.string().nullable().default(''),
        time_offset: z.number().int().min(0).default(0),
        continue_on_failure: z.coerce.boolean().default(false),
      }),
    ),
  }),
)
export function fromPterodactyl(s: z.output<typeof pterodactylSchedule>) {
  const actions: z.input<typeof automationGraph>['actions'] = []
  for (const t of s.tasks.toSorted((a, b) => a.sequence_id - b.sequence_id)) {
    if (t.time_offset) actions.push(step({ type: 'delay', seconds: t.time_offset }))
    actions.push(
      step(
        t.action === 'command'
          ? { type: 'command', command: t.payload || ' ' }
          : t.action === 'power'
            ? { type: 'power', action: z.enum(['start', 'stop', 'restart', 'kill']).parse(t.payload) }
            : { type: 'backup', name: '', ignore: (t.payload ?? '').split(/\r?\n/).filter(Boolean) },
        t.continue_on_failure,
      ),
    )
  }
  if (!actions.length) throw invalid('schedule_without_tasks', { name: s.name })
  return {
    name: s.name.slice(0, 80),
    enabled: s.is_active,
    graph: automationGraph.parse({
      triggers: [
        {
          type: 'cron',
          expression: [
            s.cron.minute,
            s.cron.hour,
            s.cron.day_of_month,
            s.cron.month,
            s.cron.day_of_week,
          ].join(' '),
          onlyWhenOnline: s.only_when_online,
        },
      ],
      actions,
    }),
  }
}

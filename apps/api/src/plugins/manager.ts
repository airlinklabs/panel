import { type ChildProcess, fork } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type ExtensionManifest,
  expandPermissions,
  type GuardName,
  guardNames,
  isPermission,
  type Permission,
} from '@airlink/schemas'
import { Cron } from 'croner'
import { sql } from 'kysely'
import pg from 'pg'
import { bus } from '../core/bus.ts'
import { config } from '../core/config.ts'
import { decrypt, encrypt, randomToken, sha256 } from '../core/crypto.ts'
import { ApiError } from '../core/errors.ts'
import { nodeJson, nodeToken } from '../core/gateway.ts'
import { addGuard, dropGuards, type GuardAnswer } from '../core/guards.ts'
import { callApi } from '../core/internal.ts'
import { defineJob, enqueue, JobError } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import { safeFetch } from '../core/net.ts'
import { NOBODY } from '../core/nobody.ts'
import { notifyAdmins, notifyUsers } from '../core/notify.ts'
import type { Actor } from '../core/policy.ts'
import { db } from '../db/index.ts'
import { pluginActions } from '../modules/automations.ts'

export const extensionDir = (kind: string, id: string, version = '') =>
  resolve(config.dataDir, 'extensions', kind, id, version)
export type Access = 'public' | 'user' | 'admin' | { server: string | true }
interface Running {
  child: ChildProcess
  manifest: ExtensionManifest
  granted: Set<string>
  dir: string
  pool: pg.Pool | null
  seq: number
  waiting: Map<number, { ok(v: any): void; no(e: Error): void; timer: NodeJS.Timeout }>
  routes: { method: string; path: string; access: Access; summary?: string; input?: object }[]
  events: Set<string>
  off: (() => void)[]
  stopping: boolean
  wasm: { data: Buffer; sha: string } | null
}
const running = new Map<string, Running>()
const crashes = new Map<string, number[]>()
export const isRunning = (id: string) => running.has(id)
/** What running plugins offer, for the assistant. */
export const described = () =>
  [...running].map(([id, r]) => ({
    id,
    name: r.manifest.name,
    description: r.manifest.description,
    routes: r.routes,
  }))
const role = (id: string) =>
  `plugin_${id.replace(/[^a-z0-9]/g, '_')}`.slice(0, 50) + `_${sha256(id).toString('hex').slice(0, 6)}`

const actor = (r: Running): Actor => ({
  type: 'plugin',
  userId: NOBODY,
  username: r.manifest.id,
  locale: 'en',
  sessionId: null,
  apiKeyId: null,
  impersonatorId: null,
  scopes: r.granted,
  grants: [
    {
      permissions: new Set([...r.granted].filter(isPermission)) as ReadonlySet<Permission>,
      scopeType: 'all',
      scopeId: null,
    },
  ],
  // The password question protects a session that someone took over. A plugin has none, and its rights were accepted one by one.
  elevated: true,
  ip: null,
})
export const secretsContext = (id: string) => `plugins:secrets_enc:${id}`
export async function pluginSettings(id: string) {
  const p = await db
    .selectFrom('plugins')
    .select(['settings', 'secrets_enc', 'manifest'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow()
  const m = p.manifest as unknown as ExtensionManifest
  return {
    ...Object.fromEntries(m.settings.filter((s) => s.default !== undefined).map((s) => [s.key, s.default])),
    ...(p.settings as object),
    ...(p.secrets_enc ? JSON.parse(decrypt(p.secrets_enc, secretsContext(id))) : {}),
  } as Record<string, unknown>
}

/** Logins belong to the whole PostgreSQL server, so two panels on one server need different ones. */
const login = (id: string) =>
  `${role(id).slice(0, 50)}_${sha256(new URL(config.databaseUrl).pathname).toString('hex').slice(0, 8)}`
/** Each plugin gets its own schema and login. PostgreSQL itself keeps it away from the panel's tables. */
async function database(id: string, dir: string, m: ExtensionManifest): Promise<pg.Pool> {
  const schema = role(id)
  const name = login(id)
  const password = randomToken(24)
  const owner = new URL(config.databaseUrl)
  const exists = await sql<{ n: number }>`select 1 as n from pg_roles where rolname = ${name}`.execute(db)
  await sql
    .raw(
      exists.rows.length
        ? `alter role "${name}" password '${password}'`
        : `create role "${name}" login nosuperuser nocreatedb nocreaterole connection limit 5 password '${password}'`,
    )
    .execute(db)
  await sql
    .raw(`grant "${name}" to current_user`)
    .execute(db)
    .catch(() => {})
  await sql.raw(`create schema if not exists "${schema}" authorization "${name}"`).execute(db)
  // After a restore on another machine the tables exist, but belong to the panel.
  if (!exists.rows.length)
    await sql
      .raw(
        `do $$ declare r record; begin alter schema "${schema}" owner to "${name}"; for r in select c.relname, c.relkind from pg_class c where relnamespace = '"${schema}"'::regnamespace and relkind in ('r','p','v','m','S') and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype in ('a','i') and c.relkind = 'S') loop execute format('alter %s "${schema}".%I owner to "${name}"', case r.relkind when 'v' then 'view' when 'm' then 'materialized view' when 'S' then 'sequence' else 'table' end, r.relname); end loop; end $$`,
      )
      .execute(db)
  await sql.raw(`alter role "${name}" set search_path = "${schema}"`).execute(db)
  await sql.raw(`alter role "${name}" set statement_timeout = '15s'`).execute(db)
  owner.username = name
  owner.password = password
  const pool = new pg.Pool({ connectionString: owner.href, max: 3, idleTimeoutMillis: 30_000 })
  pool.on('error', (err) => log.warn({ err, plugin: id }, 'plugin database connection failed'))
  if (m.migrations) {
    const done = new Set(
      (await db.selectFrom('plugins').select('migrated').where('id', '=', id).executeTakeFirstOrThrow())
        .migrated,
    )
    for (const f of readdirSync(join(dir, m.migrations))
      .filter((x) => x.endsWith('.sql'))
      .sort()) {
      if (done.has(f)) continue
      const c = await pool.connect()
      try {
        await c.query('begin')
        await c.query(readFileSync(join(dir, m.migrations, f), 'utf8'))
        await c.query('commit')
      } catch (e) {
        await c.query('rollback').catch(() => {})
        throw new Error(`Migration ${f} failed: ${(e as Error).message}`)
      } finally {
        c.release()
      }
      await db
        .updateTable('plugins')
        .set({ migrated: sql`array_append(migrated, ${f})` })
        .where('id', '=', id)
        .execute()
    }
  }
  return pool
}
export async function dropDatabase(id: string) {
  await sql.raw(`drop schema if exists "${role(id)}" cascade`).execute(db)
  const name = login(id)
  if (!(await sql`select 1 from pg_roles where rolname = ${name}`.execute(db)).rows.length) return
  await sql
    .raw(`drop owned by "${name}"`)
    .execute(db)
    .catch(() => {})
  await sql.raw(`drop role "${name}"`).execute(db)
}

type Rpc = (r: Running, ...a: any[]) => Promise<unknown>
const need = (r: Running, p: string) => {
  if (!r.granted.has(p)) throw new ApiError(403, 'forbidden', { permission: p })
}
const rpc: Record<string, Rpc> = {
  async api(r, method, path, body) {
    const x = await callApi(actor(r), String(method), String(path), body)
    if (x.status >= 400) throw new ApiError(x.status, x.body?.code ?? 'api_error', x.body?.params)
    return x.body
  },
  async db(r, text, values) {
    need(r, 'database')
    const q = await r.pool!.query({ text: String(text), values: values as any[] })
    if ((q.rows?.length ?? 0) > 10_000) throw new ApiError(422, 'too_many_rows')
    return { rows: q.rows, rowCount: q.rowCount }
  },
  kvGet: async (r, key) =>
    (
      await db
        .selectFrom('plugin_kv')
        .select('value')
        .where('plugin_id', '=', r.manifest.id)
        .where('key', '=', String(key))
        .executeTakeFirst()
    )?.value ?? null,
  async kvSet(r, key, value) {
    if (value === null || value === undefined)
      return void (await db
        .deleteFrom('plugin_kv')
        .where('plugin_id', '=', r.manifest.id)
        .where('key', '=', String(key))
        .execute())
    const v = JSON.stringify(value)
    if (v.length > 1_000_000 || String(key).length > 500) throw new ApiError(422, 'value_too_large')
    await db
      .insertInto('plugin_kv')
      .values({ plugin_id: r.manifest.id, key: String(key), value: v })
      .onConflict((c) => c.columns(['plugin_id', 'key']).doUpdateSet({ value: v }))
      .execute()
  },
  async fetch(r, url, init) {
    const host = new URL(String(url)).hostname
    if (!r.granted.has(`http:${host}`) && !r.granted.has('http:*'))
      throw new ApiError(403, 'forbidden', { permission: `http:${host}` })
    const x = await safeFetch(String(url), {
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
      redirects: r.granted.has('http:*') ? 5 : 0,
      maxBytes: 5_000_000,
    })
    return { status: x.status, headers: x.headers, text: x.text() }
  },
  settings: (r) => pluginSettings(r.manifest.id),
  async daemon(r, serverId, input) {
    return callDaemon(r.manifest.id, String(serverId), input)
  },
  async notify(r, users, message) {
    const n = {
      kind: 'automation.message' as const,
      params: { server: r.manifest.name, message: String(message).slice(0, 1000) },
    }
    if (users === 'admins') await notifyAdmins('admin.extensions.manage', n)
    else await notifyUsers((users as string[]).slice(0, 1000), n)
  },
  enqueue: (r, name, input, o) =>
    enqueue({
      type: 'plugin.job',
      serverId: o?.serverId ?? null,
      input: { plugin: r.manifest.id, name, data: input, label: `${r.manifest.name}: ${name}` },
      delaySeconds: o?.delaySeconds,
      maxAttempts: Math.min(10, o?.maxAttempts ?? 1),
    }),
}
defineJob('plugin.job', {
  where: 'panel',
  async run({ job }) {
    const i = job.input as { plugin: string; name: string; data: unknown }
    if (!running.has(i.plugin)) throw new JobError('plugin_not_running')
    return run(i.plugin, 'job', i.name, [i.data, { jobId: job.id, attempt: job.attempt }], 600_000)
  },
})

/** Runs the plugin's WebAssembly part on the node, with only the granted capabilities. */
export async function callDaemon(id: string, serverId: string, input: unknown) {
  const r = running.get(id)
  if (!r?.wasm) throw new ApiError(409, 'plugin_without_daemon_part')
  const s = await db
    .selectFrom('servers')
    .select(['id', 'node_id'])
    .where('id', '=', serverId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst()
  if (!s) throw new ApiError(404, 'not_found')
  const caps = [...r.granted].filter((p) => p.startsWith('daemon:')).map((p) => p.slice(7))
  const go = (module?: string) =>
    nodeJson(
      s.node_id,
      'POST',
      `/v1/servers/${s.id}/ext`,
      nodeToken(s.node_id, { userId: '', serverId: s.id, permissions: ['node.ext'] }),
      { sha256: r.wasm!.sha, caps, input, module },
    )
  try {
    return await go()
  } catch (e) {
    if (e instanceof ApiError && e.code === 'module_missing') return go(r.wasm.data.toString('base64'))
    throw e
  }
}
export function run(id: string, kind: string, key: string, args: unknown[], timeout = 30_000): Promise<any> {
  const r = running.get(id)
  if (!r) return Promise.reject(new ApiError(503, 'plugin_not_running'))
  const n = ++r.seq
  return new Promise((ok, no) => {
    const timer = setTimeout(() => {
      r.waiting.delete(n)
      no(new ApiError(504, 'plugin_timeout'))
    }, timeout)
    r.waiting.set(n, { ok, no, timer })
    r.child.send({ t: 'run', n, kind, key, args })
  })
}
export function matchRoute(id: string, method: string, path: string) {
  for (const r of running.get(id)?.routes ?? []) {
    if (r.method !== method) continue
    const a = r.path.split('/').filter(Boolean)
    const b = path.split('/').filter(Boolean)
    if (a.length !== b.length) continue
    const params: Record<string, string> = {}
    if (
      a.every((x, i) =>
        x.startsWith(':') ? ((params[x.slice(1)] = decodeURIComponent(b[i]!)), true) : x === b[i],
      )
    )
      return { ...r, params }
  }
  return null
}

export async function start(id: string): Promise<void> {
  if (config.safeMode || running.has(id)) return
  const p = await db.selectFrom('plugins').selectAll().where('id', '=', id).executeTakeFirst()
  if (!p?.enabled) return
  const m = p.manifest as unknown as ExtensionManifest
  const dir = extensionDir('plugin', id, p.version)
  // Rights include what they imply, as for people.
  const granted = new Set([...p.granted, ...expandPermissions(p.granted)])
  const wasm = m.daemon ? readFileSync(join(dir, m.daemon)) : null
  const pool = m.server && granted.has('database') ? await database(id, dir, m) : null
  const host = fileURLToPath(
    new URL(process.env.AIRLINK_BUNDLED ? './host.mjs' : './host.mjs', import.meta.url),
  )
  mkdirSync(dir, { recursive: true })
  const real = realpathSync(dir)
  const child = m.server
    ? fork(host, [join(real, m.server), id], {
        cwd: real,
        env: { NODE_ENV: 'production', TZ: 'UTC' },
        execArgv: [
          '--permission',
          `--allow-fs-read=${real}`,
          `--allow-fs-read=${host}`,
          '--max-old-space-size=128',
          '--disallow-code-generation-from-strings',
        ],
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        serialization: 'advanced',
      })
    : (null as unknown as ChildProcess)
  const r: Running = {
    child,
    manifest: m,
    granted,
    dir,
    pool,
    seq: 0,
    waiting: new Map(),
    routes: [],
    events: new Set(),
    off: [],
    stopping: false,
    wasm: wasm && { data: wasm, sha: sha256(wasm).toString('hex') },
  }
  running.set(id, r)
  if (!m.server) return
  const plog = log.child({ plugin: id })
  let tail = ''
  child.stderr!.on('data', (d) => {
    tail = (tail + d).slice(-2000)
    plog.warn(String(d).trim().slice(0, 2000))
  })
  child.stdout!.on('data', (d) => plog.info(String(d).trim().slice(0, 2000)))
  const ready = new Promise<void>((ok, no) => {
    const t = setTimeout(() => no(new Error('The plugin did not start within 20 seconds.')), 20_000)
    child.on('message', async (msg: any) => {
      if (msg.t === 'ready') {
        clearTimeout(t)
        ok()
      } else if (msg.t === 'log') plog[msg.level as 'info']?.(String(msg.text))
      else if (msg.t === 'done') {
        const w = r.waiting.get(msg.n)
        r.waiting.delete(msg.n)
        clearTimeout(w?.timer)
        // An answer of the panel that the plugin did not catch keeps its code, so people see the real reason.
        if (msg.error?.status >= 400 && msg.error.status < 500 && /^\w{1,60}$/.test(msg.error.code ?? ''))
          w?.no(new ApiError(msg.error.status, msg.error.code))
        else if (msg.error) w?.no(new ApiError(502, 'plugin_error', { message: msg.error.message }))
        else w?.ok(msg.value)
      } else if (msg.t === 'register') register(r, msg)
      else if (msg.t === 'call') {
        try {
          const f = Object.hasOwn(rpc, msg.method) ? rpc[msg.method] : undefined
          if (!f) throw new ApiError(404, 'unknown_method')
          const value = await f(r, ...msg.args)
          if (child.connected) child.send({ t: 'result', n: msg.n, value })
        } catch (e) {
          if (child.connected)
            child.send({
              t: 'result',
              n: msg.n,
              error: {
                message:
                  e instanceof ApiError ? `${e.code} ${JSON.stringify(e.params)}` : (e as Error).message,
                code: (e as ApiError).code,
                status: (e as ApiError).status,
              },
            })
        }
      }
    })
    child.once('exit', (code) => {
      clearTimeout(t)
      no(
        new Error(
          `The plugin stopped while starting (exit code ${code}). ${tail
            .trim()
            .split('\n')
            .filter((l) => !l.startsWith('    at'))
            .slice(-6)
            .join('\n')}`,
        ),
      )
    })
  })
  child.once('exit', () => {
    cleanup(id, r)
    if (!r.stopping) void crashed(id)
  })
  try {
    await ready
  } catch (e) {
    r.stopping = true
    child.kill('SIGKILL')
    throw e
  }
  await db.updateTable('plugins').set({ failures: 0, disabled_reason: null }).where('id', '=', id).execute()
}
function register(
  r: Running,
  m: { kind: string; key: string; access?: Access; summary?: unknown; input?: unknown },
) {
  const id = r.manifest.id
  if (m.kind === 'route') {
    const [method, path] = m.key.split(' ') as [string, string]
    const input = m.input && typeof m.input === 'object' && JSON.stringify(m.input).length < 20_000
    r.routes.push({
      method,
      path,
      access: m.access ?? 'user',
      ...(typeof m.summary === 'string' ? { summary: m.summary.slice(0, 300) } : {}),
      ...(input ? { input: m.input as object } : {}),
    })
  }
  if (m.kind === 'action' && r.manifest.actions.some((a) => a.name === m.key)) {
    const k = `${id}:${m.key}`
    pluginActions.set(k, async (serverId, input) => {
      const v = await run(id, 'action', m.key, [serverId, input])
      return v ? String(v).slice(0, 500) : undefined
    })
    r.off.push(() => pluginActions.delete(k))
  }
  if (m.kind === 'guard') {
    if (!guardNames.includes(m.key as GuardName) || !r.granted.has(`guard:${m.key}`))
      return void log.warn({ plugin: id, guard: m.key }, 'plugin may not hold back this operation')
    addGuard(m.key as GuardName, id, r.manifest.name, async (info) => {
      const v: GuardAnswer | null = await run(id, 'guard', m.key, [info], 10_000)
      return v
    })
  }
  // Events carry data about servers and machines, so a plugin only sees them with the right to read those.
  const read = m.key.startsWith('vm.') ? 'admin.vms.read' : 'admin.servers.read'
  if (m.kind === 'event' && (r.granted.has(read) || m.key.startsWith('node.')))
    r.off.push(
      bus.onAny((name, data) => {
        if (name === m.key && name !== 'audit')
          run(id, 'event', m.key, [data]).catch((err) =>
            log.warn({ plugin: id, event: name, err: err.message }, 'plugin event handler failed'),
          )
      }),
    )
  if (m.kind === 'cron') {
    const c = new Cron(m.key, { timezone: 'UTC' }, () => {
      run(id, 'cron', m.key, []).catch((err) =>
        log.warn({ plugin: id, err: err.message }, 'plugin schedule failed'),
      )
    })
    r.off.push(() => c.stop())
  }
}
function cleanup(id: string, r: Running) {
  if (running.get(id) === r) running.delete(id)
  for (const f of r.off) f()
  for (const w of r.waiting.values()) {
    clearTimeout(w.timer)
    w.no(new ApiError(503, 'plugin_not_running'))
  }
  void r.pool?.end().catch(() => {})
}
async function crashed(id: string) {
  const list = [...(crashes.get(id) ?? []).filter((t) => t > Date.now() - 600_000), Date.now()]
  crashes.set(id, list)
  await db.updateTable('plugins').set({ failures: list.length }).where('id', '=', id).execute()
  if (list.length >= 3) return disable(id, 'crashed')
  log.warn({ plugin: id, crashes: list.length }, 'plugin crashed, restarting')
  setTimeout(
    () => start(id).catch((e) => disable(id, (e as Error).message)),
    1000 * 5 ** (list.length - 1),
  ).unref()
}
export async function disable(id: string, reason: string | null) {
  crashes.delete(id)
  await stop(id)
  dropGuards(id)
  const p = await db
    .updateTable('plugins')
    .set({ enabled: false, disabled_reason: reason?.slice(0, 1000) ?? null })
    .where('id', '=', id)
    .returning('manifest')
    .executeTakeFirst()
  bus.live({ topic: 'admin', type: 'extension', data: { id } })
  if (reason && p)
    await notifyAdmins('admin.extensions.manage', {
      kind: 'alert.opened',
      severity: 'warning',
      params: { rule: 'Plugin disabled', subject: (p.manifest as any).name, value: reason.slice(0, 200) },
      link: '/admin/extensions',
    })
}
export async function stop(id: string) {
  const r = running.get(id)
  if (!r) return
  r.stopping = true
  dropGuards(id)
  if (!r.child) return cleanup(id, r)
  const gone = new Promise((ok) => r.child.once('exit', ok))
  r.child.disconnect()
  const t = setTimeout(() => r.child.kill('SIGKILL'), 3000)
  await gone
  clearTimeout(t)
}
export async function startAll() {
  if (config.safeMode) return void log.warn('Safe mode: plugins and themes are off')
  for (const p of await db
    .selectFrom('plugins')
    .select('id')
    .where('enabled', '=', true)
    .orderBy('installed_at')
    .execute())
    await start(p.id).catch((e) => disable(p.id, (e as Error).message))
}
export const stopAll = () => Promise.all([...running.keys()].map(stop))
export const saveSecrets = (id: string, v: object) => encrypt(JSON.stringify(v), secretsContext(id))

import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, open as openFile, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { expandPermissions, featureLimits, type ImageSpec, serverLimits } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { config } from '../core/config.ts'
import { decrypt, encrypt, uuidv7 } from '../core/crypto.ts'
import { type ImportedEgg, importEgg } from '../core/egg.ts'
import { ApiError, conflict, invalid, notFound } from '../core/errors.ts'
import { command, isOnline, notify } from '../core/gateway.ts'
import { iso, router } from '../core/http.ts'
import { locales } from '../core/i18n.ts'
import { defineJob, enqueue, JobError } from '../core/jobs.ts'
import { type Actor, isFullAdmin } from '../core/policy.ts'
import { buildSpec } from '../core/spec.ts'
import { lockPorts } from '../core/tunnel.ts'
import { db } from '../db/index.ts'
import { type Model, mapPermissions, read, type Server, sourceConfig } from '../migrate/source.ts'
import { sshKey } from './account.ts'
import { fromPterodactyl, nextRun, pterodactylSchedule } from './automations.ts'
import { repoSpec, repository } from './backups.ts'
import { saveVersion } from './images.ts'
import { child } from './infra.ts'

const options = z.object({
  /** Which node takes over the servers of an old node, and where that node finds the old files. */
  nodes: z
    .record(
      z.string(),
      z.object({
        nodeId: z.uuid(),
        volumes: z.string().max(1000).regex(/^\//),
        backups: z.string().max(1000).regex(/^\//),
        ip: z.union([z.ipv4(), z.ipv6()]).nullable().default(null),
      }),
    )
    .default({}),
  include: z
    .object({
      files: z.boolean().default(true),
      backups: z.boolean().default(true),
      databases: z.boolean().default(true),
      schedules: z.boolean().default(true),
      passwords: z.boolean().default(true),
    })
    .prefault({}),
  /** APP_TIMEZONE of the old panel, for its schedules. */
  timezone: z
    .string()
    .max(64)
    .refine((t) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: t })
        return true
      } catch {
        return false
      }
    })
    .default('UTC'),
  /** Only these servers, by their id in the old panel. */
  servers: z.array(z.string()).max(100_000).nullable().default(null),
})
type Options = z.output<typeof options>
const item = z.object({
  level: z.enum(['info', 'warning', 'error']),
  code: z.string(),
  params: z.record(z.string(), z.any()),
})
type Item = z.output<typeof item>
const count = z.object({ found: z.number(), create: z.number(), existing: z.number(), skipped: z.number() })
const planView = z.object({
  counts: z.record(z.string(), count),
  items: z.array(item),
  nodes: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      address: z.string(),
      servers: z.number(),
      memory: z.number(),
      disk: z.number(),
      volumes: z.string(),
      backups: z.string(),
    }),
  ),
  servers: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      node: z.string(),
      owner: z.string(),
      files: z.string(),
      blocked: z.string().nullable(),
    }),
  ),
})
export type Plan = z.output<typeof planView>

const uploads = resolve(config.dataDir, 'imports')
const filePath = (id: string) => resolve(uploads, id)
const context = (id: string) => `migrations:config_enc:${id}`
const join = (dir: string, name: string) =>
  name.startsWith('/') ? name : `${dir.replace(/\/+$/, '')}/${name}`

async function load(id: string) {
  const m = await db.selectFrom('migrations').selectAll().where('id', '=', id).executeTakeFirst()
  if (!m) throw notFound('migration')
  return { m, config: sourceConfig.parse(JSON.parse(decrypt(m.config_enc, context(m.id)))) }
}
async function done(id: string) {
  const map = new Map(
    (await db.selectFrom('migration_map').selectAll().where('migration_id', '=', id).execute()).map((r) => [
      `${r.kind}:${r.key}`,
      r.id,
    ]),
  )
  return {
    get: (kind: string, key: string) => map.get(`${kind}:${key}`),
    async set(kind: string, key: string, value: string) {
      map.set(`${kind}:${key}`, value)
      await db
        .insertInto('migration_map')
        .values({ migration_id: id, kind, key, id: value })
        .onConflict((c) => c.columns(['migration_id', 'kind', 'key']).doUpdateSet({ id: value }))
        .execute()
    },
  }
}
type Done = Awaited<ReturnType<typeof done>>

const portOf = (o: Options, node: string, p: { ip: string; port: number }) => ({
  ip: o.nodes[node]?.ip ?? p.ip,
  port: p.port,
})

/** Looks at everything and changes nothing, neither here nor in the old panel. */
async function plan(model: Model, o: Options, map: Done): Promise<Plan> {
  const items: Item[] = model.warnings.map((w) => ({ level: 'warning', code: w.code, params: w.params }))
  const say = (level: Item['level'], code: string, params: Item['params'] = {}) => {
    items.push({ level, code, params })
  }
  const counts: Plan['counts'] = {}
  const add = (kind: string, how: 'create' | 'existing' | 'skipped') => {
    const c = (counts[kind] ??= { found: 0, create: 0, existing: 0, skipped: 0 })
    c.found++
    c[how]++
  }

  const users = await db.selectFrom('users').select(['id', 'email', 'username']).execute()
  const emails = new Set(users.map((u) => u.email.toLowerCase()))
  const names = new Set(users.map((u) => u.username.toLowerCase()))
  for (const u of model.users) {
    if (map.get('user', u.key) || emails.has(u.email.toLowerCase())) {
      add('users', 'existing')
      if (!map.get('user', u.key)) say('info', 'user_linked', { email: u.email })
      continue
    }
    add('users', 'create')
    if (names.has(u.username.toLowerCase())) say('warning', 'username_taken', { username: u.username })
    if (!u.password) say('info', 'user_without_password', { username: u.username })
  }
  const bad = new Set<string>()
  for (const i of model.images) {
    if (map.get('image', i.key)) {
      add('images', 'existing')
      continue
    }
    try {
      const e = importEgg(i.source)
      add('images', 'create')
      for (const w of e.warnings) say('info', 'image_note', { image: i.name, note: w.code, detail: w.detail })
    } catch (e) {
      bad.add(i.key)
      add('images', 'skipped')
      say('error', 'image_invalid', { image: i.name, reason: (e as ApiError).code ?? (e as Error).message })
    }
  }
  const targets = new Map(
    (
      await db
        .selectFrom('nodes')
        .select(['id', 'name'])
        .where('id', 'in', [
          ...Object.values(o.nodes).map((n) => n.nodeId),
          '00000000-0000-0000-0000-000000000000',
        ])
        .execute()
    ).map((n) => [n.id, n]),
  )
  for (const [k, n] of Object.entries(o.nodes)) {
    if (!targets.has(n.nodeId)) throw notFound('node')
    if (!isOnline(n.nodeId))
      say('error', 'node_offline', {
        node: targets.get(n.nodeId)!.name,
        from: model.nodes.find((x) => x.key === k)?.name ?? k,
      })
  }
  const taken = new Map(
    (
      await db
        .selectFrom('allocations')
        .select(['node_id', 'ip', 'port', 'server_id'])
        .where('server_id', 'is not', null)
        .execute()
    ).map((a) => [`${a.node_id} ${a.ip.split('/')[0]} ${a.port}`, a.server_id!]),
  )
  // A port of a machine leads to it at every address of the node.
  const machines = new Set(
    (await db.selectFrom('vm_forwards').select(['node_id', 'port']).execute()).map(
      (f) => `${f.node_id} ${f.port}`,
    ),
  )
  const ids = new Map(
    (await db.selectFrom('servers').select(['id', 'short_id', 'external_id']).execute()).flatMap(
      (s) =>
        [[s.id, s.id], [s.short_id, s.id], ...(s.external_id ? [[`x:${s.external_id}`, s.id]] : [])] as [
          string,
          string,
        ][],
    ),
  )
  const wanted = o.servers && new Set(o.servers)

  // The node looks at its own disk, so a wrong folder shows up before anything starts.
  const ask = new Map<string, Set<string>>()
  for (const s of model.servers) {
    const n = o.nodes[s.node]
    if (!n || (wanted && !wanted.has(s.key))) continue
    const set = ask.get(n.nodeId) ?? new Set()
    ask.set(n.nodeId, set)
    set.add(join(n.volumes, s.uuid))
    for (const b of s.backups) if (b.local) set.add(join(n.backups, b.file))
  }
  const state = new Map<string, string>()
  for (const [node, paths] of ask)
    if (isOnline(node))
      for (const [p, v] of Object.entries(
        (await command(node, { case: 'checkPaths', value: { paths: [...paths] } }, 60_000)) as Record<
          string,
          string
        >,
      ))
        state.set(`${node} ${p}`, v)

  const hosts = await db
    .selectFrom('databases')
    .innerJoin('database_hosts', 'database_hosts.id', 'databases.host_id')
    .select(['database_hosts.host', 'database_hosts.port', 'databases.name'])
    .execute()
  const used = new Set(hosts.map((d) => `${d.host}:${d.port}/${d.name}`))
  const servers: Plan['servers'] = []
  for (const s of model.servers) {
    const n = o.nodes[s.node]
    const params = { server: s.name }
    let blocked: string | null = null
    const files = n ? (state.get(`${n.nodeId} ${join(n.volumes, s.uuid)}`) ?? 'unknown') : 'unknown'
    if (map.get('server', s.key)) {
      add('servers', 'existing')
      servers.push({
        key: s.key,
        name: s.name,
        node: s.node,
        owner: model.users.find((u) => u.key === s.owner)?.username ?? '',
        files,
        blocked: null,
      })
      continue
    }
    if (wanted && !wanted.has(s.key)) blocked = 'not_selected'
    else if (!n) blocked = 'node_not_mapped'
    else if (bad.has(s.image)) blocked = 'image_invalid'
    else if (!model.users.some((u) => u.key === s.owner)) blocked = 'owner_missing'
    else if (ids.has(s.uuid)) blocked = 'server_exists'
    else {
      const clash = s.ports.find((p) => {
        const q = portOf(o, s.node, p)
        return taken.has(`${n.nodeId} ${q.ip} ${q.port}`) || machines.has(`${n.nodeId} ${q.port}`)
      })
      if (clash) {
        blocked = 'port_taken'
        say('error', 'port_taken', { ...params, port: `${clash.ip}:${clash.port}` })
      } else
        for (const p of s.ports) {
          const q = portOf(o, s.node, p)
          taken.set(`${n.nodeId} ${q.ip} ${q.port}`, s.key)
        }
    }
    if (!blocked && !s.ports.length) say('warning', 'server_without_port', params)
    if (!blocked && o.include.files && files === 'missing')
      say(s.installed ? 'warning' : 'info', 'files_missing', { ...params, path: join(n!.volumes, s.uuid) })
    if (!blocked && (o.include.files || s.backups.length) && files === 'not_allowed') {
      blocked = 'import_not_allowed'
      if (!items.some((i) => i.code === 'import_not_allowed' && i.params.path === n!.volumes))
        say('error', 'import_not_allowed', { path: n!.volumes, node: targets.get(n!.nodeId)!.name })
    }
    if (!blocked && s.externalId && ids.has(`x:${s.externalId}`))
      say('warning', 'external_id_taken', { ...params, id: s.externalId })
    add('servers', blocked ? 'skipped' : 'create')
    if (!blocked) {
      for (const b of s.backups) {
        const ok = b.local && state.get(`${n!.nodeId} ${join(n!.backups, b.file)}`) === 'file'
        add('backups', o.include.backups && ok ? 'create' : 'skipped')
        if (o.include.backups && !ok)
          say('warning', b.local ? 'backup_missing' : 'backup_remote', { ...params, backup: b.name })
      }
      for (const d of s.databases) {
        const h = model.hosts.find((x) => x.key === d.host)
        const free = !h || !used.has(`${h.host}:${h.port}/${d.name}`)
        const ok = o.include.databases && d.password !== null && !!h?.password && free
        if (o.include.databases && !free) say('warning', 'database_taken', { ...params, database: d.name })
        add('databases', ok ? 'create' : 'skipped')
      }
      for (const x of s.schedules) {
        const ok = o.include.schedules && toAutomation(x) !== null
        add('schedules', ok ? 'create' : 'skipped')
        if (o.include.schedules && !ok)
          say('warning', 'schedule_invalid', { ...params, schedule: String((x as any).name) })
      }
      for (const u of s.subusers)
        add('subusers', model.users.some((x) => x.key === u.user) ? 'create' : 'skipped')
    }
    servers.push({
      key: s.key,
      name: s.name,
      node: s.node,
      owner: model.users.find((u) => u.key === s.owner)?.username ?? '',
      files,
      blocked,
    })
  }
  if (servers.some((s) => !s.blocked && s.files === 'dir' && !map.get('files', s.key)) && o.include.files)
    say('warning', 'stop_servers_first')
  if (counts.databases?.create) say('info', 'databases_stay')
  return {
    counts,
    items: items.slice(0, 2000),
    servers,
    nodes: model.nodes.map((n) => ({
      key: n.key,
      name: n.name,
      address: n.address,
      memory: n.memory,
      disk: n.disk,
      volumes: n.volumes,
      backups: n.backups,
      servers: model.servers.filter((s) => s.node === n.key).length,
    })),
  }
}
function toAutomation(x: unknown) {
  try {
    return fromPterodactyl(pterodactylSchedule.parse(x))
  } catch {
    return null
  }
}

defineJob('migration.run', {
  where: 'panel',
  async run({ job, signal, progress, log }) {
    const { id, options: raw } = job.input as { id: string; options: unknown }
    const o = options.parse(raw)
    const { m, config: source } = await load(id)
    const actor = {
      type: 'system',
      userId: job.actor_id,
      username: '',
      scopes: null,
      grants: [],
    } as unknown as Actor
    await progress({ phase: 'reading' })
    const model = await read(source, filePath)
    const map = await done(id)
    const p = await plan(model, o, map)
    const failed: { server: string; step: string; code: string; message: string }[] = []
    const check = () => {
      if (signal.aborted) throw new JobError('cancelled')
    }

    await progress({ phase: 'users', done: 0, total: model.users.length, unit: 'items' })
    let admin: string | undefined
    for (const [i, u] of model.users.entries()) {
      check()
      if (map.get('user', u.key)) continue
      const old = await db.selectFrom('users').select('id').where('email', '=', u.email).executeTakeFirst()
      let uid = old?.id
      if (!uid) {
        uid = uuidv7()
        let username = u.username.replace(/[^\w.-]/g, '').slice(0, 30) || `user${u.key}`
        for (
          let n = 2;
          await db.selectFrom('users').select('id').where('username', '=', username).executeTakeFirst();
          n++
        )
          username = `${username.replace(/-\d+$/, '').slice(0, 26)}-${n}`
        await db
          .insertInto('users')
          .values({
            id: uid,
            email: u.email,
            username,
            password_hash: o.include.passwords ? u.password : null,
            locale: locales.includes(u.locale) ? u.locale : 'en',
            email_verified_at: new Date(),
            quota: JSON.stringify(u.quota ?? {}),
          })
          .execute()
        if (o.include.passwords && u.totp && /^[A-Z2-7]{16,}=*$/i.test(u.totp))
          await db
            .insertInto('totp_secrets')
            .values({
              user_id: uid,
              secret_enc: encrypt(u.totp.replace(/=+$/, '').toUpperCase(), `totp_secrets:secret_enc:${uid}`),
              confirmed_at: new Date(),
            })
            .execute()
        if (u.admin) {
          admin ??= (
            await db.selectFrom('roles').select('id').where('is_system', '=', true).executeTakeFirst()
          )?.id
          if (admin)
            await db
              .insertInto('user_roles')
              .values({
                id: uuidv7(),
                user_id: uid,
                role_id: admin,
                scope_type: 'all',
                scope_id: null,
              } as any)
              .execute()
        }
        for (const k of u.sshKeys)
          try {
            const s = sshKey(k.key)
            await db
              .insertInto('ssh_keys')
              .values({
                id: uuidv7(),
                user_id: uid,
                name: k.name || 'SSH key',
                public_key: s.key,
                fingerprint: s.fingerprint,
              })
              .onConflict((c) => c.doNothing())
              .execute()
          } catch {
            await log(`SSH key "${k.name}" of ${u.username} is not supported and was left out.`)
          }
      }
      await map.set('user', u.key, uid)
      if (i % 25 === 0) await progress({ done: i })
    }
    await progress({ phase: 'images', done: 0, total: model.images.length })
    const specs = new Map<string, ImageSpec>()
    for (const [i, x] of model.images.entries()) {
      check()
      let e: ImportedEgg
      try {
        e = importEgg(x.source)
      } catch {
        continue
      }
      specs.set(x.key, e.spec)
      if (map.get('image', x.key)) continue
      const same = await db
        .selectFrom('images')
        .innerJoin('image_versions as v', 'v.id', 'images.current_version_id')
        .select('images.id')
        .where('v.checksum', '=', e.checksum)
        .executeTakeFirst()
      await map.set(
        'image',
        x.key,
        same?.id ?? (await saveVersion(actor, e, x.source, undefined, x.updateUrl)).id,
      )
      await progress({ done: i + 1 })
    }
    for (const l of model.locations)
      if (!map.get('location', l.key)) {
        const old = await db
          .selectFrom('locations')
          .select('id')
          .where('name', '=', l.name)
          .executeTakeFirst()
        const lid = old?.id ?? uuidv7()
        if (!old)
          await db
            .insertInto('locations')
            .values({ id: lid, name: l.name, description: l.description } as any)
            .execute()
        await map.set('location', l.key, lid)
      }
    if (o.include.databases)
      for (const h of model.hosts)
        if (
          h.password &&
          !map.get('dbhost', h.key) &&
          model.servers.some((s) => s.databases.some((d) => d.host === h.key))
        ) {
          const old = await db
            .selectFrom('database_hosts')
            .select('id')
            .where('host', '=', h.host)
            .where('port', '=', h.port)
            .executeTakeFirst()
          const hid = old?.id ?? uuidv7()
          if (!old) {
            let name = h.name || h.host
            if (
              await db.selectFrom('database_hosts').select('id').where('name', '=', name).executeTakeFirst()
            )
              name = `${name} (${m.name})`
            await db
              .insertInto('database_hosts')
              .values({
                id: hid,
                name,
                engine: 'mysql',
                host: h.host,
                port: h.port,
                admin_user: h.user,
                admin_password_enc: encrypt(h.password, `database_hosts:admin_password_enc:${hid}`),
                max_databases: h.max,
              })
              .execute()
          }
          await map.set('dbhost', h.key, hid)
        }
    for (const f of model.freePorts) {
      const n = o.nodes[f.node]
      if (n)
        await db
          .insertInto('allocations')
          .values({
            id: uuidv7(),
            node_id: n.nodeId,
            ip: portOf(o, f.node, f).ip,
            port: f.port,
            alias: f.alias,
            notes: f.notes,
          })
          .onConflict((c) => c.columns(['node_id', 'ip', 'port']).doNothing())
          .execute()
    }

    const todo = model.servers.filter((s) => p.servers.find((x) => x.key === s.key)?.blocked === null)
    await progress({ phase: 'servers', done: 0, total: todo.length, unit: 'items' })
    let made = 0
    let created = 0
    for (const s of todo) {
      check()
      const target = o.nodes[s.node]!
      let step = 'server'
      try {
        if (!map.get('server', s.key)) created++
        const sid = map.get('server', s.key) ?? (await create(s, target.nodeId, specs.get(s.image)!, o, map))
        const found = p.servers.find((x) => x.key === s.key)!.files
        if (o.include.files && found === 'dir' && !map.get('files', s.key)) {
          step = 'files'
          await log(`Copying files of ${s.name}`)
          await child(
            job,
            'server.import',
            target.nodeId,
            { path: join(target.volumes, s.uuid), label: s.name },
            signal,
            sid,
          )
          await map.set('files', s.key, 'done')
        }
        if (o.include.backups)
          for (const b of s.backups.filter((b) => b.local && !map.get('backup', b.key))) {
            step = 'backup'
            const def = await db
              .selectFrom('backup_targets')
              .select('id')
              .orderBy('is_default', 'desc')
              .orderBy('created_at')
              .executeTakeFirstOrThrow()
            const repo = await repository(sid, def.id, db)
            const bid = uuidv7()
            const r = await child(
              job,
              'backup.import',
              target.nodeId,
              {
                path: join(target.backups, b.file),
                backupId: bid,
                repositoryId: repo.id,
                label: `${s.name}: ${b.name}`,
              },
              signal,
              sid,
            ).catch((e) => {
              failed.push({ server: s.name, step: 'backup', code: e.code ?? 'failed', message: e.message })
              return null
            })
            if (!r) continue
            await db
              .insertInto('backups')
              .values({
                id: bid,
                server_id: sid,
                repository_id: repo.id,
                name: b.name,
                note: '',
                ignore: b.ignore,
                locked: b.locked,
                status: 'ready',
                snapshot_id: r.snapshotId,
                size: r.size,
                added_size: r.added,
                files: r.files,
                created_at: b.createdAt,
                finished_at: b.createdAt,
              })
              .execute()
            await map.set('backup', b.key, bid)
          }
      } catch (e) {
        if (signal.aborted) throw e
        const x = e as JobError
        failed.push({ server: s.name, step, code: x.code ?? 'failed', message: x.message })
        await log(`${s.name}: ${x.code ?? ''} ${x.message}`)
      }
      await progress({ phase: 'servers', done: ++made, total: todo.length, unit: 'items' })
    }
    const report = { ...p, failed, finishedAt: new Date().toISOString() }
    await db
      .updateTable('migrations')
      .set({
        status:
          failed.length || p.servers.some((s) => s.blocked && s.blocked !== 'not_selected')
            ? 'partial'
            : 'succeeded',
        report: JSON.stringify(report),
      })
      .where('id', '=', id)
      .execute()
    await audit(actor, {
      action: 'migration.finish',
      targetType: 'migration',
      targetId: id,
      changes: { servers: created, failed: failed.length },
    })
    return { servers: created, failed: failed.length }
  },
  async onDone(job, status) {
    if (status !== 'succeeded')
      await db
        .updateTable('migrations')
        .set({ status: 'failed' })
        .where('id', '=', (job.input as any).id)
        .execute()
  },
})
defineJob('server.import', {
  where: 'node',
  build: async (job) => ({ case: 'import', value: { path: (job.input as any).path } }) as any,
})
defineJob('backup.import', {
  where: 'node',
  build: async (job) => {
    const i = job.input as any
    return {
      case: 'import',
      value: {
        path: i.path,
        backup: { backupId: i.backupId, repo: await repoSpec(i.repositoryId), ignore: [], consistent: false },
      },
    } as any
  },
})

async function create(s: Server, nodeId: string, spec: ImageSpec, o: Options, map: Done) {
  const image = await db
    .selectFrom('images')
    .select('current_version_id')
    .where('id', '=', map.get('image', s.image)!)
    .executeTakeFirstOrThrow()
  const free = async (short: string | null) =>
    short && !(await db.selectFrom('servers').select('id').where('short_id', '=', short).executeTakeFirst())
      ? short
      : uuidv7().slice(-8)
  const id = s.uuid
  const zone = (x: unknown) => (x as { timezone: string | null }).timezone ?? o.timezone
  const external =
    s.externalId &&
    !(await db.selectFrom('servers').select('id').where('external_id', '=', s.externalId).executeTakeFirst())
      ? s.externalId
      : null
  const short = await free(s.short)
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('servers')
      .values({
        id,
        short_id: short,
        external_id: external,
        owner_id: map.get('user', s.owner)!,
        node_id: nodeId,
        image_version_id: image.current_version_id!,
        name: s.name.slice(0, 100),
        description: s.description.slice(0, 500),
        install_state: s.installed ? 'ready' : 'failed',
        limits: JSON.stringify(
          serverLimits.parse({
            ...s.limits,
            swap: s.limits.swap < 0 ? -1 : s.limits.swap,
            io: Math.min(1000, Math.max(10, s.limits.io)),
            cpuset: /^[0-9,-]*$/.test(s.limits.cpuset) ? s.limits.cpuset : '',
          }),
        ),
        feature_limits: JSON.stringify(
          featureLimits.parse({
            ...s.features,
            backups: Math.max(s.features.backups, o.include.backups ? s.backups.length : 0),
          }),
        ),
        startup: s.startup ?? spec.startup,
        docker_image: s.dockerImage || spec.images[0]!.ref,
        suspended_at: s.suspended ? new Date() : null,
        suspend_reason: s.suspended ? 'Suspended in the previous panel' : null,
      })
      .execute()
    await lockPorts(trx)
    for (const p of s.ports) {
      const q = portOf(o, s.node, p)
      await trx
        .insertInto('allocations')
        .values({
          id: uuidv7(),
          node_id: nodeId,
          ip: q.ip,
          port: q.port,
          alias: p.alias,
          notes: p.notes,
          server_id: id,
          is_primary: p.primary,
        })
        .onConflict((c) =>
          c
            .columns(['node_id', 'ip', 'port'])
            .doUpdateSet({ server_id: id, is_primary: p.primary, alias: p.alias, notes: p.notes })
            .where('allocations.server_id', 'is', null)
            .where(
              sql<boolean>`not exists (select 1 from vm_forwards f where f.node_id = allocations.node_id and f.port = allocations.port)`,
            ),
        )
        .execute()
    }
    const vars = Object.entries(s.variables).filter(([k]) => spec.variables.some((v) => v.key === k))
    if (vars.length)
      await trx
        .insertInto('server_variables')
        .values(vars.map(([key, value]) => ({ server_id: id, key, value })))
        .execute()
    for (const u of s.subusers) {
      const user = map.get('user', u.user)
      const permissions = expandPermissions(mapPermissions(u.permissions))
      if (user && permissions.length)
        await trx
          .insertInto('subusers')
          .values({ id: uuidv7(), server_id: id, user_id: user, permissions })
          .onConflict((c) => c.doNothing())
          .execute()
    }
    if (o.include.schedules)
      for (const x of s.schedules) {
        const a = toAutomation(x)
        if (a)
          await trx
            .insertInto('automations')
            .values({
              id: uuidv7(),
              server_id: id,
              name: a.name,
              enabled: a.enabled,
              timezone: zone(x),
              graph: JSON.stringify(a.graph),
              creator_id: map.get('user', s.owner)!,
              next_run_at: a.enabled ? nextRun(a.graph, zone(x)) : null,
            })
            .execute()
      }
    if (o.include.databases)
      for (const d of s.databases) {
        const host = map.get('dbhost', d.host)
        if (!host || d.password === null) continue
        const did = uuidv7()
        await trx
          .insertInto('databases')
          .values({
            id: did,
            server_id: id,
            host_id: host,
            name: d.name,
            username: d.username,
            password_enc: encrypt(d.password, `databases:password_enc:${did}`),
            allowed_hosts: d.remote,
          })
          .onConflict((c) => c.doNothing())
          .execute()
      }
  })
  await map.set('server', s.key, id)
  notify(nodeId, { case: 'applyServer', value: { spec: (await buildSpec(id)) as any } })
  return id
}

export default function migrate(app: FastifyInstance) {
  const route = router(app, '/admin/migrations', 'Migration')
  const policy = { admin: 'admin.settings.manage', elevated: true } as const
  const full = (a: Actor) => {
    if (!isFullAdmin(a)) throw new ApiError(403, 'full_admin_required')
  }
  const view = z.object({
    id: z.string(),
    kind: z.string(),
    name: z.string(),
    status: z.string(),
    jobId: z.string().nullable(),
    report: z.any(),
    createdAt: iso,
  })
  const show = (m: any) => ({
    id: m.id,
    kind: m.kind,
    name: m.name,
    status: m.status,
    jobId: m.job_id,
    report: m.report,
    createdAt: m.created_at,
  })
  route('GET /', {
    summary: 'Migrations from other panels',
    policy: { admin: 'admin.settings.manage' },
    response: z.array(view.omit({ report: true })),
    handler: async ({ actor }) => {
      full(actor)
      return (await db.selectFrom('migrations').selectAll().orderBy('id', 'desc').execute()).map(show)
    },
  })
  route('GET /:migrationId', {
    summary: 'One migration with its report',
    policy: { admin: 'admin.settings.manage' },
    response: view,
    handler: async ({ actor, params }) => {
      full(actor)
      return show((await load((params as any).migrationId)).m)
    },
  })
  // A database file can be large, so it goes to disk without passing through memory.
  app.register(async (raw) => {
    raw.removeAllContentTypeParsers()
    raw.addContentTypeParser('*', (_q, _p, done) => done(null))
    const route = router(raw, '/admin/migrations', 'Migration')
    route('POST /upload', {
      summary: 'Upload a copy of an SQLite database file',
      policy,
      raw: true,
      bodyLimit: 4 * 1024 ** 3,
      handler: async ({ actor, req, reply }) => {
        full(actor)
        const id = uuidv7()
        await mkdir(uploads, { recursive: true, mode: 0o700 })
        try {
          await pipeline(req.raw, createWriteStream(filePath(id), { mode: 0o600 }))
          const f = await openFile(filePath(id))
          const { buffer } = await f.read(Buffer.alloc(16), 0, 16, 0).finally(() => f.close())
          if (buffer.toString('latin1') !== 'SQLite format 3\0') throw invalid('not_a_sqlite_file')
        } catch (e) {
          await rm(filePath(id), { force: true })
          throw e
        }
        reply.code(201).send({ file: id })
      },
    })
  })
  route('POST /', {
    summary: 'Connect to the database of another panel. It is only read.',
    policy,
    status: 201,
    body: z.object({ name: z.string().trim().min(1).max(80), source: sourceConfig }),
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body: b }) => {
      full(actor)
      if (b.source.database.type === 'sqlite' && !existsSync(filePath(b.source.database.file)))
        throw notFound('file')
      await read(b.source, filePath)
      const id = uuidv7()
      await db
        .insertInto('migrations')
        .values({
          id,
          kind: b.source.kind,
          name: b.name,
          config_enc: encrypt(JSON.stringify(b.source), context(id)),
          created_by: actor.userId,
        })
        .execute()
      await audit(actor, {
        action: 'migration.create',
        targetType: 'migration',
        targetId: id,
        changes: { name: b.name, kind: b.source.kind },
      })
      return { id }
    },
  })
  route('POST /:migrationId/preview', {
    summary: 'Dry run: shows what would happen and changes nothing',
    policy: { admin: 'admin.settings.manage' },
    body: options,
    response: planView,
    handler: async ({ actor, params, body }) => {
      full(actor)
      const { m, config: c } = await load((params as any).migrationId)
      return plan(await read(c, filePath), body, await done(m.id))
    },
  })
  route('POST /:migrationId/start', {
    summary: 'Start or continue the migration',
    policy,
    status: 202,
    body: options,
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, params, body }) => {
      full(actor)
      const { m } = await load((params as any).migrationId)
      if (
        !(await db
          .updateTable('migrations')
          .set({ status: 'running', report: null })
          .where('id', '=', m.id)
          .where('status', '!=', 'running')
          .returning('id')
          .executeTakeFirst())
      )
        throw conflict('already_running')
      const jobId = await enqueue({
        type: 'migration.run',
        actorId: actor.userId,
        input: { id: m.id, options: body, label: m.name },
        concurrencyKey: 'migration',
      })
      await db.updateTable('migrations').set({ job_id: jobId }).where('id', '=', m.id).execute()
      await audit(actor, {
        action: 'migration.start',
        targetType: 'migration',
        targetId: m.id,
        changes: { nodes: Object.keys(body.nodes).length },
      })
      return { jobId }
    },
  })
  route('DELETE /:migrationId', {
    summary: 'Forget the connection data and uploaded files of a migration. Moved servers stay.',
    policy,
    handler: async ({ actor, params }) => {
      full(actor)
      const { m, config: c } = await load((params as any).migrationId)
      if (m.status === 'running') throw conflict('already_running')
      if (c.database.type === 'sqlite') await rm(filePath(c.database.file), { force: true })
      await db.deleteFrom('migrations').where('id', '=', m.id).execute()
      await audit(actor, { action: 'migration.delete', targetType: 'migration', targetId: m.id })
    },
  })
}

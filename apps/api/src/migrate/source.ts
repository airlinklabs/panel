import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { invalid } from '../core/errors.ts'
import { ident, open } from '../core/sql.ts'
import { laravel } from './laravel.ts'

export const sourceConfig = z.object({
  kind: z.enum(['pterodactyl', 'pelican', 'airlink-v1']),
  database: z.discriminatedUnion('type', [
    z.object({
      type: z.enum(['mysql', 'postgres']),
      host: z.string().min(1).max(253),
      port: z.number().int().min(1).max(65535),
      user: z.string().max(200),
      password: z.string().max(500),
      database: z.string().min(1).max(200),
    }),
    /** An uploaded copy of the database file. */
    z.object({ type: z.literal('sqlite'), file: z.string().regex(/^[0-9a-f-]{36}$/) }),
  ]),
  /** APP_KEY from the .env file. Needed for database passwords and two-factor secrets. */
  appKey: z.string().max(200).default(''),
})
export type SourceConfig = z.output<typeof sourceConfig>

export interface User {
  key: string
  email: string
  username: string
  password: string | null
  locale: string
  admin: boolean
  totp: string | null
  quota?: { servers: number; memory: number; cpu: number; disk: number }
  sshKeys: { name: string; key: string }[]
}
export interface Node {
  key: string
  name: string
  location: string | null
  address: string
  memory: number
  disk: number
  volumes: string
  backups: string
}
export interface Image {
  key: string
  name: string
  source: string
  updateUrl: string | null
}
export interface Port {
  ip: string
  port: number
  alias: string | null
  notes: string
  primary: boolean
}
export interface Backup {
  key: string
  name: string
  file: string
  locked: boolean
  ignore: string[]
  createdAt: Date
  local: boolean
}
export interface Server {
  key: string
  uuid: string
  short: string | null
  externalId: string | null
  name: string
  description: string
  node: string
  owner: string
  image: string
  dockerImage: string
  startup: string | null
  limits: {
    memory: number
    swap: number
    disk: number
    cpu: number
    io: number
    cpuset: string
    oomKill: boolean
  }
  features: { databases: number; backups: number; allocations: number }
  suspended: boolean
  installed: boolean
  ports: Port[]
  variables: Record<string, string>
  subusers: { user: string; permissions: string[] }[]
  schedules: unknown[]
  databases: { host: string; name: string; username: string; password: string | null; remote: string }[]
  backups: Backup[]
}
export interface DbHost {
  key: string
  name: string
  host: string
  port: number
  user: string
  password: string | null
  max: number | null
}
export interface Model {
  users: User[]
  locations: { key: string; name: string; description: string }[]
  nodes: Node[]
  images: Image[]
  servers: Server[]
  hosts: DbHost[]
  freePorts: (Port & { node: string })[]
  warnings: { code: string; params: Record<string, string | number> }[]
}

type Row = Record<string, any>
interface Reader {
  rows(table: string): Promise<Row[]>
  close(): void
}
const MAX = 500_000

export async function reader(c: SourceConfig, path: (id: string) => string): Promise<Reader> {
  const d = c.database
  if (d.type === 'sqlite') {
    const db = new DatabaseSync(path(d.file), { readOnly: true })
    const tables = new Set(
      db
        .prepare("select name from sqlite_master where type = 'table'")
        .all()
        .map((r) => String(r.name)),
    )
    return {
      rows: async (t) => {
        if (!tables.has(t)) return []
        const s = db.prepare(`select * from "${t}"`)
        s.setReadBigInts(true)
        return s
          .all()
          .map((r) =>
            Object.fromEntries(
              Object.entries(r).map(([k, v]) => [
                k,
                typeof v === 'bigint' && v <= 9007199254740991n ? Number(v) : v,
              ]),
            ),
          )
      },
      close: () => db.close(),
    }
  }
  const s = await open(
    { engine: d.type, host: d.host, port: d.port, user: d.user, password: d.password, database: d.database },
    true,
  )
  const found = await s.run(
    `select table_name from information_schema.tables where table_schema = ${d.type === 'mysql' ? 'database()' : "'public'"}`,
    [],
    5000,
  )
  const tables = new Set(found.rows.map((r) => String(r[0])))
  return {
    rows: async (t) => {
      if (!tables.has(t)) return []
      const r = await s.run(`select * from ${ident(d.type, t)}`, [], MAX)
      if (r.truncated) throw invalid('source_too_large', { table: t, max: MAX })
      return r.rows.map((v) => Object.fromEntries(r.columns.map((k, i) => [k, v[i]])))
    },
    close: () => s.close(),
  }
}

const MiB = 1024 ** 2
const num = (v: unknown, d = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : d
}
const bool = (v: unknown) => v === true || v === 1 || v === '1' || v === 't' || v === 'true'
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))
const json = (v: unknown, d: any): any => {
  if (v && typeof v === 'object') return v
  try {
    return (v ? JSON.parse(String(v)) : d) ?? d
  } catch {
    return d
  }
}
/** Patterns are a JSON list, sometimes encoded twice, or one pattern per line. */
const patterns = (v: unknown): string[] => {
  let x = json(v, [])
  if (typeof x === 'string') x = json(x, x.split('\n'))
  return Array.isArray(x) ? x.map((y) => String(y).trim()).filter(Boolean) : []
}
const by = (rows: Row[], k: string) => {
  const m = new Map<string, Row[]>()
  for (const r of rows) {
    const x = str(r[k])
    m.set(x, [...(m.get(x) ?? []), r])
  }
  return m
}
const date = (v: unknown) => {
  const d = new Date(
    typeof v === 'string' && !/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? `${v.replace(' ', 'T')}Z` : (v as string),
  )
  return Number.isNaN(d.getTime()) ? new Date() : d
}
/** Both panels store limits in MiB: 0 is unlimited, -1 is unlimited swap. */
const mib = (v: unknown) => {
  const n = num(v)
  return n < 0 ? -1 : Math.round(n * MiB)
}

export async function read(c: SourceConfig, path: (id: string) => string): Promise<Model> {
  const r = await reader(c, path)
  try {
    return await (c.kind === 'airlink-v1' ? airlink(r) : pterodactyl(r, c))
  } finally {
    r.close()
  }
}

/** Pelican grew out of Pterodactyl, so one reader understands both. */
async function pterodactyl(r: Reader, c: SourceConfig): Promise<Model> {
  const warnings: Model['warnings'] = []
  const warn = (code: string, params: Record<string, string | number> = {}) => {
    warnings.push({ code, params })
  }
  const users = await r.rows('users')
  const eggs = await r.rows('eggs')
  if (!users.length || !eggs.length) throw invalid('source_not_recognized')
  let open: ((v: string) => string) | null = null
  if (c.appKey) {
    try {
      open = laravel(c.appKey)
    } catch {
      throw invalid('app_key_invalid')
    }
  }
  let wrong = 0
  const secret = (v: unknown) => {
    if (!v || !open) return null
    try {
      return open(String(v))
    } catch {
      wrong++
      return null
    }
  }

  const admins = new Set<string>()
  const roles = new Set(
    (await r.rows('roles')).filter((x) => /^root admin$/i.test(str(x.name))).map((x) => str(x.id)),
  )
  for (const m of await r.rows('model_has_roles'))
    if (roles.has(str(m.role_id))) admins.add(str(m.model_id ?? m.model_uuid))
  const keys = by(
    (await r.rows('user_ssh_keys')).filter((k) => !k.deleted_at),
    'user_id',
  )
  const [
    nodes,
    locations,
    allocations,
    servers,
    variables,
    values,
    subusers,
    schedules,
    tasks,
    hosts,
    databases,
    backups,
    mounts,
    pivot,
  ] = (await Promise.all(
    [
      'nodes',
      'locations',
      'allocations',
      'servers',
      'egg_variables',
      'server_variables',
      'subusers',
      'schedules',
      'tasks',
      'database_hosts',
      'databases',
      'backups',
      'mounts',
      'mount_server',
    ].map((t) => r.rows(t)),
  )) as Row[][] as [
    Row[],
    Row[],
    Row[],
    Row[],
    Row[],
    Row[],
    Row[],
    Row[],
    Row[],
    Row[],
    Row[],
    Row[],
    Row[],
    Row[],
  ]
  if (mounts.length) warn('mounts_manual', { count: mounts.length, used: pivot.length })
  if ((await r.rows('api_keys')).length) warn('api_keys_not_moved')

  const egg = new Map(eggs.map((e) => [str(e.id), e]))
  const vars = by(variables, 'egg_id')
  const images: Image[] = eggs.map((e) => {
    // Eggs may take their configuration or script from another egg.
    const from = (k: string) => {
      let x: Row | undefined = e
      for (let i = 0; x && i < 10; i++) {
        if (x[k] !== null && x[k] !== undefined && x[k] !== '') return x[k]
        x = egg.get(str(x.config_from))
      }
      return null
    }
    const script = egg.get(str(e.copy_script_from)) ?? e
    const starts = json(e.startup_commands, null)
    const doc = {
      meta: { version: 'PTDL_v2', update_url: str(e.update_url) || null },
      name: str(e.name),
      author: str(e.author),
      description: str(e.description),
      features: json(e.features, []),
      tags: json(e.tags, undefined),
      docker_images: json(
        e.docker_images,
        e.docker_image ? { [str(e.docker_image)]: str(e.docker_image) } : {},
      ),
      file_denylist: json(e.file_denylist, []),
      startup: str(e.startup) || str(starts && Object.values(starts)[0]),
      config: {
        files: str(from('config_files')) || '{}',
        startup: str(from('config_startup')) || '{}',
        logs: str(from('config_logs')) || '{}',
        stop: str(from('config_stop')) || '^C',
      },
      scripts: {
        installation: {
          script: str(script.script_install),
          container: str(script.script_container) || 'ghcr.io/pterodactyl/installers:alpine',
          entrypoint: str(script.script_entry) || 'ash',
        },
      },
      variables: (vars.get(str(e.id)) ?? []).map((v) => ({
        name: str(v.name),
        description: str(v.description),
        env_variable: str(v.env_variable),
        default_value: str(v.default_value),
        user_viewable: bool(v.user_viewable),
        user_editable: bool(v.user_editable),
        rules: Array.isArray(json(v.rules, null)) ? json(v.rules, []).join('|') : str(v.rules),
        field_type: 'text',
      })),
    }
    for (const k of ['files', 'startup', 'logs'] as const)
      if (typeof doc.config[k] !== 'string') doc.config[k] = JSON.stringify(doc.config[k])
    return {
      key: str(e.id),
      name: doc.name,
      source: JSON.stringify(doc),
      updateUrl: str(e.update_url) || null,
    }
  })
  const name = new Map(variables.map((v) => [str(v.id), str(v.env_variable)]))
  const given = by(values, 'server_id')
  const ports = by(allocations, 'server_id')
  const [subs, scheds, steps, dbs, saved] = [
    by(subusers, 'server_id'),
    by(schedules, 'server_id'),
    by(tasks, 'schedule_id'),
    by(databases, 'server_id'),
    by(
      backups.filter((b) => !b.deleted_at && bool(b.is_successful)),
      'server_id',
    ),
  ]
  const wings = new Set(
    (await r.rows('backup_hosts')).filter((h) => str(h.schema) === 'wings').map((h) => str(h.id)),
  )
  const port = (a: Row, primary: boolean): Port => ({
    ip: str(a.ip),
    port: num(a.port),
    alias: str(a.ip_alias) || null,
    notes: str(a.notes),
    primary,
  })
  const model: Model = {
    warnings,
    locations: locations.map((l) => ({ key: str(l.id), name: str(l.short), description: str(l.long) })),
    users: users.map((u) => ({
      key: str(u.id),
      email: str(u.email),
      username: str(u.username),
      password: str(u.password) || null,
      locale: str(u.language) || 'en',
      admin: bool(u.root_admin) || admins.has(str(u.id)),
      totp: bool(u.use_totp) || u.mfa_app_secret ? (secret(u.totp_secret ?? u.mfa_app_secret) ?? null) : null,
      sshKeys: (keys.get(str(u.id)) ?? []).map((k) => ({ name: str(k.name), key: str(k.public_key) })),
    })),
    nodes: nodes.map((n) => ({
      key: str(n.id),
      name: str(n.name),
      location: n.location_id ? str(n.location_id) : null,
      address: str(n.fqdn),
      memory: mib(n.memory),
      disk: mib(n.disk),
      volumes: str(n.daemonBase ?? n.daemon_base) || `/var/lib/${c.kind}/volumes`,
      backups: `/var/lib/${c.kind}/backups`,
    })),
    images,
    hosts: hosts.map((h) => ({
      key: str(h.id),
      name: str(h.name),
      host: str(h.host),
      port: num(h.port, 3306),
      user: str(h.username),
      password: secret(h.password),
      max: h.max_databases ? num(h.max_databases) : null,
    })),
    freePorts: allocations
      .filter((a) => !a.server_id)
      .map((a) => ({ ...port(a, false), node: str(a.node_id) })),
    servers: servers.map((s) => {
      const id = str(s.id)
      const e = egg.get(str(s.egg_id))
      return {
        key: id,
        uuid: str(s.uuid),
        short: /^[0-9a-f]{8}$/.test(str(s.uuidShort ?? s.uuid_short))
          ? str(s.uuidShort ?? s.uuid_short)
          : null,
        externalId: str(s.external_id) || null,
        name: str(s.name),
        description: str(s.description),
        node: str(s.node_id),
        owner: str(s.owner_id),
        image: str(s.egg_id),
        dockerImage: str(s.image),
        startup: str(s.startup) || null,
        limits: {
          memory: mib(s.memory),
          swap: mib(s.swap),
          disk: mib(s.disk),
          cpu: num(s.cpu),
          io: num(s.io, 500),
          cpuset: str(s.threads),
          oomKill: s.oom_killer !== undefined ? bool(s.oom_killer) : !bool(s.oom_disabled),
        },
        features: {
          databases: num(s.database_limit),
          backups: num(s.backup_limit),
          allocations: Math.max(1, num(s.allocation_limit), (ports.get(id) ?? []).length),
        },
        suspended: str(s.status) === 'suspended' || bool(s.suspended),
        installed: !['installing', 'install_failed'].includes(str(s.status)),
        ports: (ports.get(id) ?? []).map((a) => port(a, str(a.id) === str(s.allocation_id))),
        variables: Object.fromEntries([
          ...(vars.get(str(e?.id)) ?? []).map((v) => [str(v.env_variable), str(v.default_value)]),
          ...(given.get(id) ?? [])
            .filter((v) => name.has(str(v.variable_id)))
            .map((v) => [name.get(str(v.variable_id)), str(v.variable_value)]),
        ]),
        subusers: (subs.get(id) ?? []).map((u) => ({
          user: str(u.user_id),
          permissions: json(u.permissions, []),
        })),
        schedules: (scheds.get(id) ?? []).map((x) => ({
          timezone: str(x.timezone) || null,
          name: str(x.name),
          is_active: bool(x.is_active),
          only_when_online: bool(x.only_when_online),
          cron: {
            minute: str(x.cron_minute),
            hour: str(x.cron_hour),
            day_of_month: str(x.cron_day_of_month),
            month: str(x.cron_month ?? '*'),
            day_of_week: str(x.cron_day_of_week),
          },
          tasks: (steps.get(str(x.id)) ?? []).map((t) => ({
            sequence_id: num(t.sequence_id),
            action: str(t.action),
            payload: str(t.payload),
            time_offset: num(t.time_offset),
            continue_on_failure: bool(t.continue_on_failure),
          })),
        })),
        databases: (dbs.get(id) ?? []).map((d) => ({
          host: str(d.database_host_id),
          name: str(d.database),
          username: str(d.username),
          password: secret(d.password),
          remote: str(d.remote) || '%',
        })),
        backups: (saved.get(id) ?? []).map((b) => ({
          key: str(b.uuid),
          name: str(b.name),
          file: `${str(b.uuid)}.tar.gz`,
          locked: bool(b.is_locked),
          ignore: patterns(b.ignored_files),
          createdAt: date(b.created_at),
          local: b.backup_host_id !== undefined ? wings.has(str(b.backup_host_id)) : str(b.disk) === 'wings',
        })),
      }
    }),
  }
  if (wrong) throw invalid('app_key_wrong')
  if (
    !open &&
    (hosts.length ||
      model.servers.some((s) => s.databases.length) ||
      users.some((u) => u.totp_secret || u.mfa_app_secret))
  )
    warn('app_key_missing')
  return model
}

async function airlink(r: Reader): Promise<Model> {
  const [users, images, nodes, servers, backups] = (await Promise.all(
    ['Users', 'Images', 'Node', 'Server', 'Backup'].map((t) => r.rows(t)),
  )) as [Row[], Row[], Row[], Row[], Row[]]
  if (!users.length || !images.length) throw invalid('source_not_recognized')
  const warnings: Model['warnings'] = []
  if ((await r.rows('ApiKey')).length) warnings.push({ code: 'api_keys_not_moved', params: {} })
  const saved = by(backups, 'serverId')
  const pairs = (v: unknown): Record<string, string> => {
    const x = json(v, [])
    return Array.isArray(x) ? Object.assign({}, ...x.map((e) => (typeof e === 'string' ? { [e]: e } : e))) : x
  }
  /** Its start commands may use $ALVKT(NAME) next to {{NAME}}. */
  const command = (v: unknown) => str(v).replace(/\$ALVKT\(([^)]*)\)/g, '{{$1}}')
  const env = (v: Row) => str(v.env_variable ?? v.env).trim()
  const used = new Map<string, Set<number>>()
  const portsOf = (v: unknown): Port[] =>
    json(v, [])
      .map((e: any) => ({ raw: typeof e === 'string' ? e : str(e?.Port), primary: bool(e?.primary) }))
      .map((e: any, i: number) => ({
        ip: '0.0.0.0',
        port: num(e.raw.split(':')[0]),
        alias: null,
        notes: '',
        primary: e.primary || i === 0,
      }))
      .filter((p: Port) => p.port > 0)
      .map((p: Port, _: number, all: Port[]) => ({
        ...p,
        primary:
          p === (all.find((x) => x.primary) ?? all[0]) ||
          p.port === (all.findLast((x) => x.primary) ?? all[0])!.port,
      }))
  const list = servers.map((s): Server => {
    const ports = portsOf(s.Ports)
    for (const p of ports) used.set(str(s.nodeId), (used.get(str(s.nodeId)) ?? new Set()).add(p.port))
    const img = images.find((i) => str(i.id) === str(s.imageId))
    const vars = json(s.Variables, [])
    const docker = pairs(s.dockerImage || img?.dockerImages)
    return {
      key: str(s.id),
      uuid: str(s.UUID),
      short: null,
      externalId: null,
      name: str(s.name),
      description: str(s.description),
      node: str(s.nodeId),
      owner: str(s.ownerId),
      image: str(s.imageId),
      dockerImage: Object.values(docker)[0] ?? str(s.dockerImage),
      startup: command(s.StartCommand) || null,
      limits: {
        memory: num(s.Memory) * MiB,
        swap: 0,
        disk: num(s.Storage) * 1024 * MiB,
        cpu: num(s.Cpu),
        io: 500,
        cpuset: '',
        oomKill: true,
      },
      features: {
        databases: 0,
        backups: Math.max(5, (saved.get(str(s.UUID)) ?? []).length),
        allocations: Math.max(1, ports.length),
      },
      suspended: bool(s.Suspended),
      installed: !bool(s.Installing),
      ports,
      variables: Object.fromEntries(
        (Array.isArray(vars) ? vars : [])
          .filter((v: Row) => v && env(v))
          .map((v: Row) => [env(v), str(v.value ?? v.default_value)]),
      ),
      subusers: [],
      schedules: [],
      databases: [],
      backups: (saved.get(str(s.UUID)) ?? []).map((b) => ({
        key: str(b.UUID),
        name: str(b.name),
        file: str(b.filePath),
        locked: false,
        ignore: [],
        createdAt: date(b.createdAt),
        local: true,
      })),
    }
  })
  return {
    warnings,
    locations: [],
    hosts: [],
    servers: list,
    users: users.map((u) => ({
      key: str(u.id),
      email: str(u.email),
      username: str(u.username) || str(u.email).split('@')[0]!,
      password: str(u.password) || null,
      locale: 'en',
      admin: bool(u.isAdmin),
      totp: null,
      sshKeys: [],
      ...(u.serverLimit || u.maxMemory || u.maxCpu || u.maxStorage
        ? {
            quota: {
              servers: num(u.serverLimit),
              memory: num(u.maxMemory) * MiB,
              cpu: num(u.maxCpu),
              disk: num(u.maxStorage) * 1024 * MiB,
            },
          }
        : {}),
    })),
    nodes: nodes.map((n) => ({
      key: str(n.id),
      name: str(n.name),
      location: null,
      address: str(n.address),
      memory: num(n.ram) * MiB,
      disk: num(n.disk) * 1024 * MiB,
      volumes: '/etc/daemon/volumes',
      backups: '/etc/daemon/backups',
    })),
    freePorts: nodes.flatMap((n) =>
      json(n.allocatedPorts, [])
        .map(Number)
        .filter((p: number) => p > 0 && p < 65536 && !used.get(str(n.id))?.has(p))
        .map((p: number) => ({
          ip: '0.0.0.0',
          port: p,
          alias: null,
          notes: '',
          primary: false,
          node: str(n.id),
        })),
    ),
    images: images.map((i) => {
      const s = json(i.scripts, {})
      const inst = s.installation ?? s.install ?? {}
      const doc = {
        meta: { version: 'PTDL_v2', update_url: null },
        name: str(i.name) || 'Image',
        author: str(i.author),
        description: str(i.description),
        docker_images: pairs(i.dockerImages),
        startup: command(i.startup),
        file_denylist: [],
        features: [],
        config: {
          files:
            typeof json(i.config_files, {}) === 'object' ? JSON.stringify(json(i.config_files, {})) : '{}',
          startup: JSON.stringify({ done: json(i.startup_done, {})?.done ?? str(i.startup_done) }),
          logs: '{}',
          stop: str(i.stop) || '^C',
        },
        scripts: {
          installation: {
            script: str(inst.script),
            container: str(inst.container) || 'ghcr.io/pterodactyl/installers:alpine',
            entrypoint: str(inst.entrypoint) || 'bash',
          },
        },
        variables: json(i.variables, [])
          .filter((v: Row) => v && env(v))
          .map((v: Row) => ({
            name: str(v.name) || env(v),
            description: str(v.description),
            env_variable: env(v),
            default_value: str(v.default_value ?? v.value),
            user_viewable: v.user_viewable === undefined || bool(v.user_viewable),
            user_editable: v.user_editable === undefined || bool(v.user_editable),
            rules: Array.isArray(v.rules) ? v.rules.join('|') : str(v.rules) || 'nullable|string',
          })),
      }
      return { key: str(i.id), name: doc.name, source: JSON.stringify(doc), updateUrl: null }
    }),
  }
}

/** Old permission names to the ones Airlink uses. */
const permissions: Record<string, string[]> = {
  'websocket.connect': ['server.console.read'],
  'control.console': ['server.console.send'],
  'control.start': ['server.power.start'],
  'control.stop': ['server.power.stop', 'server.power.kill'],
  'control.restart': ['server.power.restart'],
  'user.create': ['server.users.manage'],
  'user.read': ['server.users.read'],
  'user.update': ['server.users.manage'],
  'user.delete': ['server.users.manage'],
  'file.create': ['server.files.write'],
  'file.read': ['server.files.read'],
  'file.read-content': ['server.files.read'],
  'file.update': ['server.files.write'],
  'file.delete': ['server.files.delete'],
  'file.archive': ['server.files.write'],
  'file.sftp': ['server.files.sftp'],
  'backup.create': ['server.backups.create'],
  'backup.read': ['server.backups.read'],
  'backup.delete': ['server.backups.delete'],
  'backup.download': ['server.backups.download'],
  'backup.restore': ['server.backups.restore'],
  'allocation.read': ['server.network.read'],
  'allocation.create': ['server.network.manage'],
  'allocation.update': ['server.network.manage'],
  'allocation.delete': ['server.network.manage'],
  'startup.read': ['server.startup.read'],
  'startup.update': ['server.startup.update'],
  'startup.docker-image': ['server.startup.update'],
  'database.create': ['server.databases.manage'],
  'database.read': ['server.databases.read'],
  'database.update': ['server.databases.manage'],
  'database.delete': ['server.databases.manage'],
  'database.view_password': ['server.databases.credentials'],
  'schedule.create': ['server.automations.manage'],
  'schedule.read': ['server.automations.read'],
  'schedule.update': ['server.automations.manage'],
  'schedule.delete': ['server.automations.manage'],
  'settings.rename': ['server.settings.update'],
  'settings.description': ['server.settings.update'],
  'settings.reinstall': ['server.settings.reinstall'],
  'activity.read': ['server.activity.read'],
}
export const mapPermissions = (list: string[]) =>
  list.flatMap(
    (p) => permissions[p.replaceAll('_', p.includes('view_password') ? '_' : '-')] ?? permissions[p] ?? [],
  )

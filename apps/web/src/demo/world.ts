import { serverPermissions } from '@airlink/schemas/permissions'
import type { Item, Result } from '../lib/api.ts'
import { ago, GB, id, MB, nextMonth, noise, publish, wave } from './core.ts'

export type Server = Result<'/servers/{serverId}'>
export type Job = Item<Result<'/jobs'>>
export type Activity = Item<Result<'/servers/{serverId}/activity'>>
export type User = Item<Result<'/admin/users'>>
export type Note = Item<Result<'/notifications'>>

export const admin =
  new URLSearchParams(location.search).get('as') === 'admin' ||
  (!new URLSearchParams(location.search).has('as') && sessionStorage.getItem('airlink.demo') === 'admin')
sessionStorage.setItem('airlink.demo', admin ? 'admin' : 'user')

export const users = [
  'lena',
  'marek',
  'yuki',
  'sam',
  'noor',
  'theo',
  'ines',
  'ravi',
  'olga',
  'finn',
  'june',
  'pablo',
].map(
  (username, i): User => ({
    id: id(),
    username,
    email: `${username}@example.com`,
    emailVerified: i !== 9,
    locale: i % 3 ? 'en' : 'de',
    suspended: i === 11 ? { reason: 'Chargeback', at: ago(9000) } : null,
    twoFactor: i % 2 === 0,
    servers: 0,
    quota: {
      servers: 5,
      memory: 16 * GB,
      disk: 100 * GB,
      cpu: 800,
      backups: 10,
      databases: 5,
      allocations: 10,
    },
    roles: [],
    lastSeenAt: ago(i * i * 40 + 3),
    createdAt: ago(60 * 24 * (300 - i * 21)),
  }),
)
export const [lena, marek, yuki] = users as [User, User, User]
export const roles: Result<'/admin/roles'> = [
  { id: id(), name: 'Administrator', description: '', system: true, permissions: [], users: 1 },
  {
    id: id(),
    name: 'Support',
    description: 'Answers tickets and looks at servers',
    system: false,
    permissions: ['admin.tickets.manage', 'admin.tickets.read', 'admin.servers.read', 'admin.users.read'],
    users: 1,
  },
]
marek.roles.push({ id: roles[0]!.id, name: 'Administrator', scopeType: 'all', scopeId: null })
yuki.roles.push({ id: roles[1]!.id, name: 'Support', scopeType: 'all', scopeId: null })
export const self = admin ? marek : lena

export type Node = Omit<Result<'/admin/nodes'>[number], 'info'> & { info: any }
const node = (
  name: string,
  location: string,
  threads: number,
  memory: number,
  disk: number,
  p: Partial<Node> = {},
): Node => ({
  id: id(),
  name,
  locationId: null,
  location,
  address: `${name}.example.net`,
  directUrl: `https://${name}.example.net:8443`,
  status: 'online',
  maintenance: false,
  draining: false,
  tags: [],
  version: '3.0.0',
  protocol: '1.0',
  latencyMs: 12,
  lastSeenAt: ago(0),
  limits: { memory: 0, disk: 0, cpu: 0 },
  overallocate: { memory: 0, disk: 50, cpu: 100 },
  info: {
    os: 'Debian GNU/Linux 13',
    arch: 'x86_64',
    load1: threads * 0.32,
    cgroup: 'v2',
    kernel: '6.12.48',
    runtime: 'docker',
    diskUsed: disk * 0.41,
    sftpPort: 2022,
    warnings: [],
    diskTotal: disk,
    quotaMode: 'xfs',
    cpuPercent: 31,
    cpuThreads: threads,
    directPort: 8443,
    memoryUsed: memory * 0.58,
    memoryTotal: memory,
    uptimeSeconds: 41 * 86_400,
    runtimeVersion: '29.1.3',
  },
  enrollment: [
    { step: 'installed', ok: true, detail: 'airlinkd 3.0.0 · Debian GNU/Linux 13', at: ago(60_000) },
    { step: 'connected', ok: true, detail: 'Protocol 1.0', at: ago(59_990) },
  ],
  servers: 0,
  allocated: { memory: 0, disk: 0, cpu: 0 },
  ports: { total: 100, used: 0 },
  storages: [
    {
      id: id(),
      name: 'local',
      mount: '',
      kinds: ['servers', 'server_backups'],
      total: disk,
      used: disk * 0.41,
      booked: 0,
      servers: 0,
      error: null,
    },
  ],
  createdAt: ago(60 * 24 * 200),
  ...p,
})
export const nodes = [
  node('fra-1', 'Frankfurt', 32, 128 * GB, 1800 * GB),
  node('fra-2', 'Frankfurt', 32, 128 * GB, 1800 * GB, { tags: ['ssd'], latencyMs: 14 }),
  node('nyc-1', 'New York', 16, 64 * GB, 900 * GB, { latencyMs: 87 }),
]

export type Egg = Result<'/admin/images/{imageId}'>
export const eggs: Egg[] = []
const egg = (
  name: string,
  description: string,
  features: string[],
  startup: string,
  images: [string, string][],
  variables: Egg['spec']['variables'],
  more: Partial<Egg['spec']> = {},
): Egg => {
  const e: Egg = {
    id: id(),
    name,
    updateUrl: null,
    background: '',
    version: 2,
    format: 'airlink',
    warnings: [],
    versions: [
      { id: id(), version: 2, createdAt: ago(20_000) },
      { id: id(), version: 1, createdAt: ago(200_000) },
    ],
    servers: [],
    spec: {
      name,
      author: 'eggs@example.com',
      description,
      startup,
      images: images.map(([n, ref]) => ({ name: n, ref })),
      stop: { type: 'command', value: 'stop' },
      done: ['For help, type'],
      stripAnsi: false,
      configs: [],
      variables,
      install: {
        image: 'debian:trixie-slim',
        entrypoint: 'bash',
        script: '#!/bin/bash\ncd /mnt/server\ncurl -fsSLO "$DOWNLOAD_URL"\n',
      },
      fileDenylist: [],
      features,
      tags: name === 'Paper' || name === 'Velocity' ? ['minecraft'] : [],
      ports: [],
      query: 'none',
      ...more,
    },
  }
  eggs.push(e)
  return e
}
const v = (
  key: string,
  name: string,
  def: string,
  description = '',
  rules: { name: string; args: string[] }[] = [{ name: 'required', args: [] }],
) => ({ key, name, description, default: def, viewable: true, editable: true, rules })
const paper = egg(
  'Paper',
  'Fast Minecraft server with support for plugins.',
  ['eula', 'java_version'],
  'java -Xms128M -XX:MaxRAMPercentage=90 -jar {{SERVER_JARFILE}}',
  [
    ['Java 25', 'ghcr.io/pelican-eggs/yolks:java_25'],
    ['Java 21', 'ghcr.io/pelican-eggs/yolks:java_21'],
  ],
  [
    v('MINECRAFT_VERSION', 'Minecraft version', 'latest', 'A version number, or latest.'),
    v('SERVER_JARFILE', 'Server file', 'server.jar'),
    v('MAX_PLAYERS', 'Player slots', '40', '', [
      { name: 'required', args: [] },
      { name: 'integer', args: [] },
      { name: 'between', args: ['1', '500'] },
    ]),
  ],
  { query: 'minecraft' },
)
const velocity = egg(
  'Velocity',
  'Connects several Minecraft servers to one network.',
  [],
  'java -XX:MaxRAMPercentage=90 -jar velocity.jar',
  [['Java 25', 'ghcr.io/pelican-eggs/yolks:java_25']],
  [v('VELOCITY_VERSION', 'Velocity version', 'latest')],
)
const valheim = egg(
  'Valheim',
  'Dedicated server for Valheim with crossplay.',
  ['steam_disk_space'],
  './valheim_server.x86_64 -name "{{SERVER_NAME}}" -world "{{WORLD}}" -port {{SERVER_PORT}}',
  [['Debian', 'ghcr.io/parkervcp/yolks:debian']],
  [
    v('SERVER_NAME', 'Name in the server list', 'My world'),
    v('WORLD', 'World', 'Dedicated'),
    v('PASSWORD', 'Password', 'secret', 'At least five characters.', [
      { name: 'required', args: [] },
      { name: 'min', args: ['5'] },
    ]),
  ],
  { stop: { type: 'signal', value: 'SIGINT' } },
)
const node24 = egg(
  'Node.js',
  'Runs a bot or web app with Node.js.',
  [],
  'npm start',
  [['Node.js 24', 'ghcr.io/parkervcp/yolks:nodejs_24']],
  [v('MAIN_FILE', 'Main file', 'index.js')],
)
egg(
  'Terraria',
  'Vanilla Terraria server.',
  [],
  './TerrariaServer.bin.x86_64 -config serverconfig.txt',
  [['Mono', 'ghcr.io/parkervcp/yolks:mono_latest']],
  [v('WORLD_NAME', 'World', 'world')],
)
egg(
  'Counter-Strike 2',
  'Dedicated CS2 server through SteamCMD.',
  ['steam_disk_space', 'gsl_token'],
  './game/cs2.sh -dedicated +map {{SRCDS_MAP}}',
  [['SteamRT', 'ghcr.io/1zc/steamrt3:latest']],
  [v('SRCDS_MAP', 'Map', 'de_dust2')],
  { query: 'source' },
)

let port = 25_565
const server = (
  name: string,
  e: Egg,
  owner: User,
  n: Node,
  status: Server['status'],
  memory: number,
  cpu: number,
  p: Partial<Server> = {},
): Server => {
  const s: Server = {
    id: id(),
    shortId: id().slice(0, 8),
    kind: 'server' as const,
    site: null,
    name,
    description: '',
    status,
    node: { id: n.id, name: n.name, online: true, storageId: null },
    owner: { id: owner.id, username: owner.username },
    image: { id: e.id, name: e.name, features: e.spec.features, players: e.spec.features.includes('eula') },
    address: {
      id: id(),
      ip: '203.0.113.10',
      port: port++,
      alias: null,
      notes: '',
      primary: true,
      host: `${n.name}.example.net`,
    },
    limits: {
      memory,
      swap: 0,
      disk: 20 * GB,
      cpu,
      io: 500,
      pids: 512,
      network: 0,
      traffic: { max: 0, count: 'both', after: 'slow', slow: 1_000_000 },
      cpuset: '',
      oomKill: true,
    },
    usage: null,
    suspended: null,
    relation: owner.id === self.id ? 'owner' : 'admin',
    prefs: { favorite: false, folderId: null, tags: [], position: 0 },
    background: '',
    ownBackground: '',
    traffic: { received: 12 * GB, sent: 41 * GB, used: 53 * GB, over: false, resetsAt: nextMonth() },
    createdAt: ago(60 * 24 * 90),
    permissions: Object.keys(serverPermissions),
    featureLimits: { databases: 3, backups: 7, allocations: 4, subdomains: 1, locked: [], siteTypes: null },
    crashRepair: null,
    crashPolicy: { restart: true, maxRestarts: 3, windowSeconds: 600, cleanExitIsCrash: false },
    features: {},
    dockerImage: e.spec.images[0]!.ref,
    imageVersion: { version: 2, outdated: false },
    sftp: { host: `${n.name}.example.net`, port: 2022, username: '' },
    eula: true,
    ...p,
  }
  s.sftp!.username = `${self.username}.${s.shortId}`
  owner.servers++
  n.servers++
  n.ports.used++
  n.allocated = {
    memory: n.allocated.memory + memory,
    disk: n.allocated.disk + 20 * GB,
    cpu: n.allocated.cpu + cpu,
  }
  e.servers.push({ id: s.id, name, version: 2 })
  return s
}
const [f1, f2, ny] = nodes as [Node, Node, Node]
export const survival = server('Survival', paper, lena, f1, 'running', 8 * GB, 400, {
  description: 'Our main world, since 2023',
})
export const servers: Server[] = [
  survival,
  server('Creative', paper, lena, f1, 'offline', 4 * GB, 200),
  server('Lobby', velocity, lena, f2, 'running', 1 * GB, 100),
  server('Valheim with friends', valheim, lena, ny, 'sleeping', 6 * GB, 300),
  server('Discord bot', node24, lena, f2, 'running', 512 * MB, 50),
  server(
    'Skyblock',
    paper,
    marek,
    f2,
    'running',
    12 * GB,
    600,
    admin
      ? {}
      : {
          relation: 'subuser',
          permissions: [
            'server.console.read',
            'server.console.send',
            'server.power.start',
            'server.power.stop',
            'server.power.restart',
            'server.players.read',
            'server.players.manage',
            'server.activity.read',
          ],
        },
  ),
  ...users
    .slice(3)
    .flatMap((u, i) => [
      server(
        ['Hardcore', 'SMP', 'Modded', 'Minigames', 'Vanilla+', 'Test', 'Prison', 'Towny', 'Factions'][i]!,
        i % 4 === 3 ? valheim : paper,
        u,
        nodes[i % 3]!,
        i === 5 ? 'crashed' : i === 8 ? 'suspended' : i % 3 === 2 ? 'offline' : 'running',
        (2 + (i % 4) * 2) * GB,
        200 + (i % 3) * 100,
        i === 8 ? { suspended: { reason: 'Chargeback', until: null } } : {},
      ),
    ]),
]
const site = (name: string, type: string, host: string, n: Node, cpu: number) =>
  server(name, node24, lena, n, 'running', GB, cpu, {
    kind: 'site',
    site: { type, host, url: `https://${host}/` },
    address: null,
    image: { id: id(), name: 'Website', features: [], players: false },
    featureLimits: { databases: 1, backups: 5, allocations: 0, subdomains: 5, locked: [], siteTypes: null },
  })
servers.push(
  site('Community site', 'build', 'www.example.com', f1, 100),
  site('Blog', 'wordpress', 'blog.example.com', f2, 100),
)
survival.prefs = { ...(survival.prefs as object), favorite: true, tags: ['minecraft'] }
/** Servers of the person who looks at the demo, or all for administrators. */
export const visible = (all: boolean) =>
  servers.filter((s) => (all && admin) || s.owner.id === self.id || s.relation === 'subuser')
export const one = (key: string) => servers.find((s) => s.id === key || s.shortId === key)
export const isOn = (s: Server) => s.status === 'running' || s.status === 'starting'

const boot = Date.now()
export const started = new Map<string, number>(
  servers.filter(isOn).map((s, i) => [s.id, boot - (i * 7 + 5) * 3_600_000]),
)
export const playersOf = (s: Server, at = Date.now()) =>
  s.image.name === 'Paper' && s.status === 'running'
    ? Math.round(3 + 9 * wave(at, 86_400_000, s.name.length) + 2 * noise(Math.floor(at / 600_000)))
    : null
/** Numbers that wander, so graphs and meters look alive. The same moment always gives the same value. */
export const online = new Map<string, string[]>()
export function usage(s: Server, at = Date.now(), up = isOn(s)) {
  const k = s.name.length * 7 + s.limits.memory / GB
  const n = Math.floor(at / 2000)
  if (!up)
    return {
      cpu: 0,
      memory: 0,
      disk: 3.1 * GB + k * 40 * MB,
      netRx: 0,
      netTx: 0,
      players: null as number | null,
    }
  return {
    cpu: s.limits.cpu * (0.12 + 0.18 * wave(at, 5_400_000, k) + 0.08 * noise(n + k)),
    memory: s.limits.memory * (0.48 + 0.14 * wave(at, 9_000_000, k) + 0.01 * noise(n)),
    disk: 3.1 * GB + k * 40 * MB,
    netRx: 18_000 + 60_000 * noise(n + k),
    netTx: 90_000 + 420_000 * noise(n * 3 + k),
    players:
      Date.now() - at < 2000 && s.image.name === 'Paper' ? (online.get(s.id)?.length ?? 5) : playersOf(s, at),
  }
}
export const fresh = (s: Server): Server => ({
  ...s,
  usage: s.node.online && s.status !== 'suspended' ? usage(s) : null,
})
export function metrics(
  range: string | null,
  f: (at: number) => {
    cpu: number
    memory: number
    disk: number
    netRx: number
    netTx: number
    players: number | null
  } | null,
) {
  const hours =
    ({ '1h': 1, '6h': 6, '24h': 24, '7d': 168, '30d': 720, '1y': 8760 } as Record<string, number>)[
      range ?? ''
    ] ?? 24
  const step = (hours * 3_600_000) / 120
  return Array.from({ length: 121 }, (_, i) => {
    const at = Date.now() - (120 - i) * step
    const u = f(at)
    return (
      u && {
        at: new Date(at).toISOString(),
        cpu: u.cpu,
        mem: u.memory,
        disk: u.disk,
        netRx: u.netRx,
        netTx: u.netTx,
        players: u.players,
      }
    )
  }).filter((x) => !!x)
}

// ── What happened ─────────────────────────────────────────────────────────────
export const activity: Activity[] = []
const entry = (
  who: User | null,
  action: string,
  s: Server | null,
  changes: unknown,
  minutes: number,
): Activity => ({
  id: id(),
  at: ago(minutes),
  actorType: who ? 'user' : 'system',
  actorId: who?.id ?? null,
  actorName: who?.username ?? null,
  impersonatorId: null,
  via: null,
  action,
  targetType: s ? 'server' : null,
  targetId: s?.id ?? null,
  serverId: s?.id ?? null,
  ip: who ? '198.51.100.24' : null,
  changes,
})
export const log = (action: string, s: Server | null, changes: unknown = {}) => {
  activity.unshift(entry(self, action, s, changes, 0))
}
;(
  [
    [lena, 'server.power.restart', {}, 34],
    [lena, 'server.minecraft.content.install', { items: ['LuckPerms', 'Vault'] }, 190],
    [marek, 'server.console.command', { command: 'whitelist add yuki_' }, 420],
    [null, 'server.backup.create', { name: 'Nightly backup' }, 700],
    [lena, 'server.files.write', { path: 'server.properties' }, 1500],
    [lena, 'server.update', { name: { from: 'SMP', to: 'Survival' } }, 4200],
  ] as const
).forEach(([w, a, c, m]) => activity.push(entry(w, a, survival, c, m)))
;(
  [
    [marek, 'node.create', { name: 'nyc-1' }, 5200],
    [marek, 'user.suspend', { reason: 'Chargeback' }, 9000],
    [lena, 'auth.login', {}, 90],
  ] as const
).forEach(([w, a, c, m]) => activity.push(entry(w, a, null, c, m)))

export const notes: Note[] = [
  {
    id: id(),
    kind: 'backup.succeeded',
    severity: 'success',
    params: { server: 'Survival', name: 'Nightly backup' },
    link: `/servers/${survival.id}/backups`,
    readAt: null,
    createdAt: ago(700),
  },
  {
    id: id(),
    kind: 'server.shared',
    severity: 'info',
    params: { server: 'Skyblock', inviter: 'marek' },
    link: '/',
    readAt: ago(2000),
    createdAt: ago(2900),
  },
  {
    id: id(),
    kind: 'server.crash',
    severity: 'warning',
    params: { server: 'Creative', reason: 'The server ran out of memory.' },
    link: '/',
    readAt: ago(5000),
    createdAt: ago(5100),
  },
]
export function notify(kind: string, severity: string, params: Record<string, unknown>, link: string | null) {
  notes.unshift({ id: id(), kind, severity, params, link, readAt: null, createdAt: ago(0) })
  publish(`user:${self.id}`, 'notification', {})
}

// ── Tasks ─────────────────────────────────────────────────────────────────────
export const jobs: Job[] = []
export const logs = new Map<string, string[]>()
const stops = new Map<string, () => void>()
const tell = (j: Job) => {
  for (const t of [
    `user:${self.id}`,
    `job:${j.id}`,
    'admin',
    ...(j.serverId ? [`server:${j.serverId}`] : []),
  ])
    publish(t, 'job', { ...j })
}
/** Plays a task: a few seconds of progress, then `done` changes the world. */
export function job(
  type: string,
  s: Server | null,
  o: {
    label?: string
    phases?: string[]
    total?: number
    unit?: string
    seconds?: number
    lines?: string[]
    done?: () => void
  } = {},
): string {
  const j: Job = {
    id: id(),
    type,
    status: 'running',
    serverId: s?.id ?? null,
    nodeId: s?.node.id ?? null,
    actorId: self.id,
    label: o.label ?? s?.name ?? null,
    phase: o.phases?.[0] ?? '',
    done: 0,
    total: o.total ?? 0,
    unit: o.unit ?? '',
    attempt: 1,
    errorCode: null,
    errorMessage: null,
    createdAt: ago(0),
    startedAt: ago(0),
    finishedAt: null,
  }
  jobs.unshift(j)
  const out: string[] = []
  logs.set(j.id, out)
  const steps = Math.max(4, Math.round((o.seconds ?? 3) * 4))
  let n = 0
  tell(j)
  const timer = setInterval(() => {
    n++
    j.done = Math.round((j.total * n) / steps)
    j.phase = o.phases?.[Math.min(o.phases.length - 1, Math.floor((n / steps) * o.phases.length))] ?? ''
    const upTo = Math.ceil(((o.lines?.length ?? 0) * n) / steps)
    while (out.length < upTo) out.push(o.lines![out.length]!)
    if (n >= steps) {
      clearInterval(timer)
      stops.delete(j.id)
      j.status = 'succeeded'
      j.phase = ''
      j.finishedAt = ago(0)
      o.done?.()
    }
    tell(j)
  }, 250)
  stops.set(j.id, () => {
    clearInterval(timer)
    stops.delete(j.id)
    j.status = 'cancelled'
    j.finishedAt = ago(0)
    tell(j)
  })
  return j.id
}
export const cancel = (key: string) => stops.get(key)?.()
const past = (
  type: string,
  s: Server | null,
  label: string,
  minutes: number,
  bytes = 0,
  bad?: [string, string],
) =>
  jobs.push({
    id: id(),
    type,
    status: bad ? 'failed' : 'succeeded',
    serverId: s?.id ?? null,
    nodeId: s?.node.id ?? null,
    actorId: self.id,
    label,
    phase: '',
    done: bytes,
    total: bytes,
    unit: bytes ? 'bytes' : '',
    attempt: 1,
    errorCode: bad?.[0] ?? null,
    errorMessage: bad?.[1] ?? null,
    createdAt: ago(minutes),
    startedAt: ago(minutes),
    finishedAt: ago(minutes - 1),
  })
past('backup.create', survival, 'Survival', 700, 2.4 * GB)
past('server.install', servers[4]!, 'Discord bot', 8000)
export const setStatus = (s: Server, status: Server['status']) => {
  s.status = status
  if (isOn(s)) {
    if (!started.has(s.id)) started.set(s.id, Date.now())
  } else started.delete(s.id)
  publish(`server:${s.id}`, 'server.state', { id: s.id, state: status })
  publish(`server:${s.id}`, 'state', { state: status })
}

import type { Item, Result } from '../lib/api.ts'
import { ago, drop, Fail, find, GB, get, id, MB, on, page, publish, unavailable } from './core.ts'
import './files.ts'
import { power } from './console.ts'
import {
  activity,
  admin,
  cancel,
  eggs,
  fresh,
  job,
  jobs,
  log,
  logs,
  marek,
  metrics,
  nodes,
  notes,
  notify,
  one,
  type Server,
  self,
  servers,
  setStatus,
  survival,
  usage,
  users,
  visible,
  yuki,
} from './world.ts'

export const at = (c: { p: Record<string, string> }): Server => {
  const s = one(c.p.serverId!)
  if (!s || !visible(true).includes(s)) throw new Fail(404, 'not_found')
  return s
}
const S = '/servers/{serverId}'
/** One list per server, created on first use. */
const per = <T>(make: (s: Server) => T) => {
  const m = new Map<string, T>()
  return (s: Server) => {
    let x = m.get(s.id)
    if (!x) {
      x = make(s)
      m.set(s.id, x)
    }
    return x
  }
}

// ── The server itself ─────────────────────────────────────────────────────────
get('/servers', (c) => {
  const q = c.q
  const word = (q.get('q') ?? q.get('search') ?? '').toLowerCase()
  const others = q.get('scope') === 'others'
  const kind = q.get('kind') ?? 'server'
  const l = visible(
    ['all', 'admin', 'others'].includes(q.get('scope') ?? '') || q.get('all') === 'true',
  ).filter(
    (s) =>
      (kind === 'all' || s.kind === kind) &&
      (!others || s.relation === 'admin') &&
      (!word ||
        `${s.name} ${s.shortId} ${s.owner.username} ${s.address?.port} ${s.site?.host}`
          .toLowerCase()
          .includes(word)) &&
      (!q.get('status') || s.status === q.get('status')) &&
      (!q.get('nodeId') || s.node.id === q.get('nodeId')) &&
      (!q.get('ownerId') || s.owner.id === q.get('ownerId')) &&
      (!q.get('imageId') || s.image.id === q.get('imageId')),
  )
  return page(l.map(fresh), q, 100)
})
get(S, (c) => fresh(at(c)))
on(`PATCH ${S}`, (c) => {
  const s = at(c)
  if (c.b.name) {
    log('server.update', s, { name: { from: s.name, to: c.b.name } })
    s.name = c.b.name
  }
  if (c.b.description !== undefined) s.description = c.b.description
  if (c.b.crashPolicy) s.crashPolicy = { ...s.crashPolicy, ...c.b.crashPolicy }
  if (c.b.sleep) s.features = { ...s.features, sleep: c.b.sleep }
  publish(`server:${s.id}`, 'server', {})
})
export const deleted: Result<'/deleted-servers'> = []
const gone = new Map<string, Server>()
on(`DELETE ${S}`, (c) => {
  const s = at(c)
  servers.splice(servers.indexOf(s), 1)
  gone.set(s.id, s)
  deleted.unshift({ id: s.id, name: s.name, deletedAt: ago(0), purgeAt: ago(-24 * 60) })
  log('server.delete', s)
})
get('/deleted-servers', () => deleted)
on('POST /deleted-servers/{id}/restore', (c) => {
  const s = gone.get(c.p.id!)
  if (!s) throw new Fail(404, 'not_found')
  s.status = 'offline'
  servers.push(s)
  drop(deleted, s.id)
})
on(`PATCH ${S}/prefs`, (c) => {
  const s = at(c)
  s.prefs = { ...(s.prefs as object), ...c.b }
  return s.prefs
})
on(`POST ${S}/viewed`, (c) => {
  const s = at(c)
  s.prefs = { ...(s.prefs as object), viewedAt: ago(0) }
})
on(`POST ${S}/reinstall`, (c) => {
  const s = at(c)
  log('server.reinstall', s)
  setStatus(s, 'installing')
  return {
    jobId: job('server.install', s, {
      phases: ['pulling', 'installing', 'configuring'],
      seconds: 6,
      lines: [
        'Pulling debian:trixie-slim',
        'Downloading Paper 1.21.11',
        'Writing server.properties',
        'Installation finished',
      ],
      done: () => {
        setStatus(s, 'offline')
        notify('server.installed', 'success', { server: s.name }, `/servers/${s.id}`)
      },
    }),
  }
})
on(`POST ${S}/transfer-ownership`, (c) => {
  const s = at(c)
  const u = users.find((x) => x.username === c.b.username || x.email === c.b.username)
  if (!u) throw new Fail(404, 'user_not_found')
  s.owner = { id: u.id, username: u.username }
  s.relation = admin ? 'admin' : 'subuser'
})
export function create(b: any, owner = self) {
  const e = eggs.find((x) => x.id === b.imageId) ?? eggs[0]!
  const n = nodes.find((x) => x.id === b.nodeId) ?? nodes[0]!
  const key = id()
  const s: Server = {
    ...survival,
    id: key,
    shortId: key.slice(0, 8),
    name: b.name,
    description: b.description ?? '',
    status: 'installing',
    node: { id: n.id, name: n.name, online: true, storageId: null },
    owner: { id: owner.id, username: owner.username },
    image: { id: e.id, name: e.name, features: e.spec.features, players: e.spec.features.includes('eula') },
    address: { ...survival.address!, id: id(), port: 25_600 + servers.length, host: `${n.name}.example.net` },
    limits: { ...survival.limits, ...b.limits },
    relation: owner.id === self.id ? 'owner' : 'admin',
    prefs: { favorite: false, folderId: null, tags: b.tags ?? [], position: 0 },
    background: '',
    ownBackground: '',
    createdAt: ago(0),
    dockerImage: b.dockerImage ?? e.spec.images[0]!.ref,
  }
  servers.unshift(s)
  log('server.create', s, { name: s.name })
  const jobId = job('server.install', s, {
    phases: ['pulling', 'installing', 'configuring'],
    seconds: 7,
    lines: ['Pulling image', 'Downloading files', 'Writing configuration', 'Installation finished'],
    done: () => {
      setStatus(s, 'offline')
      notify('server.installed', 'success', { server: s.name }, `/servers/${s.id}`)
      if (b.start !== false) void power(s, 'start')
    },
  })
  return { id: key, jobId }
}
on('POST /servers', (c) => create(c.b))
get('/servers/images', () =>
  eggs.map((e) => ({
    id: e.id,
    name: e.name,
    description: e.spec.description,
    tags: e.spec.tags,
    images: e.spec.images,
    variables: e.spec.variables,
  })),
)
get(`${S}/metrics`, (c) => {
  const s = at(c)
  return metrics(c.q.get('range'), (t) => usage(s, t, true)) as Result<'/servers/{serverId}/metrics'>
})
get(`${S}/activity`, (c) => {
  const s = at(c)
  return page(
    activity.filter((a) => a.serverId === s.id),
    c.q,
  )
})
export const vars = per((s) => ({
  values: Object.fromEntries(
    (eggs.find((e) => e.id === s.image.id)?.spec.variables ?? []).map((v) => [v.key, v.default]),
  ) as Record<string, string>,
  command: eggs.find((e) => e.id === s.image.id)?.spec.startup ?? '',
  commandEditable: false,
}))
const fill = (s: Server, command: string, values: Record<string, string>) =>
  command.replace(
    /\{\{(\w+)\}\}/g,
    (_, k) => values[k] ?? (k === 'SERVER_PORT' ? String(s.address?.port) : ''),
  )
get(`${S}/startup`, (c) => {
  const s = at(c)
  const e = eggs.find((x) => x.id === s.image.id)!
  const v = vars(s)
  return {
    command: v.command,
    preview: fill(s, v.command, v.values),
    dockerImage: s.dockerImage,
    images: e.spec.images,
    commandEditable: v.commandEditable,
    defaultCommand: e.spec.startup,
    variables: e.spec.variables.map((x) => ({
      key: x.key,
      name: x.name,
      description: x.description,
      default: x.default,
      value: v.values[x.key] ?? x.default,
      editable: x.editable,
      rules: x.rules,
    })),
  }
})
on(`PATCH ${S}/startup`, (c) => {
  const s = at(c)
  const v = vars(s)
  Object.assign(v.values, c.b.variables ?? {})
  if (c.b.command) v.command = c.b.command
  if (c.b.dockerImage) s.dockerImage = c.b.dockerImage
  log('server.startup.update', s, c.b.variables ?? {})
})
on(`POST ${S}/startup/preview`, (c) => {
  const s = at(c)
  const v = vars(s)
  return { preview: fill(s, c.b.command ?? v.command, { ...v.values, ...c.b.variables }) }
})

// ── Tasks and messages ────────────────────────────────────────────────────────
get('/jobs', (c) =>
  page(
    jobs.filter(
      (j) =>
        (!c.q.get('serverId') ||
          j.serverId === c.q.get('serverId') ||
          one(c.q.get('serverId')!)?.id === j.serverId) &&
        (!c.q.get('status') ||
          (c.q.get('status') === 'active' ? j.status === 'running' : j.status === c.q.get('status'))),
    ),
    c.q,
  ),
)
get('/jobs/{jobId}', (c) => ({ ...find(jobs, c.p.jobId!), result: {} }))
get('/jobs/{jobId}/log', (c) => ({
  lines: (logs.get(c.p.jobId!) ?? [])
    .map((line, i) => ({ id: i + 1, at: ago(0), line }))
    .filter((l) => l.id > Number(c.q.get('after') ?? 0)),
}))
on('POST /jobs/{jobId}/cancel', (c) => cancel(c.p.jobId!))
get('/notifications', (c) => ({ ...page(notes, c.q), unread: notes.filter((n) => !n.readAt).length }))
on('DELETE /notifications', () => void notes.splice(0))
on('POST /notifications/read', (c) => {
  for (const n of notes) if (!c.b.ids || c.b.ids.includes(n.id)) n.readAt ??= ago(0)
})

// ── Network ───────────────────────────────────────────────────────────────────
type Port = Result<'/servers/{serverId}/network'>['allocations'][number]
const net = per((s): Port[] => [
  {
    id: s.address!.id,
    ip: s.address!.ip,
    host: s.address!.host,
    port: s.address!.port,
    alias: null,
    notes: '',
    primary: true,
  },
  ...(s === survival
    ? [
        {
          id: id(),
          ip: '203.0.113.10',
          host: '203.0.113.10',
          port: 8123,
          alias: null,
          notes: 'Web map',
          primary: false,
        },
      ]
    : []),
])
get(`${S}/network`, (c) => {
  const s = at(c)
  return { allocations: net(s), limit: s.featureLimits.allocations }
})
on(`POST ${S}/network`, (c) => {
  const l = net(at(c))
  const p: Port = {
    id: id(),
    ip: '203.0.113.10',
    host: '203.0.113.10',
    port: 25_700 + Math.floor(Math.random() * 200),
    alias: null,
    notes: c.b.notes ?? '',
    primary: false,
  }
  l.push(p)
  return p
})
on(`PATCH ${S}/network/{allocationId}`, (c) => {
  const s = at(c)
  const l = net(s)
  const p = find(l, c.p.allocationId!)
  if (c.b.notes !== undefined) p.notes = c.b.notes
  if (c.b.primary) {
    for (const x of l) x.primary = x === p
    s.address = { ...s.address!, id: p.id, port: p.port }
  }
})
on(`DELETE ${S}/network/{allocationId}`, (c) => drop(net(at(c)), c.p.allocationId!))
const rules = new Map<string, Result<'/servers/{serverId}/firewall'>>()
get(`${S}/firewall`, (c) => rules.get(at(c).id) ?? [])
on(`PUT ${S}/firewall`, (c) => {
  rules.set(at(c).id, c.b.rules)
})
const names = per((s): Result<'/servers/{serverId}/subdomains'>['items'] =>
  s === survival
    ? [
        {
          id: id(),
          name: 'survival',
          domain: 'play.example.com',
          host: 'survival.play.example.com',
          kind: 'game',
          port: s.address!.port,
          url: null,
        },
      ]
    : [],
)
const domain = { id: id(), name: 'play.example.com' }
get(`${S}/subdomains`, (c) => {
  const s = at(c)
  return { items: names(s), domains: [domain], limit: s.featureLimits.subdomains }
})
on(`POST ${S}/subdomains`, (c) => {
  const s = at(c)
  const k = id()
  names(s).push({
    id: k,
    name: c.b.name,
    domain: domain.name,
    host: `${c.b.name}.${domain.name}`,
    kind: c.b.kind ?? 'game',
    port: c.b.webPort ?? s.address!.port,
    url: c.b.kind === 'web' ? `https://${c.b.name}.${domain.name}` : null,
  })
  return { id: k }
})
// ── Websites ──────────────────────────────────────────────────────────────────
type Site = Result<'/servers/{serverId}/site'>
type Address = Result<'/servers/{serverId}/addresses'>['items'][number]
const versions = { build: ['24', '22'], node: ['24', '22'], php: ['8.4', '8.3'], python: ['3.13', '3.12'] }
const sites = per((s): Site & { env: string } => ({
  type: 'auto',
  detected: (s.site?.type ?? 'static') as Site['detected'],
  suggestion: null,
  allowed: null,
  version: '',
  versions,
  root: '',
  buildCommand: '',
  startCommand: '',
  redirect: true,
  publishedAt: ago(60 * 5),
  job: null,
  git: false,
  env: '',
}))
const panelAt = { host: 'panel.example.com', ips: ['203.0.113.5'] }
const webDomain = { id: id(), name: 'example.com' }
const address = (b: any, main = false): Address => {
  const host = b.host ?? `${b.name}.${webDomain.name}`
  return { id: id(), host, url: `https://${host}/`, main, verified: true, connected: !b.host, proof: null }
}
const addresses = per((s): Address[] => (s.site?.host ? [address({ host: s.site.host }, true)] : []))
const show = (s: Server) => {
  const m = addresses(s).find((a) => a.main)
  if (s.site) s.site = { ...s.site, host: m?.host ?? null, url: m?.url ?? null }
}
const publishSite = (s: Server) => {
  const jobId = job('site.publish', s, {
    phases: ['downloading_image', 'building', 'starting'],
    seconds: 6,
    lines: ['npm ci', 'added 212 packages', 'npm run build', 'built in 1.84s', 'The website is ready.'],
    done: () => {
      sites(s).publishedAt = ago(0)
      setStatus(s, 'running')
    },
  })
  sites(s).job = { id: jobId, status: 'running', error: null }
  return { jobId }
}
get(`${S}/site`, (c) => {
  const { env: _, ...x } = sites(at(c))
  return x
})
get(`${S}/site/env`, (c) => ({ env: sites(at(c)).env }))
on(`PATCH ${S}/site`, (c) => void Object.assign(sites(at(c)), c.b))
on(`POST ${S}/site/publish`, (c) => publishSite(at(c)))
get(`${S}/addresses`, (c) => {
  const s = at(c)
  return { items: addresses(s), domains: [webDomain], limit: s.featureLimits.subdomains, target: panelAt }
})
on(`POST ${S}/addresses`, (c) => {
  const s = at(c)
  const a = address(c.b, !addresses(s).length)
  addresses(s).push(a)
  show(s)
  return a
})
on(`POST ${S}/addresses/{addressId}/check`, () => ({ verified: true, pointsHere: true }))
on(`POST ${S}/addresses/{addressId}/main`, (c) => {
  const s = at(c)
  for (const a of addresses(s)) a.main = a.id === c.p.addressId
  show(s)
})
on(`DELETE ${S}/addresses/{addressId}`, (c) => {
  const s = at(c)
  drop(addresses(s), c.p.addressId!)
  if (addresses(s)[0] && !addresses(s).some((a) => a.main)) addresses(s)[0]!.main = true
  show(s)
})
get('/admin/sites/options', () => ({
  domains: [webDomain],
  nodes: nodes.map((n) => ({ id: n.id, name: n.name, online: true })),
  database: true,
  target: panelAt,
}))
on('POST /admin/sites', (c) => {
  const type = c.b.type === 'auto' ? 'static' : c.b.type
  const owner = users.find((u) => u.id === c.b.ownerId) ?? self
  const r = create({ ...c.b, imageId: null }, owner)
  const s = servers.find((x) => x.id === r.id)!
  Object.assign(s, {
    kind: 'site',
    site: { type, host: null, url: null },
    address: null,
    image: { id: id(), name: 'Website', features: [], players: false },
    featureLimits: { ...s.featureLimits, ...c.b.featureLimits },
  })
  sites(s).type = c.b.type
  if (c.b.address) addresses(s).push(address(c.b.address, true))
  show(s)
  return { id: r.id, jobId: publishSite(s).jobId }
})
on(`DELETE ${S}/subdomains/{subdomainId}`, (c) => drop(names(at(c)), c.p.subdomainId!))

// ── People ────────────────────────────────────────────────────────────────────
const viewer = [
  'server.activity.read',
  'server.console.read',
  'server.players.read',
  'server.backups.read',
  'server.files.read',
]
const operator = [
  ...viewer,
  'server.console.send',
  'server.power.start',
  'server.power.stop',
  'server.power.restart',
  'server.players.manage',
  'server.backups.create',
]
const people = per((s) => ({
  users: (s === survival
    ? ([
        [marek, operator],
        [yuki, viewer],
      ] as const)
    : []
  ).map(([u, permissions]) => ({
    id: id(),
    userId: u.id,
    username: u.username,
    email: u.email,
    permissions: [...permissions],
    expiresAt: null as string | null,
    twoFactor: u.twoFactor,
    createdAt: ago(40_000),
  })),
  invites: [] as Result<'/servers/{serverId}/users'>['invites'],
}))
get(`${S}/users`, (c) => ({
  ...people(at(c)),
  presets: {
    viewer,
    operator,
    developer: [
      ...operator,
      'server.files.write',
      'server.files.delete',
      'server.files.sftp',
      'server.startup.read',
      'server.startup.update',
      'server.content.manage',
      'server.git.manage',
    ],
    manager: survival.permissions,
  },
}))
on(`POST ${S}/users`, (c) => {
  const s = at(c)
  const u = users.find((x) => x.email === c.b.email)
  const k = id()
  log('server.user.invite', s, { email: c.b.email })
  if (u)
    people(s).users.push({
      id: k,
      userId: u.id,
      username: u.username,
      email: u.email,
      permissions: c.b.permissions,
      expiresAt: c.b.expiresAt ?? null,
      twoFactor: u.twoFactor,
      createdAt: ago(0),
    })
  else
    people(s).invites.push({
      id: k,
      email: c.b.email,
      expiresAt: ago(-7 * 24 * 60),
      permissions: c.b.permissions,
      createdAt: ago(0),
    })
  return { id: k, link: `${location.origin}/invite?token=demo`, mailed: true }
})
on(`PATCH ${S}/users/{subuserId}`, (c) => {
  Object.assign(find(people(at(c)).users, c.p.subuserId!), c.b)
})
on(`DELETE ${S}/users/{subuserId}`, (c) => drop(people(at(c)).users, c.p.subuserId!))
on(`DELETE ${S}/users/invites/{inviteId}`, (c) => drop(people(at(c)).invites, c.p.inviteId!))
on(`POST ${S}/sftp/password`, () => ({ password: 'demo-7Kq2-xW9p-4mTz' }))

// ── Backups ───────────────────────────────────────────────────────────────────
type Backup = Result<'/servers/{serverId}/backups'>['items'][number]
export const target = { id: id(), name: 'Object storage', kind: 's3', isDefault: true }
const backup = (name: string, minutes: number, added: number, p: Partial<Backup> = {}): Backup => ({
  id: id(),
  name,
  note: '',
  status: 'succeeded',
  jobId: null,
  size: 2.4 * GB - minutes * 9000,
  addedSize: added,
  files: 4210 - Math.round(minutes / 40),
  locked: false,
  automatic: true,
  target: target.name,
  ignore: [],
  verifiedAt: null,
  createdAt: ago(minutes),
  finishedAt: ago(minutes - 1),
  ...p,
})
const backups = per((s) =>
  s === survival
    ? [
        backup('Nightly backup', 700, 41 * MB),
        backup('Before the 1.21.11 update', 1900, 96 * MB, {
          automatic: false,
          locked: true,
          note: 'Last state with the old spawn',
          verifiedAt: ago(1800),
        }),
        backup('Nightly backup', 2140, 38 * MB),
        backup('Nightly backup', 3580, 2.3 * GB),
      ]
    : [backup('Nightly backup', 900, 300 * MB)],
)
get(`${S}/backups`, (c) => {
  const s = at(c)
  const items = backups(s)
  return {
    items,
    limit: s.featureLimits.backups,
    stored: items.reduce((n, b) => n + b.addedSize, 0),
    targets: [target],
  }
})
on(`POST ${S}/backups`, (c) => {
  const s = at(c)
  const b = backup(c.b.name || 'Backup', 0, 0, {
    status: 'running',
    automatic: false,
    note: c.b.note ?? '',
    finishedAt: null,
    size: 0,
    files: 0,
    ignore: c.b.ignore ?? [],
  })
  backups(s).unshift(b)
  log('server.backup.create', s, { name: b.name })
  b.jobId = job('backup.create', s, {
    phases: ['scanning', 'uploading'],
    total: 2.4 * GB,
    unit: 'bytes',
    seconds: 5,
    done: () => {
      Object.assign(b, {
        status: 'succeeded',
        size: 2.4 * GB,
        addedSize: 22 * MB,
        files: 4212,
        finishedAt: ago(0),
      })
      notify('backup.succeeded', 'success', { server: s.name, name: b.name }, `/servers/${s.id}/backups`)
      publish(`server:${s.id}`, 'backup', {})
    },
  })
  return { id: b.id, jobId: b.jobId }
})
on(`PATCH ${S}/backups/{backupId}`, (c) => {
  Object.assign(find(backups(at(c)), c.p.backupId!), c.b)
})
on(`DELETE ${S}/backups/{backupId}`, (c) => {
  const s = at(c)
  if (find(backups(s), c.p.backupId!).locked) throw new Fail(409, 'backup_locked')
  drop(backups(s), c.p.backupId!)
})
on(`POST ${S}/backups/{backupId}/restore`, (c) => {
  const s = at(c)
  const was = s.status === 'running'
  if (was) void power(s, 'stop')
  return {
    jobId: job('backup.restore', s, {
      total: 2.4 * GB,
      unit: 'bytes',
      phases: ['stopping', 'restoring'],
      seconds: 5,
      done: () => {
        if (was) void power(s, 'start')
      },
    }),
  }
})
on(`POST ${S}/backups/{backupId}/verify`, (c) => {
  const s = at(c)
  const b = find(backups(s), c.p.backupId!)
  return {
    jobId: job('backup.verify', s, {
      total: b.size,
      unit: 'bytes',
      seconds: 3,
      done: () => {
        b.verifiedAt = ago(0)
        publish(`server:${s.id}`, 'backup', {})
      },
    }),
  }
})
get(`${S}/backups/{backupId}/files`, (c) => {
  const p = c.q.get('path') ?? ''
  const dir = (name: string) => ({ name, kind: 'dir', size: 0, modified: Date.now() - 86_400_000 })
  const f = (name: string, size: number) => ({ name, kind: 'file', size, modified: Date.now() - 86_400_000 })
  return {
    entries: p.replace(/\//g, '')
      ? [f('level.dat', 3100), f('config.yml', 820)]
      : [
          dir('plugins'),
          dir('world'),
          dir('world_nether'),
          f('server.properties', 640),
          f('server.jar', 52 * MB),
        ],
  }
})

// ── Databases ─────────────────────────────────────────────────────────────────
type Db = Result<'/servers/{serverId}/databases'>['items'][number]
export const dbHost = { id: id(), name: 'MariaDB', engine: 'mysql' }
const dbs = per((s): Db[] =>
  s === survival
    ? [
        {
          id: id(),
          name: 's1_luckperms',
          username: 'u_7f31c2',
          engine: 'mysql',
          hostName: dbHost.name,
          host: 'db.example.net',
          port: 3306,
          allowedHosts: '%',
          size: 3.4 * MB,
          createdAt: ago(90_000),
        },
      ]
    : [],
)
get(`${S}/databases`, (c) => {
  const s = at(c)
  return { items: dbs(s), limit: s.featureLimits.databases, hosts: [dbHost] }
})
on(`POST ${S}/databases`, (c) => {
  const s = at(c)
  const k = id()
  dbs(s).push({
    id: k,
    name: `s1_${c.b.name}`,
    username: `u_${k.slice(0, 6)}`,
    engine: 'mysql',
    hostName: dbHost.name,
    host: 'db.example.net',
    port: 3306,
    allowedHosts: c.b.allowedHosts ?? '%',
    size: 0,
    createdAt: ago(0),
  })
  log('server.database.create', s, { name: c.b.name })
  return { id: k }
})
on(`PATCH ${S}/databases/{databaseId}`, (c) => {
  Object.assign(find(dbs(at(c)), c.p.databaseId!), c.b)
})
on(`DELETE ${S}/databases/{databaseId}`, (c) => drop(dbs(at(c)), c.p.databaseId!))
get(`${S}/databases/{databaseId}/credentials`, (c) => {
  const d = find(dbs(at(c)), c.p.databaseId!)
  return {
    username: d.username,
    password: 'demo-password',
    url: `mysql://${d.username}:demo-password@${d.host}:${d.port}/${d.name}`,
  }
})
on(`POST ${S}/databases/{databaseId}/rotate`, () => ({ password: 'demo-new-password' }))
type Cell = string | number | null
const tables: Record<
  string,
  { schema: Result<'/servers/{serverId}/databases/{databaseId}/tables/{table}'>['schema']; rows: Cell[][] }
> = {
  luckperms_players: {
    schema: [
      { name: 'uuid', type: 'varchar(36)', nullable: false, key: true, default: null },
      { name: 'username', type: 'varchar(16)', nullable: false, key: false, default: null },
      { name: 'primary_group', type: 'varchar(36)', nullable: false, key: false, default: 'default' },
    ],
    rows: ['lena_builds', 'marek', 'yuki_', 'pixelfuchs', 'stonewall', 'noor'].map((n, i) => [
      `0f2d3c1e-7a55-4c1f-9a52-2f0c8f1f7b${i + 10}`,
      n,
      i ? (i < 3 ? 'mod' : 'default') : 'admin',
    ]),
  },
  luckperms_groups: {
    schema: [{ name: 'name', type: 'varchar(36)', nullable: false, key: true, default: null }],
    rows: [['admin'], ['default'], ['mod']],
  },
}
const answerSql = (sql: string) => {
  const name = /from\s+[`"]?(\w+)/i.exec(sql)?.[1] ?? ''
  const x = tables[name]
  if (!/^\s*select/i.test(sql)) throw unavailable()
  if (!x) throw new Fail(422, 'query_failed', { message: `Table '${name}' doesn't exist` })
  return { columns: x.schema.map((y) => y.name), rows: x.rows, affected: null, truncated: false, ms: 1 }
}
get(`${S}/databases/{databaseId}/tables`, () =>
  Object.entries(tables).map(([name, x]) => ({ name, rows: x.rows.length, size: 16_384, view: false })),
)
get(`${S}/databases/{databaseId}/tables/{table}`, (c) => {
  const x = tables[c.p.table!]
  if (!x) throw new Fail(404, 'not_found')
  return {
    columns: x.schema.map((y) => y.name),
    rows: x.rows,
    affected: null,
    truncated: false,
    ms: 1,
    schema: x.schema,
    total: x.rows.length,
  }
})
on(`POST ${S}/databases/{databaseId}/tables/{table}/rows`, (c) => {
  const x = tables[c.p.table!]!
  const cols = x.schema.map((y) => y.name)
  const hit = (r: Cell[]) => Object.entries(c.b.key ?? {}).every(([k, v]) => r[cols.indexOf(k)] === v)
  if (c.b.op === 'insert') x.rows.push(cols.map((k) => c.b.values[k] ?? null))
  else if (c.b.op === 'delete') x.rows = x.rows.filter((r) => !hit(r))
  else
    for (const r of x.rows)
      if (hit(r)) for (const [k, v] of Object.entries(c.b.values)) r[cols.indexOf(k)] = v as Cell
})
on(`POST ${S}/databases/{databaseId}/query`, (c) => answerSql(c.b.sql))

// ── Automations ───────────────────────────────────────────────────────────────
type Auto = Item<Result<'/servers/{serverId}/automations'>>
const act = (action: object) => ({ action, continueOnError: false, retries: 0 })
const nightly = {
  triggers: [{ type: 'cron', expression: '0 4 * * *' }],
  match: 'all',
  conditions: [],
  actions: [act({ type: 'backup', name: 'Nightly backup', ignore: ['logs/**'] })],
}
const restart = {
  triggers: [{ type: 'cron', expression: '55 4 * * *', onlyWhenOnline: true }],
  match: 'all',
  conditions: [],
  actions: [
    act({ type: 'command', command: 'say Restart in 5 minutes' }),
    act({ type: 'delay', seconds: 300 }),
    act({ type: 'power', action: 'restart' }),
  ],
}
const tomorrow = (h: number, m = 0) => {
  const d = new Date()
  d.setHours(h, m, 0, 0)
  if (d.getTime() < Date.now()) d.setDate(d.getDate() + 1)
  return d.toISOString()
}
const autos = per((s): Auto[] =>
  s === survival
    ? [
        {
          id: id(),
          name: 'Nightly backup',
          enabled: true,
          timezone: 'Europe/Berlin',
          graph: nightly,
          nextRunAt: tomorrow(4),
          lastRunAt: ago(700),
          lastStatus: 'succeeded',
          hasHook: false,
          createdAt: ago(90_000),
        },
        {
          id: id(),
          name: 'Daily restart with a warning',
          enabled: true,
          timezone: 'Europe/Berlin',
          graph: restart,
          nextRunAt: tomorrow(4, 55),
          lastRunAt: ago(645),
          lastStatus: 'succeeded',
          hasHook: false,
          createdAt: ago(80_000),
        },
      ]
    : [],
)
type Run = Item<Result<'/servers/{serverId}/automations/{automationId}/runs'>>
const runs = new Map<string, Run[]>()
const runsOf = (a: Auto): Run[] => {
  let l = runs.get(a.id)
  if (!l) {
    l = a.lastRunAt
      ? [700, 2140, 3580].map((m) => ({
          id: id(),
          trigger: { type: 'cron' },
          status: 'succeeded',
          steps: (a.graph as any).actions.map((x: any) => ({ type: x.action.type, status: 'succeeded' })),
          startedAt: ago(m),
          finishedAt: ago(m - 1),
        }))
      : []
    runs.set(a.id, l)
  }
  return l
}
get(`${S}/automations`, (c) => autos(at(c)))
get(`${S}/automations/templates`, (c) => [
  { id: 'daily_restart', graph: { ...restart, actions: [act({ type: 'power', action: 'restart' })] } },
  ...(at(c).image.players ? [{ id: 'restart_with_warning', game: 'minecraft', graph: restart }] : []),
])
get(`${S}/automations/{automationId}/runs`, (c) => page(runsOf(find(autos(at(c)), c.p.automationId!)), c.q))
on(`POST ${S}/automations`, (c) => {
  const s = at(c)
  const k = id()
  autos(s).push({
    id: k,
    name: c.b.name,
    enabled: c.b.enabled ?? true,
    timezone: c.b.timezone ?? 'UTC',
    graph: c.b.graph,
    nextRunAt: null,
    lastRunAt: null,
    lastStatus: null,
    hasHook: false,
    createdAt: ago(0),
  })
  log('server.automation.create', s, { name: c.b.name })
  return { id: k }
})
const change = (c: any) => {
  Object.assign(find(autos(at(c)), c.p.automationId), c.b)
}
on(`PUT ${S}/automations/{automationId}`, change)
on(`PATCH ${S}/automations/{automationId}`, change)
on(`DELETE ${S}/automations/{automationId}`, (c) => drop(autos(at(c)), c.p.automationId!))
on(`POST ${S}/automations/{automationId}/hook`, (c) => {
  find(autos(at(c)), c.p.automationId!).hasHook = true
  return { url: `${location.origin}/hooks/demo` }
})
on(`POST ${S}/automations/{automationId}/run`, (c) => {
  const s = at(c)
  const a = find(autos(s), c.p.automationId!)
  const r: Run = {
    id: id(),
    trigger: { type: 'manual' },
    status: 'running',
    steps: [],
    startedAt: ago(0),
    finishedAt: null,
  }
  runsOf(a).unshift(r)
  setTimeout(() => {
    Object.assign(r, {
      status: 'succeeded',
      finishedAt: ago(0),
      steps: (a.graph as any).actions.map((x: any) => ({ type: x.action.type, status: 'succeeded' })),
    })
    a.lastRunAt = ago(0)
    a.lastStatus = 'succeeded'
    publish(`server:${s.id}`, 'automation', {})
  }, 1500)
  return { runId: r.id }
})

// ── The rest ──────────────────────────────────────────────────────────────────
get(`${S}/mounts`, (c) =>
  at(c) === survival
    ? [
        {
          id: id(),
          name: 'Shared schematics',
          description: 'Building plans for all servers',
          target: '/home/container/schematics',
          readOnly: true,
          userMountable: true,
          mounted: true,
        },
      ]
    : [],
)
on(`PUT ${S}/mounts/{mountId}`, () => {
  throw unavailable()
})
const saved = per(
  (s): Result<'/servers/{serverId}/commands'> =>
    s === survival
      ? [
          { id: id(), name: 'Save the world', command: 'save-all' },
          { id: id(), name: 'Morning', command: 'time set day' },
        ]
      : [],
)
get(`${S}/commands`, (c) => saved(at(c)))
on(`PUT ${S}/commands`, (c) => {
  const l = saved(at(c))
  l.splice(0, l.length, ...c.b.commands.map((x: any) => ({ ...x, id: id() })))
})
const git = new Map<string, Result<'/servers/{serverId}/git'>['link']>([
  [
    servers[4]!.id,
    {
      url: 'https://git.example.com/lena/bot.git',
      branch: 'main',
      subfolder: '',
      target: '',
      username: '',
      conflict: 'overwrite',
      ignore: ['.env'],
      restart: true,
      backup: true,
      hasSecret: false,
      hookUrl: null,
    },
  ],
])
const deploy = (message: string, minutes: number): Item<Result<'/servers/{serverId}/git/deploys'>> => ({
  id: id(),
  jobId: null,
  commit: id().replaceAll('-', '') + '9a1c3e7f',
  message,
  author: 'Lena',
  status: 'succeeded',
  source: 'webhook',
  result: { added: 1, changed: 3, deleted: 0 },
  createdAt: ago(minutes),
})
const deploys = per((s) =>
  git.has(s.id) ? [deploy('Add the poll command', 400), deploy('Update discord.js', 5200)] : [],
)
get(`${S}/git`, (c) => ({ link: git.get(at(c).id) ?? null }))
on(`PUT ${S}/git`, (c) => {
  git.set(at(c).id, {
    branch: 'main',
    subfolder: '',
    target: '',
    username: '',
    conflict: 'keep',
    ignore: [],
    restart: false,
    backup: true,
    hookUrl: null,
    ...c.b,
    hasSecret: !!c.b.secret,
  })
})
on(`DELETE ${S}/git`, (c) => {
  git.delete(at(c).id)
})
get(`${S}/git/deploys`, (c) => page(deploys(at(c)), c.q))
on(`POST ${S}/git/deploy`, (c) => {
  const s = at(c)
  const d = deploy('Fix the rank command', 0)
  d.source = 'manual'
  d.status = 'running'
  deploys(s).unshift(d)
  return {
    id: d.id,
    jobId: job('git.deploy', s, {
      phases: ['connecting', 'downloading', 'deploying'],
      done: () => {
        d.status = 'succeeded'
      },
    }),
  }
})
on(`POST ${S}/console/share`, () => {
  throw unavailable()
})
/** Webhooks have the same shape for one server and for the whole panel. */
export function hooks(root: '/servers/{serverId}/webhooks' | '/admin/webhooks', events: string[]) {
  type Hook = Result<'/admin/webhooks'>['items'][number]
  const lists = new Map<string, Hook[]>()
  const list = (c: any) => {
    const k = c.p.serverId ?? ''
    let l = lists.get(k)
    if (!l) {
      l = k
        ? []
        : [
            {
              id: id(),
              name: 'Status bot',
              url: 'https://hooks.example.com/airlink',
              events: ['node.offline', 'node.online', 'server.crash'],
              enabled: true,
              failures: 0,
              disabledReason: null,
              createdAt: ago(50_000),
            },
          ]
      lists.set(k, l)
    }
    return l
  }
  const sent = (event: string, minutes: number, status = 200) => ({
    id: id(),
    event,
    status: status === 200 ? 'succeeded' : 'failed',
    attempts: 1,
    responseStatus: status,
    responseBody: 'ok',
    error: null,
    payload: { event, createdAt: ago(minutes) },
    createdAt: ago(minutes),
    finishedAt: ago(minutes),
  })
  const log = [sent('server.crash', 5100), sent('node.online', 9000)]
  get(root as '/admin/webhooks', (c) => ({ items: list(c), events }))
  on(`POST ${root}`, (c) => {
    const k = id()
    list(c).push({
      id: k,
      name: c.b.name,
      url: c.b.url,
      events: c.b.events,
      enabled: true,
      failures: 0,
      disabledReason: null,
      createdAt: ago(0),
    })
    return { id: k, secret: 'whsec_demo' }
  })
  on(`PATCH ${root}/{webhookId}`, (c) => {
    Object.assign(find(list(c), c.p.webhookId!), c.b)
  })
  on(`DELETE ${root}/{webhookId}`, (c) => drop(list(c), c.p.webhookId!))
  get(`${root}/{webhookId}/deliveries` as '/admin/webhooks/{webhookId}/deliveries', (c) => page(log, c.q))
  on(`POST ${root}/{webhookId}/test`, () => {
    const d = sent('test', 0)
    log.unshift(d)
    return { deliveryId: d.id }
  })
}
hooks('/servers/{serverId}/webhooks', [
  'server.installed',
  'server.state',
  'server.crash',
  'server.suspended',
  'server.unsuspended',
  'server.player',
  'backup.succeeded',
  'backup.failed',
  'job.succeeded',
  'job.failed',
])

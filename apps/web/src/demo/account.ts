import { adminPermissions, serverPermissions } from '@airlink/schemas/permissions'
import type { Item, Result } from '../lib/api.ts'
import { ago, drop, Fail, find, get, id, on, page, publish, unavailable } from './core.ts'
import { setMine, setOwn } from './pictures.ts'
import { activity, admin, notify, self, servers, survival, users, yuki } from './world.ts'

const everything = Object.keys(adminPermissions)
const me: Result<'/account'> = {
  id: self.id,
  email: self.email,
  username: self.username,
  locale: localStorage.getItem('airlink.locale') ?? (navigator.language.startsWith('de') ? 'de' : 'en'),
  timezone: '',
  preferences: {},
  quota: { ...self.quota },
  hasPassword: true,
  totp: false,
  passkeys: 1,
  recoveryCodesLeft: 0,
  confirmWith: [],
  twoFactorRequired: false,
  passwordChangeRequired: false,
  elevated: true,
  impersonator: null,
  adminPermissions: admin ? everything : [],
  grantable: admin ? [...everything, ...Object.keys(serverPermissions)] : [],
  createdAt: self.createdAt,
}
let signedIn = true
get('/account', () => {
  if (!signedIn) throw new Fail(401, 'unauthenticated')
  return me
})
on('PATCH /account', (c) => {
  const { preferences, ...rest } = c.b
  Object.assign(me, rest)
  me.preferences = { ...me.preferences, ...preferences }
})
const name = 'Airlink Demo'
const legal = { terms: '', privacy: '', imprint: '' }
const branding = { logoUrl: '', faviconUrl: '', brandColor: '', loginBackground: '', footer: true }
get('/auth/config', () => ({
  name,
  version: '3.0.0',
  setupRequired: false,
  registration: true,
  passkeys: true,
  locales: ['de', 'en'],
  locale: 'en',
  safeMode: false,
  captcha: null,
  branding,
  legal,
  providers: [{ slug: 'discord', name: 'Discord', kind: 'discord' }],
  features: {},
  selfService: true,
  statusPage: true,
  theme: '',
}))
on('GET /appearance', () => ({
  name,
  locale: 'en',
  timezone: '',
  legal,
  branding,
  registration: true,
  captcha: null,
  features: {},
  statuspage: true,
  selfService: true,
  logSharing: false,
  safeMode: false,
  theme: null,
  plugins: [],
}))
on('POST /auth/login', () => {
  signedIn = true
  return { status: 'ok' }
})
on('POST /auth/register', () => {
  signedIn = true
  return { status: 'ok' }
})
on('POST /auth/logout', () => {
  signedIn = false
})
on('POST /auth/elevate', () => {})
on('POST /auth/password/forgot', () => {})
on('POST /extensions/report', () => {})

const browser = /Firefox/.test(navigator.userAgent)
  ? 'Firefox'
  : /Edg/.test(navigator.userAgent)
    ? 'Edge'
    : /Chrome/.test(navigator.userAgent)
      ? 'Chrome'
      : 'Safari'
const sessions: Result<'/account/sessions'> = [
  {
    id: id(),
    device: browser,
    ip: '198.51.100.24',
    location: 'DE',
    current: true,
    impersonation: false,
    lastUsedAt: ago(0),
    createdAt: ago(3000),
  },
  {
    id: id(),
    device: 'Safari on iPhone',
    ip: '198.51.100.90',
    location: 'DE',
    current: false,
    impersonation: false,
    lastUsedAt: ago(400),
    createdAt: ago(20_000),
  },
]
get('/account/sessions', () => sessions)
on('DELETE /account/sessions/{id}', (c) => drop(sessions, c.p.id!))
on('DELETE /account/sessions', () => {
  sessions.splice(1)
})
const passkeys: Result<'/account/passkeys'> = [
  { id: id(), name: 'Laptop', lastUsedAt: ago(3000), createdAt: ago(90_000) },
]
get('/account/passkeys', () => passkeys)
on('DELETE /account/passkeys/{id}', (c) => {
  drop(passkeys, c.p.id!)
  me.passkeys = passkeys.length
})
const keys: Result<'/account/api-keys'> = [
  {
    id: id(),
    name: 'Status page',
    prefix: 'alk_7Fq2',
    scopes: ['server.console.read'],
    ipAllow: [],
    mcp: false,
    expiresAt: null,
    lastUsedAt: ago(5),
    lastUsedIp: '198.51.100.7',
    createdAt: ago(50_000),
  },
]
get('/account/api-keys', () => keys)
on('POST /account/api-keys', (c) => {
  const k = id()
  keys.push({
    id: k,
    name: c.b.name,
    prefix: 'alk_demo',
    scopes: c.b.scopes,
    ipAllow: c.b.ipAllow ?? [],
    mcp: !!c.b.mcp,
    expiresAt: c.b.expiresAt ?? null,
    lastUsedAt: null,
    lastUsedIp: null,
    createdAt: ago(0),
  })
  return { id: k, key: 'alk_demo_this-key-does-nothing' }
})
on('DELETE /account/api-keys/{id}', (c) => drop(keys, c.p.id!))
const ssh: Result<'/account/ssh-keys'> = [
  {
    id: id(),
    name: 'Laptop',
    fingerprint: 'SHA256:Qm9r2b1c8bq0y7u3n5kXbL5d8ZfVtT0aHcJwRs1eYpM',
    lastUsedAt: ago(9000),
    createdAt: ago(90_000),
  },
]
get('/account/ssh-keys', () => ssh)
on('POST /account/ssh-keys', (c) => {
  if (!/^(ssh-|ecdsa-|sk-)/.test(c.b.publicKey)) throw new Fail(422, 'invalid_ssh_key')
  const k = id()
  ssh.push({
    id: k,
    name: c.b.name || 'Key',
    fingerprint: 'SHA256:demo',
    lastUsedAt: null,
    createdAt: ago(0),
  })
  return { id: k, fingerprint: 'SHA256:demo' }
})
on('DELETE /account/ssh-keys/{id}', (c) => drop(ssh, c.p.id!))
get('/account/identities', () => [])
get('/account/activity', (c) =>
  page(
    activity.filter((a) => a.actorId === self.id),
    c.q,
  ),
)
get('/account/approvals', () => [])
const folders: Result<'/account/folders'> = []
get('/account/folders', () => folders)
on('POST /account/folders', (c) => {
  const k = id()
  folders.push({ id: k, name: c.b.name, color: c.b.color ?? '', position: folders.length })
  return { id: k }
})
on('PATCH /account/folders/{folderId}', (c) => {
  Object.assign(find(folders, c.p.folderId!), c.b)
})
on('DELETE /account/folders/{folderId}', (c) => {
  drop(folders, c.p.folderId!)
  for (const s of servers) if ((s.prefs as any).folderId === c.p.folderId) (s.prefs as any).folderId = null
})
get('/server-templates', () => [])

// ── Channels ──────────────────────────────────────────────────────────────────
export function channels(root: '/notifications/channels' | '/admin/notification-channels') {
  const list: Result<'/notifications/channels'> = [
    {
      id: id(),
      kind: 'email',
      name: self.email,
      kinds: ['server.crash', 'backup.failed'],
      enabled: true,
      lastError: null,
    },
  ]
  get(root, () => list)
  on(`POST ${root}`, (c) => {
    if (c.b.channel.kind === 'push') throw unavailable()
    const k = id()
    list.push({
      id: k,
      kind: c.b.channel.kind,
      name: c.b.name,
      kinds: c.b.kinds ?? [],
      enabled: true,
      lastError: null,
    })
    return { id: k }
  })
  on(`PATCH ${root}/{channelId}`, (c) => {
    Object.assign(find(list, c.p.channelId!), c.b)
  })
  on(`DELETE ${root}/{channelId}`, (c) => drop(list, c.p.channelId!))
}
channels('/notifications/channels')

// ── Support ───────────────────────────────────────────────────────────────────
export const categories: Result<'/tickets/categories'> = [
  { id: id(), name: 'Technical', description: 'Something does not work', position: 0 },
  { id: id(), name: 'Account', description: 'Sign-in and profile', position: 1 },
]
type Ticket = Result<'/tickets/{ticketId}'>
const message = (
  author: { id: string; username: string },
  body: string,
  minutes: number,
  staff = false,
  internal = false,
) => ({
  id: id(),
  author: { id: author.id, username: author.username },
  body,
  internal,
  staff,
  createdAt: ago(minutes),
  attachments: [],
})
const lena = users[0]!
const tickets: Ticket[] = [
  {
    id: id(),
    number: 1042,
    subject: 'Lag spikes in the evening',
    status: 'open',
    priority: 'normal',
    category: { id: categories[0]!.id, name: 'Technical' },
    server: { id: survival.id, name: 'Survival' },
    user: { id: lena.id, username: 'lena' },
    assignee: { id: yuki.id, username: 'yuki' },
    createdAt: ago(3000),
    updatedAt: ago(130),
    grants: [],
    messages: [
      message(
        lena,
        'Every evening around eight the server stutters for a few seconds. TPS drops to **14**.',
        3000,
      ),
      message(
        yuki,
        'Autosave and the backup run at the same time then. I moved the backup to four in the morning. Can you check again today?',
        2900,
        true,
      ),
      message(yuki, 'Disk latency on fra-1 looks normal.', 2890, true, true),
      message(lena, 'Much better, thank you!', 130),
    ],
  },
  {
    id: id(),
    number: 1039,
    subject: 'Change my email address',
    status: 'closed',
    priority: 'low',
    category: { id: categories[1]!.id, name: 'Account' },
    server: null,
    user: { id: lena.id, username: 'lena' },
    assignee: null,
    createdAt: ago(30_000),
    updatedAt: ago(29_000),
    grants: [],
    messages: [
      message(lena, 'How do I change my email address?', 30_000),
      message(yuki, 'Under Account → Profile.', 29_000, true),
    ],
  },
  {
    id: id(),
    number: 1044,
    subject: 'Can I get more memory?',
    status: 'open',
    priority: 'high',
    category: null,
    server: { id: servers[8]!.id, name: servers[8]!.name },
    user: { id: users[5]!.id, username: users[5]!.username },
    assignee: null,
    createdAt: ago(90),
    updatedAt: ago(90),
    grants: [
      {
        id: id(),
        serverId: servers[8]!.id,
        server: servers[8]!.name,
        permissions: [
          'server.activity.read',
          'server.console.read',
          'server.files.read',
          'server.startup.read',
        ],
        expiresAt: ago(-1400),
      },
    ],
    messages: [
      {
        ...message(users[5]!, 'We are planning an event with 60 players on Saturday.', 90),
        attachments: [
          {
            id: id(),
            name: 'plan.txt',
            mime: 'text/plain',
            size: 1200,
            scan: { at: ago(90), sha256: '0'.repeat(64), partial: false, findings: [], virustotal: null },
          },
          {
            id: id(),
            name: 'FreeRam.jar',
            mime: 'application/java-archive',
            size: 48_200,
            scan: {
              at: ago(90),
              sha256: '1'.repeat(64),
              partial: false,
              findings: [
                {
                  rule: 'miner_pool',
                  severity: 'critical',
                  match: 'stratum+tcp://',
                  inner: 'a/Loader.class',
                },
              ],
              virustotal: null,
            },
          },
        ],
      },
    ],
  },
]
const mine = (t: Ticket) => admin || t.user.id === self.id
get('/tickets', (c) => {
  const all = c.q.get('scope') === 'all' && admin
  const word = (c.q.get('search') ?? '').toLowerCase()
  const l = tickets
    .filter(
      (t) =>
        (all || t.user.id === self.id) &&
        (!c.q.get('status') || t.status === c.q.get('status')) &&
        (!word || `${t.subject} ${t.number} ${t.user.username}`.toLowerCase().includes(word)) &&
        (c.q.get('assignee') === 'me'
          ? t.assignee?.id === self.id
          : c.q.get('assignee') === 'none'
            ? !t.assignee
            : true),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return page(
    l.map(({ messages: _m, grants: _g, ...t }): Item<Result<'/tickets'>> => t),
    c.q,
  )
})
get('/tickets/{ticketId}', (c) => {
  const t = find(tickets, c.p.ticketId!)
  if (!mine(t)) throw new Fail(404, 'not_found')
  return {
    ...t,
    messages: t.messages
      .filter((m) => admin || !m.internal)
      .map((m) => (admin ? m : { ...m, attachments: m.attachments.map(({ scan: _s, ...f }) => f) })),
  }
})
get('/tickets/categories', () => categories)
on('POST /tickets', (c) => {
  const k = id()
  const s = servers.find((x) => x.id === c.b.serverId)
  const g = categories.find((x) => x.id === c.b.categoryId)
  tickets.push({
    id: k,
    number: 1045 + tickets.length,
    subject: c.b.subject,
    status: 'open',
    priority: c.b.priority ?? 'normal',
    category: g ? { id: g.id, name: g.name } : null,
    server: s ? { id: s.id, name: s.name } : null,
    user: { id: self.id, username: self.username },
    assignee: null,
    createdAt: ago(0),
    updatedAt: ago(0),
    grants: [],
    messages: [message(self, c.b.body, 0)],
  })
  return { id: k }
})
on(
  'POST /tickets/{ticketId}/attachments/{attachmentId}/scan',
  (c) =>
    find(
      find(tickets, c.p.ticketId!).messages.flatMap((m) => m.attachments),
      c.p.attachmentId!,
    ).scan!,
)
on('POST /tickets/{ticketId}/messages', (c) => {
  const t = find(tickets, c.p.ticketId!)
  const m = message(self, c.b.body, 0, admin, !!c.b.internal)
  t.messages.push(m)
  t.status = 'open'
  t.updatedAt = ago(0)
  if (!admin)
    setTimeout(() => {
      t.messages.push(
        message(
          yuki,
          'Thanks for your message! In the demo, nobody reads tickets, but on a real panel the team would answer here.',
          0,
          true,
        ),
      )
      t.updatedAt = ago(0)
      notify(
        'ticket.reply',
        'info',
        { subject: t.subject, author: 'yuki', number: t.number },
        `/tickets/${t.id}`,
      )
      publish(`user:${self.id}`, 'ticket', {})
    }, 4000)
  return { id: m.id }
})
on('PATCH /tickets/{ticketId}', (c) => {
  const t = find(tickets, c.p.ticketId!)
  if (c.b.status) t.status = c.b.status
  if (c.b.priority) t.priority = c.b.priority
  if ('assigneeId' in c.b) {
    const u = users.find((x) => x.id === c.b.assigneeId)
    t.assignee = u ? { id: u.id, username: u.username } : null
  }
  if ('categoryId' in c.b) {
    const g = categories.find((x) => x.id === c.b.categoryId)
    t.category = g ? { id: g.id, name: g.name } : null
  }
  t.updatedAt = ago(0)
})
export const openTickets = () => tickets.filter((t) => t.status === 'open').length

// ── News and status ───────────────────────────────────────────────────────────
export const news: Result<'/admin/announcements'> = [
  {
    id: id(),
    title: 'Maintenance on Sunday',
    body: 'fra-1 restarts at 05:00 for a kernel update. Servers are back after a few minutes.',
    severity: 'info',
    audience: { type: 'all' },
    public: false,
    dismissible: true,
    startsAt: ago(100),
    endsAt: null,
  },
]
const hidden = new Set<string>()
get('/announcements', () => news.filter((n) => !hidden.has(n.id)))
on('POST /announcements/{announcementId}/dismiss', (c) => {
  hidden.add(c.p.announcementId!)
})
get('/assistant', () => ({
  available: false,
  auto: false,
  messages: null,
  waiting: 0,
  models: [],
  usual: null,
}))
on('GET /account/export', () => ({ account: me }))
get('/notifications/push-key', () => {
  throw unavailable()
})

setMine(() => me.id)
on('PUT /account/avatar', (c) => setOwn(c.b.image))
on('DELETE /account/avatar', () => setOwn(null))
on('POST /account/pictures', (c) => ({ url: c.b.image }))

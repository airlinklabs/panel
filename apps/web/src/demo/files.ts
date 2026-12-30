import type { Entry } from '../lib/files.ts'
import { type Call, Fail, GB, id, MB, on, publish } from './core.ts'
import { job, log, one, type Server, self, survival } from './world.ts'

/** A file or folder. Large files only pretend to have their size. */
interface File {
  dir: boolean
  body: string | Blob
  size: number
  at: number
  mode: string
}
type Tree = Map<string, File>
const trees = new Map<string, Tree>()
const day = 86_400_000
const boot = Date.now()
const file = (body: string | Blob, size?: number, at = boot - 40 * day): File => ({
  dir: false,
  body,
  size: size ?? (typeof body === 'string' ? new Blob([body]).size : body.size),
  at,
  mode: '644',
})
const folder = (at = boot - 60 * day): File => ({ dir: true, body: '', size: 0, at, mode: '755' })
const props = (s: Server) =>
  `#Minecraft server properties\naccepts-transfers=false\nallow-flight=false\ndifficulty=hard\nenable-rcon=false\nenforce-secure-profile=true\nenforce-whitelist=true\ngamemode=survival\nhardcore=false\nlevel-name=world\nlevel-seed=-4172144997902289642\nmax-players=40\nmotd=\\u00a7a\\u00a7lSurvival \\u00a7r\\u00a77\\u2013 since 2023\nonline-mode=true\npvp=true\nresource-pack=\nserver-port=${s.address?.port}\nsimulation-distance=8\nspawn-protection=16\nview-distance=10\nwhite-list=true\n`
function seed(s: Server): Tree {
  const t: Tree = new Map()
  const put = (p: string, f: File) => {
    const parts = p.split('/')
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join('/')
      if (!t.has(d)) t.set(d, folder())
    }
    t.set(p, f)
  }
  if (s.image.name === 'Paper') {
    put('server.properties', file(props(s), undefined, boot - day))
    put('eula.txt', file('eula=true\n'))
    put('server.jar', file('', 52 * MB))
    put(
      'bukkit.yml',
      file(
        'settings:\n  allow-end: true\n  warn-on-overload: true\n  permissions-file: permissions.yml\n  query-plugins: true\nspawn-limits:\n  monsters: 70\n  animals: 10\nticks-per:\n  autosave: 6000\n',
      ),
    )
    put(
      'spigot.yml',
      file(
        'settings:\n  restart-on-crash: false\n  save-user-cache-on-stop-only: false\nworld-settings:\n  default:\n    view-distance: default\n    mob-spawn-range: 8\n',
      ),
    )
    put(
      'config/paper-global.yml',
      file(
        '# This is the global configuration file for Paper.\nproxies:\n  velocity:\n    enabled: false\n    online-mode: true\n    secret: ""\nwatchdog:\n  early-warning-delay: 10000\n',
      ),
    )
    put(
      'config/paper-world-defaults.yml',
      file(
        'chunks:\n  auto-save-interval: default\n  delay-chunk-unloads-by: 10s\nenvironment:\n  optimize-explosions: true\n',
      ),
    )
    put(
      'ops.json',
      file(
        '[\n  {\n    "uuid": "0f2d3c1e-7a55-4c1f-9a52-2f0c8f1f7b11",\n    "name": "lena_builds",\n    "level": 4\n  }\n]\n',
      ),
    )
    for (const [n, size] of [
      ['LuckPerms-Bukkit-5.5.17.jar', 1.4],
      ['Vault.jar', 0.1],
      ['EssentialsX-2.21.2.jar', 2.9],
      ['worldedit-bukkit-7.3.17.jar', 6.2],
      ['Chunky-Bukkit-1.4.40.jar', 0.6],
    ] as const)
      put(`plugins/${n}`, file('', size * MB))
    put('plugins/LuckPerms/config.yml', file('server: global\nstorage-method: h2\nsync-minutes: -1\n'))
    put(
      'plugins/Essentials/config.yml',
      file('ops-name-color: none\nnickname-prefix: "~"\nteleport-cooldown: 0\nteleport-delay: 3\n'),
    )
    for (const w of ['world', 'world_nether', 'world_the_end']) {
      put(`${w}/level.dat`, file('', 3100, boot - 600_000))
      for (let i = 0; i < 6; i++)
        put(`${w}/region/r.${i % 3}.${i > 2 ? -1 : 0}.mca`, file('', (3 + i * 2.3) * MB, boot - i * 900_000))
    }
    put(
      'logs/latest.log',
      file('[12:00:01 INFO]: Starting minecraft server version 1.21.11\n', undefined, boot),
    )
    for (let i = 1; i < 9; i++)
      put(
        `logs/${new Date(boot - i * day).toISOString().slice(0, 10)}-1.log.gz`,
        file('', 80_000 + i * 9000, boot - i * day),
      )
    put(
      'README.md',
      file(
        '# Survival\n\nNotes for the team:\n\n- **Backups** run every night at four.\n- Ask before you add a plugin.\n- The nether resets on the first of each month.\n',
      ),
    )
  } else if (s.image.name === 'Node.js') {
    put(
      'index.js',
      file(
        "import { Client } from 'discord.js'\n\nconst client = new Client({ intents: ['Guilds'] })\nclient.once('ready', () => console.log(`Signed in as ${client.user.tag}`))\nclient.login(process.env.TOKEN)\n",
      ),
    )
    put(
      'package.json',
      file(
        '{\n  "name": "bot",\n  "type": "module",\n  "scripts": { "start": "node index.js" },\n  "dependencies": { "discord.js": "^14.25.0" }\n}\n',
      ),
    )
  } else if (s.image.name === 'Velocity') {
    put(
      'velocity.toml',
      file(
        'config-version = "2.7"\nbind = "0.0.0.0:25565"\nmotd = "<gold>Our network"\nshow-max-players = 100\nonline-mode = true\n\n[servers]\nsurvival = "10.0.0.4:25565"\ncreative = "10.0.0.5:25565"\ntry = ["survival"]\n',
      ),
    )
    put('velocity.jar', file('', 19 * MB))
    put('plugins/ViaVersion-5.6.0.jar', file('', 5 * MB))
  } else {
    put('start.sh', file('#!/bin/bash\nexec ./server\n'))
    put('saves/world.db', file('', 38 * MB))
    put('adminlist.txt', file('// One admin per line\n'))
  }
  return t
}
export const tree = (serverId: string): Tree => {
  let t = trees.get(serverId)
  if (!t) {
    const s = one(serverId)
    if (!s) throw new Fail(404, 'not_found')
    t = seed(s)
    trees.set(serverId, t)
  }
  return t
}
export const text = (serverId: string, path: string) => {
  const f = tree(serverId).get(path)
  return f && typeof f.body === 'string' ? f.body : ''
}
const clean = (p = '') => p.replace(/^\/+|\/+$/g, '')
const under = (t: Tree, p: string) => [...t].filter(([k]) => k === p || k.startsWith(`${p}/`))
const isIn = (dir: string, p: string) =>
  dir ? p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/') : !p.includes('/')
const etag = (f: File) => `"${f.at.toString(36)}-${f.size}"`
const entry = (p: string, f: File): Entry => ({
  name: p.split('/').at(-1) ?? '',
  kind: f.dir ? 'dir' : 'file',
  size: f.size,
  mode: f.mode,
  modified: f.at,
  target: null,
  etag: etag(f),
})
const need = (t: Tree, p: string) => {
  const f = t.get(p)
  if (!f) throw new Fail(404, 'file_not_found', { path: p })
  return f
}
const old: { serverId: string; id: string; path: string; body: string; size: number; at: number }[] = [
  {
    serverId: survival.id,
    id: id(),
    path: 'server.properties',
    body: props(survival).replace('view-distance=10', 'view-distance=16'),
    size: 640,
    at: Math.floor((boot - day) / 1000),
  },
]
const bin: {
  serverId: string
  id: string
  path: string
  items: [string, File][]
  size: number
  kind: string
  at: number
}[] = []
export function write(serverId: string, path: string, body: string | Blob) {
  const t = tree(serverId)
  const parts = path.split('/')
  for (let i = 1; i < parts.length; i++) {
    const d = parts.slice(0, i).join('/')
    if (!t.has(d)) t.set(d, folder(Date.now()))
  }
  const was = t.get(path)
  if (was && typeof was.body === 'string' && was.body)
    old.unshift({
      serverId,
      id: id(),
      path,
      body: was.body,
      size: was.size,
      at: Math.floor(Date.now() / 1000),
    })
  t.set(path, file(body, undefined, Date.now()))
  publish(`server:${serverId}`, 'files', { path })
}
export function remove(serverId: string, path: string, permanent = false) {
  const t = tree(serverId)
  const items = under(t, path)
  if (!items.length) throw new Fail(404, 'file_not_found', { path })
  for (const [k] of items) t.delete(k)
  if (permanent) return null
  const x = {
    serverId,
    id: id(),
    path,
    items,
    size: items.reduce((n, [, f]) => n + f.size, 0),
    kind: items[0]![1].dir ? 'dir' : 'file',
    at: Math.floor(Date.now() / 1000),
  }
  bin.unshift(x)
  return x.id
}
export const rename = (serverId: string, from: string, to: string) => {
  const t = tree(serverId)
  for (const [k, f] of under(t, from)) {
    t.delete(k)
    t.set(to + k.slice(from.length), f)
  }
}
const copyOf = (t: Tree, from: string, to: string) => {
  for (const [k, f] of under(t, from)) t.set(to + k.slice(from.length), { ...f, at: Date.now() })
}
const at = (root: string | undefined, p: string) => clean([root, p].filter(Boolean).join('/'))
const S = '/servers/{serverId}/files'
const ref = (c: Call) => tree(c.p.serverId!)
const changed = (s: string) => publish(`server:${s}`, 'files', {})

on(`GET ${S}`, (c) => {
  const t = ref(c)
  const p = clean(c.q.get('path') ?? '')
  if (p && !need(t, p).dir) throw new Fail(409, 'not_a_folder')
  const s = one(c.p.serverId!)!
  return {
    entries: [...t].filter(([k]) => isIn(p, k)).map(([k, f]) => entry(k, f)),
    disk: { used: 3.1 * GB, limit: s.limits.disk },
  }
})
on(`GET ${S}/stat`, (c) => {
  const p = clean(c.q.get('path') ?? '')
  return entry(p, need(ref(c), p))
})
on(`GET ${S}/size`, (c) => {
  const l = under(ref(c), clean(c.q.get('path') ?? ''))
  return { bytes: l.reduce((n, [, f]) => n + f.size, 0), entries: l.length }
})
const content = (c: Call) => {
  const f = need(ref(c), clean(c.q.get('path') ?? ''))
  return new Response(f.body, {
    headers: {
      etag: etag(f),
      'content-type': typeof f.body === 'string' ? 'text/plain; charset=utf-8' : f.body.type,
    },
  })
}
on(`GET ${S}/content`, content)
on(`GET ${S}/download`, content)
on(`PUT ${S}/content`, (c) => {
  const p = clean(c.q.get('path') ?? '')
  write(c.p.serverId!, p, (c.raw as string) ?? '')
  log('server.files.write', one(c.p.serverId!)!, { path: p })
  return new Response(null, { status: 204, headers: { etag: etag(ref(c).get(p)!) } })
})
on(`POST ${S}/mkdir`, (c) => {
  const p = clean(c.b.path)
  if (ref(c).has(p)) throw new Fail(409, 'already_exists', { path: p })
  ref(c).set(p, folder(Date.now()))
  changed(c.p.serverId!)
})
on(`POST ${S}/move`, (c) => {
  const t = ref(c)
  for (const m of c.b.items) {
    const to = at(c.b.root, m.to)
    if (t.has(to) && !c.b.overwrite) throw new Fail(409, 'already_exists', { path: to })
  }
  for (const m of c.b.items) rename(c.p.serverId!, at(c.b.root, m.from), at(c.b.root, m.to))
  changed(c.p.serverId!)
})
on(`POST ${S}/chmod`, (c) => {
  for (const m of c.b.items) need(ref(c), at(c.b.root, m.path)).mode = m.mode
})
on(`POST ${S}/delete`, (c) => {
  const trash = c.b.paths
    .map((p: string) => remove(c.p.serverId!, at(c.b.root, p), c.b.permanent))
    .filter(Boolean)
  log('server.files.delete', one(c.p.serverId!)!, { paths: c.b.paths })
  changed(c.p.serverId!)
  return { trash }
})
on(`GET ${S}/trash`, (c) => ({
  items: bin
    .filter((x) => x.serverId === c.p.serverId)
    .map((x) => ({ id: x.id, path: x.path, size: x.size, kind: x.kind, deletedAt: x.at, userId: self.id })),
  retentionHours: 72,
}))
on(`POST ${S}/trash/restore`, (c) => {
  const paths: string[] = []
  for (const k of c.b.ids) {
    const i = bin.findIndex((x) => x.id === k)
    if (i < 0) continue
    const [x] = bin.splice(i, 1)
    for (const [p, f] of x!.items) ref(c).set(p, f)
    paths.push(x!.path)
  }
  changed(c.p.serverId!)
  return { paths }
})
on(`POST ${S}/trash/empty`, (c) => {
  for (let i = bin.length - 1; i >= 0; i--)
    if (bin[i]!.serverId === c.p.serverId && (!c.b.ids || c.b.ids.includes(bin[i]!.id))) bin.splice(i, 1)
})
on(`GET ${S}/versions`, (c) =>
  old
    .filter((x) => x.serverId === c.p.serverId && x.path === clean(c.q.get('path') ?? ''))
    .map((x) => ({ id: x.id, path: x.path, size: x.size, at: x.at, userId: self.id })),
)
on(`GET ${S}/versions/content`, (c) => new Response(old.find((x) => x.id === c.q.get('id'))?.body ?? ''))
on(`GET ${S}/search`, (c) => {
  const p = clean(c.q.get('root') ?? '')
  const word = (c.q.get('query') ?? c.q.get('q') ?? '').toLowerCase()
  const inside = c.q.get('content') === 'true' || c.q.get('content') === '1'
  const matches = [...ref(c)]
    .filter(([k]) => !p || k.startsWith(`${p}/`))
    .flatMap(([k, f]) => {
      if (!inside)
        return k.split('/').at(-1)!.toLowerCase().includes(word) ? [{ ...entry(k, f), path: k }] : []
      return typeof f.body === 'string'
        ? f.body
            .split('\n')
            .flatMap((l, i) =>
              l.toLowerCase().includes(word) ? [{ ...entry(k, f), path: k, line: i + 1, text: l }] : [],
            )
        : []
    })
  return { matches, truncated: false }
})
// Uploads really arrive, in the memory of the page.
const uploads = new Map<string, { path: string; size: number; parts: Blob[]; got: number }>()
on(`POST ${S}/uploads`, (c) => {
  const p = clean(c.b.path)
  if (ref(c).has(p) && !c.b.overwrite) throw new Fail(409, 'already_exists', { path: p })
  const k = id()
  uploads.set(k, { path: p, size: c.b.size, parts: [], got: 0 })
  if (!c.b.size) write(c.p.serverId!, p, '')
  return { id: k, offset: 0, chunkSize: 8 * MB, done: !c.b.size }
})
on(`PATCH ${S}/uploads/{upload}`, async (c) => {
  const u = uploads.get(c.p.upload!)!
  const b = c.raw as Blob
  u.parts.push(b)
  u.got += b.size
  const done = u.got >= u.size
  if (done) {
    const all = new Blob(u.parts)
    write(
      c.p.serverId!,
      u.path,
      all.size < MB && /\.(txt|ya?ml|json|properties|toml|md|js|cfg|conf|ini|log|sh)$/i.test(u.path)
        ? await all.text()
        : all,
    )
    uploads.delete(c.p.upload!)
  }
  return { offset: u.got, done }
})
on(`DELETE ${S}/uploads/{upload}`, (c) => {
  uploads.delete(c.p.upload!)
})
const later = (type: string, c: Call, done: () => void) => ({
  jobId: job(type, one(c.p.serverId!)!, {
    total: 40 * MB,
    unit: 'bytes',
    seconds: 2,
    done: () => {
      done()
      changed(c.p.serverId!)
    },
  }),
})
on(`POST ${S}/jobs/archive`, (c) =>
  later('files.archive', c, () => {
    ref(c).set(clean(c.b.target), file('', 12 * MB, Date.now()))
  }),
)
on(`POST ${S}/jobs/extract`, (c) =>
  later('files.extract', c, () => {
    ref(c).set(
      at(
        c.b.target,
        clean(c.b.path)
          .split('/')
          .at(-1)!
          .replace(/\.[a-z.]+$/i, ''),
      ),
      folder(Date.now()),
    )
  }),
)
on(`POST ${S}/jobs/copy`, (c) =>
  later('files.copy', c, () => {
    for (const p of c.b.paths) {
      const from = at(c.b.root, p)
      let to = at(c.b.target ?? c.b.root, p.split('/').at(-1))
      for (let i = 2; ref(c).has(to); i++) to = `${from}-${i}`
      copyOf(ref(c), from, to)
    }
  }),
)
on(`POST ${S}/jobs/fetch`, (c) =>
  later('files.fetch', c, () => {
    ref(c).set(
      at(c.b.target, new URL(c.b.url).pathname.split('/').at(-1) || 'download'),
      file('', 8 * MB, Date.now()),
    )
  }),
)
on(`POST ${S}/jobs/delete`, (c) =>
  later('files.delete', c, () => {
    for (const p of c.b.paths) remove(c.p.serverId!, at(c.b.root, p), c.b.permanent)
  }),
)
on('POST /servers/{serverId}/download-link', (c) => {
  const p = clean(c.b.path ?? '')
  const f = p ? ref(c).get(p) : null
  if (!f || f.dir || (typeof f.body === 'string' && !f.body)) throw new Fail(409, 'demo_unavailable')
  return { url: URL.createObjectURL(typeof f.body === 'string' ? new Blob([f.body]) : f.body) }
})

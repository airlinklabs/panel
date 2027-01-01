// Runs one plugin in its own process. It has no network, no file access outside its folder and no database password:
// everything goes through messages to the panel, which checks each request against the granted permissions.
import { pathToFileURL } from 'node:url'

const [, , entry, id] = process.argv
let seq = 0
const waiting = new Map()
const handlers = {
  route: new Map(),
  action: new Map(),
  job: new Map(),
  event: new Map(),
  cron: new Map(),
  guard: new Map(),
  uninstall: [],
}
const rpc = (method, ...args) =>
  new Promise((ok, no) => {
    const n = ++seq
    waiting.set(n, { ok, no })
    process.send({ t: 'call', n, method, args })
  })
const log =
  (level) =>
  (...a) =>
    process.send({
      t: 'log',
      level,
      text: a
        .map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))
        .join(' ')
        .slice(0, 4000),
    })
const add = (kind, key, fn, extra) => {
  handlers[kind].set(key, fn)
  process.send({ t: 'register', kind, key, ...extra })
}
const ctx = {
  id,
  log: { info: log('info'), warn: log('warn'), error: log('error') },
  api: async (method, path, body) => rpc('api', method, path, body),
  db: { query: (text, values = []) => rpc('db', text, values) },
  kv: {
    get: (key) => rpc('kvGet', key),
    set: (key, value) => rpc('kvSet', key, value),
    delete: (key) => rpc('kvSet', key, null),
  },
  fetch: (url, init = {}) => rpc('fetch', url, init),
  settings: () => rpc('settings'),
  daemon: (serverId, input) => rpc('daemon', serverId, input),
  notify: (userIds, message) => rpc('notify', userIds, message),
  enqueue: (name, input, options = {}) => rpc('enqueue', name, input, options),
  route: (method, path, options, fn) =>
    add('route', `${method} ${path}`, fn ?? options, {
      access: fn ? options.access : 'user',
      summary: fn ? options.summary : undefined,
      input: fn ? options.input : undefined,
    }),
  action: (name, fn) => add('action', name, fn),
  job: (name, fn) => add('job', name, fn),
  on: (event, fn) => add('event', event, fn),
  cron: (expression, fn) => add('cron', expression, fn),
  guard: (operation, fn) => add('guard', operation, fn),
  onUninstall: (fn) => handlers.uninstall.push(fn),
}
process.on('message', async (m) => {
  if (m.t === 'result') {
    const w = waiting.get(m.n)
    waiting.delete(m.n)
    if (m.error)
      w?.no(Object.assign(new Error(m.error.message), { code: m.error.code, status: m.error.status }))
    else w?.ok(m.value)
    return
  }
  if (m.t !== 'run') return
  try {
    const fn =
      m.kind === 'uninstall'
        ? async () => {
            for (const f of handlers.uninstall) await f()
          }
        : handlers[m.kind].get(m.key)
    process.send({ t: 'done', n: m.n, value: (await fn(...m.args)) ?? null })
  } catch (e) {
    process.send({
      t: 'done',
      n: m.n,
      error: { message: String(e?.message ?? e).slice(0, 2000), code: e?.code, status: e?.status },
    })
  }
})
process.on('disconnect', () => process.exit(0))
const mod = await import(pathToFileURL(entry).href)
await mod.default.setup(ctx)
process.send({ t: 'ready' })

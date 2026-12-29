import type { api, Result } from '../lib/api.ts'

/** The demo runs the real interface against this small panel in the browser. Nothing leaves the page, and a reload starts over. */
export class Fail extends Error {
  readonly status: number
  readonly params: object
  constructor(status: number, code: string, params: object = {}) {
    super(code)
    this.status = status
    this.params = params
  }
}
export const unavailable = () => new Fail(409, 'demo_unavailable')
export interface Call {
  p: Record<string, string>
  q: URLSearchParams
  b: any
  raw: string | Blob | ArrayBuffer | null
}
type Handler = (c: Call) => unknown
const routes: { method: string; rx: RegExp; keys: string[]; fn: Handler }[] = []
export function on(route: string, fn: Handler) {
  const [method, path] = route.split(' ') as [string, string]
  const keys: string[] = []
  routes.push({
    method,
    keys,
    fn,
    rx: new RegExp(
      `^${path.replace(/[.]/g, '\\.').replace(/\{(\w+)\}/g, (_, k) => {
        keys.push(k)
        return '([^/]+)'
      })}$`,
    ),
  })
}
/** Reads are checked against the types of the real API, so the demo cannot drift away from it. */
type Paths = Parameters<typeof api.get>[0]
export const get = <P extends Paths>(path: P, fn: (c: Call) => Result<P>) => on(`GET ${path}`, fn)

let made = 0
/** The same ids after every reload, so addresses and bookmarks into the demo keep working. */
export const id = () => {
  made++
  const h = Array.from({ length: 4 }, (_, i) =>
    Math.floor(noise(made * 7.13 + i * 101.7) * 0xffffffff)
      .toString(16)
      .padStart(8, '0'),
  ).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-7${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}`
}
/** ISO time, some minutes ago. Negative values are in the future. */
export const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
export const nextMonth = (now = new Date()) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString()
export const GB = 1024 ** 3
export const MB = 1024 ** 2
export const wave = (n: number, period: number, shift = 0) =>
  (Math.sin((n / period) * Math.PI * 2 + shift) + 1) / 2
export const noise = (n: number) => {
  const x = Math.sin(n * 12.9898) * 43758.5453
  return x - Math.floor(x)
}

// ── Live updates ──────────────────────────────────────────────────────────────
type Socket = { onmessage: ((e: { data: string }) => void) | null; topics: Set<string> }
const live = new Set<Socket>()
export const publish = (topic: string, type: string, data: unknown) => {
  for (const s of live)
    if (s.topics.has(topic)) s.onmessage?.({ data: JSON.stringify({ topic, type, data }) })
}
export type ConsoleHandler = (send: (m: object) => void) => { receive: (m: any) => void; close: () => void }
let consoleOf: (serverId: string) => ConsoleHandler = () => () => ({ receive() {}, close() {} })
export const setConsole = (f: typeof consoleOf) => {
  consoleOf = f
}

class DemoSocket {
  static readonly OPEN = 1
  readyState = 0
  topics = new Set<string>()
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  private side: ReturnType<ConsoleHandler> | null = null
  constructor(url: string | URL) {
    const path = new URL(url, location.href).pathname
    setTimeout(() => {
      if (this.readyState === 3) return
      this.readyState = 1
      this.onopen?.()
      const s = /servers\/([^/]+)\/console$/.exec(path)
      if (s)
        this.side = consoleOf(s[1]!)(
          (m) => this.readyState === 1 && this.onmessage?.({ data: JSON.stringify(m) }),
        )
      else live.add(this)
    }, 60)
  }
  send(t: string) {
    const m = JSON.parse(t)
    if (this.side) return this.side.receive(m)
    for (const x of m.subscribe ?? []) this.topics.add(x)
    for (const x of m.unsubscribe ?? []) this.topics.delete(x)
  }
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    live.delete(this)
    this.side?.close()
    this.onclose?.({ code: 1000 })
  }
}

// ── Requests ──────────────────────────────────────────────────────────────────
async function answer(path: string, init: RequestInit): Promise<Response> {
  const url = new URL(path, location.origin)
  const route = url.pathname.replace('/api/v1', '')
  const method = init.method ?? 'GET'
  await new Promise((r) => setTimeout(r, 25 + Math.random() * 60))
  init.signal?.throwIfAborted()
  const json = (status: number, x: unknown) =>
    new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } })
  // `/servers/images` before `/servers/{serverId}`
  const r = routes
    .filter((x) => x.method === method && x.rx.test(route))
    .sort((x, y) => x.keys.length - y.keys.length)[0]
  if (r) {
    const m = r.rx.exec(route)!
    const text = typeof init.body === 'string' ? init.body : ''
    const isJson = new Headers(init.headers).get('content-type') === 'application/json'
    try {
      const x = await r.fn({
        p: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)])),
        q: url.searchParams,
        b: isJson && text ? JSON.parse(text) : {},
        raw: (init.body as string | Blob | null) ?? null,
      })
      if (x instanceof Response) return x
      return x === undefined ? new Response(null, { status: 204 }) : json(200, x)
    } catch (e) {
      if (e instanceof Fail) return json(e.status, { code: e.message, params: e.params })
      console.error(method, route, e)
      return json(500, { code: 'internal', params: {} })
    }
  }
  // A real installation can do this. The demo says so instead of pretending.
  if (method === 'GET') console.warn(`demo: no answer for ${route}`)
  return json(method === 'GET' ? 404 : 409, {
    code: method === 'GET' ? 'not_found' : 'demo_unavailable',
    params: {},
  })
}
export function install() {
  const real = window.fetch.bind(window)
  window.fetch = (input, init = {}) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    return u.startsWith('/api/v1') || u.startsWith(`${location.origin}/api/v1`)
      ? answer(u, init)
      : real(input, init)
  }
  window.WebSocket = DemoSocket as unknown as typeof WebSocket
}
export const page = <T extends { id: string }>(l: T[], q: URLSearchParams, size = 50) => {
  const n = Math.min(Number(q.get('limit') ?? size), 200)
  const from = q.get('cursor') ? l.findIndex((x) => x.id === q.get('cursor')) + 1 : 0
  const items = l.slice(from, from + n)
  return { items, nextCursor: from + n < l.length ? items.at(-1)!.id : null }
}
export const find = <T extends { id: string }>(l: T[], key: string): T => {
  const x = l.find((y) => y.id === key)
  if (!x) throw new Fail(404, 'not_found')
  return x
}
export const drop = <T extends { id: string }>(l: T[], key: string) => {
  const i = l.findIndex((x) => x.id === key)
  if (i < 0) throw new Fail(404, 'not_found')
  l.splice(i, 1)
}

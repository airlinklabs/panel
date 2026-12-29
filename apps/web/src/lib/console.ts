import { api } from './api.ts'

export interface Line {
  s: number
  t: number
  x: string
  c?: string
}
export interface Stats {
  state: string
  cpu: number
  memory: number
  disk: number
  netRx: number
  netTx: number
  players: number | null
  maxPlayers?: number | null
  startedAt?: number | null
}
export type Link = 'connecting' | 'direct' | 'relay' | 'offline'
export interface Handlers {
  lines: (l: Line[], fresh: boolean) => void
  partial: (t: string) => void
  state: (s: string) => void
  stats: (s: Stats) => void
  link: (l: Link) => void
  error: (code: string) => void
}

/** Talks to the node directly if the browser can reach it, and through the panel otherwise. Continues where it stopped after a break. */
export class ConsoleSocket {
  private ws: WebSocket | null = null
  private last = 0
  private run = ''
  private tries = 0
  private directFails = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private renew: ReturnType<typeof setTimeout> | undefined
  private closed = false
  private readonly id: string
  private readonly on: Handlers
  constructor(id: string, on: Handlers) {
    this.id = id
    this.on = on
    void this.open()
  }
  private again() {
    if (this.closed) return
    this.on.link(this.tries > 1 ? 'offline' : 'connecting')
    clearTimeout(this.timer)
    this.timer = setTimeout(
      () => void this.open(),
      Math.min(15_000, 400 * 2 ** this.tries++) * (0.7 + Math.random() * 0.6),
    )
  }
  private async open() {
    if (this.closed) return
    let c: Awaited<ReturnType<typeof this.token>>
    try {
      c = await this.token()
    } catch (e) {
      this.on.error((e as { code?: string }).code ?? 'internal')
      return this.again()
    }
    if (this.closed) return
    const direct =
      !!c.directUrl &&
      this.directFails < 1 &&
      !(location.protocol === 'https:' && c.directUrl.startsWith('http:'))
    const base = direct ? c.directUrl! : new URL(c.relayUrl, location.href).href
    const url = new URL(`${base.replace(/\/$/, '')}/console`)
    url.protocol = url.protocol === 'https:' || url.protocol === 'wss:' ? 'wss:' : 'ws:'
    url.searchParams.set('after', String(this.last))
    const ws = new WebSocket(url, ['airlink', c.token])
    this.ws = ws
    let greeted = false
    const slow = setTimeout(
      () => {
        if (!greeted) ws.close()
      },
      direct ? 2500 : 10_000,
    )
    ws.onmessage = (m) => {
      const e = JSON.parse(m.data)
      if (e.t === 'hello') {
        greeted = true
        clearTimeout(slow)
        this.tries = 0
        const fresh = e.run !== this.run
        // A restarted daemon counts from the start again.
        if (fresh && this.run && this.last && !e.lines.length) {
          this.run = e.run
          this.last = 0
          ws.close()
          return
        }
        this.run = e.run
        this.on.link(direct ? 'direct' : 'relay')
        this.on.state(e.state)
        this.on.stats(e.stats)
        this.push(e.lines, fresh)
        this.keep(c.expiresAt)
      } else if (e.t === 'lines') this.push(e.lines, false)
      else if (e.t === 'partial') this.on.partial(e.text)
      else if (e.t === 'state') this.on.state(e.state)
      else if (e.t === 'stats') this.on.stats(e.stats)
      else if (e.t === 'error') this.on.error(e.code)
    }
    ws.onclose = () => {
      clearTimeout(slow)
      clearTimeout(this.renew)
      if (this.ws !== ws) return
      this.ws = null
      if (direct && !greeted) {
        this.directFails++
        if (!this.closed) return void this.open()
      }
      this.again()
    }
  }
  private push(l: Line[], fresh: boolean) {
    if (l.length) this.last = l.at(-1)!.s
    if (l.length || fresh) this.on.lines(l, fresh)
  }
  private token() {
    return api.post('/servers/{serverId}/connect', { path: { serverId: this.id } })
  }
  /** A fresh token shortly before the old one ends keeps the session open. */
  private keep(expires: string) {
    clearTimeout(this.renew)
    this.renew = setTimeout(
      async () => {
        try {
          const c = await this.token()
          this.ws?.send(JSON.stringify({ t: 'auth', token: c.token }))
          this.keep(c.expiresAt)
        } catch {
          /* the socket closes by itself */
        }
      },
      Math.max(5000, new Date(expires).getTime() - Date.now() - 45_000),
    )
  }
  send(text: string): boolean {
    if (this.ws?.readyState !== 1) return false
    this.ws.send(JSON.stringify({ t: 'command', text }))
    return true
  }
  close() {
    this.closed = true
    clearTimeout(this.timer)
    clearTimeout(this.renew)
    this.ws?.close()
  }
}

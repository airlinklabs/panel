import { useEffect, useRef, useSyncExternalStore } from 'react'
import { client, refresh, session } from './api.ts'

/** One socket for all live updates. Components name the topics they need; the server checks each one. */
export interface LiveEvent {
  topic: string
  type: string
  data: any
}
type Fn = (e: LiveEvent) => void
const topics = new Map<string, number>()
const listeners = new Set<Fn>()
let ws: WebSocket | null = null
let tries = 0
let timer: ReturnType<typeof setTimeout> | undefined
let wanted = false
let state: 'online' | 'connecting' | 'offline' = 'connecting'
const subs = new Set<() => void>()
const set = (s: typeof state) => {
  if (s !== state) {
    state = s
    for (const f of subs) f()
  }
}

function connect() {
  if (!wanted || ws) return
  const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/events`)
  ws = s
  s.onopen = () => {
    if (tries) void client.invalidateQueries() // Something may have changed while the connection was gone.
    tries = 0
    set('online')
    if (topics.size) s.send(JSON.stringify({ subscribe: [...topics.keys()] }))
  }
  s.onmessage = (m) => {
    const e = JSON.parse(m.data) as LiveEvent
    for (const f of [...listeners]) f(e)
  }
  s.onclose = (e) => {
    ws = null
    if (e.code === 4401) return session.expired()
    if (!wanted) return
    set(tries > 1 ? 'offline' : 'connecting')
    timer = setTimeout(connect, Math.min(15_000, 500 * 2 ** tries++) * (0.7 + Math.random() * 0.6))
  }
}
export function startLive() {
  wanted = true
  connect()
}
export function stopLive() {
  wanted = false
  clearTimeout(timer)
  ws?.close()
  ws = null
  topics.clear()
}
addEventListener('online', () => {
  clearTimeout(timer)
  tries = 0
  connect()
})
export const useConnection = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => state,
  )

export function watch(topic: string | null, fn: Fn): () => void {
  if (topic) {
    const n = topics.get(topic) ?? 0
    topics.set(topic, n + 1)
    if (!n && ws?.readyState === 1) ws.send(JSON.stringify({ subscribe: [topic] }))
  }
  const f: Fn = topic
    ? (e) => {
        if (e.topic === topic) fn(e)
      }
    : fn
  listeners.add(f)
  return () => {
    listeners.delete(f)
    if (!topic) return
    const n = (topics.get(topic) ?? 1) - 1
    if (n) topics.set(topic, n)
    else {
      topics.delete(topic)
      if (ws?.readyState === 1) ws.send(JSON.stringify({ unsubscribe: [topic] }))
    }
  }
}
export function useLive(topic: string | null | false, fn: Fn) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => (topic ? watch(topic, (e) => ref.current(e)) : undefined), [topic])
}
const soon = new Map<string, ReturnType<typeof setTimeout>>()
/** Reloads at most once per half second, however many events arrive. */
export function refreshSoon(...paths: string[]) {
  for (const p of paths)
    if (!soon.has(p))
      soon.set(
        p,
        setTimeout(() => {
          soon.delete(p)
          void refresh(p)
        }, 500),
      )
}

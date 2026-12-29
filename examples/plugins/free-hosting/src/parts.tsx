import { Button, errorText, toast, useMessages, usePluginApi } from '@airlink/plugin-sdk/ui'
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { messages } from './texts.ts'

export const ID = 'dev.airlink.free-hosting'
export const useText = () => useMessages(messages)
export const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (all, k) => String(v[k] ?? all))
export const dim: CSSProperties = { color: 'var(--dim)' }
export const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }
export const grid = (min: number, gap = 12): CSSProperties => ({
  display: 'grid',
  gap,
  gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${min}px), 1fr))`,
})
export const stack = (gap: number): CSSProperties => ({ display: 'grid', gap })
export const card: CSSProperties = {
  background: 'var(--panel)',
  border: '1px solid var(--line)',
  borderRadius: 'var(--radius-lg)',
  padding: 16,
}

/** Loads a value and loads it again every few seconds while the page is visible. */
export function useData<T>(path: string, seconds: number) {
  const api = usePluginApi(ID)
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const load = useCallback(
    () =>
      api<T>('GET', path).then(
        (d) => {
          setData(d)
          setError(null)
        },
        (e) => setError(e as Error),
      ),
    [api, path],
  )
  useEffect(() => {
    void load()
    const t = setInterval(() => document.hidden || void load(), seconds * 1000)
    return () => clearInterval(t)
  }, [load, seconds])
  return { data, error, load, setData }
}
/** Runs something once at a time and says what went wrong. */
export function useRun() {
  const [busy, setBusy] = useState('')
  return {
    busy,
    run: async (key: string, f: () => Promise<unknown>) => {
      setBusy(key)
      try {
        await f()
      } catch (e: any) {
        toast(errorText(e), { bad: e?.code !== 'held_by_plugin' })
      } finally {
        setBusy('')
      }
    },
  }
}
/** Seconds until then, and the same as a clock. */
export function useLeft(at: string) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(i)
  }, [])
  const s = Math.max(0, Math.round((new Date(at).getTime() - now) / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  const time = `${h ? `${h}:${two(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${two(s % 60)}`
  return { s, time }
}
export const Line = ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => (
  <li
    style={{
      ...row,
      justifyContent: 'space-between',
      padding: '12px 16px',
      marginTop: -1,
      borderTop: '1px solid var(--line)',
    }}
  >
    <div style={{ minWidth: 0, flex: '1 1 260px', overflowWrap: 'anywhere' }}>{children}</div>
    <div style={row}>{actions}</div>
  </li>
)
/** One row that scrolls on a phone, so that the content is not pushed down. */
export function Tabs<K extends string>({
  list,
  now,
  choose,
}: {
  list: readonly (readonly [K, string])[]
  now: K
  choose: (k: K) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = ref.current
    if (!box) return
    // Also after the size changes, for example when a phone is turned.
    const o = new ResizeObserver(() => {
      const tab = box.querySelector('[aria-selected=true]')
      if (!tab) return
      const [b, x] = [box.getBoundingClientRect(), tab.getBoundingClientRect()]
      box.scrollBy({ left: x.left + x.width / 2 - b.left - b.width / 2 })
    })
    o.observe(box)
    return () => o.disconnect()
  }, [now])
  return (
    <div
      ref={ref}
      role="tablist"
      style={{ display: 'flex', gap: 6, minWidth: 0, overflowX: 'auto', padding: 3, scrollbarWidth: 'thin' }}
    >
      {list.map(([k, l]) => (
        <span key={k} role="presentation" style={{ flex: 'none' }}>
          <Button
            role="tab"
            aria-selected={now === k}
            variant={now === k ? 'default' : 'ghost'}
            onClick={() => choose(k)}
          >
            {l}
          </Button>
        </span>
      ))}
    </div>
  )
}

import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { type ITheme, Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { type RefObject, useEffect, useRef } from 'react'
import type { Line } from '../../lib/console.ts'
import { systemText } from '../../lib/console-text.ts'
import { time } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { isLight, useMode } from '../../lib/prefs.ts'

export const dark: ITheme = {
  background: '#0c0c0c',
  foreground: '#dededc',
  cursor: '#0000',
  selectionBackground: '#3b5d8a',
  black: '#5c5c5c',
  red: '#ff7f73',
  green: '#5fca85',
  yellow: '#e5ad4a',
  blue: '#7ab4ff',
  magenta: '#d59bf0',
  cyan: '#5bc8cf',
  white: '#dededc',
  brightBlack: '#8b8b88',
  brightRed: '#ff9d93',
  brightGreen: '#83dba2',
  brightYellow: '#f0c475',
  brightBlue: '#a1caff',
  brightMagenta: '#e4bcf6',
  brightCyan: '#86dade',
  brightWhite: '#ffffff',
}
export const light: ITheme = {
  background: '#ffffff',
  foreground: '#2a2a28',
  cursor: '#0000',
  selectionBackground: '#b9d3f5',
  black: '#1a1a19',
  red: '#bb2b20',
  green: '#1b7a41',
  yellow: '#855500',
  blue: '#1c62c0',
  magenta: '#8b3ab0',
  cyan: '#0a7078',
  white: '#61615d',
  brightBlack: '#6b6b67',
  brightRed: '#c63a2e',
  brightGreen: '#1b7a41',
  brightYellow: '#855500',
  brightBlue: '#1c62c0',
  brightMagenta: '#8b3ab0',
  brightCyan: '#0a7078',
  brightWhite: '#2a2a28',
}
export interface View {
  level: 'all' | 'warn' | 'error'
  times: boolean
  paused: boolean
}
export interface TerminalHandle {
  push: (l: Line[], fresh: boolean) => void
  partial: (t: string) => void
  search: (q: string, back?: boolean) => boolean
  clear: () => void
  bottom: () => void
  copy: () => string
}
const plain = (s: string) => s.replace(/\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g, '')
const warn = /\b(WARN(ING)?|ERROR|SEVERE|FATAL|Exception|Caused by)\b|^\s+at /
const error = /\b(ERROR|SEVERE|FATAL|Exception|Caused by)\b|^\s+at /
const MAX = 10_000
/** Keeps the newest lines and redraws them when a filter changes. Writes are collected per frame, so thousands of lines per second stay smooth. */
export default function TerminalView({
  handle,
  buffer,
  view,
  onScroll,
}: {
  handle: RefObject<TerminalHandle | null>
  buffer: RefObject<Line[]>
  view: View
  onScroll: (atEnd: boolean) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const redraw = useRef<() => void>(() => {})
  const v = useRef(view)
  v.current = view
  const mode = useMode()
  useEffect(() => {
    const el = box.current!
    const x = new Terminal({
      theme: isLight() ? light : dark,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-console'),
      fontSize: innerWidth < 640 ? 12 : 13,
      lineHeight: 1.35,
      convertEol: true,
      disableStdin: true,
      scrollback: MAX,
      cursorInactiveStyle: 'none',
      minimumContrastRatio: 4.5,
      allowProposedApi: true,
      screenReaderMode: false,
    })
    const fit = new FitAddon()
    const search = new SearchAddon({ highlightLimit: 500 })
    x.loadAddon(fit)
    x.loadAddon(search)
    x.loadAddon(
      new WebLinksAddon((e, uri) => {
        if (/^https?:/i.test(uri) && (e.ctrlKey || e.metaKey || e.type === 'click'))
          window.open(uri, '_blank', 'noopener,noreferrer')
      }),
    )
    x.open(el)
    // The page has its own input. Keys here only scroll, search and copy.
    x.attachCustomKeyEventHandler((e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'c' && x.hasSelection()) {
        void navigator.clipboard?.writeText(x.getSelection())
        return false
      }
      return !['Tab', 'Escape'].includes(e.key) && !e.ctrlKey && !e.metaKey
    })
    let gl: WebglAddon | null = null
    try {
      gl = new WebglAddon()
      gl.onContextLoss(() => {
        gl?.dispose()
        gl = null
      })
      x.loadAddon(gl)
    } catch {
      gl = null
    }
    term.current = x
    let queue = ''
    let partial = ''
    let drawn = false
    let frame = 0
    const show = (l: Line) => {
      const o = v.current
      return !!l.c || o.level === 'all' || (o.level === 'warn' ? warn : error).test(l.x)
    }
    const draw = (l: Line) =>
      `${v.current.times ? `\u001b[90m${time(l.t)}\u001b[0m ` : ''}${l.c ? `\u001b[94m● ${systemText(l.c, l.x)}` : l.x}\u001b[0m\r\n`
    const flush = (always?: unknown) => {
      frame = 0
      if (v.current.paused && always !== true) return
      const head = drawn ? '\r\u001b[2K' : ''
      const out = queue
      queue = ''
      drawn = !!partial
      if (out || head || drawn) x.write(head + out + (drawn ? partial : ''))
    }
    // The terminal is a picture, so screen readers get the newest lines as text, once a second at most.
    let told = 0
    const tell = () => {
      told ||= window.setTimeout(() => {
        told = 0
        if (log.current)
          log.current.textContent = buffer.current
            .filter(show)
            .slice(-20)
            .map((l) => plain(l.c ? systemText(l.c, l.x) : l.x))
            .join('\n')
      }, 1000)
    }
    const later = () => {
      frame ||= requestAnimationFrame(flush)
    }
    redraw.current = () => {
      tell()
      x.reset()
      drawn = false
      queue = buffer.current.filter(show).map(draw).join('')
      flush(true)
    }
    handle.current = {
      push(l, fresh) {
        tell()
        // What was shown stays, so it can be read and scrolled. Everything newer comes from the buffer afterwards.
        if (v.current.paused) return
        if (fresh) {
          x.reset()
          drawn = false
          queue = ''
        }
        for (const i of l) if (show(i)) queue += draw(i)
        if (l.length) partial = ''
        later()
      },
      partial(t) {
        partial = t
        later()
      },
      search: (q, back) => {
        const o = {
          decorations: {
            matchBackground: '#7a5b14',
            activeMatchBackground: '#b8860b',
            matchOverviewRuler: '#7a5b14',
            activeMatchColorOverviewRuler: '#b8860b',
          },
          incremental: !back,
        }
        return q
          ? back
            ? search.findPrevious(q, o)
            : search.findNext(q, o)
          : (search.clearDecorations(), false)
      },
      clear() {
        redraw.current()
      },
      bottom: () => x.scrollToBottom(),
      copy: () =>
        x.getSelection() ||
        buffer.current
          .filter(show)
          .map((l) => plain(l.c ? systemText(l.c, l.x) : l.x))
          .join('\n'),
    }
    redraw.current()
    const scroll = x.onScroll(() => onScroll(x.buffer.active.viewportY >= x.buffer.active.baseY - 1))
    const vp = el.querySelector('.xterm-viewport')
    const wheel = () =>
      requestAnimationFrame(() => onScroll(x.buffer.active.viewportY >= x.buffer.active.baseY - 1))
    el.addEventListener('wheel', wheel, { passive: true })
    vp?.addEventListener('scroll', wheel, { passive: true })
    const size = () => {
      if (el.clientWidth > 40 && el.clientHeight > 40) fit.fit()
    }
    const ro = new ResizeObserver(size)
    ro.observe(el)
    void document.fonts?.ready.then(size)
    return () => {
      clearTimeout(told)
      cancelAnimationFrame(frame)
      scroll.dispose()
      ro.disconnect()
      handle.current = null
      term.current = null
      x.dispose()
    }
  }, [])
  useEffect(() => {
    if (term.current) term.current.options.theme = mode === 'light' ? light : dark
  }, [mode])
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    redraw.current()
  }, [view.level, view.times])
  const paused = useRef(view.paused)
  useEffect(() => {
    if (paused.current && !view.paused) redraw.current()
    paused.current = view.paused
  }, [view.paused])
  return (
    <>
      <div ref={box} className="size-full" />
      <div ref={log} role="log" aria-label={t('Newest lines')} className="sr-only whitespace-pre-line" />
    </>
  )
}

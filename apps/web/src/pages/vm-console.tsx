import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useRef } from 'react'
import { t } from '../lib/i18n.ts'
import { isLight, useMode } from '../lib/prefs.ts'
import { dark, light } from './server/terminal.tsx'

/** A serial line has no size, so systems expect 80 by 24 signs. The text grows with the box instead. */
const COLS = 80
const theme = () => {
  const base = isLight() ? light : dark
  return { ...base, cursor: base.foreground, cursorAccent: base.background }
}
export default function Serial({
  url,
  onState,
}: {
  url: string | null
  onState: (s: 'off' | 'connecting' | 'on') => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const mode = useMode()
  useEffect(() => {
    const el = box.current!
    const x = new Terminal({
      cols: COLS,
      rows: 24,
      theme: theme(),
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-console'),
      fontSize: 14,
      lineHeight: 1.2,
      scrollback: 5000,
      cursorBlink: true,
      minimumContrastRatio: 4.5,
    })
    term.current = x
    x.loadAddon(
      new WebLinksAddon((_, uri) => {
        if (/^https?:/i.test(uri)) window.open(uri, '_blank', 'noopener,noreferrer')
      }),
    )
    x.open(el)
    x.textarea?.setAttribute('aria-label', t('Console'))
    const fit = () => {
      const s = x.element?.querySelector<HTMLElement>('.xterm-screen')
      const free = el.clientWidth
      if (!s?.offsetWidth || !free) return
      const size = x.options.fontSize ?? 14
      const want = Math.max(8, Math.min(18, Math.floor(((size * free) / s.offsetWidth) * 2) / 2))
      if (Math.abs(want - size) >= 0.5) x.options.fontSize = want
    }
    const seen = new ResizeObserver(fit)
    seen.observe(el)
    void document.fonts.ready.then(fit)
    x.attachCustomKeyEventHandler((e) => {
      const k = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && k === 'c' && x.hasSelection()) {
        if (e.type === 'keydown') {
          e.preventDefault()
          void navigator.clipboard?.writeText(x.getSelection())
          x.clearSelection()
        }
        return false
      }
      // The browser pastes by itself then.
      return !((e.ctrlKey || e.metaKey) && k === 'v')
    })
    if (!url) {
      x.write('Debian GNU/Linux 13 website ttyS0\r\n\r\nwebsite login: ')
      return () => {
        seen.disconnect()
        x.dispose()
      }
    }
    onState('connecting')
    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    // Old output can contain questions to the terminal. Answers to them would be typed into the machine.
    let live = false
    ws.onmessage = (m) => {
      if (typeof m.data !== 'string') return x.write(new Uint8Array(m.data))
      x.write('', () => {
        live = true
        x.focus()
      })
      onState('on')
    }
    ws.onclose = () => onState('off')
    const send = (b: Uint8Array<ArrayBuffer>) => {
      if (!live || ws.readyState !== WebSocket.OPEN) return
      for (let i = 0; i < b.length; i += 16_384) ws.send(b.slice(i, i + 16_384))
    }
    const keys = x.onData((d) => send(new TextEncoder().encode(d)))
    const raw = x.onBinary((d) => send(Uint8Array.from(d, (c) => c.charCodeAt(0))))
    return () => {
      ws.onclose = null
      ws.onmessage = null
      ws.close()
      keys.dispose()
      raw.dispose()
      seen.disconnect()
      x.dispose()
    }
  }, [url])
  useEffect(() => {
    if (term.current) term.current.options.theme = theme()
  }, [mode])
  return (
    <div className="overflow-x-auto rounded-b-xl bg-term px-4 py-3">
      <div ref={box} />
    </div>
  )
}

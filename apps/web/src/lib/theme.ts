import type { ThemeComponents } from '@airlink/theme-sdk'

/** Tokens, layout and replaced components of the active theme. */
let parts: Partial<ThemeComponents> = {}
export interface ThemeInfo {
  id: string
  version: string
  dark?: Record<string, string>
  light?: Record<string, string>
  radius?: number
  font?: string
  layout?: { nav?: 'side' | 'top'; width?: 'full' | 'centered'; density?: string; sidebar?: number }
  components?: string | null
}
export const part = <K extends keyof ThemeComponents>(k: K): ThemeComponents[K] | undefined => parts[k] as any
const safe = (v: unknown) => String(v).replace(/[;{}<>]/g, '')
export function applyTokens(t: ThemeInfo | null, brand: string) {
  const vars = (o?: Record<string, string>) =>
    Object.entries(o ?? {})
      .map(([k, v]) => `--${k}:${safe(v)}`)
      .join(';')
  // Black or white text, whichever is readable on the brand color.
  const lum = (h: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(h.slice(i, i + 2), 16) / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const b = /^#[0-9a-f]{6}$/i.test(brand)
    ? `--brand:${brand};--brand-ink:${lum(brand) > 0.18 ? '#000' : '#fff'}`
    : ''
  let el = document.getElementById('theme-tokens')
  if (!el) {
    el = document.createElement('style')
    el.id = 'theme-tokens'
    document.head.append(el)
  }
  el.textContent = `:root{${vars(t?.dark)}${t?.radius !== undefined ? `;--radius:${Number(t.radius)}px;--radius-lg:${Number(t.radius) + 4}px` : ''}${t?.font ? `;--font-sans:${safe(t.font)}` : ''}${t?.layout?.sidebar ? `;--sidebar:${Number(t.layout.sidebar)}px` : ''}}[data-theme=light]{${vars(t?.light)}}:root,[data-theme=light]{${b}}`
}
export async function loadParts(url: string | null | undefined) {
  parts = url ? ((await import(/* @vite-ignore */ url)).default ?? {}) : {}
}
export const dropParts = () => {
  parts = {}
}

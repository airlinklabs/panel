import { useSyncExternalStore } from 'react'

/** Small settings kept in this browser. */
export interface Prefs {
  mode: 'system' | 'dark' | 'light'
  density: 'comfortable' | 'compact'
  blur: boolean
  units: 'binary' | 'decimal'
  timezone: string
  tray: boolean
}
const defaults: Prefs = {
  mode: 'system',
  density: 'comfortable',
  blur: false,
  units: 'binary',
  timezone: '',
  tray: true,
}
const read = (): Prefs => {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem('airlink.prefs') ?? '{}') }
  } catch {
    return defaults
  }
}
let prefs = read()
const subs = new Set<() => void>()
export const getPrefs = () => prefs
export function setPrefs(p: Partial<Prefs>) {
  prefs = { ...prefs, ...p }
  try {
    localStorage.setItem('airlink.prefs', JSON.stringify(prefs))
    localStorage.setItem('airlink.mode', prefs.mode)
  } catch {
    /* private window */
  }
  apply()
  for (const s of subs) s()
}
export const usePrefs = () =>
  useSyncExternalStore((f) => {
    subs.add(f)
    return () => subs.delete(f)
  }, getPrefs)
const light = matchMedia('(prefers-color-scheme: light)')
export const isLight = () => (prefs.mode === 'system' ? light.matches : prefs.mode === 'light')
export function apply() {
  const d = document.documentElement
  d.dataset.theme = isLight() ? 'light' : 'dark'
  d.dataset.density = prefs.density
  document
    .querySelector('meta[name=theme-color]')
    ?.setAttribute('content', getComputedStyle(d).getPropertyValue('--side'))
}
light.addEventListener('change', () => {
  apply()
  for (const s of subs) s()
})
export const useMode = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => (isLight() ? 'light' : 'dark'),
  )

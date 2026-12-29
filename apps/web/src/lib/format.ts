import { getLocale, t } from './i18n.ts'
import { getPrefs } from './prefs.ts'

export function bytes(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '–'
  const [step, units] =
    getPrefs().units === 'decimal'
      ? ([1000, ['B', 'kB', 'MB', 'GB', 'TB', 'PB']] as const)
      : ([1024, ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']] as const)
  let i = 0
  while (Math.abs(n) >= step && i < units.length - 1) {
    n /= step
    i++
  }
  return `${new Intl.NumberFormat(getLocale(), { maximumFractionDigits: i && Math.abs(n) < 100 ? digits : 0 }).format(n)} ${units[i]}`
}
export const number = (n: number, digits = 0) =>
  new Intl.NumberFormat(getLocale(), { maximumFractionDigits: digits }).format(n)
export const percent = (n: number, digits = 0) =>
  new Intl.NumberFormat(getLocale(), { style: 'percent', maximumFractionDigits: digits }).format(n / 100)
/** Name of a country for its two letters. */
export const country = (code: string) =>
  new Intl.DisplayNames([getLocale()], { type: 'region', fallback: 'code' }).of(code) ?? code
const zone = () => getPrefs().timezone || undefined
export const dateTime = (
  v: string | number | Date,
  o: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
) => new Intl.DateTimeFormat(getLocale(), { ...o, timeZone: zone() }).format(new Date(v))
export const date = (v: string | number | Date) => dateTime(v, { dateStyle: 'medium' })
export const time = (v: string | number | Date) =>
  dateTime(v, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
export function ago(v: string | number | Date): string {
  const s = (new Date(v).getTime() - Date.now()) / 1000
  const a = Math.abs(s)
  if (a < 45) return s > 0 ? t('in a moment') : t('just now')
  const f = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' })
  for (const [unit, size, max] of [
    ['minute', 60, 60],
    ['hour', 3600, 24],
    ['day', 86_400, 30],
    ['month', 2_629_800, 12],
  ] as const)
    if (a / size < max) return f.format(Math.round(s / size), unit)
  return f.format(Math.round(s / 31_557_600), 'year')
}
export function duration(seconds: number): string {
  const f = (v: number, unit: string) =>
    new Intl.NumberFormat(getLocale(), { style: 'unit', unit, unitDisplay: 'narrow' }).format(v)
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return f(s, 'second')
  if (s < 3600) return `${f(Math.floor(s / 60), 'minute')} ${f(s % 60, 'second')}`
  if (s < 86_400) return `${f(Math.floor(s / 3600), 'hour')} ${f(Math.floor((s % 3600) / 60), 'minute')}`
  return `${f(Math.floor(s / 86_400), 'day')} ${f(Math.floor((s % 86_400) / 3600), 'hour')}`
}

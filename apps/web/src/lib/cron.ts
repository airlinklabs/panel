import { getLocale, t } from './i18n.ts'

/** The usual schedules in plain form. Everything else stays a cron expression. */
export type Plan =
  | { kind: 'minutes'; every: number }
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; days: number[] }
  | { kind: 'monthly'; time: string; day: number }
  | { kind: 'custom'; expression: string }
const two = (n: number) => String(n).padStart(2, '0')
export function parseCron(x: string): Plan {
  const [m, h, d, mo, w, extra] = x.trim().split(/\s+/)
  const n = (s: string | undefined, max: number) =>
    s && /^\d+$/.test(s) && Number(s) <= max ? Number(s) : null
  const custom: Plan = { kind: 'custom', expression: x }
  if (extra !== undefined || w === undefined || mo !== '*') return custom
  const every = /^\*\/(\d+)$/.exec(m!)
  if (every && h === '*' && d === '*' && w === '*') return { kind: 'minutes', every: Number(every[1]) }
  const minute = n(m, 59)
  if (minute === null) return custom
  if (h === '*' && d === '*' && w === '*') return { kind: 'hourly', minute }
  const hour = n(h, 23)
  if (hour === null) return custom
  const time = `${two(hour)}:${two(minute)}`
  if (d === '*' && w === '*') return { kind: 'daily', time }
  if (d === '*' && /^[0-6](,[0-6])*$/.test(w)) return { kind: 'weekly', time, days: w.split(',').map(Number) }
  const day = n(d, 31)
  return w === '*' && day !== null ? { kind: 'monthly', time, day } : custom
}
export function toCron(p: Plan): string {
  if (p.kind === 'custom') return p.expression
  if (p.kind === 'minutes') return `*/${p.every} * * * *`
  if (p.kind === 'hourly') return `${p.minute} * * * *`
  const [h, m] = p.time.split(':').map(Number)
  return `${m} ${h} ${p.kind === 'monthly' ? p.day : '*'} * ${p.kind === 'weekly' ? [...p.days].sort().join(',') : '*'}`
}
export const weekday = (d: number, weekdayStyle: 'long' | 'short' = 'short') =>
  new Intl.DateTimeFormat(getLocale(), { weekday: weekdayStyle, timeZone: 'UTC' }).format(
    new Date(Date.UTC(2024, 0, 7 + d)),
  )
const clock = (x: string) =>
  new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(
    new Date(`2024-01-01T${x}:00Z`),
  )
export function cronText(x: string): string {
  const p = parseCron(x)
  switch (p.kind) {
    case 'minutes':
      return t('Every {n, plural, one {minute} other {# minutes}}', { n: p.every })
    case 'hourly':
      return t('Every hour at minute {minute}', { minute: p.minute })
    case 'daily':
      return t('Every day at {time}', { time: clock(p.time) })
    case 'weekly':
      return t('{days} at {time}', {
        days: new Intl.ListFormat(getLocale()).format(
          [...p.days].sort().map((d) => weekday(d, p.days.length > 2 ? 'short' : 'long')),
        ),
        time: clock(p.time),
      })
    case 'monthly':
      return t('On day {day} of every month at {time}', { day: p.day, time: clock(p.time) })
    default:
      return x
  }
}

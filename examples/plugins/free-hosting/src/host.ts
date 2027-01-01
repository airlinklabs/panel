import type { PluginContext, PluginRequest } from '@airlink/plugin-sdk'

export const MiB = 1024 ** 2
export const DAY = 86_400_000
/** What the parts for websites and machines share with the one for servers. */
export interface Host {
  ctx: PluginContext
  q<T>(text: string, values?: unknown[]): Promise<T[]>
  /** An answer that people see as it is. */
  no(req: { user: PluginRequest['user'] }, key: string): { status: number; body: unknown }
  say(locale: string, key: string, values?: Record<string, string | number>): string
  language(user: string): Promise<string>
  /** Writes down a finding and tells administrators. Returns the reason, or null when it is known already. */
  report(
    type: 'site' | 'vm',
    x: { id: string; name: string; user_id: string; username: string },
    kind: string,
    key: string,
    detail: string,
    blocked: boolean,
  ): Promise<string | null>
  /** Whether someone created too many in one day. Deleted ones count. */
  /** Whether someone already created `most` of them in 24 hours. 0: never. */
  often(user: string, type: string, most: number): Promise<boolean>
  created(user: string, type: string): Promise<unknown>
  block(): boolean
  /** Whether this panel has an assistant. Older ones do not know its right and refuse it. */
  assistant: boolean
  /** The first start after an update from a version without it: free things lose it, as new ones do. */
  fresh: boolean
  /** The public page shows old numbers otherwise. */
  changed(): void
}
/** Runs things one after the other. */
export function lane() {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const p = last.then(fn, fn)
    last = p.catch(() => {})
    return p
  }
}
export const bad = (key: string) => ({ status: 422, body: { code: 'invalid_setting', params: { key } } })
/** Reads numbers and switches of a settings form. Returns the name of a wrong one. */
export function simple<T extends object>(
  body: Record<string, unknown>,
  into: T,
  defaults: T,
  ranges: Record<string, readonly [number, number]>,
): string | null {
  const c = into as Record<string, unknown>
  for (const [k, v] of Object.entries(body)) {
    const r = Object.hasOwn(ranges, k) ? ranges[k] : undefined
    if (r) {
      const n = Math.round(Number(v))
      if (!Number.isFinite(n) || n < r[0] || n > r[1]) return k
      c[k] = n
    } else if (Object.hasOwn(defaults, k) && typeof (defaults as Record<string, unknown>)[k] === 'boolean')
      c[k] = !!v
  }
  return null
}
export const strings = (v: unknown, most = 200) => (Array.isArray(v) ? v : []).map(String).slice(0, most)
export const percent = (v: unknown) => Math.min(1000, Math.max(0, Math.round(Number(v)) || 0))
export const entries = (v: unknown) =>
  Object.entries(v && typeof v === 'object' ? (v as Record<string, any>) : {}).slice(0, 500)

/** Things that have to be renewed now and then, so that forgotten ones make room. */
export function renewal(h: Host, table: 'sites' | 'vms', key: 'server_id' | 'vm_id') {
  interface Due {
    id: string
    user_id: string
    name: string
    warned: boolean
    left: number
  }
  return {
    until: (at: Date, days: number) =>
      days ? new Date(new Date(at).getTime() + days * DAY).toISOString() : null,
    /** Warns once, and calls `stop` when the time is over. */
    async check(days: number, stop: (id: string) => Promise<unknown>) {
      if (!days) return
      const early = Math.min(3, days / 2)
      const list = await h.q<Due>(
        `select ${key} id, user_id, name, warned, extract(epoch from renewed_at + $1::float * interval '1 day' - now())::float left
         from ${table} where not expired ${table === 'sites' ? 'and not blocked and not trashed' : ''}
         and renewed_at + ($1::float - $2::float) * interval '1 day' < now() limit 200`,
        [days, early],
      )
      for (const r of list) {
        const over = r.left <= 0 && r.warned
        if (!over && r.warned) continue
        const locale = await h.language(r.user_id)
        if (!over) {
          // Nobody loses something without a warning, also when the days were made fewer just now.
          await h.q(
            `update ${table} set warned = true, renewed_at = greatest(renewed_at, now() - ($2::float - $3::float) * interval '1 day') where ${key} = $1`,
            [r.id, days, early],
          )
          await h.ctx.notify([r.user_id], h.say(locale, 'soon', { name: r.name, n: Math.ceil(early) }))
          continue
        }
        await h.q(`update ${table} set expired = true where ${key} = $1`, [r.id])
        await stop(r.id)
        await h.ctx.notify([r.user_id], h.say(locale, 'expired', { name: r.name }))
      }
    },
    renew: (id: string) =>
      h.q(`update ${table} set renewed_at = now(), warned = false, expired = false where ${key} = $1`, [id]),
  }
}

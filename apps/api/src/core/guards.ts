import type { GuardName } from '@airlink/schemas'
import { ApiError } from './errors.ts'

export type Origin = 'user' | 'apikey' | 'automation' | 'system' | 'plugin'
export interface GuardAnswer {
  deny?: boolean | string
}
type Check = (info: object) => Promise<GuardAnswer | null>
const guards = new Map<GuardName, Map<string, { name: string; check: Check }>>()

/** Lets a plugin decide about an operation. Stays in place while a crashed plugin restarts, so a crash opens nothing. */
export function addGuard(op: GuardName, plugin: string, name: string, check: Check) {
  const m = guards.get(op) ?? new Map()
  m.set(plugin, { name, check })
  guards.set(op, m)
}
export function dropGuards(plugin: string) {
  for (const m of guards.values()) m.delete(plugin)
}
/** Asks every guard of this operation, except the plugin that wants to do it itself. Throws when one says no. */
export async function askGuards(
  op: GuardName,
  info: { origin: Origin; [k: string]: unknown },
  from?: string,
) {
  for (const [id, g] of guards.get(op) ?? []) {
    if (id === from) continue
    let a: GuardAnswer | null
    try {
      a = await g.check(info)
    } catch {
      throw new ApiError(503, 'plugin_no_answer', { plugin: g.name })
    }
    if (a?.deny)
      throw new ApiError(409, 'held_by_plugin', {
        plugin: g.name,
        message: typeof a.deny === 'string' ? a.deny.slice(0, 500) : g.name,
      })
  }
}

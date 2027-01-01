import { type Db, db } from '../db/index.ts'
import { bus } from './bus.ts'
import { uuidv7 } from './crypto.ts'
import { personId } from './nobody.ts'
import type { Actor } from './policy.ts'

const hidden = /password|secret|token|key$|_enc$|_hash$/i
/** Removes secret values from recorded changes, at any depth. */
export function scrub(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(scrub)
  if (v && typeof v === 'object' && !(v instanceof Date))
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        k,
        hidden.test(k) && x !== null && typeof x !== 'boolean' ? '[hidden]' : scrub(x),
      ]),
    )
  return v
}
export interface AuditEntry {
  action: string
  targetType?: string
  targetId?: string | null
  serverId?: string | null
  changes?: Record<string, unknown>
}
export async function audit(actor: Actor | null, e: AuditEntry, trx: Db = db) {
  const changes = scrub(e.changes ?? {})
  await trx
    .insertInto('audit_log')
    .values({
      id: uuidv7(),
      actor_type: actor?.type ?? 'system',
      actor_id: personId(actor?.userId),
      actor_name: actor?.username ?? null,
      impersonator_id: actor?.impersonatorId ?? null,
      via: actor?.assistant ? 'assistant' : null,
      action: e.action,
      target_type: e.targetType ?? null,
      target_id: e.targetId ?? null,
      server_id: e.serverId ?? null,
      ip: actor?.ip ?? null,
      changes: JSON.stringify(changes),
    })
    .execute()
  bus.emit('audit', {
    action: e.action,
    actorId: personId(actor?.userId),
    serverId: e.serverId ?? null,
    targetId: e.targetId ?? null,
    changes,
  })
}
export function diff(before: Record<string, any>, after: Record<string, any>) {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(after))
    if (after[k] !== undefined && JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      out[k] = { from: before[k], to: after[k] }
  return out
}

import { db } from '../db/index.ts'
import { ApiError, conflict } from './errors.ts'

/** Runs `fn` once per actor and key. Repeats within 24 hours get the stored answer. Failures are not stored. */
export async function idempotent<T>(
  actor: string,
  key: string,
  request_hash: string,
  fn: () => Promise<{ status: number; body: T }>,
  secret = false,
): Promise<T> {
  if (key.length > 200) throw new ApiError(400, 'invalid_idempotency_key')
  const ins = await db
    .insertInto('idempotency_keys')
    .values({ actor, key, request_hash })
    .onConflict((c) => c.doNothing())
    .executeTakeFirst()
  if (!ins.numInsertedOrUpdatedRows) {
    const row = await db
      .selectFrom('idempotency_keys')
      .selectAll()
      .where('actor', '=', actor)
      .where('key', '=', key)
      .executeTakeFirst()
    if (row && row.request_hash !== request_hash) throw conflict('idempotency_key_reused')
    if (!row?.status) throw conflict('request_in_progress')
    if (secret) throw conflict('already_processed')
    return row.body as T
  }
  try {
    const { status, body } = await fn()
    await db
      .updateTable('idempotency_keys')
      .set({ status, body: JSON.stringify(secret ? null : (body ?? null)) })
      .where('actor', '=', actor)
      .where('key', '=', key)
      .execute()
    return body
  } catch (e) {
    await db.deleteFrom('idempotency_keys').where('actor', '=', actor).where('key', '=', key).execute()
    throw e
  }
}

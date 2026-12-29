import { type TrafficLimit, trafficLimit } from '@airlink/schemas'
import { sql } from 'kysely'
import { z } from 'zod'
import { iso } from '../core/http.ts'
import { defineCron } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import { notifyUsers, serverAudience } from '../core/notify.ts'
import { extendSpec } from '../core/spec.ts'
import { db } from '../db/index.ts'

/** Traffic of servers and virtual machines in a month, and what happens when its limit is reached. */
export type Kind = 'server' | 'vm'
const month = sql<string>`date_trunc('month', now() at time zone 'utc')::date`
/** Nodes could report any number. Sums stay far away from the largest one that the database can store. */
const most = 2n ** 60n
const clamp = (v: bigint) => (v < 0n ? 0n : v > most ? most : v)

export const trafficView = z.object({
  /** Bytes since the first day of the month in UTC. */
  received: z.number(),
  sent: z.number(),
  /** What counts for the limit. */
  used: z.number(),
  /** The limit is reached, so the network is slow or off. */
  over: z.boolean(),
  resetsAt: iso,
})
const usedOf = (l: TrafficLimit, u: { rx: number; tx: number }) =>
  (l.count === 'out' ? 0 : u.rx) + (l.count === 'in' ? 0 : u.tx)
const reached = (l: TrafficLimit, u: { rx: number; tx: number }) => l.max > 0 && usedOf(l, u) >= l.max

export async function trafficOf(ids: string[]) {
  if (!ids.length) return new Map<string, { rx: number; tx: number }>()
  const rows = await db
    .selectFrom('traffic')
    .select(['subject_id', 'rx', 'tx'])
    .where('subject_id', 'in', ids)
    .where('period', '=', month as any)
    .execute()
  return new Map(rows.map((r) => [r.subject_id, { rx: Number(r.rx), tx: Number(r.tx) }]))
}
const none = { rx: 0, tx: 0 }
export async function viewTraffic(id: string, limit: unknown): Promise<z.output<typeof trafficView>> {
  const l = trafficLimit.parse(limit ?? {})
  const u = (await trafficOf([id])).get(id) ?? none
  const now = new Date()
  return {
    received: u.rx,
    sent: u.tx,
    used: usedOf(l, u),
    over: reached(l, u),
    resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  }
}
/** The network as the node has to set it up right now. `bps` is the normal speed, 0 for unlimited. */
export function networkNow(limit: unknown, u: { rx: number; tx: number } | undefined, bps: number) {
  const l = trafficLimit.parse(limit ?? {})
  if (!reached(l, u ?? none)) return { networkBps: BigInt(bps), networkOff: false }
  if (l.after === 'off') return { networkBps: BigInt(bps), networkOff: true }
  return { networkBps: BigInt(bps ? Math.min(bps, l.slow) : l.slow), networkOff: false }
}
extendSpec(async (id, spec) => {
  const s = await db.selectFrom('servers').select('limits').where('id', '=', id).executeTakeFirst()
  const l = spec.limits as { networkBps: bigint }
  Object.assign(
    l,
    networkNow((s?.limits as any)?.traffic, (await trafficOf([id])).get(id), Number(l.networkBps)),
  )
})

const senders = {} as Record<Kind, (id: string) => Promise<unknown>>
/** Says how the new state of a server or machine gets to its node. */
export const onTrafficChange = (kind: Kind, fn: (id: string) => Promise<unknown>) => {
  senders[kind] = fn
}
async function tell(kind: Kind, id: string, max: number) {
  let [name, users, link]: [string, string[], string] = ['', [], '']
  if (kind === 'vm') {
    const v = await db.selectFrom('vms').select(['name', 'owner_id']).where('id', '=', id).executeTakeFirst()
    if (!v) return
    ;[name, users, link] = [v.name, [v.owner_id], `/vms/${id}`]
  } else {
    const a = await serverAudience(id, 'server.network.read')
    ;[name, users, link] = [a.name, a.users, `/servers/${id}`]
  }
  const gib = max / 1024 ** 3
  await notifyUsers(users, {
    kind: 'traffic.limit',
    severity: 'warning',
    params: { name, limit: `${Number(gib.toFixed(gib < 10 ? 2 : 0))} GiB` },
    link,
  })
}
/** Compares usage and limit. When the answer changed, the node gets it, and the owner hears about a reached limit. */
export async function checkTraffic(kind: Kind, ids: string[], send = true) {
  if (!ids.length) return
  const rows = await db
    .selectFrom('traffic as t')
    .leftJoin('servers as s', 's.id', 't.subject_id')
    .leftJoin('vms as v', 'v.id', 't.subject_id')
    .select(['t.subject_id as id', 't.rx', 't.tx', 't.over'])
    .select(sql<boolean>`t.period = ${month}`.as('current'))
    .select(sql<unknown>`coalesce(v.traffic, s.limits->'traffic')`.as('limit'))
    .where('t.subject_id', 'in', ids)
    .where('t.kind', '=', kind)
    .execute()
  for (const r of rows) {
    const limit = trafficLimit.parse(r.limit ?? {})
    const over = reached(limit, r.current ? { rx: Number(r.rx), tx: Number(r.tx) } : none)
    if (over === r.over) continue
    const changed = await db
      .updateTable('traffic')
      .set({ over })
      .where('subject_id', '=', r.id)
      .where('over', '!=', over)
      .returning('subject_id')
      .executeTakeFirst()
    if (!changed) continue
    // An offline node gets the new state when it connects again.
    if (send)
      await senders[kind](r.id).catch((err) =>
        log.warn({ err, id: r.id }, 'could not send the traffic limit'),
      )
    if (over) await tell(kind, r.id, limit.max)
  }
}

const last = new Map<string, string>()
/** Takes over the sums that a node reports. The caller has checked that they belong to this node. */
export async function recordTraffic(kind: Kind, items: { id: string; rx: bigint; tx: bigint }[]) {
  const news = [
    ...new Map(items.map((i) => [i.id, { id: i.id, rx: clamp(i.rx), tx: clamp(i.tx) }])).values(),
  ].filter((i) => last.get(i.id) !== `${i.rx}:${i.tx}`)
  if (!news.length) return
  const col = (f: (i: (typeof news)[number]) => unknown) => news.map((i) => String(f(i)))
  // Lower sums than before mean that the counting began again, for example on another node.
  const add = (c: 'rx' | 'tx') =>
    sql`least(${most.toString()}::bigint, case when t.period = excluded.period then t.${sql.ref(c)} else 0 end
      + case when excluded.${sql.ref(`seen_${c}`)} >= t.${sql.ref(`seen_${c}`)} then excluded.${sql.ref(`seen_${c}`)} - t.${sql.ref(`seen_${c}`)} else excluded.${sql.ref(`seen_${c}`)} end)`
  await sql`insert into traffic as t (subject_id, kind, period, rx, tx, seen_rx, seen_tx)
    select id, ${kind}, ${month}, rx, tx, rx, tx from unnest(${col((i) => i.id)}::uuid[], ${col((i) => i.rx)}::bigint[], ${col((i) => i.tx)}::bigint[]) as x (id, rx, tx)
    on conflict (subject_id) do update set rx = ${add('rx')}, tx = ${add('tx')}, period = excluded.period, seen_rx = excluded.seen_rx, seen_tx = excluded.seen_tx`.execute(
    db,
  )
  for (const i of news) last.set(i.id, `${i.rx}:${i.tx}`)
  await checkTraffic(
    kind,
    news.map((i) => i.id),
  )
}
/** At the start of a month everything is fast again, also what is switched off and reports nothing. */
export async function sweepTraffic() {
  for (const kind of ['server', 'vm'] as const) {
    const over = await db
      .selectFrom('traffic')
      .select('subject_id')
      .where('kind', '=', kind)
      .where('over', '=', true)
      .execute()
    await checkTraffic(
      kind,
      over.map((o) => o.subject_id),
    )
  }
  const gone = await sql<{ subject_id: string }>`delete from traffic t
    where not exists (select from servers s where s.id = t.subject_id) and not exists (select from vms v where v.id = t.subject_id)
    returning subject_id`.execute(db)
  for (const g of gone.rows) last.delete(g.subject_id)
}
defineCron('traffic', '*/5 * * * *', sweepTraffic)

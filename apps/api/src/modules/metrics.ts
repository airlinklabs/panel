import { sql } from 'kysely'
import { bus } from '../core/bus.ts'
import { infoJson, onNode } from '../core/gateway.ts'
import { defineCron } from '../core/jobs.ts'
import { getSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'
import { usage } from './servers.ts'
import { recordTraffic } from './traffic.ts'

const safe = (n: number, max = Number.MAX_SAFE_INTEGER) =>
  Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : 0
const stored = new Map<string, number>()
onNode('metrics', async (nodeId, m) => {
  const mine = new Set(
    (await db.selectFrom('servers').select('id').where('node_id', '=', nodeId).execute()).map((s) => s.id),
  )
  const at = new Date()
  const rows: any[] = []
  for (const s of m.servers) {
    if (!mine.has(s.serverId)) continue
    const u = {
      cpu: safe(s.cpuPercent, 1e6),
      memory: safe(Number(s.memory)),
      disk: safe(Number(s.disk)),
      netRx: safe(Number(s.netRx)),
      netTx: safe(Number(s.netTx)),
      players: s.players < 0 ? null : s.players,
    }
    usage.set(s.serverId, u)
    rows.push({
      subject_id: s.serverId,
      kind: 'server',
      at,
      cpu: u.cpu,
      mem: u.memory,
      disk: u.disk,
      net_rx: u.netRx,
      net_tx: u.netTx,
      players: u.players,
    })
    bus.live({ topic: `server:${s.serverId}`, type: 'server.usage', data: { id: s.serverId, ...u } })
    bus.emit('server.metrics', {
      serverId: s.serverId,
      cpu: u.cpu,
      mem: u.memory,
      disk: u.disk,
      players: u.players,
    })
  }
  // Older daemons do not send it.
  await recordTraffic(
    'server',
    (m.traffic ?? [])
      .filter((t) => mine.has(t.serverId))
      .map((t) => ({ id: t.serverId, rx: t.rx, tx: t.tx })),
  )
  if (m.node) {
    const n = m.node
    rows.push({
      subject_id: nodeId,
      kind: 'node',
      at,
      cpu: safe(n.cpuPercent, 1e6),
      mem: safe(Number(n.memoryUsed)),
      disk: safe(Number(n.diskUsed)),
      net_rx: 0,
      net_tx: 0,
      players: m.servers.reduce((a, s) => a + Math.max(0, s.players), 0),
    })
    await db
      .updateTable('nodes')
      .set({ info: infoJson(n), last_seen_at: at })
      .where('id', '=', nodeId)
      .execute()
    bus.live({ topic: 'admin', type: 'node.usage', data: { id: nodeId, info: JSON.parse(infoJson(n)) } })
  }
  // One server alone means that its number of players changed. That is only for the live view.
  if (!m.node) return
  // The live view gets every report; the history keeps one every 30 seconds.
  if (Date.now() - (stored.get(nodeId) ?? 0) < 29_000) return
  stored.set(nodeId, Date.now())
  if (rows.length)
    await db
      .insertInto('metrics_raw')
      .values(rows)
      .onConflict((c) => c.doNothing())
      .execute()
})

const ranges = {
  '1h': ['metrics_raw', 3600, 60],
  '24h': ['metrics_raw', 86_400, 300],
  '7d': ['metrics_5m', 604_800, 1800],
  '30d': ['metrics_5m', 2_592_000, 7200],
  '1y': ['metrics_1d', 31_536_000, 86_400],
} as const
export async function history(id: string, range: keyof typeof ranges) {
  const [table, span, bucket] = ranges[range]
  const r =
    await sql<any>`select to_timestamp(floor(extract(epoch from at) / ${bucket}) * ${bucket}) as at, avg(cpu)::float8 as cpu, avg(mem)::float8 as mem, max(disk)::float8 as disk, avg(net_rx)::float8 as "netRx", avg(net_tx)::float8 as "netTx", max(players)::int as players
    from ${sql.table(table)} where subject_id = ${id} and at > now() - ${span} * interval '1 second' group by 1 order by 1`.execute(
      db,
    )
  return r.rows
}
const rollup = (from: string, to: string, secs: number, back: string) =>
  sql`insert into ${sql.table(to)} (subject_id, kind, at, cpu, mem, disk, net_rx, net_tx, players)
  select subject_id, min(kind), to_timestamp(floor(extract(epoch from at) / ${secs}) * ${secs}) as b, avg(cpu), avg(mem)::bigint, max(disk), avg(net_rx)::bigint, avg(net_tx)::bigint, max(players) from ${sql.table(from)}
  where at > now() - ${back}::interval group by 1, 3 on conflict (subject_id, at) do update set cpu = excluded.cpu, mem = excluded.mem, disk = excluded.disk, net_rx = excluded.net_rx, net_tx = excluded.net_tx, players = excluded.players`.execute(
    db,
  )
defineCron('metrics-rollup', '*/5 * * * *', async () => {
  await rollup('metrics_raw', 'metrics_5m', 300, '15 minutes')
  await rollup('metrics_5m', 'metrics_1h', 3600, '3 hours')
  await rollup('metrics_1h', 'metrics_1d', 86_400, '50 hours')
})
defineCron('retention', '17 3 * * *', async () => {
  const r = await getSetting('retention')
  await sql`delete from metrics_raw where at < now() - interval '48 hours'`.execute(db)
  await sql`delete from metrics_5m where at < now() - interval '30 days'`.execute(db)
  await sql`delete from metrics_1h where at < now() - interval '2 years'`.execute(db)
  await sql`delete from metrics_1d where at < now() - interval '2 years'`.execute(db)
  await sql`delete from audit_log where at < now() - ${r.auditDays} * interval '1 day'`.execute(db)
  await sql`delete from jobs where finished_at < now() - ${r.jobDays} * interval '1 day'`.execute(db)
  await sql`delete from sessions where expires_at < now()`.execute(db)
  await sql`delete from one_time_tokens where expires_at < now() - interval '1 day'`.execute(db)
  await sql`delete from idempotency_keys where created_at < now() - interval '1 day'`.execute(db)
  await sql`delete from login_attempts where updated_at < now() - interval '1 day'`.execute(db)
})

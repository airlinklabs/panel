import { sql } from 'kysely'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { uuidv7 } from '../src/core/crypto.ts'
import { messageFrom } from '../src/core/gateway.ts'
import { buildSpec } from '../src/core/spec.ts'
import { db } from '../src/db/index.ts'
import { networkNow, recordTraffic, sweepTraffic, viewTraffic } from '../src/modules/traffic.ts'
import { buildVms } from '../src/modules/vm/core.ts'
import { boot, server, shutdown, user } from './helpers.ts'

beforeAll(boot)
afterAll(shutdown)
const GB = 1024 ** 3

async function machine() {
  const [owner, admin] = [await user(), await user('owner')]
  const { node } = await server(owner.id)
  await db.updateTable('vm_hosts').set({ enabled: true }).where('node_id', '=', node).execute()
  const id = uuidv7()
  await db
    .insertInto('vms')
    .values({
      id,
      name: 'vm',
      node_id: node,
      owner_id: owner.id,
      vcpus: 1,
      memory: GB,
      network_bps: 50_000_000,
      mac: `52:54:01:${id.slice(-6).replace(/(..)(..)(..)/, '$1:$2:$3')}`,
      status: 'ready',
    })
    .execute()
  const report = (rx: number, tx: number) => recordTraffic('vm', [{ id, rx: BigInt(rx), tx: BigInt(tx) }])
  const sent = async () => {
    const v = (await buildVms(node))!.vms.find((x) => x.id === id)!
    return [Number(v.networkBps), v.networkOff]
  }
  const notes = async () =>
    (
      await db
        .selectFrom('notifications')
        .select('params')
        .where('user_id', '=', owner.id)
        .where('kind', '=', 'traffic.limit')
        .execute()
    ).length
  return { id, node, owner, admin, report, sent, notes, at: `/vms/${id}` }
}
test('traffic is added up across restarts and other nodes', async () => {
  const m = await machine()
  const used = async () => (await m.owner.call('GET', m.at)).body.traffic
  await m.report(60, 10)
  await m.report(100, 10)
  await m.report(100, 10)
  expect(await used()).toMatchObject({ received: 100, sent: 10, used: 110, over: false })
  // Another node starts at zero.
  await m.report(7, 3)
  expect(await used()).toMatchObject({ received: 107, sent: 13 })
})
test('at the limit the network gets slow or goes off, and comes back', async () => {
  const m = await machine()
  await m.report(0, 0)
  const set = async (trafficLimit: object) =>
    expect((await m.admin.call('PATCH', m.at, { trafficLimit })).status).toBe(204)
  await set({ max: 1000, slow: 2_000_000 })
  await m.report(600, 300)
  expect([await m.sent(), await m.notes()]).toEqual([[50_000_000, false], 0])
  await m.report(700, 300)
  await m.report(800, 300)
  expect([await m.sent(), await m.notes()]).toEqual([[2_000_000, false], 1])
  // Only one setting was sent. The others stay.
  await set({ after: 'off' })
  expect(await m.sent()).toEqual([50_000_000, true])
  await set({ count: 'out' })
  expect(await m.sent()).toEqual([50_000_000, false])
  await set({ count: 'in', max: 800 })
  expect(await m.sent()).toEqual([50_000_000, true])
  // A new month begins while the machine is off and sends nothing.
  await db
    .updateTable('traffic')
    .set({ period: sql`period - interval '1 month'` } as any)
    .where('subject_id', '=', m.id)
    .execute()
  expect(await m.sent()).toEqual([50_000_000, false])
  await sweepTraffic()
  const row = () => db.selectFrom('traffic').selectAll().where('subject_id', '=', m.id).executeTakeFirst()
  expect((await row())?.over).toBe(false)
  await m.report(850, 300)
  expect((await viewTraffic(m.id, {})).received).toBe(50)
  await db.deleteFrom('vms').where('id', '=', m.id).execute()
  await sweepTraffic()
  expect(await row()).toBeUndefined()
})
test('owners cannot change the limit, and a slow speed never makes it faster', async () => {
  const m = await machine()
  expect((await m.owner.call('PATCH', m.at, { trafficLimit: { max: 0 } })).status).toBe(403)
  const at = (bps: number) => networkNow({ max: 1, slow: 5_000_000 }, { rx: 1, tx: 0 }, bps).networkBps
  expect([at(0), at(1_000_000), at(9_000_000)]).toEqual([5_000_000n, 1_000_000n, 5_000_000n])
})
test('servers have the same limit, and only their own node counts', async () => {
  const [owner, admin] = [await user(), await user('owner')]
  const [s, other] = [await server(owner.id), await server(owner.id)]
  const send = (node: string, rx: bigint, tx: bigint) =>
    messageFrom(node, 'metrics', { servers: [], traffic: [{ serverId: s.id, rx, tx }] })
  const limits = { network: 1_250_000, traffic: { max: 1000, after: 'off' } }
  expect((await admin.call('PATCH', `/admin/servers/${s.id}/build`, { limits })).status).toBe(204)
  await send(s.node, 0n, 0n)
  await send(other.node, 5000n, 5000n)
  // 10 Mbit/s. The panel keeps bytes, the node gets bits.
  expect((await buildSpec(s.id)).limits).toMatchObject({ networkBps: 10_000_000n, networkOff: false })
  await send(s.node, 500n, 600n)
  expect((await buildSpec(s.id)).limits).toMatchObject({ networkOff: true })
  expect((await owner.call('GET', `/servers/${s.id}`)).body.traffic).toMatchObject({ used: 1100, over: true })
})
test('a node reports impossible sums', async () => {
  const m = await machine()
  await recordTraffic('vm', [{ id: m.id, rx: 0n, tx: -5n }])
  for (const n of [2n ** 64n - 1n, 1n, 2n ** 64n - 1n])
    await recordTraffic('vm', [{ id: m.id, rx: n, tx: n }])
  expect((await viewTraffic(m.id, {})).received).toBe(2 ** 60)
})

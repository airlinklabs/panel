import { sql } from 'kysely'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { encrypt, uuidv7 } from '../src/core/crypto.ts'
import { addressOf, publicAddress, seal, sealGate, tunnelState } from '../src/core/tunnel.ts'
import { db } from '../src/db/index.ts'
import { portFree, wgKeys } from '../src/modules/vm/core.ts'
import { boot, server, shutdown, user } from './helpers.ts'

beforeAll(boot)
afterAll(shutdown)

const taken = async (node: string, port: number) =>
  (await sql<{ t: boolean }>`select shared_port_taken(${node}::uuid, ${port}) as t`.execute(db)).rows[0]!.t
const port = (node: string, n: number, serverId: string | null) =>
  db
    .insertInto('allocations')
    .values({ id: uuidv7(), node_id: node, ip: '0.0.0.0', port: n, server_id: serverId })
    .execute()
/** A node at home that uses the line of another one. */
async function pair() {
  const owner = await user()
  const [a, b] = [await server(owner.id), await server(owner.id)]
  const [gate, home] = [a.node, b.node]
  await db.updateTable('nodes').set({ address: '203.0.113.9' }).where('id', '=', gate).execute()
  await db
    .updateTable('nodes')
    .set({ address: '192.168.1.10', info: JSON.stringify({ sftpPort: 2022 }) })
    .where('id', '=', home)
    .execute()
  const [k, g] = [wgKeys(), wgKeys()]
  await db
    .insertInto('node_gateways')
    .values({
      node_id: gate,
      public_key: g.publicKey,
      private_key_enc: encrypt(g.privateKey, sealGate(gate)),
      port: 51819,
    })
    .execute()
  await db
    .insertInto('node_tunnels')
    .values({
      node_id: home,
      gateway_node_id: gate,
      public_key: k.publicKey,
      private_key_enc: encrypt(k.privateKey, seal(home, 'private_key')),
      sftp_port: 20022,
    })
    .execute()
  return { a, b, gate, home, k, g }
}

test('a port is used only once at a shared address', async () => {
  const { a, b, gate, home } = await pair()
  await port(gate, 40001, a.id)
  await port(gate, 40002, null)
  await port(home, 40003, b.id)
  expect([await taken(home, 40001), await taken(home, 40002), await taken(gate, 40003)]).toEqual([
    true,
    false,
    true,
  ])
  // SFTP of the node behind it, and what the gateway itself needs
  expect([await taken(gate, 20022), await taken(home, 443), await taken(home, 51819)]).toEqual([
    true,
    true,
    true,
  ])
  const free = (n: number) => db.transaction().execute((t) => portFree(t, home, 'tcp', n))
  // Only ports in the list of the node are given out.
  expect(await free(40004)).toBe(false)
  await port(home, 40004, null)
  await port(home, 40001, null)
  expect([await free(40001), await free(40004)]).toEqual([false, true])
  // Nodes that have nothing to do with it are not affected.
  const other = await server((await user()).id)
  expect(await taken(other.node, 40001)).toBe(false)
})

test('both ends get matching settings, and only ports in use are passed on', async () => {
  const { b, gate, home, k, g } = await pair()
  await port(home, 41001, b.id)
  await port(home, 41002, null)
  const up: any = await tunnelState(home)
  const lent: any = await tunnelState(gate)
  const { number } = await db
    .selectFrom('node_tunnels')
    .select('number')
    .where('node_id', '=', home)
    .executeTakeFirstOrThrow()
  expect(up.up.tunnel).toMatchObject({
    privateKey: k.privateKey,
    addresses: [`${addressOf(number)}/32`],
    peers: [{ publicKey: g.publicKey, endpoint: '203.0.113.9:51819' }],
  })
  expect(lent.gate.tunnel.peers).toMatchObject([
    { publicKey: k.publicKey, allowedIps: [`${addressOf(number)}/32`] },
  ])
  const ports = lent.gate.ports.map((p: any) => `${p.protocol}:${p.port}:${p.target}`)
  expect(ports).toContain('tcp:41001:41001')
  expect(ports).toContain('udp:41001:41001')
  expect(ports).toContain('tcp:20022:2022')
  expect(ports.join()).not.toContain('41002')
})

test('people are sent to the address of the gateway, and it cannot be removed', async () => {
  const { gate, home } = await pair()
  const r = await db
    .selectFrom('nodes')
    .select(publicAddress().as('a'))
    .where('id', '=', home)
    .executeTakeFirstOrThrow()
  expect(r.a).toBe('203.0.113.9')
  const admin = (await user('owner')).call
  expect((await admin('DELETE', `/admin/nodes/${gate}`)).body.code).toBe('gateway_in_use')
  const view = await admin('GET', `/admin/nodes/${home}/tunnel`)
  expect(view.body.tunnel).toMatchObject({ kind: 'gateway', gateway: { id: gate }, sftpPort: 20022 })
  // Keys never leave the panel.
  expect(view.text).not.toMatch(/private/i)
  const other = await admin('GET', `/admin/nodes/${gate}/tunnel`)
  expect(other.body.clients).toMatchObject([{ id: home }])
  expect(other.body.gateways.find((x: any) => x.id === home).reason).toBe('tunnel_chain')
})

test('only administrators of nodes see and change tunnels', async () => {
  const { home, gate } = await pair()
  const nobody = (await user()).call
  const reader = (await user(['admin.nodes.read'])).call
  const body = { kind: 'gateway', gatewayNodeId: gate }
  expect((await nobody('GET', `/admin/nodes/${home}/tunnel`)).status).toBe(403)
  expect((await reader('GET', `/admin/nodes/${home}/tunnel`)).status).toBe(200)
  expect((await reader('PUT', `/admin/nodes/${home}/tunnel`, body)).status).toBe(403)
  expect((await reader('DELETE', `/admin/nodes/${home}/tunnel`)).status).toBe(403)
})

test('settings of WireGuard cannot carry others', async () => {
  const { home } = await pair()
  const admin = (await user('owner')).call
  const good = {
    kind: 'wireguard',
    addresses: ['10.0.0.2/32'],
    peerPublicKey: wgKeys().publicKey,
    endpoint: '198.51.100.4:51820',
  }
  const put = (x: object) => admin('PUT', `/admin/nodes/${home}/tunnel`, { ...good, ...x })
  for (const x of [
    { endpoint: '198.51.100.4:51820\nPostUp = reboot' },
    { peerPublicKey: 'x' },
    { addresses: ['10.0.0.2/32\nPostUp = reboot'] },
  ])
    expect((await put(x)).status).toBe(422)
  // Correct ones only fail because the node is not connected here.
  expect((await put({})).body.code).toBe('node_offline')
})

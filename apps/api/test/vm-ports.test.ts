import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { uuidv7 } from '../src/core/crypto.ts'
import { db } from '../src/db/index.ts'
import { portProblem, takePort } from '../src/modules/vm/core.ts'
import { boot, server, shutdown, user } from './helpers.ts'

// Nothing here talks to a node. Machines are only created on nodes that are connected.
vi.mock('../src/core/gateway.ts', async (original) => ({
  ...(await original<typeof import('../src/core/gateway.ts')>()),
  isOnline: () => true,
}))
beforeAll(boot)
afterAll(shutdown)
const GB = 1024 ** 3

/** A node with virtual machines, one network with IPv6 and the given ports. */
async function setup(ports: number[], address = '203.0.113.77') {
  const [admin, owner] = [await user('owner'), await user()]
  const s = await server(owner.id)
  const [pool, six, image] = [uuidv7(), uuidv7(), uuidv7()]
  await db
    .updateTable('nodes')
    .set({ address, info: JSON.stringify({ cpuThreads: 8, memoryTotal: 64 * GB }) })
    .where('id', '=', s.node)
    .execute()
  await db
    .updateTable('vm_hosts')
    .set({
      enabled: true,
      report: JSON.stringify({
        cpus: 8,
        memory: 64 * GB,
        kvm: true,
        // The first range is in use on the node.
        addresses: [{ ip: '10.99.1.5', prefix: 24 }],
        pools: { [pool]: { total: 500 * GB, used: 0 } },
      }),
    })
    .where('node_id', '=', s.node)
    .execute()
  await db.insertInto('vm_pools').values({ id: pool, node_id: s.node, name: 'vms' }).execute()
  await db
    .insertInto('vm_networks')
    .values({
      id: six,
      node_id: s.node,
      name: 'v6',
      nat: false,
      cidr: '2001:db8::/64',
      gateway: '2001:db8::1',
    })
    .execute()
  await db
    .insertInto('vm_images')
    .values({ id: image, name: image, kind: 'cloud', url: `https://example.com/${image}` } as any)
    .execute()
  if (ports.length)
    await db
      .insertInto('allocations')
      .values(ports.map((port) => ({ id: uuidv7(), node_id: s.node, ip: '0.0.0.0', port })))
      .execute()
  const make = (x: object = {}) =>
    admin.call('POST', '/vms', {
      name: 'box',
      nodeId: s.node,
      ownerId: owner.id,
      vcpus: 1,
      memory: GB,
      disks: [{ poolId: pool, size: 5 * GB }],
      imageId: image,
      networks: [{ id: six }],
      cloud: { password: 'long enough' },
      ...x,
    })
  return { admin, owner, node: s.node, server: s.id, six, make }
}
const row = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i)

test('a new machine gets IPv4 and four ports of the node by itself, one of them for SSH', async () => {
  const list = row(30_000, 40)
  const s = await setup(list)
  const r = await s.make()
  expect(r.status, r.text).toBeLessThan(300)
  const v = (await s.owner.call('GET', `/vms/${r.body.id}`)).body
  const four = v.networks.find((n: any) => !n.ip.includes(':'))
  expect(four).toMatchObject({ nat: true, prefix: 22 })
  // Not the range that the node uses itself.
  expect(four.ip).toMatch(/^10\.100\./)
  expect(v.networks).toHaveLength(2)
  expect(v.forwards).toHaveLength(4)
  for (const f of v.forwards) expect(list).toContain(f.port)
  expect(new Set(v.forwards.map((f: any) => f.port)).size).toBe(4)
  const ssh = v.forwards.filter((f: any) => f.target === 22)
  expect(ssh).toHaveLength(1)
  expect(v.forwards.filter((f: any) => f.target === f.port)).toHaveLength(3)
  expect(v.sharedIpv4).toBe('203.0.113.77')
  expect(v.ssh).toEqual({ host: '203.0.113.77', port: ssh[0].port })
  // The next one shares the network, but no port.
  const w = (await s.owner.call('GET', `/vms/${(await s.make()).body.id}`)).body
  expect(w.networks.find((n: any) => n.nat).id).toBe(four.id)
  const both = [...v.forwards, ...w.forwards].map((f: any) => f.port)
  expect(new Set(both).size).toBe(8)
  // Chosen at random, not one after the other.
  expect(both.sort()).not.toEqual(list.slice(0, 8))
})
test('behind the tunnel of the panel, only its public address is shown', async () => {
  const s = await setup(row(36_000, 10), '192.168.1.10')
  const keys = { public_key: 'x', private_key_enc: 'x' }
  await db
    .insertInto('panel_gateway')
    .values({ ...keys, address: '198.51.100.20' })
    .execute()
  await db
    .insertInto('node_tunnels')
    .values({ ...keys, node_id: s.node, via_panel: true, sftp_port: 20_022 })
    .execute()
  const { id } = (await s.make()).body
  const v = (await s.owner.call('GET', `/vms/${id}`)).body
  expect([v.sharedIpv4, v.nodeAddress, v.ssh.host]).toEqual(Array(3).fill('198.51.100.20'))
  const listed = (await s.owner.call('GET', '/vms')).body.find((x: any) => x.id === id)
  expect(listed.sharedIpv4).toBe('198.51.100.20')
  // Ports of a server that are bound to, or shown as, an address of the node.
  const add = (port: number, ip: string, alias: string | null, is_primary = false) =>
    db
      .insertInto('allocations')
      .values({ id: uuidv7(), node_id: s.node, server_id: s.server, port, ip, alias, is_primary })
      .execute()
  await add(36_100, '192.168.1.10', null, true)
  await add(36_101, '0.0.0.0', '10.0.0.7')
  await add(36_102, '0.0.0.0', 'play.example.com')
  const { allocations } = (await s.owner.call('GET', `/servers/${s.server}/network`)).body
  expect(allocations.map((a: any) => a.host)).toEqual(['198.51.100.20', '198.51.100.20', 'play.example.com'])
  expect((await s.owner.call('GET', `/servers/${s.server}`)).body.address.host).toBe('198.51.100.20')
})
test('IPv4 can be left out, and added to an existing machine later', async () => {
  const s = await setup(row(31_000, 10))
  const { id } = (await s.make({ ipv4: false })).body
  const get = async () => (await s.owner.call('GET', `/vms/${id}`)).body
  expect(await get()).toMatchObject({ forwards: [], sharedIpv4: null, ssh: { port: null } })
  await db.updateTable('vms').set({ status: 'ready' }).where('id', '=', id).execute()
  expect((await s.owner.call('POST', `/vms/${id}/ipv4`)).status).toBe(403)
  expect((await s.admin.call('POST', `/vms/${id}/ipv4`)).body).toEqual({ added: true })
  const v = await get()
  expect(v.forwards).toHaveLength(4)
  expect(v.networks).toHaveLength(2)
  expect((await s.admin.call('POST', `/vms/${id}/ipv4`)).body).toEqual({ added: false })
  expect((await get()).forwards).toEqual(v.forwards)
})
test('ports closed by the owner stay closed when the addresses change', async () => {
  const s = await setup(row(31_100, 10))
  const { id } = (await s.make()).body
  await db.updateTable('vms').set({ status: 'ready' }).where('id', '=', id).execute()
  const v = (await s.owner.call('GET', `/vms/${id}`)).body
  for (const f of v.forwards)
    expect((await s.owner.call('DELETE', `/vms/${id}/forwards/${f.id}`)).status).toBe(204)
  const nat = v.networks.find((n: any) => n.nat).id
  const put = (networks: object[]) => s.admin.call('PUT', `/vms/${id}/networks`, { networks })
  expect((await put([{ id: nat }])).status).toBe(204)
  expect((await s.owner.call('GET', `/vms/${id}`)).body.forwards).toEqual([])
  // Without the network and back again, it is like a new one.
  expect((await put([{ id: s.six }])).status).toBe(204)
  expect((await put([{ id: nat }])).status).toBe(204)
  expect((await s.owner.call('GET', `/vms/${id}`)).body.forwards).toHaveLength(4)
})
test('machines only get ports from the list of the node', async () => {
  const s = await setup([32_000, 32_001, 32_002, 32_003, 32_004])
  const { id } = (await s.make()).body
  await db.updateTable('vms').set({ status: 'ready' }).where('id', '=', id).execute()
  const open = (port?: number, protocol = 'tcp') =>
    s.admin.call('POST', `/vms/${id}/forwards`, { protocol, target: 80, ...(port ? { port } : {}) })
  await s.admin.call('PATCH', `/vms/${id}`, { limits: { forwards: 20 } })
  expect((await open(32_100)).body.code).toBe('port_not_listed')
  const mine = (await s.owner.call('GET', `/vms/${id}`)).body.forwards.map((f: any) => f.port)
  expect((await open(mine[0])).body.code).toBe('port_taken')
  // The machine may use its own port for UDP too.
  expect((await open(mine[0], 'udp')).status).toBeLessThan(300)
  const left = row(32_000, 5).find((p) => !mine.includes(p))
  expect((await open()).body.port).toBe(left)
  expect((await open()).body.code).toBe('no_free_port')
  // Without ports there is no machine either, and nothing of it is left.
  const before = await db.selectFrom('vms').select('id').where('node_id', '=', s.node).execute()
  expect((await s.make()).body.code).toBe('no_free_port')
  expect(await db.selectFrom('vms').select('id').where('node_id', '=', s.node).execute()).toEqual(before)
})
test('servers and machines never share a port', async () => {
  const s = await setup([33_000, 33_001, 33_002, 33_003])
  await db
    .updateTable('allocations')
    .set({ server_id: s.server })
    .where('node_id', '=', s.node)
    .where('port', '=', 33_000)
    .execute()
  // The same port at another address of the node counts too, because machines use all of them.
  await db
    .insertInto('allocations')
    .values({ id: uuidv7(), node_id: s.node, ip: '203.0.113.78', port: 33_000 })
    .execute()
  expect((await s.make()).body.code).toBe('no_free_port')
  await db.transaction().execute(async (t) => {
    expect(await portProblem(t, s.node, 'udp', 33_000)).toBe('port_taken')
    expect([33_001, 33_002, 33_003]).toContain(await takePort(t, s.node))
  })
  const { id } = (await s.make({ limits: { forwards: 3 } })).body
  const path = `/admin/nodes/${s.node}/allocations`
  const list = (await s.admin.call('GET', path)).body
  expect(list.filter((a: any) => a.machine?.id === id)).toHaveLength(3)
  expect((await s.admin.call('GET', `${path}?free=true`)).body.map((a: any) => a.port)).toEqual([33_000])
  // Ports in use stay when somebody removes all.
  expect((await s.admin.call('DELETE', path, { ids: list.map((a: any) => a.id) })).body.removed).toBe(1)
})
test('ports of a node can be changed and deleted, also in use', async () => {
  const s = await setup(row(37_000, 6))
  const path = `/admin/nodes/${s.node}/allocations`
  const list = async () => (await s.admin.call('GET', path)).body as any[]
  const { id } = (await s.make()).body
  const [free, other] = (await list()).filter((a) => !a.machine)
  const used = (await list()).find((a) => a.machine)
  const patch = (a: any, b: object) => s.admin.call('PATCH', `${path}/${a.id}`, b)
  const remove = (a: any) => s.admin.call('DELETE', `${path}/${a.id}`)
  const forwards = async () =>
    (await s.owner.call('GET', `/vms/${id}`)).body.forwards.map((f: any) => f.port) as number[]

  expect(
    (await patch(free, { port: 37_100, ip: '203.0.113.5', alias: 'a.example.com' })).status,
  ).toBeLessThan(300)
  expect((await list()).find((a) => a.id === free.id)).toMatchObject({
    port: 37_100,
    ip: '203.0.113.5',
    alias: 'a.example.com',
  })
  expect((await patch(free, { port: other.port })).body.code).toBe('port_listed')
  expect((await patch(free, { port: 70_000 })).status).toBe(422)
  expect((await patch(free, { ip: 'x' })).body.code).toBe('invalid_ip')

  // The machine keeps its port under the new number.
  expect((await patch(used, { port: 37_101 })).status).toBeLessThan(300)
  expect(await forwards()).toContain(37_101)
  expect(await forwards()).not.toContain(used.port)
  expect((await remove(used)).status).toBeLessThan(300)
  expect(await forwards()).toHaveLength(3)

  // The main port of a server can change, but not go.
  const give = (a: any, is_primary: boolean) =>
    db.updateTable('allocations').set({ server_id: s.server, is_primary }).where('id', '=', a.id).execute()
  await give(free, true)
  await give(other, false)
  expect((await remove(free)).body.code).toBe('port_is_main')
  expect((await patch(free, { port: 37_102 })).status).toBeLessThan(300)
  expect((await remove(other)).status).toBeLessThan(300)
  const { allocations } = (await s.owner.call('GET', `/servers/${s.server}/network`)).body
  expect(allocations.map((a: any) => a.port)).toEqual([37_102])

  // Managing nodes alone is not enough for a port that a server uses.
  const helper = await user(['admin.nodes.read', 'admin.nodes.manage'])
  expect((await helper.call('PATCH', `${path}/${free.id}`, { port: 37_103 })).status).toBe(403)
  expect((await s.owner.call('DELETE', `${path}/${free.id}`)).status).toBe(403)
})
test('machines created at the same time get different ports', async () => {
  const s = await setup(row(34_000, 12))
  const made = await Promise.all([s.make(), s.make(), s.make(), s.make()])
  expect(made.filter((r) => r.status < 300)).toHaveLength(3)
  expect(made.find((r) => r.status >= 300)!.body.code).toBe('no_free_port')
  const ports = await db.selectFrom('vm_forwards').select('port').where('node_id', '=', s.node).execute()
  expect(new Set(ports.map((p) => p.port)).size).toBe(12)
})
test('SSH stays open when a name is for something else, unless the name closes the rest', async () => {
  const s = await setup(row(35_000, 20))
  const domain = uuidv7()
  await db
    .insertInto('dns_domains')
    .values({
      id: domain,
      name: `${domain}.example.com`,
      provider: 'cloudflare',
      zone_id: 'x',
      token_enc: 'x',
    })
    .execute()
  const targets = async (locked: boolean) => {
    const naming = { domainId: domain, pattern: 'box-{n}', uses: [{ protocol: 'tcp', port: 80 }], locked }
    const r = await s.make({ naming })
    expect(r.status, r.text).toBeLessThan(300)
    return (await s.owner.call('GET', `/vms/${r.body.id}`)).body.forwards.map((f: any) => f.target)
  }
  expect(await targets(false)).toEqual(expect.arrayContaining([22, 80]))
  // Other ports would lead nowhere then.
  expect(await targets(true)).toEqual([80])
})
test('each new node starts with 20 ports that no other node has', async () => {
  const admin = await user('owner')
  const add = async () => {
    const r = await admin.call('POST', '/admin/nodes', { name: `new-${uuidv7()}`, address: '198.51.100.7' })
    expect(r.status, r.text).toBeLessThan(300)
    const l = (await admin.call('GET', `/admin/nodes/${r.body.id ?? r.body.node?.id}/allocations`)).body
    return l.map((a: any) => a.port) as number[]
  }
  const [a, b] = [await add(), await add()]
  expect([a.length, b.length, new Set([...a, ...b]).size]).toEqual([20, 20, 40])
})

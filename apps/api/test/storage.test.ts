import { afterAll, beforeAll, expect, test } from 'vitest'
import { uuidv7 } from '../src/core/crypto.ts'
import { buildSpec } from '../src/core/spec.ts'
import { db } from '../src/db/index.ts'
import { backupMount } from '../src/modules/backups.ts'
import { nodeQuery, pickStorage, poolId } from '../src/modules/nodes.ts'
import { saveStorage } from '../src/modules/storage.ts'
import { boot, server, shutdown, user } from './helpers.ts'

const GB = 1024 ** 3
beforeAll(async () => void (await boot()))
afterAll(shutdown)

async function setup() {
  const admin = await user('owner')
  const s = await server(admin.id)
  await db
    .updateTable('nodes')
    .set({ info: JSON.stringify({ diskTotal: 100 * GB, diskUsed: 10 * GB }) })
    .where('id', '=', s.node)
    .execute()
  const add = async (mount: string, total: number, kinds: any[] = ['servers']) => {
    await saveStorage(s.node, { name: 'disk', mount, total, used: 0, kinds })
    return (
      await db
        .selectFrom('vm_pools')
        .select('id')
        .where('node_id', '=', s.node)
        .where('mount', '=', mount)
        .executeTakeFirstOrThrow()
    ).id
  }
  const row = () => nodeQuery().where('nodes.id', '=', s.node).executeTakeFirstOrThrow()
  const at = `/admin/nodes/${s.node}`
  const list = async () => (await admin.call('GET', at)).body.storages as any[]
  return { ...s, admin, add, row, at, list }
}

test('every node starts with its data folder as storage', async () => {
  const s = await setup()
  const [data, ...more] = await s.list()
  expect(more).toEqual([])
  expect(data).toMatchObject({ mount: '', kinds: ['servers', 'server_backups'], total: 100 * GB, servers: 1 })
  // Alone it never says no: the limits of the node decide.
  expect(pickStorage(await s.row(), 500 * GB)?.id).toBe(data.id)
})
test('a server gets the storage with the most room, or the wanted one', async () => {
  const s = await setup()
  const disk = await s.add('/mnt/big', 1000 * GB)
  const pick = async (size: number, wanted?: string) => pickStorage(await s.row(), size, wanted)
  expect((await pick(GB))?.id).toBe(disk)
  expect(poolId((await pick(GB))!)).toBe(disk)
  const data = (await s.list())[0]
  expect(poolId((await pick(GB, data.id))!)).toBeNull()
  expect(await pick(5000 * GB)).toBeNull()
  // A disk that is not there takes no new servers.
  await db.updateTable('vm_pools').set({ error: 'pool_unavailable' }).where('id', '=', disk).execute()
  expect((await pick(GB))?.id).toBe(data.id)
  await expect(pick(GB, disk)).rejects.toMatchObject({ code: 'not_found' })
})
test('the node is told the disk, and what is on it is counted', async () => {
  const s = await setup()
  const disk = await s.add('/mnt/big', 1000 * GB)
  expect((await buildSpec(s.id)).storage).toBe('')
  await db.updateTable('servers').set({ pool_id: disk }).where('id', '=', s.id).execute()
  expect((await buildSpec(s.id)).storage).toBe('/mnt/big')
  expect((await s.list()).map((x) => x.servers)).toEqual([0, 1])
  const del = (await s.admin.call('DELETE', `${s.at}/storages/${disk}`)).body
  expect(del.error?.code ?? del.code).toBe('in_use')
})
test('one storage keeps the backups, and one always keeps servers', async () => {
  const s = await setup()
  expect(await backupMount(s.node)).toBe('')
  const disk = await s.add('/mnt/backups', 1000 * GB, ['server_backups', 'backups'])
  expect(await backupMount(s.node)).toBe('/mnt/backups')
  const data = (await s.list())[0]
  expect(data.kinds).toEqual(['servers'])
  const patch = (id: string, body: object) => s.admin.call('PATCH', `${s.at}/storages/${id}`, body)
  expect((await patch(data.id, { kinds: [] })).status).toBe(409)
  expect((await patch(data.id, { kinds: ['servers', 'server_backups'] })).status).toBe(204)
  expect(await backupMount(s.node)).toBe('')
  // Virtualization changes only what machines keep there.
  await patch(disk, { kinds: ['servers', 'backups'] })
  expect((await s.admin.call('PATCH', `/admin/vm/pools/${disk}`, { kinds: ['disks'] })).status).toBe(204)
  expect((await s.list())[1].kinds).toEqual(['servers', 'disks'])
  expect((await s.admin.call('DELETE', `/admin/vm/pools/${disk}`)).status).toBe(204)
  expect((await s.list())[1].kinds).toEqual(['servers'])
  expect((await s.admin.call('DELETE', `${s.at}/storages/${data.id}`)).status).toBe(409)
  expect((await s.admin.call('DELETE', `${s.at}/storages/${disk}`)).status).toBe(204)
  expect(await s.list()).toHaveLength(1)
})
test('two storages never share a disk, and names stay apart', async () => {
  const s = await setup()
  await s.add('/mnt/a', GB)
  await expect(s.add('/mnt/a', GB)).rejects.toMatchObject({ code: 'mount_taken' })
  await s.add('/mnt/b', GB)
  expect((await s.list()).map((x) => x.name)).toEqual(['local', 'disk', 'disk 2'])
})
test('only administrators of nodes change storages, and never on another node', async () => {
  const s = await setup()
  const disk = await s.add('/mnt/a', GB)
  const reader = await user(['admin.nodes.read', 'admin.servers.read', 'admin.vms.manage'])
  const at = `${s.at}/storages`
  expect((await reader.call('GET', s.at)).status).toBe(200)
  for (const [m, p, b] of [
    ['POST', at, { name: 'x', kinds: ['servers'], mount: '/mnt/x' }],
    ['POST', `${at}/check`, undefined],
    ['PATCH', `${at}/${disk}`, { name: 'x' }],
    ['DELETE', `${at}/${disk}`, undefined],
  ] as const)
    expect((await reader.call(m, p, b)).status, `${m} ${p}`).toBe(403)
  const other = await setup()
  expect((await s.admin.call('PATCH', `${other.at}/storages/${disk}`, { name: 'x' })).status).toBe(404)
  expect((await s.admin.call('PATCH', `${at}/${uuidv7()}`, { name: 'x' })).status).toBe(404)
  // Never both, never neither.
  for (const b of [{}, { mount: '/a', device: '/dev/sdb' }])
    expect((await s.admin.call('POST', at, { name: 'x', kinds: ['servers'], ...b })).status).toBe(422)
})

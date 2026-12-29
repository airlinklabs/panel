import { type StorageKind, storageKind } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { uuidv7 } from '../core/crypto.ts'
import { conflict, isForeignKey, isUnique, notFound } from '../core/errors.ts'
import { capabilities, command, isOnline } from '../core/gateway.ts'
import { router } from '../core/http.ts'
import { enqueue } from '../core/jobs.ts'
import type { Actor } from '../core/policy.ts'
import { type Db, db } from '../db/index.ts'
import { requireNode } from './nodes.ts'
import { push } from './vm/core.ts'

const forServers = (kinds: string[]) => kinds.some((k) => k === 'servers' || k === 'server_backups')
const fail = (e: unknown): never => {
  if (isUnique(e)) throw conflict('name_taken')
  if (isForeignKey(e)) throw conflict('in_use')
  throw e
}
const lock = (trx: Db, nodeId: string) =>
  trx.selectFrom('vm_hosts').select('node_id').where('node_id', '=', nodeId).forUpdate().execute()
/** Backups of servers are kept in one place per node, so choosing a storage for them takes it from the others. */
const onlyOne = (trx: Db, nodeId: string, id: string) =>
  trx
    .updateTable('vm_pools')
    .set({ kinds: sql`array_remove(kinds, 'server_backups')` })
    .where('node_id', '=', nodeId)
    .where('id', '!=', id)
    .execute()
/** New servers must always find a place. */
async function keepOne(trx: Db, nodeId: string) {
  const left = await trx
    .selectFrom('vm_pools')
    .select('id')
    .where('node_id', '=', nodeId)
    .where(sql<boolean>`'servers' = any(kinds)`)
    .executeTakeFirst()
  if (!left) throw conflict('last_storage')
}

export async function saveStorage(
  nodeId: string,
  s: { name: string; kinds: StorageKind[]; mount: string; total?: number; used?: number },
) {
  const id = uuidv7()
  await db
    .transaction()
    .execute(async (trx) => {
      await lock(trx, nodeId)
      const all = await trx
        .selectFrom('vm_pools')
        .select(['name', 'mount'])
        .where('node_id', '=', nodeId)
        .execute()
      if (all.some((p) => p.mount === s.mount)) throw conflict('mount_taken')
      // Formatting a disk takes a while. A name that was taken in the meantime must not lose the storage.
      let name = s.name
      for (let i = 2; all.some((p) => p.name === name); i++) name = `${s.name} ${i}`
      await trx
        .insertInto('vm_pools')
        .values({ id, node_id: nodeId, ...s, name })
        .execute()
      if (s.kinds.includes('server_backups')) await onlyOne(trx, nodeId, id)
    })
    .catch(fail)
  await push(nodeId)
}

export async function checkNode(nodeId: string) {
  if (isOnline(nodeId) && !capabilities(nodeId).includes('kvm')) throw conflict('daemon_too_old')
  const r = await command(nodeId, { case: 'vmCheck', value: {} }, 60_000)
  const report = JSON.stringify(r)
  await db
    .insertInto('vm_hosts')
    .values({ node_id: nodeId, report })
    .onConflict((c) => c.column('node_id').doUpdateSet({ report }))
    .execute()
  return r
}

export interface NewStorage {
  name: string
  kinds: StorageKind[]
  mount?: string
  device?: string
}
/** Uses a mounted disk, or formats an empty one or free space of LVM first, which is a job. */
export async function addStorage(actor: Actor, n: { id: string; name: string }, b: NewStorage) {
  if (forServers(b.kinds) && isOnline(n.id) && !capabilities(n.id).includes('storage'))
    throw conflict('daemon_too_old')
  if (
    await db
      .selectFrom('vm_pools')
      .select('id')
      .where('node_id', '=', n.id)
      .where('name', '=', b.name)
      .executeTakeFirst()
  )
    throw conflict('name_taken')
  const r = await checkNode(n.id)
  const note = () =>
    audit(actor, {
      action: 'vm.pool.create',
      targetType: 'node',
      targetId: n.id,
      changes: { node: n.name, name: b.name, mount: b.mount, device: b.device },
    })
  if (b.device) {
    // Older daemons do not report free space in LVM.
    if (![...r.disks, ...(r.spaces ?? [])].some((d: any) => d.path === b.device))
      throw conflict('disk_not_empty')
    const jobId = await enqueue({
      type: 'vm.disk',
      actorId: actor.userId,
      nodeId: n.id,
      concurrencyKey: `vm-host:${n.id}`,
      input: { op: 'prepare_disk', device: b.device, name: b.name, kinds: b.kinds, label: b.name },
    })
    await note()
    return { jobId }
  }
  const m = r.mounts.find((m: any) => m.path === b.mount)
  if (!m) throw notFound('mount')
  // The disk with the data folder is already a storage.
  if (r.data?.mount === m.path) throw conflict('mount_taken')
  await saveStorage(n.id, {
    name: b.name,
    kinds: b.kinds,
    mount: m.path,
    total: Number(m.total) || 0,
    used: Math.max(0, (Number(m.total) || 0) - (Number(m.free) || 0)),
  })
  await note()
  return { jobId: null }
}

export async function changeStorage(
  actor: Actor,
  p: { id: string; node_id: string; name: string; mount: string; kinds: string[] },
  b: { name?: string; kinds?: StorageKind[] },
) {
  if (
    p.mount &&
    b.kinds &&
    forServers(b.kinds) &&
    isOnline(p.node_id) &&
    !capabilities(p.node_id).includes('storage')
  )
    throw conflict('daemon_too_old')
  if (b.name !== undefined || b.kinds)
    await db
      .transaction()
      .execute(async (trx) => {
        await lock(trx, p.node_id)
        await trx.updateTable('vm_pools').set(b).where('id', '=', p.id).execute()
        if (b.kinds?.includes('server_backups')) await onlyOne(trx, p.node_id, p.id)
        await keepOne(trx, p.node_id)
      })
      .catch(fail)
  await audit(actor, {
    action: 'vm.pool.update',
    targetType: 'node',
    targetId: p.node_id,
    changes: { name: p.name, ...b },
  })
}

export async function removeStorage(
  actor: Actor,
  p: { id: string; node_id: string; name: string; mount: string },
) {
  if (!p.mount) throw conflict('data_folder')
  await db
    .transaction()
    .execute(async (trx) => {
      await lock(trx, p.node_id)
      await trx
        .updateTable('servers')
        .set({ pool_id: null })
        .where('pool_id', '=', p.id)
        .where('deleted_at', 'is not', null)
        .execute()
      await trx.deleteFrom('vm_pools').where('id', '=', p.id).execute()
      await keepOne(trx, p.node_id)
    })
    .catch(fail)
  await push(p.node_id)
  await audit(actor, {
    action: 'vm.pool.delete',
    targetType: 'node',
    targetId: p.node_id,
    changes: { name: p.name },
  })
}

export const storageName = z.string().trim().min(1).max(60)
export default function storage(app: FastifyInstance) {
  const route = router(app, '/admin/nodes', 'Nodes')
  const one = async (actor: Actor, params: any) => {
    const n = await requireNode(actor, params.nodeId, 'admin.nodes.manage')
    const p = await db
      .selectFrom('vm_pools')
      .selectAll()
      .where('id', '=', params.storageId)
      .where('node_id', '=', n.id)
      .executeTakeFirst()
    if (!p) throw notFound('storage')
    return p
  }
  route('POST /:nodeId/storages/check', {
    summary: 'Look for the disks of a node',
    policy: { admin: 'admin.nodes.manage' },
    response: z.looseObject({}),
    handler: async ({ actor, params }) =>
      checkNode((await requireNode(actor, (params as any).nodeId, 'admin.nodes.manage')).id),
  })
  route('POST /:nodeId/storages', {
    summary:
      'Use a mounted disk of a node for servers, backups or virtual machines, format an empty one for it, or take free space from LVM',
    policy: { admin: 'admin.nodes.manage', elevated: true },
    status: 201,
    body: z
      .object({
        name: storageName,
        kinds: z.array(storageKind).min(1),
        mount: z.string().min(1).max(400).optional(),
        device: z.string().min(1).max(200).optional(),
      })
      .refine((b) => !!b.mount !== !!b.device),
    response: z.object({ jobId: z.string().nullable() }),
    handler: async ({ actor, params, body }) =>
      addStorage(actor, await requireNode(actor, (params as any).nodeId, 'admin.nodes.manage'), body),
  })
  route('PATCH /:nodeId/storages/:storageId', {
    summary: 'Change the name of a storage and what it is used for',
    policy: { admin: 'admin.nodes.manage' },
    body: z.object({ name: storageName.optional(), kinds: z.array(storageKind).optional() }),
    handler: async ({ actor, params, body }) => changeStorage(actor, await one(actor, params), body),
  })
  route('DELETE /:nodeId/storages/:storageId', {
    summary: 'Stop using a storage. Its files stay on the node.',
    policy: { admin: 'admin.nodes.manage', elevated: true },
    handler: async ({ actor, params }) => removeStorage(actor, await one(actor, params)),
  })
}

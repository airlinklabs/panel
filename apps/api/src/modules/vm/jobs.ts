import { isIP } from 'node:net'
import { type StorageKind, vmBackupPlan } from '@airlink/schemas'
import { bus } from '../../core/bus.ts'
import { decrypt, uuidv7 } from '../../core/crypto.ts'
import { ApiError, conflict, isUnique, notFound } from '../../core/errors.ts'
import { command, isOnline, notify } from '../../core/gateway.ts'
import { defineCron, defineJob, enqueue, type JobContext, JobError } from '../../core/jobs.ts'
import { log } from '../../core/log.ts'
import { nodeIPv4 } from '../../core/tunnel.ts'
import { type Db, db } from '../../db/index.ts'
import { type DnsRecord, providers } from '../domains.ts'
import { child } from '../infra.ts'
import { saveStorage } from '../storage.ts'
import {
  connected,
  getVm,
  hostRow,
  peerFor,
  plain,
  portProblem,
  push,
  slug,
  takeAddress,
  takePort,
  type VmRow,
  vmParts,
} from './core.ts'

interface File {
  poolId: string
  kind: 'images' | 'disks' | 'backups'
  name: string
}
interface Copy {
  from?: File
  to: File
  size?: number
  url?: string
  checksum?: string
}
export interface Task {
  op: 'setup' | 'prepare_disk' | 'fetch' | 'copy' | 'grow' | 'delete' | 'backup'
  vmId?: string
  files?: Copy[]
  device?: string
  label?: string
  [k: string]: unknown
}
/** Permits for other nodes are made when the task starts, so none of them is kept in the database. */
async function build(nodeId: string, t: Task) {
  const file = async (f: File | undefined, write: boolean) => {
    if (!f) return
    const p = await db.selectFrom('vm_pools').select('node_id').where('id', '=', f.poolId).executeTakeFirst()
    if (!p) throw new JobError('pool_missing')
    return {
      ...f,
      peer: await peerFor(nodeId, p.node_id, `${f.poolId}/${f.kind}/${f.name}`, write),
    }
  }
  return {
    case: 'vm' as const,
    value: {
      op: t.op,
      vmId: t.vmId ?? '',
      device: t.device ?? '',
      files: await Promise.all(
        (t.files ?? []).map(async (f) => ({
          from: await file(f.from, false),
          to: await file(f.to, true),
          size: BigInt(f.size ?? 0),
          url: f.url ?? '',
          checksum: f.checksum ?? '',
        })),
      ),
    },
  }
}
const onNodeJob = (type: string, onDone?: Parameters<typeof defineJob>[1]['onDone']) =>
  defineJob(type, {
    where: 'node',
    build: (j) => build(j.node_id!, j.input as unknown as Task) as any,
    onDone,
  })

onNodeJob('vm.task')
onNodeJob('vm.setup', async (job, status, result) => {
  if (status !== 'succeeded') return
  await db
    .updateTable('vm_hosts')
    .set({ report: JSON.stringify(result), enabled: !!result?.ready })
    .where('node_id', '=', job.node_id!)
    .execute()
  await push(job.node_id!)
})
onNodeJob('vm.disk', async (job, status, result) => {
  if (status !== 'succeeded') return
  const { name, kinds } = job.input as { name: string; kinds: StorageKind[] }
  await saveStorage(job.node_id!, { name, kinds, mount: result.mount })
})
onNodeJob('vm.backup', async (job, status, result) => {
  const { backupId, vmId } = job.input as { backupId: string; vmId: string }
  await db
    .updateTable('vm_backups')
    .set({
      status: status === 'succeeded' ? 'ready' : 'failed',
      size: Number(result?.size ?? 0),
      error: status === 'succeeded' ? null : (job.error_code ?? status),
      finished_at: new Date(),
    })
    .where('id', '=', backupId)
    .execute()
  await db
    .updateTable('vms')
    .set({ status: 'ready', updated_at: new Date() })
    .where('id', '=', vmId)
    .where('status', '=', 'busy')
    .execute()
  if (status === 'succeeded') await prune(vmId)
})

// ── Images ────────────────────────────────────────────────────────────────────
type Parent = JobContext['job']
/** Brings an image to the node: from another node of the cluster when one has it, otherwise from its address. */
export async function ensureImage(parent: Parent, imageId: string, nodeId: string, signal: AbortSignal) {
  const image = await db.selectFrom('vm_images').selectAll().where('id', '=', imageId).executeTakeFirst()
  if (!image) throw new JobError('image_missing')
  const pools = await db.selectFrom('vm_pools').selectAll().where('node_id', '=', nodeId).execute()
  // Images are needed where machines run, even if the pool is not meant as a library.
  const pool =
    pools.find((p) => p.kinds.includes('images') && !p.error) ?? pools.find((p) => p.kinds.includes('disks'))
  if (!pool) throw new JobError('no_pool')
  const mine = pools.map((p) => p.id)
  for (let i = 0; i < 1200; i++) {
    const have = await db
      .selectFrom('vm_image_files')
      .selectAll()
      .where('image_id', '=', imageId)
      .where('pool_id', 'in', mine)
      .execute()
    const ready = have.find((h) => h.status === 'ready')
    if (ready) return ready.pool_id
    // Somebody else is already loading it.
    if (!have.some((h) => h.status === 'loading' && h.updated_at.getTime() > Date.now() - 3 * 3600_000)) break
    if (signal.aborted) throw new JobError('cancelled')
    await new Promise((r) => setTimeout(r, 3000))
  }
  const set = (status: string, error: string | null = null) =>
    db
      .insertInto('vm_image_files')
      .values({ image_id: imageId, pool_id: pool.id, status, error })
      .onConflict((c) =>
        c.columns(['image_id', 'pool_id']).doUpdateSet({ status, error, updated_at: new Date() }),
      )
      .execute()
  await set('loading')
  const to = { poolId: pool.id, kind: 'images' as const, name: imageId }
  try {
    let from: File | undefined
    for (const o of await db
      .selectFrom('vm_image_files as f')
      .innerJoin('vm_pools as p', 'p.id', 'f.pool_id')
      .innerJoin('vm_hosts as h', 'h.node_id', 'p.node_id')
      .select(['p.id', 'p.node_id', 'h.roles'])
      .where('f.image_id', '=', imageId)
      .where('f.status', '=', 'ready')
      .where('p.node_id', '!=', nodeId)
      .execute())
      if (o.roles.includes('images') && isOnline(o.node_id) && (await connected(nodeId, o.node_id))) {
        from = { ...to, poolId: o.id }
        break
      }
    const r = await child(
      parent,
      'vm.task',
      nodeId,
      {
        op: 'fetch',
        label: image.name,
        files: [from ? { from, to } : { to, url: image.url, checksum: image.checksum }],
      } satisfies Task,
      signal,
    )
    await db
      .updateTable('vm_images')
      .set({ size: Number(r.size), min_disk: Number(r.virtualSize) })
      .where('id', '=', imageId)
      .execute()
    await set('ready')
  } catch (e) {
    await set('failed', (e as { code?: string }).code ?? 'failed')
    throw e
  }
  return pool.id
}
defineJob('vm.image', {
  where: 'panel',
  async run({ job, signal, progress }) {
    const { imageId, vmId } = job.input as { imageId: string; vmId?: string }
    await progress({ phase: 'image' })
    const poolId = await ensureImage(job, imageId, job.node_id!, signal)
    if (vmId) {
      // An installation disk that was put into a machine.
      await db
        .updateTable('vms')
        .set({ iso_image_id: imageId, iso_pool_id: poolId })
        .where('id', '=', vmId)
        .execute()
      await push(job.node_id!)
    }
    return { poolId }
  },
})

// ── Machines ──────────────────────────────────────────────────────────────────
export async function must(id: string) {
  const vm = await getVm(id)
  if (!vm) throw new JobError('vm_missing')
  return vm
}
export const setStatus = (id: string, status: string, error: string | null = null) =>
  db.updateTable('vms').set({ status, error, updated_at: new Date() }).where('id', '=', id).execute()
/** Turns the machine off, kindly if possible. Returns whether it was on. */
async function off(vm: VmRow, signal: AbortSignal, force = false) {
  const state = async () =>
    (await db.selectFrom('vms').select('state').where('id', '=', vm.id).executeTakeFirst())?.state
  if ((await state()) === 'offline') return false
  const act = (action: string) =>
    command(vm.node_id, { case: 'vmPower', value: { vmId: vm.id, action } }, 30_000).catch((e) => {
      if ((e as ApiError).code !== 'vm_off') throw e
    })
  if (!force) {
    await act('stop')
    for (let i = 0; i < 90 && (await state()) !== 'offline'; i++) {
      if (signal.aborted) throw new JobError('cancelled')
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
  if ((await state()) !== 'offline') await act('kill')
  return true
}
const on = (vm: { id: string; node_id: string }) =>
  command(vm.node_id, { case: 'vmPower', value: { vmId: vm.id, action: 'start' } }, 40_000).catch(
    (e: ApiError) => {
      // A plugin starts it later. The task itself worked.
      if (e.code === 'held_by_plugin') return
      throw new JobError(e.code, String(e.params?.message ?? e.message))
    },
  )

defineJob('vm.create', {
  where: 'panel',
  async run({ job, signal, progress }) {
    const { vmId, again } = job.input as { vmId: string; again?: boolean }
    const vm = await must(vmId)
    try {
      if (again) {
        await progress({ phase: 'stopping' })
        await off(vm, signal, true)
      }
      const { disks } = await vmParts([vmId])
      let image: { poolId: string; id: string } | null = null
      if (vm.image_id) {
        await progress({ phase: 'image' })
        image = { id: vm.image_id, poolId: await ensureImage(job, vm.image_id, vm.node_id, signal) }
      }
      await progress({ phase: 'building' })
      await push(vm.node_id)
      await child(
        job,
        'vm.task',
        vm.node_id,
        {
          op: 'copy',
          vmId,
          label: vm.name,
          files: disks
            // A new installation keeps every disk but the first.
            .filter((d) => !again || d.position === 0)
            .map((d) => ({
              to: { poolId: d.pool_id, kind: 'disks' as const, name: d.id },
              size: Number(d.size),
              ...(image && d.position === 0
                ? { from: { poolId: image.poolId, kind: 'images' as const, name: image.id } }
                : {}),
            })),
        } satisfies Task,
        signal,
      )
      await setStatus(vmId, 'ready')
      if (!again) await syncName(vmId)
      await progress({ phase: 'starting' })
      await push(vm.node_id)
      await on(vm)
    } catch (e) {
      await setStatus(vmId, 'failed', (e as { code?: string }).code ?? 'failed')
      throw e
    }
  },
})
defineJob('vm.iso', {
  where: 'panel',
  async run({ job, signal, progress }) {
    const { vmId, imageId } = job.input as { vmId: string; imageId: string }
    const vm = await must(vmId)
    try {
      await progress({ phase: 'image' })
      const poolId = await ensureImage(job, imageId, vm.node_id, signal)
      const { disks } = await vmParts([vmId])
      await db
        .updateTable('vms')
        .set({ iso_image_id: imageId, iso_pool_id: poolId, boot_iso: true })
        .where('id', '=', vmId)
        .execute()
      await progress({ phase: 'building' })
      await push(vm.node_id)
      await child(
        job,
        'vm.task',
        vm.node_id,
        {
          op: 'copy',
          vmId,
          label: vm.name,
          files: disks.map((d) => ({
            to: { poolId: d.pool_id, kind: 'disks' as const, name: d.id },
            size: Number(d.size),
          })),
        } satisfies Task,
        signal,
      )
      await setStatus(vmId, 'ready')
      await syncName(vmId)
      await push(vm.node_id)
      await on(vm)
    } catch (e) {
      await setStatus(vmId, 'failed', (e as { code?: string }).code ?? 'failed')
      throw e
    }
  },
})
defineJob('vm.delete', {
  where: 'panel',
  async run({ job, signal, progress, log: say }) {
    const { vmId, force } = job.input as { vmId: string; force?: boolean }
    const vm = await must(vmId)
    try {
      const { disks } = await vmParts([vmId])
      const backups = await db
        .selectFrom('vm_backups as b')
        .innerJoin('vm_pools as p', 'p.id', 'b.pool_id')
        .select(['b.id', 'b.pool_id', 'b.disks', 'p.node_id'])
        .where('vm_id', '=', vmId)
        .execute()
      await progress({ phase: 'stopping' })
      if (isOnline(vm.node_id)) await off(vm, signal, true)
      else if (!force) throw new JobError('node_offline')
      await push(vm.node_id)
      await progress({ phase: 'deleting' })
      const drop = async (nodeId: string, files: Copy[]) => {
        if (!files.length) return
        try {
          await child(job, 'vm.task', nodeId, { op: 'delete', label: vm.name, files } satisfies Task, signal)
        } catch (e) {
          if (!force) throw e
          await say(`Files left behind: ${(e as Error).message}`)
        }
      }
      if (isOnline(vm.node_id))
        await drop(vm.node_id, [
          ...disks.map((d) => ({ to: { poolId: d.pool_id, kind: 'disks' as const, name: d.id } })),
          ...(vm.uefi && disks[0]
            ? [{ to: { poolId: disks[0].pool_id, kind: 'disks' as const, name: vm.id } }]
            : []),
        ])
      for (const b of backups)
        if (isOnline(b.node_id) || !force) await drop(b.node_id, backupFiles(b.id, b.pool_id, b.disks))
      await dropName(vmId)
      await db.deleteFrom('vms').where('id', '=', vmId).execute()
      bus.emit('vm.deleted', { vmId })
      await push(vm.node_id)
    } catch (e) {
      await setStatus(vmId, 'failed', (e as { code?: string }).code ?? 'failed')
      throw e
    }
  },
})
/** Moves a machine that is off to another node of the cluster. The old disks stay until the new node has all of them. */
defineJob('vm.move', {
  where: 'panel',
  async run({ job, signal, progress, log: say }) {
    const i = job.input as { vmId: string; nodeId: string; poolId: string; networkIds: string[] }
    const vm = await must(i.vmId)
    let moved = false
    try {
      await progress({ phase: 'stopping' })
      const was = await off(vm, signal)
      const { disks, forwards } = await vmParts([vm.id])
      await progress({ phase: 'copying' })
      await child(
        job,
        'vm.task',
        i.nodeId,
        {
          op: 'copy',
          vmId: vm.id,
          label: vm.name,
          files: disks.map((d) => ({
            from: { poolId: d.pool_id, kind: 'disks' as const, name: d.id },
            to: { poolId: i.poolId, kind: 'disks' as const, name: d.id },
          })),
        } satisfies Task,
        signal,
      )
      await db.transaction().execute(async (trx) => {
        await trx.deleteFrom('vm_addresses').where('vm_id', '=', vm.id).execute()
        await trx.deleteFrom('vm_forwards').where('vm_id', '=', vm.id).execute()
        await trx
          .updateTable('vms')
          .set({
            node_id: i.nodeId,
            iso_image_id: null,
            iso_pool_id: null,
            boot_iso: false,
            // The machine has to learn its new addresses.
            cloud_revision: vm.cloud_revision + 1,
          })
          .where('id', '=', vm.id)
          .execute()
        await trx.updateTable('vm_disks').set({ pool_id: i.poolId }).where('vm_id', '=', vm.id).execute()
        const got = []
        for (const n of i.networkIds) got.push(await takeAddress(trx, i.nodeId, n, vm.id))
        if (got.some((g) => g.nat))
          for (const f of forwards)
            await trx
              .insertInto('vm_forwards')
              .values({
                id: uuidv7(),
                vm_id: vm.id,
                node_id: i.nodeId,
                protocol: f.protocol,
                target: f.target,
                port: await nextPort(trx, i.nodeId, vm.id, f.protocol, f.port),
              })
              .execute()
      })
      moved = true
      await setStatus(vm.id, 'ready')
      await push(vm.node_id)
      await push(i.nodeId)
      await syncName(vm.id)
      await push(i.nodeId)
      await progress({ phase: 'deleting' })
      await child(
        job,
        'vm.task',
        vm.node_id,
        {
          op: 'delete',
          label: vm.name,
          files: [
            ...disks.map((d) => ({ to: { poolId: d.pool_id, kind: 'disks' as const, name: d.id } })),
            ...(vm.uefi && disks[0]
              ? [{ to: { poolId: disks[0].pool_id, kind: 'disks' as const, name: vm.id } }]
              : []),
          ],
        } satisfies Task,
        signal,
      ).catch((e) => say(`Old disks left behind: ${(e as Error).message}`))
      if (was) await on({ id: vm.id, node_id: i.nodeId })
    } catch (e) {
      // Until everything has arrived nothing was changed, so the machine is as before.
      await setStatus(vm.id, 'ready', moved ? null : ((e as { code?: string }).code ?? 'failed'))
      throw e
    }
  },
})
async function nextPort(trx: Db, nodeId: string, vmId: string, protocol: string, wish: number) {
  return (await portProblem(trx, nodeId, protocol, wish, vmId)) ? takePort(trx, nodeId) : wish
}

// ── Backups ───────────────────────────────────────────────────────────────────
type BackupDisk = { id: string; position: number; size: number }
export const backupFiles = (id: string, poolId: string, disks: unknown): Copy[] =>
  (disks as BackupDisk[]).map((d) => ({ to: { poolId, kind: 'backups' as const, name: `${id}.${d.id}` } }))
/** Where backups of a machine can go: its own node and nodes of the cluster that keep backups. */
export async function backupPools(nodeId: string) {
  const h = await hostRow(nodeId)
  const all = await db
    .selectFrom('vm_pools as p')
    .innerJoin('vm_hosts as h', 'h.node_id', 'p.node_id')
    .innerJoin('nodes as n', 'n.id', 'p.node_id')
    .selectAll('p')
    .select(['h.roles', 'h.cluster_id', 'n.name as node_name'])
    .where('h.enabled', '=', true)
    .orderBy('p.name')
    .execute()
  const out = []
  for (const p of all) {
    if (!p.kinds.includes('backups') || !p.roles.includes('backups')) continue
    if (p.node_id !== nodeId && (p.cluster_id !== h?.cluster_id || !(await connected(nodeId, p.node_id))))
      continue
    out.push(p)
  }
  // Another node first: a copy on the same machine is lost together with it.
  return out.sort((a, b) => Number(a.node_id === nodeId) - Number(b.node_id === nodeId))
}
export async function startBackup(
  vm: VmRow,
  o: { actorId: string | null; name: string; poolId?: string | null; automatic?: boolean },
) {
  if (vm.status !== 'ready') throw conflict('vm_busy')
  if (!isOnline(vm.node_id)) throw new ApiError(503, 'node_offline')
  const pools = await backupPools(vm.node_id)
  const pool = o.poolId ? pools.find((p) => p.id === o.poolId) : pools[0]
  if (!pool) throw o.poolId ? notFound('pool') : conflict('no_backup_pool')
  const { disks } = await vmParts([vm.id])
  const id = uuidv7()
  await db
    .insertInto('vm_backups')
    .values({
      id,
      vm_id: vm.id,
      pool_id: pool.id,
      name: o.name,
      automatic: !!o.automatic,
      disks: JSON.stringify(disks.map((d) => ({ id: d.id, position: d.position, size: Number(d.size) }))),
    })
    .execute()
  await setStatus(vm.id, 'busy')
  const jobId = await enqueue({
    type: 'vm.backup',
    actorId: o.actorId,
    nodeId: vm.node_id,
    concurrencyKey: `vm:${vm.id}`,
    input: {
      op: 'backup',
      vmId: vm.id,
      backupId: id,
      label: vm.name,
      files: disks.map((d) => ({
        from: { poolId: d.pool_id, kind: 'disks', name: d.id },
        to: { poolId: pool.id, kind: 'backups', name: `${id}.${d.id}` },
      })),
    } satisfies Task,
  })
  return { id, jobId }
}
export async function removeBackup(id: string, actorId: string | null) {
  const b = await db
    .selectFrom('vm_backups as b')
    .innerJoin('vm_pools as p', 'p.id', 'b.pool_id')
    .innerJoin('vms as v', 'v.id', 'b.vm_id')
    .selectAll('b')
    .select(['p.node_id', 'v.name as vm'])
    .where('b.id', '=', id)
    .executeTakeFirst()
  if (!b) throw notFound('backup')
  if (b.status === 'running') throw conflict('vm_busy')
  if (!isOnline(b.node_id)) throw new ApiError(503, 'node_offline')
  const jobId = await enqueue({
    type: 'vm.task',
    actorId,
    nodeId: b.node_id,
    input: { op: 'delete', label: b.vm, files: backupFiles(b.id, b.pool_id, b.disks) } satisfies Task,
  })
  await db.deleteFrom('vm_backups').where('id', '=', id).execute()
  return { jobId }
}
/** Old automatic backups make room for new ones. Those made by hand stay. */
async function prune(vmId: string) {
  const vm = await getVm(vmId)
  if (!vm) return
  const plan = vmBackupPlan.parse(vm.backup)
  const old = await db
    .selectFrom('vm_backups')
    .select('id')
    .where('vm_id', '=', vmId)
    .where('automatic', '=', true)
    .where('status', '=', 'ready')
    .orderBy('id', 'desc')
    .offset(plan.keep)
    .execute()
  for (const b of old)
    await removeBackup(b.id, null).catch((err) => log.warn({ err, backup: b.id }, 'old VM backup stays'))
}
defineCron('vm-backups', '*/20 * * * *', async () => {
  for (const { id } of await db
    .selectFrom('vms')
    .select('id')
    .where('status', '=', 'ready')
    .where('suspended_at', 'is', null)
    .execute()) {
    const vm = await getVm(id)
    const plan = vmBackupPlan.parse(vm?.backup ?? {})
    if (!vm || plan.every === 'never') continue
    const last = await db
      .selectFrom('vm_backups')
      .select('created_at')
      .where('vm_id', '=', id)
      .where('automatic', '=', true)
      .orderBy('id', 'desc')
      .executeTakeFirst()
    const wait = (plan.every === 'day' ? 24 : 168) * 3600_000 - 15 * 60_000
    if (last && Date.now() - last.created_at.getTime() < wait) continue
    await startBackup(vm, { actorId: null, name: '', poolId: plan.poolId, automatic: true }).catch((err) =>
      log.warn({ err: (err as Error).message, vm: id }, 'automatic VM backup not possible'),
    )
  }
})
defineJob('vm.restore', {
  where: 'panel',
  async run({ job, signal, progress }) {
    const { vmId, backupId } = job.input as { vmId: string; backupId: string }
    const vm = await must(vmId)
    try {
      const b = await db
        .selectFrom('vm_backups')
        .selectAll()
        .where('id', '=', backupId)
        .where('vm_id', '=', vmId)
        .executeTakeFirst()
      if (!b) throw new JobError('backup_missing')
      const { disks } = await vmParts([vmId])
      await progress({ phase: 'stopping' })
      const was = await off(vm, signal)
      await progress({ phase: 'restoring' })
      const files = (b.disks as unknown as BackupDisk[]).flatMap((x) => {
        const d = disks.find((y) => y.id === x.id)
        return d
          ? [
              {
                from: { poolId: b.pool_id, kind: 'backups' as const, name: `${b.id}.${x.id}` },
                to: { poolId: d.pool_id, kind: 'disks' as const, name: d.id },
                // The disk may have grown since then.
                size: Number(d.size),
              },
            ]
          : []
      })
      await child(
        job,
        'vm.task',
        vm.node_id,
        { op: 'copy', vmId, label: vm.name, files } satisfies Task,
        signal,
      )
      await setStatus(vmId, 'ready')
      if (was) await on(vm)
    } catch (e) {
      await setStatus(vmId, 'ready', (e as { code?: string }).code ?? 'failed')
      throw e
    }
  },
})
/** Tasks that were cut off by a restart of the panel must not lock a machine for good. */
defineCron('vm-stuck', '*/5 * * * *', async () => {
  const rows = await db
    .selectFrom('vms')
    .select(['id', 'status'])
    .where('status', 'in', ['busy', 'creating', 'deleting'])
    .where('updated_at', '<', new Date(Date.now() - 60_000))
    .execute()
  for (const v of rows) {
    const job = await db
      .selectFrom('jobs')
      .select('id')
      .where('concurrency_key', '=', `vm:${v.id}`)
      .where('status', 'in', ['queued', 'waiting', 'running', 'cancelling'])
      .executeTakeFirst()
    if (!job) await setStatus(v.id, v.status === 'busy' ? 'ready' : 'failed', 'interrupted')
  }
})

// ── Names ─────────────────────────────────────────────────────────────────────
const tokenOf = (d: { id: string; token_enc: string }) =>
  decrypt(d.token_enc, `dns_domains:token_enc:${d.id}`)
/** The first name of a pattern that nobody has. */
export async function freeName(
  trx: Db,
  n: { domainId: string; pattern: string },
  v: { name: string; node: string },
) {
  for (let i = 1; i < 10_000; i++) {
    const name = n.pattern
      .replaceAll('{n}', String(i).padStart(2, '0'))
      .replaceAll('{name}', slug(v.name))
      .replaceAll('{node}', slug(v.node))
    const label = n.pattern.includes('{n}') || i === 1 ? name : name.replace(/^[^.]+/, (x) => `${x}-${i}`)
    if (label.split('.').some((l) => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)))
      throw conflict('invalid_name')
    const used =
      (await trx
        .selectFrom('vm_names')
        .select('vm_id')
        .where('domain_id', '=', n.domainId)
        .where('name', '=', label)
        .executeTakeFirst()) ??
      (await trx
        .selectFrom('subdomains')
        .select('id')
        .where('domain_id', '=', n.domainId)
        .where('name', '=', label)
        .executeTakeFirst())
    if (!used) return label
  }
  throw conflict('name_taken')
}
/** Makes the DNS records match the addresses of the machine. Problems are shown next to the name. */
export async function syncName(vmId: string) {
  const vm = await getVm(vmId)
  const { addresses, names } = await vmParts([vmId])
  const n = names[0]
  if (!vm || !n) return
  const d = await db
    .selectFrom('dns_domains')
    .selectAll()
    .where('id', '=', n.domain_id)
    .executeTakeFirstOrThrow()
  const full = `${n.name}.${d.name}`
  const direct = addresses.filter((a) => !a.nat).map((a) => plain(a.ip))
  const wanted: DnsRecord[] = []
  const add = (type: DnsRecord['type'], value: string) => {
    if (value && !wanted.some((w) => w.type === type && w.value === value))
      wanted.push({ type, name: full, value })
  }
  for (const ip of direct) add(ip.includes(':') ? 'AAAA' : 'A', ip)
  // Machines behind the address of the node are reached through its IPv4, also when they have an own IPv6 address.
  if (addresses.some((a) => a.nat)) {
    const host = vm.node_address
    const v4 = await nodeIPv4(vm.node_id, host)
    if (v4) add('A', v4)
    // A name can not point to another name and to addresses at the same time.
    else if (host && !isIP(host) && host !== 'localhost' && !wanted.length) add('CNAME', host)
  }
  const old = n.records as unknown as { id: string; type: string; value: string }[]
  const keep = old.filter((o) => wanted.some((w) => w.type === o.type && w.value === o.value))
  let error: string | null = wanted.length ? null : 'no_public_address'
  const records = [...keep]
  try {
    const p = providers[d.provider]!
    for (const o of old.filter((x) => !keep.includes(x))) await p.remove(tokenOf(d), d.zone_id, o.id)
    for (const w of wanted.filter((x) => !keep.some((o) => o.type === x.type && o.value === x.value)))
      records.push({ id: await p.create(tokenOf(d), d.zone_id, w), type: w.type, value: w.value })
  } catch (e) {
    error = String((e as ApiError).params?.message ?? (e as Error).message).slice(0, 300)
  }
  await db
    .updateTable('vm_names')
    .set({ records: JSON.stringify(records), error })
    .where('vm_id', '=', vmId)
    .execute()
}
// Names made before a node got its tunnel or before the panel knew its IPv4 get the missing record here.
defineCron('vm-names', '*/10 * * * *', async () => {
  for (const n of await db.selectFrom('vm_names').select('vm_id').execute())
    await syncName(n.vm_id).catch((err) =>
      log.warn(
        { err: (err as Error).message, vm: n.vm_id },
        'could not update the address of a machine name',
      ),
    )
})
export async function dropName(vmId: string) {
  const { names } = await vmParts([vmId])
  const n = names[0]
  if (!n) return
  const d = await db
    .selectFrom('dns_domains')
    .selectAll()
    .where('id', '=', n.domain_id)
    .executeTakeFirstOrThrow()
  for (const r of n.records as unknown as { id: string }[])
    await providers[d.provider]!.remove(tokenOf(d), d.zone_id, r.id).catch((err) =>
      log.error({ err: (err as Error).message, record: r.id }, 'DNS record left behind'),
    )
  await db.deleteFrom('vm_names').where('vm_id', '=', vmId).execute()
}
export async function giveName(
  trx: Db,
  vm: { id: string; name: string; node: string },
  n: { domainId: string; pattern: string; uses: unknown[]; locked: boolean },
) {
  const name = await freeName(trx, n, vm)
  await trx
    .insertInto('vm_names')
    .values({
      vm_id: vm.id,
      domain_id: n.domainId,
      name,
      uses: JSON.stringify(n.uses),
      locked: n.locked,
    })
    .execute()
    .catch((e) => {
      throw isUnique(e) ? conflict('name_taken') : e
    })
}
/** Ends open screens of people who may no longer see them. */
export const closeScreens = (nodeId: string, vmId: string, userId = '') =>
  notify(nodeId, { case: 'revokeSessions', value: { userId, serverId: vmId } })

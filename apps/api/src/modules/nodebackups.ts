import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, notFound } from '../core/errors.ts'
import { capabilities, command, isOnline, notify } from '../core/gateway.ts'
import { iso, router } from '../core/http.ts'
import { defineJob, enqueue, getJob, JobError } from '../core/jobs.ts'
import type { Actor } from '../core/policy.ts'
import { lockPorts } from '../core/tunnel.ts'
import { type Db, db } from '../db/index.ts'
import { createBackup } from './backups.ts'
import { child } from './infra.ts'
import { nodeQuery, pickStorage, poolId, requireNode } from './nodes.ts'
import { applyNow, takePorts } from './servers.ts'

/** Waits for a job that was started elsewhere. */
async function settled(id: string, signal: AbortSignal) {
  for (;;) {
    const j = await getJob(id)
    if (!j || ['succeeded', 'failed', 'cancelled'].includes(j.status)) return j
    if (signal.aborted) throw new JobError('cancelled')
    await new Promise((r) => setTimeout(r, 700))
  }
}
defineJob('node.backup', {
  where: 'panel',
  async run({ job, signal, progress, log }) {
    const { id, targetId } = job.input as { id: string; targetId: string }
    const n = await db.selectFrom('node_backups').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
    const cfg = await command(n.node_id!, { case: 'readConfig', value: {} }, 15_000)
    const ports = await db
      .selectFrom('allocations')
      .select(['ip', 'port', 'alias', 'notes', 'server_id', 'is_primary'])
      .where('node_id', '=', n.node_id)
      .execute()
    await db
      .updateTable('node_backups')
      .set({
        daemon_config: cfg.config,
        network: JSON.stringify(ports.map((p) => ({ ...p, ip: p.ip.split('/')[0] }))),
      })
      .where('id', '=', id)
      .execute()
    const servers = await db
      .selectFrom('servers')
      .select(['id', 'name', 'node_id'])
      .where('node_id', '=', n.node_id)
      .where('deleted_at', 'is', null)
      .orderBy('name')
      .execute()
    let done = 0
    let failed = 0
    await progress({ phase: 'backups', done, total: servers.length, unit: 'items' })
    // Two at a time: backups are heavy on the disk that the games also use.
    const queue = [...servers]
    await Promise.all(
      [0, 1].map(async () => {
        for (let s = queue.shift(); s; s = queue.shift()) {
          if (signal.aborted) throw new JobError('cancelled')
          let error: string | null = null
          let backup: string | null = null
          try {
            // The limits of the owner do not apply to backups the administrator makes.
            const b = await createBackup(
              null,
              { ...s, feature_limits: { backups: 1_000_000 } },
              { name: n.node_name, targetId },
            )
            backup = b.id
            const j = await settled(b.jobId, signal)
            if (j?.status !== 'succeeded') error = j?.error_code ?? 'failed'
            else await db.updateTable('backups').set({ locked: true }).where('id', '=', b.id).execute()
          } catch (e) {
            if (signal.aborted) throw e
            error = (e as ApiError).code ?? (e as Error).message
          }
          if (error) {
            failed++
            await log(`${s.name}: ${error}`)
          }
          await db
            .insertInto('node_backup_items')
            .values({ node_backup_id: id, server_id: s.id, backup_id: error ? null : backup, error })
            .execute()
          await progress({ phase: 'backups', done: ++done, total: servers.length, unit: 'items' })
        }
      }),
    )
    await db
      .updateTable('node_backups')
      .set({
        status: !failed ? 'succeeded' : failed === servers.length ? 'failed' : 'partial',
        finished_at: new Date(),
      })
      .where('id', '=', id)
      .execute()
    return { servers: servers.length - failed, failed }
  },
  async onDone(job, status) {
    if (status !== 'succeeded')
      await db
        .updateTable('node_backups')
        .set({ status: 'failed', finished_at: new Date() })
        .where('id', '=', (job.input as any).id)
        .execute()
  },
})
defineJob('node.restore', {
  where: 'panel',
  async run({ job, signal, progress, log }) {
    const i = job.input as {
      id: string
      nodeId: string
      servers: string[]
      ip: string | null
      start: boolean
    }
    const n = await db.selectFrom('node_backups').selectAll().where('id', '=', i.id).executeTakeFirstOrThrow()
    const items = await db
      .selectFrom('node_backup_items as x')
      .innerJoin('servers as s', 's.id', 'x.server_id')
      .innerJoin('backups as b', 'b.id', 'x.backup_id')
      .innerJoin('backup_repositories as r', 'r.id', 'b.repository_id')
      .innerJoin('backup_targets as t', 't.id', 'r.target_id')
      .leftJoin('vm_pools as p', 'p.id', 's.pool_id')
      .select(['s.id', 's.name', 's.node_id', 'b.id as backup', 't.kind', 'p.error as pool_error'])
      .select(sql<number>`(s.limits->>'disk')::float8`.as('disk'))
      .where('x.node_backup_id', '=', i.id)
      .where('s.deleted_at', 'is', null)
      .execute()
    const wanted = items.filter((x) => !i.servers.length || i.servers.includes(x.id))
    const network = n.network as unknown as {
      ip: string
      port: number
      alias: string | null
      notes: string
      server_id: string | null
      is_primary: boolean
    }[]
    let done = 0
    const failed: { server: string; code: string }[] = []
    await progress({ phase: 'restoring', done, total: wanted.length, unit: 'items' })
    for (const s of wanted) {
      if (signal.aborted) throw new JobError('cancelled')
      try {
        const from = s.node_id
        // The disk it was on belongs to the other machine, or did not survive.
        const place = async (trx: Db) => {
          const n = await nodeQuery(trx).where('nodes.id', '=', i.nodeId).executeTakeFirstOrThrow()
          const p = pickStorage(n, s.disk)
          return p && poolId(p)
        }
        if (from === i.nodeId && s.pool_error && capabilities(i.nodeId).includes('storage')) {
          await db
            .updateTable('servers')
            .set({ pool_id: await place(db) })
            .where('id', '=', s.id)
            .execute()
          await applyNow(s.id)
        }
        if (from !== i.nodeId) {
          // A local backup lies on the lost machine itself.
          if (s.kind === 'local') throw new JobError('backup_is_local')
          await db.transaction().execute(async (trx) => {
            await lockPorts(trx)
            const ports = network.filter((p) => p.server_id === s.id)
            await trx
              .updateTable('allocations')
              .set({ server_id: null, is_primary: false })
              .where('server_id', '=', s.id)
              .execute()
            for (const p of ports) {
              // Used by a machine of this node, or at the same public address.
              const shared = (
                await sql<{
                  t: boolean
                }>`select shared_port_taken(${i.nodeId}::uuid, ${p.port}) or exists (
                  select 1 from vm_forwards f where f.node_id = ${i.nodeId}::uuid and f.port = ${p.port}) as t`.execute(
                  trx,
                )
              ).rows[0]?.t
              const got = shared
                ? undefined
                : await trx
                    .insertInto('allocations')
                    .values({
                      id: uuidv7(),
                      node_id: i.nodeId,
                      ip: i.ip ?? p.ip,
                      port: p.port,
                      alias: p.alias,
                      notes: p.notes,
                      server_id: s.id,
                      is_primary: p.is_primary,
                    })
                    .onConflict((c) =>
                      c
                        .columns(['node_id', 'ip', 'port'])
                        .doUpdateSet({ server_id: s.id, is_primary: p.is_primary })
                        .where('allocations.server_id', 'is', null),
                    )
                    .returning('id')
                    .executeTakeFirst()
              if (got) continue
              // Another server uses this port here, so the restored one gets a free one.
              const [free] = await takePorts(trx, i.nodeId, s.id, 1)
              if (p.is_primary)
                await trx
                  .updateTable('allocations')
                  .set({ is_primary: true })
                  .where('id', '=', free!.id)
                  .execute()
              await log(`${s.name}: port ${p.port} is in use on this node. The server now has ${free!.port}.`)
            }
            await trx
              .updateTable('servers')
              .set({ node_id: i.nodeId, pool_id: await place(trx), state: 'offline', transferring_to: null })
              .where('id', '=', s.id)
              .execute()
          })
          // The node has to know the server before its restore starts.
          await applyNow(s.id)
          notify(from, { case: 'removeServer', value: { serverId: s.id, deleteFiles: false } })
        }
        await child(
          job,
          'backup.restore',
          i.nodeId,
          { backupId: s.backup, paths: [], wipe: true, label: s.name },
          signal,
          s.id,
        )
        await db.updateTable('servers').set({ install_state: 'ready' }).where('id', '=', s.id).execute()
        if (i.start)
          await command(i.nodeId, { case: 'power', value: { serverId: s.id, action: 'start' } }).catch(
            () => {},
          )
      } catch (e) {
        if (signal.aborted) throw e
        const code = (e as JobError).code ?? 'failed'
        failed.push({ server: s.name, code })
        await log(`${s.name}: ${code} ${(e as Error).message}`)
      }
      await progress({ phase: 'restoring', done: ++done, total: wanted.length, unit: 'items' })
    }
    if (failed.length && failed.length === wanted.length)
      throw new JobError(failed[0]!.code, failed.map((f) => `${f.server}: ${f.code}`).join('\n'))
    return { servers: wanted.length - failed.length, failed }
  },
})

export default function nodeBackups(app: FastifyInstance) {
  const route = router(app, '/admin/node-backups', 'Nodes')
  const allowed = async (a: Actor, id: string) => {
    const n = await db.selectFrom('node_backups').selectAll().where('id', '=', id).executeTakeFirst()
    if (!n) throw notFound('node_backup')
    if (n.node_id) await requireNode(a, n.node_id, 'admin.nodes.manage')
    return n
  }
  const itemView = z.object({
    serverId: z.string(),
    name: z.string(),
    nodeId: z.string(),
    backupId: z.string().nullable(),
    size: z.number().nullable(),
    error: z.string().nullable(),
  })
  const view = z.object({
    id: z.string(),
    nodeId: z.string().nullable(),
    node: z.string(),
    status: z.string(),
    jobId: z.string().nullable(),
    servers: z.number(),
    createdAt: iso,
    finishedAt: iso.nullable(),
  })
  const show = (n: any) => ({
    id: n.id,
    nodeId: n.node_id,
    node: n.node_name,
    status: n.status,
    jobId: n.job_id,
    servers: Number(n.servers),
    createdAt: n.created_at,
    finishedAt: n.finished_at,
  })
  const base = () =>
    db
      .selectFrom('node_backups as n')
      .selectAll('n')
      .select((e) =>
        e
          .selectFrom('node_backup_items')
          .select((x) => x.fn.countAll<number>().as('c'))
          .whereRef('node_backup_id', '=', 'n.id')
          .where('backup_id', 'is not', null)
          .as('servers'),
      )
  route('GET /', {
    summary: 'Backups of whole nodes',
    policy: { admin: 'admin.nodes.manage' },
    response: z.array(view),
    handler: async ({ actor }) => {
      const out = []
      for (const n of await base().orderBy('n.id', 'desc').limit(200).execute())
        if (!n.node_id || (await requireNode(actor, n.node_id, 'admin.nodes.manage').catch(() => null)))
          out.push(show(n))
      return out
    },
  })
  route('GET /:nodeBackupId', {
    summary: 'One node backup with its servers and the daemon configuration',
    policy: { admin: 'admin.nodes.manage' },
    response: view.extend({ daemonConfig: z.string(), items: z.array(itemView) }),
    handler: async ({ actor, params }) => {
      const id = (params as any).nodeBackupId
      await allowed(actor, id)
      const n = await base().where('n.id', '=', id).executeTakeFirstOrThrow()
      const items = await db
        .selectFrom('node_backup_items as x')
        .innerJoin('servers as s', 's.id', 'x.server_id')
        .leftJoin('backups as b', 'b.id', 'x.backup_id')
        .select(['s.id', 's.name', 's.node_id', 'x.backup_id', 'x.error', 'b.size'])
        .where('node_backup_id', '=', id)
        .orderBy('s.name')
        .execute()
      return {
        ...show(n),
        daemonConfig: n.daemon_config,
        items: items.map((s) => ({
          serverId: s.id,
          name: s.name,
          nodeId: s.node_id,
          backupId: s.backup_id,
          size: s.size === null ? null : Number(s.size),
          error: s.error,
        })),
      }
    },
  })
  route('POST /', {
    summary: 'Back up all servers and the configuration of a node',
    policy: { admin: 'admin.nodes.manage' },
    status: 202,
    body: z.object({ nodeId: z.uuid(), targetId: z.uuid() }),
    response: z.object({ id: z.string(), jobId: z.string(), warning: z.string().nullable() }),
    handler: async ({ actor, body }) => {
      const n = await requireNode(actor, body.nodeId, 'admin.nodes.manage')
      if (!isOnline(n.id)) throw new ApiError(503, 'node_offline')
      const t = await db
        .selectFrom('backup_targets')
        .select('kind')
        .where('id', '=', body.targetId)
        .executeTakeFirst()
      if (!t) throw notFound('backup_target')
      if (
        await db
          .selectFrom('node_backups')
          .select('id')
          .where('node_id', '=', n.id)
          .where('status', '=', 'running')
          .executeTakeFirst()
      )
        throw conflict('backup_running')
      const id = uuidv7()
      await db
        .insertInto('node_backups')
        .values({ id, node_id: n.id, node_name: n.name, target_id: body.targetId })
        .execute()
      const jobId = await enqueue({
        type: 'node.backup',
        actorId: actor.userId,
        nodeId: n.id,
        input: { id, targetId: body.targetId, label: n.name },
      })
      await db.updateTable('node_backups').set({ job_id: jobId }).where('id', '=', id).execute()
      await audit(actor, { action: 'node.backup', targetType: 'node', targetId: n.id })
      return { id, jobId, warning: t.kind === 'local' ? 'backup_is_local' : null }
    },
  })
  route('POST /:nodeBackupId/restore', {
    summary: 'Restore servers of a node backup, on the same or another node',
    policy: { admin: 'admin.nodes.manage', elevated: true },
    status: 202,
    body: z.object({
      nodeId: z.uuid(),
      servers: z.array(z.uuid()).max(10_000).default([]),
      ip: z.union([z.ipv4(), z.ipv6()]).nullable().default(null),
      start: z.boolean().default(false),
    }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, params, body }) => {
      const b = await allowed(actor, (params as any).nodeBackupId)
      const n = await requireNode(actor, body.nodeId, 'admin.nodes.manage')
      if (!isOnline(n.id)) throw new ApiError(503, 'node_offline')
      if (b.status === 'running') throw conflict('backup_running')
      const jobId = await enqueue({
        type: 'node.restore',
        actorId: actor.userId,
        input: { id: b.id, ...body, label: n.name },
        concurrencyKey: `node:${n.id}`,
      })
      await audit(actor, {
        action: 'node.restore',
        targetType: 'node',
        targetId: n.id,
        changes: { backup: b.id, servers: body.servers.length || 'all' },
      })
      return { jobId }
    },
  })
  route('DELETE /:nodeBackupId', {
    summary: 'Forget a node backup. The backups of its servers stay and can be deleted there.',
    policy: { admin: 'admin.nodes.manage', elevated: true },
    handler: async ({ actor, params }) => {
      const b = await allowed(actor, (params as any).nodeBackupId)
      if (b.status === 'running') throw conflict('backup_running')
      await db
        .updateTable('backups')
        .set({ locked: false })
        .where('id', 'in', (e) =>
          e
            .selectFrom('node_backup_items')
            .select('backup_id')
            .where('node_backup_id', '=', b.id)
            .where('backup_id', 'is not', null)
            .$castTo<{ backup_id: string }>(),
        )
        .execute()
      await db.deleteFrom('node_backups').where('id', '=', b.id).execute()
      await audit(actor, { action: 'node.backup.delete', targetType: 'node', targetId: b.node_id })
    },
  })
}

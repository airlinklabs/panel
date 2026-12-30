import { type ImageSpec, serverLimits } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import ipaddr from 'ipaddr.js'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { bus } from '../core/bus.ts'
import { config } from '../core/config.ts'
import { uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, invalid, isUnique, notFound } from '../core/errors.ts'
import { capabilities, command, isOnline, nodeToken, notify } from '../core/gateway.ts'
import { iso, router, routes } from '../core/http.ts'
import { cancel, defineJob, enqueue, getJob, JobError } from '../core/jobs.ts'
import { type Actor, requireAdmin, requireServer } from '../core/policy.ts'
import { buildSpec, extendSpec } from '../core/spec.ts'
import { directUrl, lockPorts, portUsable } from '../core/tunnel.ts'
import { db } from '../db/index.ts'
import { backupMount } from './backups.ts'
import { capacity, pickStorage, placeServer, poolId, requireNode } from './nodes.ts'
import {
  applyNow,
  assertIdle,
  createBody,
  createServer,
  power,
  relay,
  takePorts,
  touchServer,
} from './servers.ts'

extendSpec(async (id, spec) => {
  const mounts = await db
    .selectFrom('server_mounts')
    .innerJoin('mounts', 'mounts.id', 'mount_id')
    .select(['source', 'target', 'read_only'])
    .where('server_id', '=', id)
    .execute()
  spec.mounts = mounts.map((m) => ({ source: m.source, target: m.target, readOnly: m.read_only }))
  const rules = await db
    .selectFrom('firewall_rules')
    .selectAll()
    .where('server_id', '=', id)
    .orderBy('position')
    .execute()
  spec.firewall = rules.map((r) => ({
    action: r.action,
    cidr: r.cidr,
    port: r.port ?? 0,
    protocol: r.protocol === 'any' ? '' : r.protocol,
  }))
})

/** Starts a step on a node and waits for it. Cancelling the outer job cancels the step. */
export async function child(
  parent: { id: string; actor_id: string | null; server_id: string | null },
  type: string,
  nodeId: string,
  input: object,
  signal: AbortSignal,
  serverId = parent.server_id,
): Promise<any> {
  const wait = Promise.withResolvers<void>()
  let id = ''
  const off = bus.on('job.finished', (e) => {
    if (e.jobId === id) wait.resolve()
  })
  const stop = () => void cancel(id).catch(() => {})
  try {
    id = await enqueue({ type, parentId: parent.id, actorId: parent.actor_id, serverId, nodeId, input })
    signal.addEventListener('abort', stop, { once: true })
    for (;;) {
      const j = await getJob(id)
      if (!j) throw new JobError('internal')
      if (j.status === 'succeeded') return j.result
      if (j.status === 'failed') throw new JobError(j.error_code ?? 'failed', j.error_message ?? '')
      if (j.status === 'cancelled') throw new JobError('cancelled')
      await Promise.race([wait.promise, new Promise((r) => setTimeout(r, 5000).unref())])
    }
  } finally {
    off()
    signal.removeEventListener('abort', stop)
  }
}
defineJob('transfer.send', { where: 'node', build: async () => ({ case: 'transferSend', value: {} }) as any })
defineJob('transfer.receive', {
  where: 'node',
  async build(job) {
    const i = job.input as { sourceNode: string; sourceServer: string; clone: boolean }
    const n = await db
      .selectFrom('nodes')
      .select(directUrl().as('direct_url'))
      .where('id', '=', i.sourceNode)
      .executeTakeFirstOrThrow()
    const token = nodeToken(i.sourceNode, {
      userId: '',
      serverId: i.sourceServer,
      permissions: ['node.transfer'],
      ttl: 12 * 3600,
    })
    return {
      case: 'transferReceive',
      value: {
        sourceUrl: n.direct_url
          ? `${n.direct_url.replace(/\/$/, '')}/v1/servers/${i.sourceServer}/transfer`
          : `/api/node/v1/transfer/${i.sourceNode}/${i.sourceServer}`,
        token,
        clone: i.clone,
        backupStorage: await backupMount(job.node_id!),
      },
    } as any
  },
})
const live = (id: string) => bus.live({ topic: `server:${id}`, type: 'server', data: { id } })
/** Puts everything back when a transfer did not finish. The source was never changed. */
async function undoTransfer(serverId: string, wasRunning: boolean) {
  const s = await db
    .selectFrom('servers')
    .select(['node_id', 'transferring_to'])
    .where('id', '=', serverId)
    .executeTakeFirst()
  if (!s?.transferring_to) return
  await db.updateTable('servers').set({ transferring_to: null }).where('id', '=', serverId).execute()
  notify(s.transferring_to, { case: 'removeServer', value: { serverId, deleteFiles: true } })
  await touchServer(serverId)
  if (wasRunning)
    await command(s.node_id, { case: 'power', value: { serverId, action: 'start' } }).catch(() => {})
  live(serverId)
}
defineJob('server.transfer', {
  where: 'panel',
  async run({ job, signal, progress }) {
    const { target, wasRunning, pool } = job.input as {
      target: string
      wasRunning: boolean
      pool: string | null
    }
    const id = job.server_id!
    const s = await db.selectFrom('servers').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
    await progress({ phase: 'preparing' })
    await command(
      target,
      {
        case: 'applyServer',
        value: {
          spec: { ...(await buildSpec(id)), ports: [], mounts: [], storage: await mountOf(pool) } as any,
        },
      },
      30_000,
    )
    await progress({ phase: 'stopping' })
    const sent = await child(job, 'transfer.send', s.node_id, {}, signal)
    await progress({ phase: 'copying' })
    const got = await child(
      job,
      'transfer.receive',
      target,
      { sourceNode: s.node_id, sourceServer: id, clone: false, label: s.name },
      signal,
    )
    if (sent.size !== got.size || sent.files !== got.files)
      throw new JobError(
        'transfer_mismatch',
        `${sent.files} files (${sent.size} bytes) were sent, ${got.files} (${got.size}) arrived.`,
      )
    await progress({ phase: 'switching' })
    const spec = (
      await db
        .selectFrom('image_versions')
        .select('normalized')
        .where('id', '=', s.image_version_id)
        .executeTakeFirstOrThrow()
    ).normalized as unknown as ImageSpec
    await db.transaction().execute(async (trx) => {
      await lockPorts(trx)
      const old = await trx
        .selectFrom('allocations')
        .selectAll()
        .where('server_id', '=', id)
        .orderBy('is_primary', 'desc')
        .orderBy('port')
        .execute()
      // The same port numbers are kept when they are free on the new node.
      const free = await trx
        .selectFrom('allocations')
        .select(['id', 'port'])
        .where('node_id', '=', target)
        .where('server_id', 'is', null)
        .where(portUsable)
        .orderBy('ip')
        .orderBy('port')
        .forUpdate()
        .skipLocked()
        .execute()
      const pick = old
        .map((o) => {
          const i = free.findIndex((f) => f.port === o.port)
          return i >= 0 ? free.splice(i, 1)[0]! : null
        })
        .map((p) => p ?? free.shift())
      if (pick.some((p) => !p)) throw new JobError('no_free_ports')
      await trx
        .updateTable('allocations')
        .set({ server_id: null, is_primary: false, notes: '' })
        .where('server_id', '=', id)
        .execute()
      for (const [i, p] of pick.entries())
        await trx
          .updateTable('allocations')
          .set({ server_id: id, is_primary: old[i]!.is_primary, notes: old[i]!.notes })
          .where('id', '=', p!.id)
          .execute()
      for (const p of spec.ports)
        if (p.variable) {
          const cur = await trx
            .selectFrom('server_variables')
            .select('value')
            .where('server_id', '=', id)
            .where('key', '=', p.variable)
            .executeTakeFirst()
          const i = old.findIndex((o) => String(o.port) === cur?.value)
          if (i >= 0)
            await trx
              .updateTable('server_variables')
              .set({ value: String(pick[i]!.port) })
              .where('server_id', '=', id)
              .where('key', '=', p.variable)
              .execute()
        }
      await trx
        .updateTable('servers')
        .set({ node_id: target, pool_id: pool, transferring_to: null, state: 'offline' })
        .where('id', '=', id)
        .execute()
    })
    await applyNow(id)
    notify(s.node_id, { case: 'removeServer', value: { serverId: id, deleteFiles: true } })
    if (wasRunning)
      await command(target, { case: 'power', value: { serverId: id, action: 'start' } }).catch(() => {})
    live(id)
    return { from: s.node_id, to: target }
  },
  async onDone(job, status) {
    if (status !== 'succeeded')
      await undoTransfer(job.server_id!, (job.input as { wasRunning: boolean }).wasRunning)
  },
})
const mountOf = async (pool: string | null) => {
  if (!pool) return ''
  const p = await db.selectFrom('vm_pools').select('mount').where('id', '=', pool).executeTakeFirst()
  if (!p) throw new JobError('storage_not_found')
  return p.mount
}
/** Moves the files to another disk of the same node. The node does it alone. */
defineJob('server.storage', {
  where: 'node',
  build: async (job) =>
    ({
      case: 'moveStorage',
      value: { storage: await mountOf((job.input as { pool: string | null }).pool) },
    }) as any,
  async onDone(job, status) {
    const { pool, wasRunning } = job.input as { pool: string | null; wasRunning: boolean }
    await db
      .updateTable('servers')
      .set({ transferring_to: null, ...(status === 'succeeded' ? { pool_id: pool } : {}) })
      .where('id', '=', job.server_id!)
      .execute()
    await applyNow(job.server_id!).catch(() => {})
    if (wasRunning)
      await command(job.node_id!, {
        case: 'power',
        value: { serverId: job.server_id!, action: 'start' },
      }).catch(() => {})
    live(job.server_id!)
  },
})
/** `storageId` is a storage of the target. When the target is the node the server is on, only its disk changes. */
export async function transfer(actor: Actor, serverId: string, target: string, storageId?: string) {
  const s = (await requireServer(actor, serverId)).server
  requireAdmin(actor, 'admin.servers.manage', {
    nodeId: s.node_id,
    locationId: s.location_id,
    serverId: s.id,
  })
  await assertIdle(s.id)
  const same = target === s.node_id
  if (same && !storageId) throw conflict('same_node')
  const n = await requireNode(actor, target, 'admin.nodes.read')
  if (!isOnline(target) || !isOnline(s.node_id)) throw new ApiError(503, 'node_offline')
  const l = serverLimits.parse(s.limits)
  const c = capacity(n)
  const storage = pickStorage(n, l.disk, storageId)
  if (!storage) throw conflict('storage_full')
  if (same && poolId(storage) === s.pool_id) throw conflict('same_storage')
  if ((same || storage.mount) && !capabilities(target).includes('storage')) throw conflict('daemon_too_old')
  if (!same && (n.maintenance || n.draining)) throw conflict('node_in_maintenance')
  if (!same && c.total.memory && (c.memory < l.memory || c.disk < l.disk)) throw conflict('node_full')
  const ports = await db
    .selectFrom('allocations')
    .select((e) => e.fn.countAll<number>().as('n'))
    .where('server_id', '=', s.id)
    .executeTakeFirstOrThrow()
  if (!same && (n.ports?.total ?? 0) - (n.ports?.used ?? 0) < Number(ports.n)) throw conflict('no_free_ports')
  if (
    !(await db
      .updateTable('servers')
      .set({ transferring_to: target })
      .where('id', '=', s.id)
      .where('transferring_to', 'is', null)
      .returning('id')
      .executeTakeFirst())
  )
    throw conflict('server_transferring')
  const jobId = await enqueue({
    type: same ? 'server.storage' : 'server.transfer',
    actorId: actor.userId,
    serverId: s.id,
    // Backups read the same files, so both wait for each other.
    ...(same ? { nodeId: target, concurrencyKey: `backup:${s.id}` } : {}),
    input: {
      target,
      pool: poolId(storage),
      wasRunning: ['running', 'starting'].includes(s.state),
      label: s.name,
    },
  })
  await audit(actor, {
    action: same ? 'server.storage' : 'server.transfer',
    targetType: 'server',
    targetId: s.id,
    serverId: s.id,
    changes: same ? { storage: storage.name } : { from: s.node_id, to: target },
  })
  live(s.id)
  return jobId
}
defineJob('server.clone', {
  where: 'panel',
  async run({ job, signal, progress }) {
    const i = job.input as { source: string; start: boolean }
    const from = await db
      .selectFrom('servers')
      .select(['id', 'node_id', 'name'])
      .where('id', '=', i.source)
      .executeTakeFirst()
    const to = await db
      .selectFrom('servers')
      .select(['id', 'node_id'])
      .where('id', '=', job.server_id!)
      .executeTakeFirst()
    if (!from || !to) throw new JobError('server_not_found')
    await progress({ phase: 'copying' })
    await child(
      job,
      'transfer.receive',
      to.node_id,
      { sourceNode: from.node_id, sourceServer: from.id, clone: true, label: from.name },
      signal,
    )
    await db.updateTable('servers').set({ install_state: 'ready' }).where('id', '=', to.id).execute()
    if (i.start) await command(to.node_id, { case: 'power', value: { serverId: to.id, action: 'start' } })
  },
  async onDone(job, status) {
    if (status !== 'succeeded')
      await db
        .updateTable('servers')
        .set({ install_state: 'failed' })
        .where('id', '=', job.server_id!)
        .execute()
    live(job.server_id!)
  },
})

export default function infra(app: FastifyInstance) {
  const adm = router(app, '/admin/servers', 'Servers')
  adm('POST /:serverId/transfer', {
    summary: 'Move a server to another node, or to another storage of its node',
    policy: { admin: 'admin.servers.manage' },
    status: 202,
    body: z.object({ nodeId: z.uuid(), storageId: z.uuid().optional() }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, params, body }) => ({
      jobId: await transfer(actor, (params as any).serverId, body.nodeId, body.storageId),
    }),
  })
  adm('POST /:serverId/clone', {
    summary: 'Create a copy of a server, with or without its files',
    policy: { admin: 'admin.servers.create' },
    status: 201,
    body: z.object({
      name: z.string().trim().min(1).max(100),
      ownerId: z.uuid().optional(),
      nodeId: z.uuid().optional(),
      files: z.boolean().default(true),
      start: z.boolean().default(false),
    }),
    response: z.object({ id: z.string(), jobId: z.string().nullable() }),
    handler: async ({ actor, params, body: b }) => {
      const s = (await requireServer(actor, (params as any).serverId)).server
      if (b.files) await assertIdle(s.id)
      const image = await db
        .selectFrom('image_versions')
        .select(['image_id', 'normalized'])
        .where('id', '=', s.image_version_id)
        .executeTakeFirstOrThrow()
      const spec = image.normalized as unknown as ImageSpec
      const auto = new Set(spec.ports.map((p) => p.variable))
      const variables = Object.fromEntries(
        (
          await db
            .selectFrom('server_variables')
            .select(['key', 'value'])
            .where('server_id', '=', s.id)
            .execute()
        )
          .filter((v) => !auto.has(v.key))
          .map((v) => [v.key, v.value]),
      )
      const r = await createServer(
        actor,
        createBody.parse({
          name: b.name,
          description: s.description,
          background: s.background,
          imageId: image.image_id,
          dockerImage: s.docker_image,
          startup: s.startup,
          variables,
          limits: s.limits,
          featureLimits: s.feature_limits,
          nodeId: b.nodeId,
          start: b.start,
          skipInstall: b.files,
        }),
        b.ownerId ?? s.owner_id,
        true,
      )
      if (s.startup_editable)
        await db.updateTable('servers').set({ startup_editable: true }).where('id', '=', r.id).execute()
      if (!b.files) return r
      await db
        .updateTable('servers')
        .set({
          install_state: 'installing',
          crash_policy: JSON.stringify(s.crash_policy),
          features: JSON.stringify(s.features),
        })
        .where('id', '=', r.id)
        .execute()
      return {
        id: r.id,
        jobId: await enqueue({
          type: 'server.clone',
          actorId: actor.userId,
          serverId: r.id,
          input: { source: s.id, start: b.start, label: b.name },
        }),
      }
    },
  })
  const nod = router(app, '/admin/nodes', 'Nodes')
  nod('POST /:nodeId/drain', {
    summary: 'Move all servers of a node to other nodes',
    policy: { admin: 'admin.nodes.manage', elevated: true },
    status: 202,
    response: z.object({
      jobs: z.array(z.string()),
      skipped: z.array(z.object({ serverId: z.string(), name: z.string(), reason: z.string() })),
    }),
    handler: async ({ actor, params }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.manage')
      await db.updateTable('nodes').set({ draining: true }).where('id', '=', n.id).execute()
      const jobs: string[] = []
      const skipped: { serverId: string; name: string; reason: string }[] = []
      for (const s of await db
        .selectFrom('servers')
        .selectAll('servers')
        .select((e) =>
          e
            .selectFrom('allocations')
            .select((x) => x.fn.countAll<number>().as('n'))
            .whereRef('server_id', '=', 'servers.id')
            .as('ports'),
        )
        .where('node_id', '=', n.id)
        .where('deleted_at', 'is', null)
        .execute()) {
        try {
          const l = serverLimits.parse(s.limits)
          jobs.push(await transfer(actor, s.id, await placeServer({ ...l, ports: Number(s.ports) })))
        } catch (e) {
          skipped.push({ serverId: s.id, name: s.name, reason: e instanceof ApiError ? e.code : 'internal' })
        }
      }
      await audit(actor, {
        action: 'node.drain',
        targetType: 'node',
        targetId: n.id,
        changes: { moving: jobs.length, skipped: skipped.length },
      })
      return { jobs, skipped }
    },
  })
  // Transfers between nodes that cannot reach each other go through the panel. The source node checks the signed token itself.
  routes.push({
    method: 'GET',
    url: '/api/node/v1/transfer/:nodeId/:id',
    policy: { public: 'Carries a short-lived token signed by this panel, which the source node verifies.' },
  })
  app.get('/api/node/v1/transfer/:nodeId/:id', { schema: { hide: true } as any }, async (req, reply) => {
    const p = req.params as { nodeId: string; id: string }
    const token = /^Bearer ([\w.-]+)$/.exec(req.headers.authorization ?? '')?.[1]
    if (!token || !/^[0-9a-f-]{36}$/.test(p.id)) throw new ApiError(401, 'unauthenticated')
    const q = req.query as { part?: string; live?: string }
    relay(
      req,
      reply,
      p.nodeId,
      `/v1/servers/${p.id}/transfer?${new URLSearchParams({ ...(q.part ? { part: q.part } : {}), ...(q.live ? { live: q.live } : {}) })}`,
      token,
    )
  })

  // ── Mounts ──────────────────────────────────────────────────────────────
  const srv = router(app, '/servers/:serverId', 'Servers')
  const available = async (s: { node_id: string; image_version_id: string }) => {
    const img = await db
      .selectFrom('image_versions')
      .select('image_id')
      .where('id', '=', s.image_version_id)
      .executeTakeFirstOrThrow()
    // Without an entry for images (or nodes) a mount is available to all of them.
    return db
      .selectFrom('mounts as m')
      .selectAll('m')
      .where((e) =>
        e.and(
          (['image', 'node'] as const).map((k) =>
            e.or([
              e.not(
                e.exists(
                  e
                    .selectFrom('mount_targets')
                    .select('mount_id')
                    .whereRef('mount_id', '=', 'm.id')
                    .where('kind', '=', k),
                ),
              ),
              e.exists(
                e
                  .selectFrom('mount_targets')
                  .select('mount_id')
                  .whereRef('mount_id', '=', 'm.id')
                  .where('kind', '=', k)
                  .where('target_id', '=', k === 'image' ? img.image_id : s.node_id),
              ),
            ]),
          ),
        ),
      )
      .orderBy('name')
      .execute()
  }
  srv('GET /mounts', {
    summary: 'Mounts available to the server',
    policy: { server: true },
    response: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string(),
        target: z.string(),
        readOnly: z.boolean(),
        userMountable: z.boolean(),
        mounted: z.boolean(),
      }),
    ),
    handler: async ({ access }) => {
      const on = new Set(
        (
          await db
            .selectFrom('server_mounts')
            .select('mount_id')
            .where('server_id', '=', access.server.id)
            .execute()
        ).map((m) => m.mount_id),
      )
      return (await available(access.server))
        .filter((m) => m.user_mountable || on.has(m.id) || access.via === 'role')
        .map((m) => ({
          id: m.id,
          name: m.name,
          description: m.description,
          target: m.target,
          readOnly: m.read_only,
          userMountable: m.user_mountable,
          mounted: on.has(m.id),
        }))
    },
  })
  srv('PUT /mounts/:mountId', {
    summary: 'Attach or detach a mount. Applies at the next start.',
    policy: { server: 'server.mounts.manage' },
    body: z.object({ mounted: z.boolean() }),
    handler: async ({ actor, access, params, body }) => {
      const s = access.server
      const m = (await available(s)).find((x) => x.id === (params as any).mountId)
      if (!m) throw notFound('mount')
      if (!m.user_mountable)
        requireAdmin(actor, 'admin.servers.manage', {
          nodeId: s.node_id,
          locationId: s.location_id,
          serverId: s.id,
        })
      if (body.mounted)
        await db
          .insertInto('server_mounts')
          .values({ server_id: s.id, mount_id: m.id })
          .onConflict((c) => c.doNothing())
          .execute()
      else
        await db
          .deleteFrom('server_mounts')
          .where('server_id', '=', s.id)
          .where('mount_id', '=', m.id)
          .execute()
      await audit(actor, {
        action: `server.mount.${body.mounted ? 'attach' : 'detach'}`,
        targetType: 'mount',
        targetId: m.id,
        serverId: s.id,
        changes: { name: m.name },
      })
      await touchServer(s.id)
    },
  })
  const mnt = router(app, '/admin/mounts', 'Mounts')
  const abs = z
    .string()
    .max(500)
    .regex(/^\/[^\0]*$/)
    .refine((p) => !p.split('/').includes('..'))
  const mountBody = z.object({
    name: z.string().trim().min(1).max(60),
    description: z.string().max(300).default(''),
    source: abs.refine(
      (p) => !/^\/($|etc|proc|sys|dev|boot|root|run|var\/run|var\/lib\/(docker|airlink))(\/|$)/.test(p),
      'forbidden_path',
    ),
    target: abs.refine((p) => p !== '/' && !/^\/home\/container\/?$/.test(p), 'forbidden_path'),
    readOnly: z.boolean().default(true),
    userMountable: z.boolean().default(false),
    images: z.array(z.uuid()).default([]),
    nodes: z.array(z.uuid()).default([]),
  })
  const save = (id: string, b: z.output<typeof mountBody>, isNew: boolean) =>
    db
      .transaction()
      .execute(async (trx) => {
        const v = {
          name: b.name,
          description: b.description,
          source: b.source,
          target: b.target,
          read_only: b.readOnly,
          user_mountable: b.userMountable,
        }
        if (isNew)
          await trx
            .insertInto('mounts')
            .values({ id, ...v })
            .execute()
        else if (
          !(await trx.updateTable('mounts').set(v).where('id', '=', id).returning('id').executeTakeFirst())
        )
          throw notFound('mount')
        await trx.deleteFrom('mount_targets').where('mount_id', '=', id).execute()
        const t = [
          ...b.images.map((x) => ({ mount_id: id, kind: 'image', target_id: x })),
          ...b.nodes.map((x) => ({ mount_id: id, kind: 'node', target_id: x })),
        ]
        if (t.length) await trx.insertInto('mount_targets').values(t).execute()
      })
      .catch((e) => {
        throw isUnique(e) ? conflict('name_taken') : e
      })
  mnt('GET /', {
    summary: 'List mounts',
    policy: { admin: 'admin.mounts.manage' },
    response: z.array(mountBody.extend({ id: z.string(), servers: z.number() })),
    handler: async () =>
      (
        await db
          .selectFrom('mounts as m')
          .selectAll('m')
          .select((e) => [
            e
              .selectFrom('server_mounts')
              .select((x) => x.fn.countAll<number>().as('n'))
              .whereRef('mount_id', '=', 'm.id')
              .as('n'),
            sql<
              any[]
            >`coalesce((select json_agg(json_build_object('k', kind, 't', target_id)) from mount_targets where mount_id = m.id), '[]')`.as(
              't',
            ),
          ])
          .orderBy('name')
          .execute()
      ).map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description,
        source: m.source,
        target: m.target,
        readOnly: m.read_only,
        userMountable: m.user_mountable,
        images: m.t.filter((x) => x.k === 'image').map((x) => x.t),
        nodes: m.t.filter((x) => x.k === 'node').map((x) => x.t),
        servers: Number(m.n),
      })),
  })
  mnt('POST /', {
    summary: 'Create a mount',
    policy: { admin: 'admin.mounts.manage', elevated: true },
    status: 201,
    body: mountBody,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body }) => {
      const id = uuidv7()
      await save(id, body, true)
      await audit(actor, { action: 'mount.create', targetType: 'mount', targetId: id, changes: body })
      return { id }
    },
  })
  mnt('PUT /:mountId', {
    summary: 'Change a mount',
    policy: { admin: 'admin.mounts.manage', elevated: true },
    body: mountBody,
    handler: async ({ actor, params, body }) => {
      const id = (params as any).mountId
      await save(id, body, false)
      for (const s of await db
        .selectFrom('server_mounts')
        .select('server_id')
        .where('mount_id', '=', id)
        .execute())
        await touchServer(s.server_id)
      await audit(actor, { action: 'mount.update', targetType: 'mount', targetId: id, changes: body })
    },
  })
  mnt('DELETE /:mountId', {
    summary: 'Delete a mount. Files stay on the node.',
    policy: { admin: 'admin.mounts.manage', elevated: true },
    handler: async ({ actor, params }) => {
      const id = (params as any).mountId
      const on = await db.selectFrom('server_mounts').select('server_id').where('mount_id', '=', id).execute()
      await db.deleteFrom('mounts').where('id', '=', id).execute()
      for (const s of on) await touchServer(s.server_id)
      await audit(actor, { action: 'mount.delete', targetType: 'mount', targetId: id })
    },
  })

  // ── Firewall ────────────────────────────────────────────────────────────
  const rule = z.object({
    action: z.enum(['allow', 'deny']),
    cidr: z.string().max(50),
    port: z.number().int().min(1).max(65535).nullable().default(null),
    protocol: z.enum(['any', 'tcp', 'udp']).default('any'),
    note: z.string().max(200).default(''),
  })
  const net = (c: string) => {
    try {
      const [a, bits] = c.includes('/')
        ? ipaddr.parseCIDR(c.trim())
        : (() => {
            const x = ipaddr.parse(c.trim())
            return [x, x.kind() === 'ipv4' ? 32 : 128] as const
          })()
      const base =
        a.kind() === 'ipv4'
          ? ipaddr.IPv4.networkAddressFromCIDR(`${a}/${bits}`)
          : ipaddr.IPv6.networkAddressFromCIDR(`${a}/${bits}`)
      return `${base}/${bits}`
    } catch {
      throw invalid('invalid_network', { value: c })
    }
  }
  srv('GET /firewall', {
    summary: 'Firewall rules, checked from top to bottom',
    policy: { server: 'server.network.read' },
    response: z.array(rule),
    handler: async ({ access }) =>
      (
        await db
          .selectFrom('firewall_rules')
          .selectAll()
          .where('server_id', '=', access.server.id)
          .orderBy('position')
          .execute()
      ).map((r) => ({
        action: r.action as 'allow',
        cidr: r.cidr,
        port: r.port,
        protocol: r.protocol as 'any',
        note: r.note,
      })),
  })
  srv('PUT /firewall', {
    summary: 'Replace the firewall rules',
    policy: { server: 'server.network.manage' },
    body: z.object({ rules: z.array(rule).max(200) }),
    handler: async ({ actor, access, body }) => {
      const rules = body.rules.map((r) => ({ ...r, cidr: net(r.cidr) }))
      await db.transaction().execute(async (trx) => {
        await trx.deleteFrom('firewall_rules').where('server_id', '=', access.server.id).execute()
        if (rules.length)
          await trx
            .insertInto('firewall_rules')
            .values(
              rules.map((r, position) => ({ id: uuidv7(), server_id: access.server.id, position, ...r })),
            )
            .execute()
      })
      await audit(actor, {
        action: 'server.firewall.update',
        targetType: 'server',
        targetId: access.server.id,
        serverId: access.server.id,
        changes: { rules },
      })
      await touchServer(access.server.id)
    },
  })
  void iso
  void power
  void takePorts
  void config
}

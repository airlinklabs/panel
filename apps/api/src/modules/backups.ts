import type http from 'node:http'
import { featureLimits, type ServerPermission } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit, diff } from '../core/audit.ts'
import { config } from '../core/config.ts'
import { decrypt, encrypt, randomToken, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, isForeignKey, isUnique, notFound } from '../core/errors.ts'
import { nodeJson, nodeRequest, nodeToken, onNode } from '../core/gateway.ts'
import { iso, router, routes } from '../core/http.ts'
import { defineJob, enqueue, JobError } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import type { Actor } from '../core/policy.ts'
import { hostKeyOf, type Storage, s3Config, s3Storage, sftpConfig, sftpStorage } from '../core/storage.ts'
import { type Db, db } from '../db/index.ts'
import { assertIdle, onPurge } from './servers.ts'

const configs = { s3: s3Config, sftp: sftpConfig }
const secrets = ['secretKey', 'password', 'privateKey']
type Target = { id: string; kind: string; config_enc: string | null }
const readConfig = (t: Target) => JSON.parse(decrypt(t.config_enc!, `backup_targets:config_enc:${t.id}`))
function storageOf(t: Target, repo: string): Storage | null {
  if (t.kind === 'local') return null
  return t.kind === 's3'
    ? s3Storage(s3Config.parse(readConfig(t)), repo)
    : sftpStorage(sftpConfig.parse(readConfig(t)), repo)
}

/** Each server has its own encrypted repository per storage, so no server can read what another one stored. */
export async function repository(serverId: string, targetId: string, trx: Db = db) {
  const have = () =>
    trx
      .selectFrom('backup_repositories')
      .innerJoin('backup_targets as t', 't.id', 'target_id')
      .select(['backup_repositories.id', 'password_enc', 't.kind'])
      .where('server_id', '=', serverId)
      .where('target_id', '=', targetId)
      .executeTakeFirst()
  let r = await have()
  if (!r) {
    const id = uuidv7()
    await trx
      .insertInto('backup_repositories')
      .values({
        id,
        server_id: serverId,
        target_id: targetId,
        password_enc: encrypt(randomToken(32), `backup_repositories:password_enc:${id}`),
      })
      .onConflict((c) => c.doNothing())
      .execute()
    r = await have()
  }
  return r!
}
export const repoSpec = async (repositoryId: string) => {
  const r = await db
    .selectFrom('backup_repositories')
    .innerJoin('backup_targets as t', 't.id', 'target_id')
    .select(['backup_repositories.id', 'password_enc', 't.kind', 'server_id'])
    .where('backup_repositories.id', '=', repositoryId)
    .executeTakeFirstOrThrow()
  return {
    repoId: r.id,
    kind: r.kind === 'local' ? 'local' : 'panel',
    password: decrypt(r.password_enc, `backup_repositories:password_enc:${r.id}`),
    storage:
      r.kind === 'local'
        ? await backupMount(
            (
              await db
                .selectFrom('servers')
                .select('node_id')
                .where('id', '=', r.server_id)
                .executeTakeFirstOrThrow()
            ).node_id,
          )
        : '',
  }
}
/** The disk of a node that keeps local backups of servers. Empty for the data folder. */
export const backupMount = async (nodeId: string) =>
  (
    await db
      .selectFrom('vm_pools')
      .select('mount')
      .where('node_id', '=', nodeId)
      .where(sql<boolean>`'server_backups' = any(kinds)`)
      .executeTakeFirst()
  )?.mount ?? ''
/** Versions have their own routes and are no backups for anybody else. */
const load = async (serverId: string, id: string) =>
  (await db
    .selectFrom('backups')
    .selectAll()
    .where('server_id', '=', serverId)
    .where('id', '=', id)
    .where('version', '=', false)
    .executeTakeFirst()) ??
  (() => {
    throw notFound('backup')
  })()
const ready = (b: Awaited<ReturnType<typeof load>>) => {
  if (b.status !== 'ready' || !b.snapshot_id) throw conflict('backup_not_ready')
  return b
}

const create: Parameters<typeof defineJob>[1] = {
  where: 'node',
  async build(job) {
    const i = job.input as { backupId: string }
    const b = await db.selectFrom('backups').selectAll().where('id', '=', i.backupId).executeTakeFirst()
    if (!b) throw new JobError('backup_deleted')
    return {
      case: 'backup',
      value: { backupId: b.id, repo: await repoSpec(b.repository_id), ignore: b.ignore, consistent: true },
    } as any
  },
  async onDone(job, status, r) {
    const id = (job.input as { backupId: string }).backupId
    await db
      .updateTable('backups')
      .set(
        status === 'succeeded'
          ? {
              status: 'ready',
              snapshot_id: r.snapshotId,
              size: r.size,
              added_size: r.added,
              files: r.files,
              finished_at: new Date(),
            }
          : { status: 'failed', finished_at: new Date() },
      )
      .where('id', '=', id)
      .execute()
    if (status === 'cancelled') await db.deleteFrom('backups').where('id', '=', id).execute()
  },
}
defineJob('backup.create', create)
defineJob('version.save', create)
defineJob('backup.restore', {
  where: 'node',
  async build(job) {
    const i = job.input as { backupId: string; paths: string[]; wipe: boolean }
    const b = ready(await load(job.server_id!, i.backupId))
    return {
      case: 'restore',
      value: {
        snapshotId: b.snapshot_id!,
        repo: await repoSpec(b.repository_id),
        paths: i.paths,
        wipe: i.wipe,
      },
    } as any
  },
})
defineJob('backup.delete', {
  where: 'node',
  async build(job) {
    const i = job.input as { snapshotId: string; repositoryId: string }
    return {
      case: 'forgetBackup',
      value: { snapshotId: i.snapshotId, repo: await repoSpec(i.repositoryId) },
    } as any
  },
  async onDone(job, status) {
    const id = (job.input as { backupId: string }).backupId
    if (status === 'succeeded') await db.deleteFrom('backups').where('id', '=', id).execute()
    else
      await db
        .updateTable('backups')
        .set({ status: 'ready' })
        .where('id', '=', id)
        .where('status', '=', 'deleting')
        .execute()
  },
})
defineJob('backup.verify', {
  where: 'panel',
  async run({ job, signal, progress }) {
    await progress({ phase: 'verifying' })
    const i = job.input as { repositoryId: string }
    const { repoId, kind, password } = await repoSpec(i.repositoryId)
    const s = await db
      .selectFrom('servers')
      .select('node_id')
      .where('id', '=', job.server_id!)
      .executeTakeFirstOrThrow()
    const r = await nodeJson(
      s.node_id,
      'POST',
      `/v1/servers/${job.server_id}/backups/verify`,
      backupToken(s.node_id, job.server_id!),
      { repo: repoId, kind, password },
      signal,
    )
    if (!r.ok) throw new JobError('backup_damaged', r.message)
    await db
      .updateTable('backups')
      .set({ verified_at: new Date() })
      .where('repository_id', '=', i.repositoryId)
      .where('status', '=', 'ready')
      .execute()
  },
})
const backupToken = (nodeId: string, serverId: string) =>
  nodeToken(nodeId, { userId: '', serverId, permissions: ['node.backup'], ttl: 60 })

export interface NewBackup {
  name?: string
  note?: string
  ignore?: string[]
  targetId?: string
  automatic?: boolean
}
export async function targetFor(id?: string) {
  const t = await db
    .selectFrom('backup_targets')
    .select('id')
    .$if(!!id, (q) => q.where('id', '=', id!))
    .orderBy('is_default', 'desc')
    .orderBy('created_at')
    .executeTakeFirst()
  if (!t) throw notFound('backup_target')
  return t.id
}
export async function createBackup(
  actor: Actor | null,
  s: { id: string; node_id: string; feature_limits: unknown },
  b: NewBackup,
) {
  await assertIdle(s.id)
  const target = await targetFor(b.targetId)
  const id = uuidv7()
  const jobId = await db.transaction().execute(async (trx) => {
    await sql`select 1 from servers where id = ${s.id} for update`.execute(trx)
    const limit = featureLimits.parse(s.feature_limits).backups
    const have = await trx
      .selectFrom('backups')
      .select(['id', 'locked', 'automatic', 'status', 'snapshot_id', 'repository_id'])
      .where('server_id', '=', s.id)
      .where('version', '=', false)
      .where('status', 'not in', ['failed', 'deleting'])
      .orderBy('id')
      .execute()
    if (have.some((x) => x.status === 'pending')) throw conflict('backup_running')
    if (have.length >= limit) {
      const old = b.automatic ? have.filter((x) => !x.locked && x.automatic && x.snapshot_id) : []
      if (!limit || old.length < have.length - limit + 1) throw conflict('backup_limit', { limit })
      for (const o of old.slice(0, have.length - limit + 1)) await removeBackup(actor, s, o as any, trx)
    }
    const repo = await repository(s.id, target, trx)
    const name = b.name || new Date().toISOString().slice(0, 16).replace('T', ' ')
    await trx
      .insertInto('backups')
      .values({
        id,
        server_id: s.id,
        repository_id: repo.id,
        name,
        note: b.note ?? '',
        ignore: b.ignore ?? [],
        automatic: !!b.automatic,
      })
      .execute()
    const jobId = await enqueue(
      {
        type: 'backup.create',
        actorId: actor?.userId,
        serverId: s.id,
        nodeId: s.node_id,
        input: { backupId: id, label: name },
        concurrencyKey: `backup:${s.id}`,
      },
      trx,
    )
    await trx.updateTable('backups').set({ job_id: jobId }).where('id', '=', id).execute()
    await audit(
      actor,
      {
        action: 'server.backup.create',
        targetType: 'backup',
        targetId: id,
        serverId: s.id,
        changes: { name },
      },
      trx,
    )
    return jobId
  })
  return { id, jobId }
}
export async function removeBackup(
  actor: Actor | null,
  s: { id: string; node_id: string },
  b: { id: string; snapshot_id: string | null; repository_id: string; name?: string },
  trx: Db = db,
) {
  if (!b.snapshot_id) return void (await trx.deleteFrom('backups').where('id', '=', b.id).execute())
  await trx.updateTable('backups').set({ status: 'deleting' }).where('id', '=', b.id).execute()
  await enqueue(
    {
      type: 'backup.delete',
      actorId: actor?.userId,
      serverId: s.id,
      nodeId: s.node_id,
      input: {
        backupId: b.id,
        snapshotId: b.snapshot_id,
        repositoryId: b.repository_id,
        label: b.name ?? '',
      },
      concurrencyKey: `backup:${s.id}`,
      maxAttempts: 3,
    },
    trx,
  )
}

const KEY = /^(config|(keys|snapshots|index)\/[0-9a-f]{64}|data\/[0-9a-f]{2}\/[0-9a-f]{64})$/
const passes = new Map<string, { storage: Storage; method: string; key: string; until: number }>()
setInterval(() => {
  for (const [k, v] of passes) if (v.until < Date.now()) passes.delete(k)
}, 60_000).unref()
/** A node asks for access to one object. It gets it only for repositories of servers it currently runs. */
onNode('blobRequest', async (nodeId, r) => {
  const row = /^[0-9a-f-]{36}$/.test(r.repoId)
    ? await db
        .selectFrom('backup_repositories as r')
        .innerJoin('servers as s', 's.id', 'r.server_id')
        .innerJoin('backup_targets as t', 't.id', 'r.target_id')
        .select(['t.id', 't.kind', 't.config_enc'])
        .where('r.id', '=', r.repoId)
        .where((e) => e.or([e('s.node_id', '=', nodeId), e('s.transferring_to', '=', nodeId)]))
        .executeTakeFirst()
    : undefined
  const storage = row && storageOf(row, r.repoId)
  if (!storage) return { case: 'blobResult' as const, value: { error: 'repository not found' } }
  try {
    const urls: string[] = []
    const items: { key: string; size: bigint }[] = []
    for (const o of r.ops.slice(0, 100)) {
      if (o.method === 'LIST') {
        if (!/^(config|keys|snapshots|index|data)$/.test(o.prefix)) throw new Error('bad prefix')
        items.push(...(await storage.list(o.prefix)).map((i) => ({ key: i.key, size: BigInt(i.size) })))
        continue
      }
      if (!['GET', 'PUT', 'DELETE'].includes(o.method) || !KEY.test(o.key)) throw new Error('bad request')
      const direct = storage.url(o.method as 'GET', o.key)
      if (direct) {
        urls.push(direct)
        continue
      }
      const token = randomToken(24)
      passes.set(token, { storage, method: o.method, key: o.key, until: Date.now() + 3_600_000 })
      urls.push(`/api/node/v1/blob/${token}`)
    }
    return { case: 'blobResult' as const, value: { urls, items } }
  } catch (e) {
    log.warn({ err: e, repo: r.repoId }, 'backup storage failed')
    return {
      case: 'blobResult' as const,
      value: { error: `${(e as Error).message} ${(e as ApiError).params?.message ?? ''}`.trim() },
    }
  }
})
/** Remote repositories are emptied when their server is gone for good; local ones go with the server folder. */
onPurge(async (serverId) => {
  for (const r of await db
    .selectFrom('backup_repositories as r')
    .innerJoin('backup_targets as t', 't.id', 'r.target_id')
    .select(['r.id as repo', 't.id', 't.kind', 't.config_enc'])
    .where('server_id', '=', serverId)
    .execute()) {
    const st = storageOf(r, r.repo)
    if (st)
      for (const p of ['snapshots', 'index', 'data', 'keys', 'config'])
        for (const i of await st.list(p)) await st.remove(i.key)
    await db.deleteFrom('backups').where('repository_id', '=', r.repo).execute()
    await db.deleteFrom('backup_repositories').where('id', '=', r.repo).execute()
  }
})

const view = z.object({
  id: z.string(),
  name: z.string(),
  note: z.string(),
  status: z.string(),
  jobId: z.string().nullable(),
  size: z.number(),
  addedSize: z.number(),
  files: z.number(),
  locked: z.boolean(),
  automatic: z.boolean(),
  target: z.string(),
  ignore: z.array(z.string()),
  verifiedAt: iso.nullable(),
  createdAt: iso,
  finishedAt: iso.nullable(),
})
export default function backups(app: FastifyInstance) {
  const route = router(app, '/servers/:serverId/backups', 'Backups')
  route('GET /', {
    summary: 'List backups',
    policy: { server: 'server.backups.read' },
    response: z.object({
      items: z.array(view),
      limit: z.number(),
      stored: z.number(),
      targets: z.array(
        z.object({ id: z.string(), name: z.string(), kind: z.string(), isDefault: z.boolean() }),
      ),
    }),
    handler: async ({ access }) => {
      const rows = await db
        .selectFrom('backups')
        .innerJoin('backup_repositories as r', 'r.id', 'repository_id')
        .innerJoin('backup_targets as t', 't.id', 'r.target_id')
        .selectAll('backups')
        .select('t.name as target')
        .where('backups.server_id', '=', access.server.id)
        .where('backups.version', '=', false)
        .orderBy('backups.id', 'desc')
        .execute()
      return {
        items: rows.map((b) => ({
          id: b.id,
          name: b.name,
          note: b.note,
          status: b.status,
          jobId: b.job_id,
          size: b.size,
          addedSize: b.added_size,
          files: b.files,
          locked: b.locked,
          automatic: b.automatic,
          target: b.target,
          ignore: b.ignore,
          verifiedAt: b.verified_at,
          createdAt: b.created_at,
          finishedAt: b.finished_at,
        })),
        limit: featureLimits.parse(access.server.feature_limits).backups,
        stored: rows.reduce((n, b) => n + b.added_size, 0),
        targets: (
          await db
            .selectFrom('backup_targets')
            .select(['id', 'name', 'kind', 'is_default'])
            .orderBy('is_default', 'desc')
            .orderBy('name')
            .execute()
        ).map((t) => ({ id: t.id, name: t.name, kind: t.kind, isDefault: t.is_default })),
      }
    },
  })
  const started = z.object({ id: z.string(), jobId: z.string() })
  route('POST /', {
    summary: 'Create a backup',
    policy: { server: 'server.backups.create' },
    status: 202,
    body: z.object({
      name: z.string().trim().max(120).default(''),
      note: z.string().max(1000).default(''),
      ignore: z.array(z.string().max(500)).max(200).default([]),
      targetId: z.uuid().optional(),
    }),
    response: started,
    handler: ({ actor, access, body }) => createBackup(actor, access.server, body),
  })
  route('PATCH /:backupId', {
    summary: 'Rename, annotate or lock a backup',
    policy: { server: 'server.backups.create' },
    body: z.object({
      name: z.string().trim().min(1).max(120).optional(),
      note: z.string().max(1000).optional(),
      locked: z.boolean().optional(),
    }),
    handler: async ({ actor, access, params, body }) => {
      const b = await load(access.server.id, (params as any).backupId)
      // Unlocking is the first half of deleting.
      if (b.locked && body.locked === false && !access.permissions.has('server.backups.delete'))
        throw new ApiError(403, 'forbidden', { permission: 'server.backups.delete' })
      if (Object.keys(body).length) await db.updateTable('backups').set(body).where('id', '=', b.id).execute()
      await audit(actor, {
        action: 'server.backup.update',
        targetType: 'backup',
        targetId: b.id,
        serverId: access.server.id,
        changes: diff(b, body),
      })
    },
  })
  route('DELETE /:backupId', {
    summary: 'Delete a backup',
    policy: { server: 'server.backups.delete' },
    handler: async ({ actor, access, params }) => {
      const b = await load(access.server.id, (params as any).backupId)
      if (b.locked) throw conflict('backup_locked')
      if (b.status === 'pending' || b.status === 'deleting') throw conflict('backup_running')
      await removeBackup(actor, access.server, b)
      await audit(actor, {
        action: 'server.backup.delete',
        targetType: 'backup',
        targetId: b.id,
        serverId: access.server.id,
        changes: { name: b.name },
      })
    },
  })
  route('POST /:backupId/restore', {
    summary: 'Restore the whole server or selected files',
    policy: { server: 'server.backups.restore' },
    status: 202,
    body: z.object({
      paths: z.array(z.string().max(4096)).max(1000).default([]),
      wipe: z.boolean().default(false),
    }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access, params, body }) => {
      const b = ready(await load(access.server.id, (params as any).backupId))
      await assertIdle(access.server.id)
      const jobId = await enqueue({
        type: 'backup.restore',
        actorId: actor.userId,
        serverId: access.server.id,
        nodeId: access.server.node_id,
        input: { backupId: b.id, label: b.name, ...body },
        concurrencyKey: `backup:${access.server.id}`,
      })
      await audit(actor, {
        action: 'server.backup.restore',
        targetType: 'backup',
        targetId: b.id,
        serverId: access.server.id,
        changes: { name: b.name, paths: body.paths.slice(0, 50), wipe: body.wipe },
      })
      return { jobId }
    },
  })
  route('POST /:backupId/verify', {
    summary: 'Read everything back and check that it is intact',
    policy: { server: 'server.backups.create' },
    status: 202,
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access, params }) => {
      const b = ready(await load(access.server.id, (params as any).backupId))
      return {
        jobId: await enqueue({
          type: 'backup.verify',
          actorId: actor.userId,
          serverId: access.server.id,
          input: { repositoryId: b.repository_id, label: b.name },
          concurrencyKey: `backup:${access.server.id}`,
        }),
      }
    },
  })
  route('GET /:backupId/files', {
    summary: 'List a folder inside a backup',
    policy: { server: 'server.backups.read' },
    query: z.object({ path: z.string().max(4096).default('') }),
    response: z.object({
      entries: z.array(
        z.object({ name: z.string(), kind: z.string(), size: z.number(), modified: z.number().nullable() }),
      ),
    }),
    handler: async ({ access, params, query }) => {
      const b = ready(await load(access.server.id, (params as any).backupId))
      const { repoId, kind, password } = await repoSpec(b.repository_id)
      return nodeJson(
        access.server.node_id,
        'POST',
        `/v1/servers/${access.server.id}/backups/browse`,
        backupToken(access.server.node_id, access.server.id),
        { repo: repoId, kind, password, snapshot: b.snapshot_id, path: query.path },
      )
    },
  })
  route('GET /:backupId/download', {
    summary: 'Download a backup as .tar.gz',
    policy: { server: 'server.backups.download' as ServerPermission },
    raw: true,
    rate: 20,
    handler: async ({ actor, access, params, reply }) => {
      const b = ready(await load(access.server.id, (params as any).backupId))
      const { repoId, kind, password } = await repoSpec(b.repository_id)
      const up = nodeRequest(access.server.node_id, {
        method: 'POST',
        path: `/v1/servers/${access.server.id}/backups/download`,
        token: backupToken(access.server.node_id, access.server.id),
        headers: { 'content-type': 'application/json' },
      })
      up.end(JSON.stringify({ repo: repoId, kind, password, snapshot: b.snapshot_id }))
      const res = await new Promise<http.IncomingMessage>((ok, no) =>
        up.on('response', ok).on('error', no),
      ).catch(() => {
        throw new ApiError(502, 'node_unreachable')
      })
      if (res.statusCode !== 200) {
        res.resume()
        throw new ApiError(502, 'backup_failed')
      }
      await audit(actor, {
        action: 'server.backup.download',
        targetType: 'backup',
        targetId: b.id,
        serverId: access.server.id,
        changes: { name: b.name },
      })
      reply.hijack()
      reply.raw.writeHead(200, {
        'content-type': 'application/gzip',
        'content-disposition': `attachment; filename="${b.name.replace(/[^\w.-]+/g, '-')}.tar.gz"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      res.pipe(reply.raw)
      res.on('error', () => reply.raw.destroy()).on('aborted', () => reply.raw.destroy())
      reply.raw.on('close', () => up.destroy())
    },
  })

  // Data for storage that nodes cannot reach by URL passes through here.
  for (const method of ['GET', 'PUT', 'DELETE'] as const)
    routes.push({
      method,
      url: '/api/node/v1/blob/:token',
      policy: { public: 'The address contains a random token that a node received for one object.' },
    })
  app.register(async (raw) => {
    raw.removeAllContentTypeParsers()
    raw.addContentTypeParser('*', (_q, _p, done) => done(null))
    raw.route({
      method: ['GET', 'PUT', 'DELETE'],
      url: '/api/node/v1/blob/:token',
      bodyLimit: 1 << 30,
      schema: { hide: true } as any,
      handler: async (req, reply) => {
        const t = (req.params as { token: string }).token
        const p = passes.get(t)
        if (!p || p.until < Date.now() || p.method !== req.method) throw notFound('blob')
        passes.delete(t)
        if (p.method === 'PUT') {
          await p.storage.write(p.key, req.raw)
          return reply.code(204).send()
        }
        if (p.method === 'DELETE') {
          await p.storage.remove(p.key)
          return reply.code(204).send()
        }
        const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
        const range = m ? { start: Number(m[1]), end: Number(m[2]) } : null
        const size = range ? range.end - range.start + 1 : await p.storage.size(p.key)
        reply.hijack()
        reply.raw.writeHead(range ? 206 : 200, {
          'content-length': size,
          'content-type': 'application/octet-stream',
        })
        await p.storage.read(p.key, range, reply.raw).catch((err) => {
          log.warn({ err }, 'backup storage read failed')
          reply.raw.destroy()
        })
      },
    })
  })

  // ── Storage locations ───────────────────────────────────────────────────
  const adm = router(app, '/admin/backup-targets', 'Backups')
  const input = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('local') }),
    z.object({ kind: z.literal('s3'), config: s3Config.partial({ secretKey: true }) }),
    z.object({ kind: z.literal('sftp'), config: sftpConfig }),
  ])
  const hide = (c: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(c).map(([k, v]) => [k, secrets.includes(k) ? '' : v]))
  adm('GET /', {
    summary: 'List backup storage',
    policy: { admin: 'admin.backups.manage' },
    response: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.string(),
        isDefault: z.boolean(),
        config: z.any(),
        backups: z.number(),
        size: z.number(),
      }),
    ),
    handler: async () =>
      (
        await db
          .selectFrom('backup_targets as t')
          .selectAll('t')
          .select((e) =>
            e
              .selectFrom('backups as b')
              .innerJoin('backup_repositories as r', 'r.id', 'b.repository_id')
              .select(
                sql<any>`json_build_object('n', count(*), 'size', coalesce(sum(b.added_size), 0))`.as('u'),
              )
              .whereRef('r.target_id', '=', 't.id')
              .as('u'),
          )
          .orderBy('name')
          .execute()
      ).map((t) => ({
        id: t.id,
        name: t.name,
        kind: t.kind,
        isDefault: t.is_default,
        config: t.config_enc ? hide(readConfig(t)) : {},
        backups: Number(t.u.n),
        size: Number(t.u.size),
      })),
  })
  /** Writes, reads and deletes a small file, so a wrong setting shows up now and not during the first backup. */
  async function check(kind: 's3' | 'sftp', c: any) {
    if (kind === 'sftp' && !c.hostKey) c.hostKey = await hostKeyOf(sftpConfig.parse(c))
    const parsed = configs[kind].parse(c)
    const st =
      kind === 's3' ? s3Storage(parsed as any, 'airlink-check') : sftpStorage(parsed as any, 'airlink-check')
    const { Readable, Writable } = await import('node:stream')
    const word = randomToken(8)
    let back = ''
    try {
      await st.write('snapshots/check', Readable.from([Buffer.from(word)]))
      await st.read(
        'snapshots/check',
        null,
        new Writable({
          write(x, _e, cb) {
            back += x
            cb()
          },
        }),
      )
      if (!(await st.list('snapshots')).some((i) => i.key === 'snapshots/check'))
        throw new ApiError(502, 'storage_error', { message: 'listing is incomplete' })
      await st.remove('snapshots/check')
    } catch (e) {
      throw e instanceof ApiError ? e : new ApiError(502, 'storage_error', { message: (e as Error).message })
    }
    if (back !== word) throw new ApiError(502, 'storage_error', { message: 'read back different data' })
    return parsed
  }
  const name = z.string().trim().min(1).max(60)
  adm('POST /', {
    summary: 'Add backup storage. The connection is tested first.',
    policy: { admin: 'admin.backups.manage', elevated: true },
    status: 201,
    body: z.object({ name, isDefault: z.boolean().default(false), storage: input }),
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body: b }) => {
      const id = uuidv7()
      const c = b.storage.kind === 'local' ? null : await check(b.storage.kind, b.storage.config)
      await db
        .transaction()
        .execute(async (trx) => {
          if (b.isDefault) await trx.updateTable('backup_targets').set({ is_default: false }).execute()
          await trx
            .insertInto('backup_targets')
            .values({
              id,
              name: b.name,
              kind: b.storage.kind,
              is_default: b.isDefault,
              config_enc: c && encrypt(JSON.stringify(c), `backup_targets:config_enc:${id}`),
            })
            .execute()
        })
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, {
        action: 'backup_target.create',
        targetType: 'backup_target',
        targetId: id,
        changes: { name: b.name, kind: b.storage.kind },
      })
      return { id }
    },
  })
  adm('PATCH /:targetId', {
    summary: 'Change backup storage. Empty secrets keep their value.',
    policy: { admin: 'admin.backups.manage', elevated: true },
    body: z.object({
      name: name.optional(),
      isDefault: z.boolean().optional(),
      config: z.record(z.string(), z.any()).optional(),
    }),
    handler: async ({ actor, params, body: b }) => {
      const t = await db
        .selectFrom('backup_targets')
        .selectAll()
        .where('id', '=', (params as any).targetId)
        .executeTakeFirst()
      if (!t) throw notFound('backup_target')
      let config_enc: string | undefined
      if (b.config && t.kind !== 'local') {
        const old = readConfig(t)
        config_enc = encrypt(
          JSON.stringify(
            await check(t.kind as 's3', {
              ...old,
              ...Object.fromEntries(
                Object.entries(b.config).filter(([k, v]) => !(secrets.includes(k) && !v)),
              ),
            }),
          ),
          `backup_targets:config_enc:${t.id}`,
        )
      }
      await db
        .transaction()
        .execute(async (trx) => {
          if (b.isDefault) await trx.updateTable('backup_targets').set({ is_default: false }).execute()
          await trx
            .updateTable('backup_targets')
            .set({ id: t.id, name: b.name, is_default: b.isDefault, config_enc })
            .where('id', '=', t.id)
            .execute()
        })
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, {
        action: 'backup_target.update',
        targetType: 'backup_target',
        targetId: t.id,
        changes: { name: b.name, configChanged: !!config_enc },
      })
    },
  })
  adm('DELETE /:targetId', {
    summary: 'Remove unused backup storage',
    policy: { admin: 'admin.backups.manage', elevated: true },
    handler: async ({ actor, params }) => {
      const id = (params as any).targetId
      await db
        .deleteFrom('backup_repositories')
        .where('target_id', '=', id)
        .where((e) =>
          e.not(
            e.exists(
              e
                .selectFrom('backups')
                .select('backups.id')
                .whereRef('repository_id', '=', 'backup_repositories.id'),
            ),
          ),
        )
        .execute()
      await db
        .deleteFrom('backup_targets')
        .where('id', '=', id)
        .execute()
        .catch((e) => {
          throw isForeignKey(e) ? conflict('target_in_use') : e
        })
      await audit(actor, { action: 'backup_target.delete', targetType: 'backup_target', targetId: id })
    },
  })
  // Works out of the box: a fresh installation keeps backups on the node until something better is set up.
  app.addHook('onReady', async () => {
    if (!(await db.selectFrom('backup_targets').select('id').executeTakeFirst()))
      await db
        .insertInto('backup_targets')
        .values({ id: uuidv7(), name: 'Local', kind: 'local', is_default: true })
        .onConflict((c) => c.doNothing())
        .execute()
  })
}
void config

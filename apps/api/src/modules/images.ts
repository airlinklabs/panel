import { imageSpec, lintImage, serverLimits } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { sha256, uuidv7 } from '../core/crypto.ts'
import { exportEgg, type ImportedEgg, importEgg } from '../core/egg.ts'
import { ApiError, conflict, invalid, isForeignKey, notFound } from '../core/errors.ts'
import { command, nodeJson, nodeToken } from '../core/gateway.ts'
import { iso, like, router } from '../core/http.ts'
import { defineCron, defineJob, enqueue, JobError } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import { safeFetch } from '../core/net.ts'
import type { Actor } from '../core/policy.ts'
import { db } from '../db/index.ts'
import { child } from './infra.ts'
import { createBody, createServer, pictureUrl, purge, touchServer } from './servers.ts'

const warning = z.object({ code: z.string(), at: z.string(), detail: z.string() })
const summary = z.object({
  id: z.string(),
  name: z.string(),
  author: z.string(),
  description: z.string(),
  updateUrl: z.string().nullable(),
  version: z.number(),
  format: z.string(),
  tags: z.array(z.string()),
  features: z.array(z.string()),
  servers: z.number(),
  outdated: z.number(),
  updatedAt: iso,
})

export async function saveVersion(
  actor: Actor,
  egg: ImportedEgg,
  source: string,
  imageId?: string,
  updateUrl = egg.updateUrl,
) {
  return db.transaction().execute(async (trx) => {
    const id = imageId ?? uuidv7()
    if (!imageId)
      await trx
        .insertInto('images')
        .values({
          id,
          name: egg.spec.name,
          author: egg.spec.author,
          description: egg.spec.description,
          update_url: updateUrl,
        })
        .execute()
    const last = await trx
      .selectFrom('image_versions')
      .select(['version', 'checksum'])
      .where('image_id', '=', id)
      .orderBy('version', 'desc')
      .limit(1)
      .executeTakeFirst()
    if (last?.checksum === egg.checksum) throw conflict('image_unchanged')
    const vid = uuidv7()
    await trx
      .insertInto('image_versions')
      .values({
        id: vid,
        image_id: id,
        version: (last?.version ?? 0) + 1,
        source_format: egg.format,
        source_doc: source,
        normalized: JSON.stringify(egg.spec),
        checksum: egg.checksum,
      })
      .execute()
    await trx
      .updateTable('images')
      .set({
        current_version_id: vid,
        name: egg.spec.name,
        author: egg.spec.author,
        description: egg.spec.description,
      })
      .where('id', '=', id)
      .execute()
    await audit(
      actor,
      {
        action: imageId ? 'image.update' : 'image.import',
        targetType: 'image',
        targetId: id,
        changes: { name: egg.spec.name, version: (last?.version ?? 0) + 1 },
      },
      trx,
    )
    return { id, version: (last?.version ?? 0) + 1 }
  })
}
async function download(url: string) {
  const r = await safeFetch(url, { maxBytes: 2_000_000 }).catch((e) => {
    throw new ApiError(502, 'download_failed', { reason: (e as Error).message })
  })
  if (r.status !== 200) throw new ApiError(502, 'download_failed', { reason: `HTTP ${r.status}` })
  return r.text()
}
async function latest(id: string) {
  const v = await db
    .selectFrom('images')
    .innerJoin('image_versions as v', 'v.id', 'images.current_version_id')
    .selectAll('v')
    .select(['images.update_url', 'images.name', 'images.background'])
    .where('images.id', '=', id)
    .executeTakeFirst()
  if (!v) throw notFound('image')
  return v
}
/** Top-level differences, enough to judge an update. Install scripts are flagged because they run as root in their container. */
function compare(a: any, b: any) {
  return Object.keys({ ...a, ...b })
    .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((field) => ({ field, from: a[field] ?? null, to: b[field] ?? null }))
}

/**
 * Installs the image on a node, starts it, waits until it reports ready and removes everything again.
 * The tested version is stored as version 0, which no real server can get.
 */
defineJob('image.test', {
  where: 'panel',
  async run({ job, signal, progress, log: line }) {
    const i = job.input as { serverId: string; nodeId: string; start: boolean }
    const tail = async () => {
      const r = await nodeJson<{ lines: { x?: string }[] }>(
        i.nodeId,
        'GET',
        `/v1/servers/${i.serverId}/console/log?lines=60`,
        nodeToken(i.nodeId, {
          userId: job.actor_id ?? '',
          serverId: i.serverId,
          permissions: ['server.console.read'],
        }),
      ).catch(() => null)
      for (const l of r?.lines ?? []) await line(String(l.x ?? ''))
    }
    const state = async () =>
      (await db.selectFrom('servers').select('state').where('id', '=', i.serverId).executeTakeFirst())?.state
    try {
      await progress({ phase: 'installing' })
      const began = Date.now()
      const installed = await child(
        job,
        'server.install',
        i.nodeId,
        { label: job.input && (job.input as any).label },
        signal,
        i.serverId,
      )
      const installSeconds = Math.round((Date.now() - began) / 1000)
      const exitCode = Number(installed?.exitCode ?? 0)
      if (exitCode) await line(`The install script ended with exit code ${exitCode}.`)
      if (!i.start) return { installSeconds, exitCode, startSeconds: null }
      await progress({ phase: 'starting' })
      const t = Date.now()
      await command(i.nodeId, { case: 'power', value: { serverId: i.serverId, action: 'start' } }, 600_000)
      let seen = false
      for (;;) {
        if (signal.aborted) throw new JobError('cancelled')
        const s = await state()
        if (s === 'running') break
        if (s === 'starting') seen = true
        if ((seen || Date.now() - t > 5000) && (s === 'offline' || s === 'crashed')) {
          await tail()
          throw new JobError('test_stopped', 'The server stopped before it was ready.')
        }
        if (Date.now() - t > 600_000) {
          await tail()
          throw new JobError('test_no_ready', 'None of the ready patterns appeared within 10 minutes.')
        }
        await new Promise((r) => setTimeout(r, 500))
      }
      await tail()
      const startSeconds = Math.round((Date.now() - t) / 1000)
      await progress({ phase: 'stopping' })
      await command(i.nodeId, { case: 'power', value: { serverId: i.serverId, action: 'stop' } }).catch(
        () => {},
      )
      const stopping = Date.now()
      while ((await state()) !== 'offline' && Date.now() - stopping < 60_000 && !signal.aborted)
        await new Promise((r) => setTimeout(r, 500))
      return { installSeconds, exitCode, startSeconds, stopped: (await state()) === 'offline' }
    } finally {
      await db.updateTable('servers').set({ deleted_at: new Date() }).where('id', '=', i.serverId).execute()
    }
  },
  async onDone(job) {
    const id = (job.input as any).serverId
    await db
      .updateTable('servers')
      .set({ deleted_at: new Date() })
      .where('id', '=', id)
      .where('deleted_at', 'is', null)
      .execute()
    await purge(id).catch((err) => log.warn({ err: (err as Error).message }, 'test server is removed later'))
  },
})
defineCron('image-drafts', '35 4 * * *', async () => {
  await db
    .deleteFrom('image_versions as v')
    .where('v.version', '=', 0)
    .where((e) =>
      e.not(e.exists(e.selectFrom('servers').select('id').whereRef('servers.image_version_id', '=', 'v.id'))),
    )
    .execute()
})

export default function images(app: FastifyInstance) {
  const route = router(app, '/admin/images', 'Images')
  route('POST /validate', {
    summary: 'Check an image without saving it',
    policy: { admin: 'admin.images.manage' },
    bodyLimit: 3_000_000,
    body: z.object({ spec: z.any() }),
    response: z.object({
      issues: z.array(z.object({ level: z.string(), code: z.string(), at: z.string(), detail: z.string() })),
    }),
    handler: async ({ body }) => {
      const r = imageSpec.safeParse(body.spec)
      return {
        issues: r.success
          ? lintImage(r.data)
          : r.error.issues.map((i) => ({
              level: 'error',
              code: 'invalid',
              at: i.path.join('.'),
              detail: i.message,
            })),
      }
    },
  })
  route('POST /:imageId/test', {
    summary: 'Install and start an image on a node, then remove it again',
    policy: { admin: 'admin.images.manage' },
    status: 202,
    bodyLimit: 3_000_000,
    body: z.object({
      spec: imageSpec.optional(),
      nodeId: z.uuid(),
      start: z.boolean().default(true),
      dockerImage: z.string().max(300).optional(),
      variables: z.record(z.string(), z.string().max(20_000)).default({}),
      limits: serverLimits.prefault({ memory: 2 * 1024 ** 3, disk: 10 * 1024 ** 3 }),
    }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, params, body }) => {
      const id = (params as any).imageId
      const v = await latest(id)
      const spec = body.spec ?? imageSpec.parse(v.normalized)
      const bad = lintImage(spec).filter((i) => i.level === 'error')
      if (bad.length) throw invalid('image_has_errors', { issues: bad })
      if (
        await db
          .selectFrom('servers')
          .innerJoin('image_versions as x', 'x.id', 'servers.image_version_id')
          .select('servers.id')
          .where('x.image_id', '=', id)
          .where('x.version', '=', 0)
          .executeTakeFirst()
      )
        throw conflict('test_running')
      const doc = { normalized: JSON.stringify(spec), source_doc: '', checksum: 'draft' }
      const draft = await db
        .insertInto('image_versions')
        .values({ id: uuidv7(), image_id: id, version: 0, source_format: 'draft', ...doc })
        .onConflict((c) => c.columns(['image_id', 'version']).doUpdateSet(doc))
        .returning('id')
        .executeTakeFirstOrThrow()
      const s = await createServer(
        actor,
        createBody.parse({
          name: `Test: ${spec.name}`.slice(0, 100),
          imageId: id,
          dockerImage: body.dockerImage,
          variables: body.variables,
          limits: body.limits,
          nodeId: body.nodeId,
          skipInstall: true,
        }),
        actor.userId!,
        true,
        draft.id,
      )
      const jobId = await enqueue({
        type: 'image.test',
        actorId: actor.userId,
        input: { serverId: s.id, nodeId: body.nodeId, start: body.start, label: spec.name },
      })
      return { jobId }
    },
  })
  route('GET /', {
    summary: 'List images (eggs)',
    policy: { admin: 'admin.images.read' },
    query: z.object({ search: z.string().optional() }),
    response: z.array(summary),
    handler: async ({ query }) =>
      (
        await db
          .selectFrom('images as i')
          .innerJoin('image_versions as v', 'v.id', 'i.current_version_id')
          .select([
            'i.id',
            'i.name',
            'i.author',
            'i.description',
            'i.update_url',
            'i.updated_at',
            'v.version',
            'v.source_format',
            'v.normalized',
          ])
          .select((e) => [
            e
              .selectFrom('servers')
              .innerJoin('image_versions as x', 'x.id', 'servers.image_version_id')
              .select((q) => q.fn.countAll<number>().as('n'))
              .whereRef('x.image_id', '=', 'i.id')
              .where('servers.deleted_at', 'is', null)
              .as('servers'),
            e
              .selectFrom('servers')
              .innerJoin('image_versions as x', 'x.id', 'servers.image_version_id')
              .select((q) => q.fn.countAll<number>().as('n'))
              .whereRef('x.image_id', '=', 'i.id')
              .whereRef('x.id', '!=', 'i.current_version_id')
              .where('servers.deleted_at', 'is', null)
              .as('outdated'),
          ])
          .where('i.builtin', 'is', null)
          .$if(!!query.search, (q) => q.where('i.name', 'ilike', like(query.search!)))
          .orderBy('i.name')
          .execute()
      ).map((r) => ({
        id: r.id,
        name: r.name,
        author: r.author,
        description: r.description,
        updateUrl: r.update_url,
        version: r.version,
        format: r.source_format,
        tags: (r.normalized as any).tags,
        features: (r.normalized as any).features,
        servers: Number(r.servers),
        outdated: Number(r.outdated),
        updatedAt: r.updated_at,
      })),
  })
  route('POST /import', {
    summary: 'Import an egg from a document or URL',
    policy: { admin: 'admin.images.manage' },
    status: 201,
    bodyLimit: 3_000_000,
    body: z.object({
      source: z.string().optional(),
      url: z.url().optional(),
      dryRun: z.boolean().default(false),
    }),
    response: z.object({
      id: z.string().nullable(),
      version: z.number(),
      format: z.string(),
      warnings: z.array(warning),
      spec: imageSpec,
    }),
    handler: async ({ actor, body }) => {
      if (!body.source === !body.url) throw invalid('source_or_url_required')
      const source = body.source ?? (await download(body.url!))
      const egg = importEgg(source)
      const r = body.dryRun
        ? { id: null, version: 0 }
        : await saveVersion(actor, egg, source, undefined, body.url ?? egg.updateUrl)
      return { ...r, format: egg.format, warnings: egg.warnings, spec: egg.spec }
    },
  })
  route('GET /:imageId', {
    summary: 'Image details',
    policy: { admin: 'admin.images.read' },
    response: z.object({
      id: z.string(),
      name: z.string(),
      updateUrl: z.string().nullable(),
      version: z.number(),
      format: z.string(),
      background: z.string(),
      spec: imageSpec,
      warnings: z.array(warning),
      versions: z.array(z.object({ id: z.string(), version: z.number(), createdAt: iso })),
      servers: z.array(z.object({ id: z.string(), name: z.string(), version: z.number() })),
    }),
    handler: async ({ params }) => {
      const id = (params as any).imageId
      const v = await latest(id)
      let warnings: ImportedEgg['warnings'] = []
      try {
        warnings = importEgg(v.source_doc).warnings
      } catch {
        /* edited in the panel */
      }
      return {
        id,
        name: v.name,
        updateUrl: v.update_url,
        version: v.version,
        format: v.source_format,
        background: v.background,
        spec: v.normalized as any,
        warnings,
        versions: (
          await db
            .selectFrom('image_versions')
            .select(['id', 'version', 'created_at'])
            .where('image_id', '=', id)
            .where('version', '>', 0)
            .orderBy('version', 'desc')
            .execute()
        ).map((x) => ({ id: x.id, version: x.version, createdAt: x.created_at })),
        servers: await db
          .selectFrom('servers')
          .innerJoin('image_versions as x', 'x.id', 'servers.image_version_id')
          .select(['servers.id', 'servers.name', 'x.version'])
          .where('x.image_id', '=', id)
          .where('servers.deleted_at', 'is', null)
          .orderBy('servers.name')
          .execute(),
      }
    },
  })
  route('PATCH /:imageId', {
    summary: 'Set the picture behind the cards of servers with this image',
    policy: { admin: 'admin.images.manage' },
    body: z.object({ background: pictureUrl }),
    handler: async ({ actor, params, body }) => {
      const id = (params as any).imageId
      const v = await latest(id)
      await db.updateTable('images').set(body).where('id', '=', id).execute()
      await audit(actor, {
        action: 'image.update',
        targetType: 'image',
        targetId: id,
        changes: { name: v.name, background: body.background },
      })
    },
  })
  route('PUT /:imageId', {
    summary: 'Save an edited image as a new version',
    policy: { admin: 'admin.images.manage' },
    bodyLimit: 3_000_000,
    body: z.object({ spec: imageSpec, updateUrl: z.url().nullable().optional() }),
    response: z.object({ id: z.string(), version: z.number() }),
    handler: async ({ actor, params, body }) => {
      const id = (params as any).imageId
      await latest(id)
      const source = JSON.stringify({ format: 'airlink/image@1', spec: body.spec }, null, 2)
      if (body.updateUrl !== undefined)
        await db.updateTable('images').set({ update_url: body.updateUrl }).where('id', '=', id).execute()
      return saveVersion(
        actor,
        {
          format: 'airlink',
          spec: body.spec,
          warnings: [],
          updateUrl: null,
          checksum: sha256(source).toString('hex'),
        },
        source,
        id,
      )
    },
  })
  route('POST /', {
    summary: 'Create an image',
    policy: { admin: 'admin.images.manage' },
    status: 201,
    bodyLimit: 3_000_000,
    body: z.object({ spec: imageSpec }),
    response: z.object({ id: z.string(), version: z.number() }),
    handler: async ({ actor, body }) => {
      const source = JSON.stringify({ format: 'airlink/image@1', spec: body.spec }, null, 2)
      return saveVersion(
        actor,
        {
          format: 'airlink',
          spec: body.spec,
          warnings: [],
          updateUrl: null,
          checksum: sha256(source).toString('hex'),
        },
        source,
      )
    },
  })
  route('DELETE /:imageId', {
    summary: 'Delete an unused image',
    policy: { admin: 'admin.images.manage' },
    handler: async ({ actor, params }) => {
      const id = (params as any).imageId
      const v = await latest(id)
      try {
        await db.transaction().execute(async (trx) => {
          await trx.updateTable('images').set({ current_version_id: null }).where('id', '=', id).execute()
          await trx.deleteFrom('images').where('id', '=', id).execute()
        })
      } catch (e) {
        throw isForeignKey(e) ? conflict('image_in_use') : e
      }
      await audit(actor, {
        action: 'image.delete',
        targetType: 'image',
        targetId: id,
        changes: { name: v.name },
      })
    },
  })
  route('GET /:imageId/export', {
    summary: 'Export an image',
    policy: { admin: 'admin.images.read' },
    raw: true,
    handler: async ({ params, reply }) => {
      const v = await latest((params as any).imageId)
      const doc = JSON.stringify(exportEgg(v.normalized as any, v.update_url), null, 2)
      reply
        .type('application/octet-stream')
        .header(
          'content-disposition',
          `attachment; filename="${v.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.airlink.json"`,
        )
        .send(doc)
    },
  })
  route('POST /:imageId/check-update', {
    summary: 'Compare with the update URL',
    policy: { admin: 'admin.images.manage' },
    rate: 30,
    response: z.object({
      available: z.boolean(),
      changes: z.array(z.object({ field: z.string(), from: z.any(), to: z.any() })),
      warnings: z.array(warning),
      scriptChanged: z.boolean(),
    }),
    handler: async ({ params }) => {
      const v = await latest((params as any).imageId)
      if (!v.update_url) throw conflict('no_update_url')
      const egg = importEgg(await download(v.update_url))
      const changes = egg.checksum === v.checksum ? [] : compare(v.normalized, egg.spec)
      return {
        available: changes.length > 0,
        changes,
        warnings: egg.warnings,
        scriptChanged: changes.some((c) => c.field === 'install'),
      }
    },
  })
  route('POST /:imageId/update', {
    summary: 'Import the newest version. Existing servers keep theirs.',
    policy: { admin: 'admin.images.manage' },
    body: z.object({ acceptScript: z.boolean().default(false) }),
    response: z.object({ id: z.string(), version: z.number() }),
    handler: async ({ actor, params, body }) => {
      const id = (params as any).imageId
      const v = await latest(id)
      if (!v.update_url) throw conflict('no_update_url')
      const source = await download(v.update_url)
      const egg = importEgg(source)
      if (!body.acceptScript && compare(v.normalized, egg.spec).some((c) => c.field === 'install'))
        throw conflict('install_script_changed')
      return saveVersion(actor, egg, source, id, v.update_url)
    },
  })
  route('POST /:imageId/apply', {
    summary: 'Move servers to the current version of their image',
    policy: { admin: 'admin.images.manage' },
    body: z.object({
      serverIds: z.array(z.uuid()).min(1).max(500),
      updateStartup: z.boolean().default(false),
    }),
    response: z.object({ updated: z.number() }),
    handler: async ({ actor, params, body }) => {
      const id = (params as any).imageId
      const v = await latest(id)
      const spec = imageSpec.parse(v.normalized)
      const rows = await db
        .selectFrom('servers')
        .innerJoin('image_versions as x', 'x.id', 'servers.image_version_id')
        .select(['servers.id', 'servers.docker_image'])
        .where('x.image_id', '=', id)
        .where('servers.id', 'in', body.serverIds)
        .where('x.id', '!=', v.id)
        .execute()
      for (const s of rows) {
        // Users keep their variables and chosen container image unless the image no longer exists in the new version.
        await db
          .updateTable('servers')
          .set({
            image_version_id: v.id,
            docker_image: spec.images.some((i) => i.ref === s.docker_image) ? undefined : spec.images[0]!.ref,
            ...(body.updateStartup ? { startup: spec.startup } : {}),
          })
          .where('id', '=', s.id)
          .execute()
        await touchServer(s.id)
        await audit(actor, {
          action: 'server.image_version',
          targetType: 'server',
          targetId: s.id,
          serverId: s.id,
          changes: { version: v.version },
        })
      }
      return { updated: rows.length }
    },
  })
}

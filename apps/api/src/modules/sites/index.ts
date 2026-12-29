import { randomBytes } from 'node:crypto'
import { featureLimits, imageSpec, serverLimits, siteTypes } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit, diff } from '../../core/audit.ts'
import { config } from '../../core/config.ts'
import { decrypt, encrypt } from '../../core/crypto.ts'
import { ApiError, conflict, invalid, notFound } from '../../core/errors.ts'
import { command, isOnline, nodeJson, nodeToken } from '../../core/gateway.ts'
import { iso, router } from '../../core/http.ts'
import { defineJob, enqueue, JobError, type JobRow } from '../../core/jobs.ts'
import { type Actor, canAdmin } from '../../core/policy.ts'
import { extendSpec } from '../../core/spec.ts'
import { db } from '../../db/index.ts'
import { createDatabase, databaseLogin } from '../databases.ts'
import { forgetWeb } from '../domains.ts'
import { deploy, gitLink, saveGit } from '../git.ts'
import { saveVersion } from '../images.ts'
import { child } from '../infra.ts'
import {
  applyNow,
  assertIdle,
  createBody,
  createServer,
  onPurge,
  purge,
  softDelete,
  touchServer,
} from '../servers.ts'
import {
  addAddress,
  dropAddress,
  hostName,
  panelIps,
  pointsHere,
  proofName,
  urlOf,
  verifyAddress,
} from './addresses.ts'
import {
  allImages,
  buildImage,
  detectSite,
  publishScript,
  runImage,
  type SiteType,
  sitePort,
  versionsOf,
} from './publish.ts'

const STARTUP = 'sh /home/container/.site/start.sh'
const load = (id: string) => db.selectFrom('sites').selectAll().where('server_id', '=', id).executeTakeFirst()
type Site = NonNullable<Awaited<ReturnType<typeof load>>>
const envKey = (id: string) => `sites:env_enc:${id}`
const setupKey = (id: string) => `sites:setup_enc:${id}`
const envOf = (s: Site) => (s.env_enc ? decrypt(s.env_enc, envKey(s.server_id)) : '')

/** Lines like NAME=value, as in a .env file. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith('#')) return
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m) throw invalid('invalid_env', { line: i + 1 })
    // These belong to the panel.
    if (/^(SITE_|WP_DB_|STARTUP$|PORT$|HOST$|SERVER_|P_SERVER_)/.test(m[1]!))
      throw invalid('reserved_env', { name: m[1] })
    out[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, '$2')
  })
  return out
}

/** The files and settings of a website are in its own tables. This egg only connects it to the parts of a server. */
async function websiteImage(actor: Actor) {
  const spec = imageSpec.parse({
    name: 'Website',
    author: 'Airlink',
    startup: STARTUP,
    images: allImages().map((ref) => ({ name: ref.split('/').pop()!, ref })),
    stop: { type: 'signal', value: 'SIGTERM' },
  })
  const source = JSON.stringify(spec)
  const have = await db
    .selectFrom('images as i')
    .innerJoin('image_versions as v', 'v.id', 'i.current_version_id')
    .select(['i.id', 'v.source_doc'])
    .where('i.builtin', '=', 'site')
    .executeTakeFirst()
  if (have?.source_doc === source) return have.id
  const egg = {
    spec,
    format: 'airlink',
    updateUrl: null,
    checksum: randomBytes(16).toString('hex'),
    warnings: [],
  }
  const v = await saveVersion(actor, egg as any, source, have?.id)
  const id = (v as { id: string }).id
  await db.updateTable('images').set({ builtin: 'site' }).where('id', '=', id).execute()
  return id
}

extendSpec(async (id, spec) => {
  const s = await load(id)
  if (!s) return
  spec.shell = true
  Object.assign(spec.env as Record<string, string>, parseEnv(envOf(s)), {
    SERVER_PORT: String(sitePort),
    PORT: String(sitePort),
    HOST: '0.0.0.0',
    HOSTNAME: '0.0.0.0',
    NODE_ENV: 'production',
    PYTHONPATH: '/home/container/.site/packages:/home/container',
    PYTHONUNBUFFERED: '1',
    NEXT_TELEMETRY_DISABLED: '1',
  })
})
onPurge(async (id) => {
  for (const a of await db.selectFrom('site_domains').selectAll().where('server_id', '=', id).execute())
    await dropAddress(a)
})

// ── Publishing ──────────────────────────────────────────────────────────────
/** Looks at the files and says what kind of website they are. */
async function look(server: { id: string; node_id: string }): Promise<SiteType> {
  const token = nodeToken(server.node_id, {
    userId: '',
    serverId: server.id,
    permissions: ['server.files.read'],
  })
  const at = (p: string) => `/v1/servers/${server.id}/files${p}`
  const l = await nodeJson<{ entries: { name: string }[] }>(server.node_id, 'GET', at('?path='), token)
  const names = l.entries.map((e) => e.name)
  const pkg = names.includes('package.json')
    ? await nodeJson<string>(server.node_id, 'GET', at('/content?path=package.json'), token).catch(() => null)
    : null
  return detectSite(names, pkg)
}
const typeOf = (s: Site) => (s.type === 'auto' ? (s.detected ?? 'static') : s.type) as SiteType

defineJob('site.build', {
  where: 'node',
  async build(job) {
    const s = (await load(job.server_id!))!
    const type = typeOf(s)
    const main = await db
      .selectFrom('site_domains')
      .select('host')
      .where('server_id', '=', s.server_id)
      .where('main', '=', true)
      .executeTakeFirst()
    const wp = s.setup_enc ? JSON.parse(decrypt(s.setup_enc, setupKey(s.server_id))) : null
    const database = type === 'wordpress' && wp ? await databaseLogin(s.server_id) : null
    return {
      case: 'script',
      value: {
        image: buildImage(type, s.version),
        shell: 'sh',
        script: publishScript,
        output: '',
        env: {
          ...parseEnv(envOf(s)),
          SITE_TYPE: type,
          SITE_ROOT: s.root,
          SITE_BUILD: s.build_command,
          SITE_START: s.start_command,
          SITE_PORT: String(sitePort),
          PORT: String(sitePort),
          ...(wp
            ? {
                WP_TITLE: wp.title,
                WP_USER: wp.username,
                WP_MAIL: wp.email,
                WP_PASSWORD: wp.password,
                WP_HOST: main?.host ?? '',
                WP_HTTPS: config.secure ? '1' : '',
              }
            : {}),
          ...(database
            ? {
                WP_DB_HOST: `${database.host}:${database.port}`,
                WP_DB_NAME: database.name,
                WP_DB_USER: database.username,
                WP_DB_PASSWORD: database.password,
              }
            : {}),
        },
      },
    } as any
  },
})
/** Builds the files that are there and puts the result online. The old version stays online until then. */
export async function publish(
  job: JobRow,
  signal: AbortSignal,
  progress: (p: { phase: string }) => Promise<void>,
) {
  const id = job.server_id!
  const server = await db.selectFrom('servers').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
  let s = (await load(id))!
  if (s.type === 'auto') {
    const detected = await look(server)
    if (detected !== s.detected)
      await db.updateTable('sites').set({ detected }).where('server_id', '=', id).execute()
    s = { ...s, detected }
  }
  const type = typeOf(s)
  const { siteTypes: may } = featureLimits.parse(server.feature_limits)
  if (may && !may.includes(type)) throw new JobError('site_type_not_allowed')
  await progress({ phase: 'building' })
  await child(job, 'site.build', server.node_id, {}, signal)
  await progress({ phase: 'starting' })
  const image = runImage(type, s.version)
  const applied = JSON.stringify([type, image, s.root, s.start_command, s.env_enc])
  const now = await db
    .updateTable('servers')
    .set({ docker_image: image, startup: STARTUP })
    .where('id', '=', id)
    .returning(['state', 'suspended_at'])
    .executeTakeFirstOrThrow()
  await db
    .updateTable('sites')
    .set({ applied, published_at: new Date(), setup_enc: null })
    .where('server_id', '=', id)
    .execute()
  if (applied !== s.applied) await applyNow(id)
  if (now.suspended_at) return { type }
  // Plain files and PHP are read anew on every request.
  const on = now.state === 'running' || now.state === 'starting'
  if (!on || applied !== s.applied || type === 'node' || type === 'python')
    await command(server.node_id, {
      case: 'power',
      value: { serverId: id, action: on ? 'restart' : 'start' },
    })
  return { type }
}
defineJob('site.publish', {
  where: 'panel',
  run: ({ job, signal, progress }) => publish(job, signal, progress as any),
})
async function start(server: { id: string; name: string }, actorId: string | null) {
  // A connected repository is fetched first. Its own job publishes afterwards.
  if (await gitLink(server.id)) return (await deploy(server.id, server.name, 'manual', actorId)).jobId
  await assertIdle(server.id)
  return enqueue({
    type: 'site.publish',
    serverId: server.id,
    actorId,
    input: { label: server.name },
    concurrencyKey: `git:${server.id}`,
  })
}

// ── API ─────────────────────────────────────────────────────────────────────
const relative = z
  .string()
  .trim()
  .max(200)
  .regex(/^[\w@+=,. /-]*$/)
  .refine((p) => !p.split('/').includes('..'))
  .transform((p) => p.replace(/^[./]+(?=\/|$)|^\/+|\/+$/g, '').replace(/^\/+/, ''))
const line = z
  .string()
  .trim()
  .max(1000)
  .regex(/^[^\0\r\n]*$/)
const settings = z.object({
  type: z.enum(['auto', ...siteTypes]),
  version: z.string().max(10),
  root: relative,
  buildCommand: line,
  startCommand: line,
  redirect: z.boolean(),
  /** Lines like NAME=value. */
  env: z.string().max(50_000),
})
const label = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)?$/)
const newAddress = z.union([
  z.object({ host: z.string().trim().toLowerCase().regex(hostName) }),
  z.object({ name: label, domainId: z.uuid() }),
])
const address = z.object({
  id: z.string(),
  host: z.string(),
  url: z.string(),
  main: z.boolean(),
  /** The name belongs to a domain that is connected to the panel, so nothing has to be set up. */
  connected: z.boolean(),
  verified: z.boolean(),
  /** The TXT record that proves an own domain. */
  proof: z.object({ name: z.string(), value: z.string() }).nullable(),
})
const viewAddress = (d: {
  id: string
  host: string
  main: boolean
  domain_id: string | null
  verified_at: Date | null
  token: string
}): z.output<typeof address> => ({
  id: d.id,
  host: d.host,
  url: urlOf(d.host),
  main: d.main,
  connected: !!d.domain_id,
  verified: !!d.verified_at,
  proof: d.verified_at ? null : { name: proofName(d.host), value: d.token },
})

export default function sites(app: FastifyInstance) {
  const route = router(app, '/servers/:serverId/site', 'Websites')
  const need = async (id: string) => {
    const s = await load(id)
    if (!s) throw notFound('site')
    return s
  }
  route('GET /', {
    summary: 'How the website is built and published',
    policy: { server: true },
    response: z.object({
      type: z.enum(['auto', ...siteTypes]),
      /** What runs right now. */
      detected: z.enum(siteTypes),
      /** The files look like another kind than the one that was published. */
      suggestion: z.enum(siteTypes).nullable(),
      version: z.string(),
      versions: z.record(z.string(), z.array(z.string())),
      /** Null: every kind may be chosen. */
      allowed: z.array(z.enum(siteTypes)).nullable(),
      root: z.string(),
      buildCommand: z.string(),
      startCommand: z.string(),
      redirect: z.boolean(),
      publishedAt: iso.nullable(),
      job: z.object({ id: z.string(), status: z.string(), error: z.string().nullable() }).nullable(),
      git: z.boolean(),
    }),
    handler: async ({ access }) => {
      const s = await need(access.server.id)
      const job = await db
        .selectFrom('jobs')
        .select(['id', 'status', 'error_code'])
        .where('server_id', '=', s.server_id)
        .where('type', 'in', ['site.publish', 'git.deploy'])
        .orderBy('id', 'desc')
        .limit(1)
        .executeTakeFirst()
      const looks =
        s.type === 'auto' && s.published_at && isOnline(access.server.node_id)
          ? await look(access.server).catch(() => null)
          : null
      return {
        type: s.type as 'auto',
        detected: typeOf(s),
        suggestion: looks && looks !== typeOf(s) ? looks : null,
        version: s.version,
        versions: Object.fromEntries(siteTypes.map((t) => [t, versionsOf(t)])),
        allowed: featureLimits.parse(access.server.feature_limits).siteTypes,
        root: s.root,
        buildCommand: s.build_command,
        startCommand: s.start_command,
        redirect: s.redirect,
        publishedAt: s.published_at,
        job: job ? { id: job.id, status: job.status, error: job.error_code } : null,
        git: !!(await gitLink(s.server_id)),
      }
    },
  })
  route('GET /env', {
    summary: 'Environment variables of the website',
    policy: { server: 'server.startup.update' },
    secret: true,
    response: z.object({ env: z.string() }),
    handler: async ({ access }) => ({ env: envOf(await need(access.server.id)) }),
  })
  route('PATCH /', {
    summary: 'Change how the website is built. Works from the next time it is published.',
    policy: { server: 'server.startup.update' },
    body: settings.partial(),
    handler: async ({ actor, access, body: b }) => {
      const s = await need(access.server.id)
      if (b.env !== undefined) parseEnv(b.env)
      const type = b.type ?? s.type
      const { siteTypes: may } = featureLimits.parse(access.server.feature_limits)
      if (b.type && b.type !== 'auto' && may && !may.includes(b.type)) throw invalid('site_type_not_allowed')
      if (b.version && type !== 'auto' && !versionsOf(type as SiteType).includes(b.version))
        throw invalid('unknown_version')
      const v = {
        type,
        version: b.version ?? (b.type && b.type !== s.type ? '' : s.version),
        root: b.root ?? s.root,
        build_command: b.buildCommand ?? s.build_command,
        start_command: b.startCommand ?? s.start_command,
        redirect: b.redirect ?? s.redirect,
      }
      await db
        .updateTable('sites')
        .set({
          ...v,
          ...(b.env === undefined ? {} : { env_enc: b.env ? encrypt(b.env, envKey(s.server_id)) : null }),
        })
        .where('server_id', '=', s.server_id)
        .execute()
      if (b.redirect !== undefined) forgetWeb()
      await audit(actor, {
        action: 'server.site.update',
        targetType: 'server',
        targetId: s.server_id,
        serverId: s.server_id,
        changes: { ...diff(s as any, v), ...(b.env === undefined ? {} : { env: 'changed' }) },
      })
    },
  })
  route('POST /publish', {
    summary: 'Build the website and put it online. Fetches a connected repository first.',
    policy: { server: 'server.startup.update' },
    rate: 20,
    status: 202,
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access }) => {
      await need(access.server.id)
      if (access.server.suspended_at) throw new ApiError(409, 'server_suspended')
      const jobId = await start(access.server, actor.userId)
      await audit(actor, {
        action: 'server.site.publish',
        targetType: 'server',
        targetId: access.server.id,
        serverId: access.server.id,
      })
      return { jobId }
    },
  })

  const names = router(app, '/servers/:serverId/addresses', 'Websites')
  const one = async (server: string, id: string) => {
    const d = await db
      .selectFrom('site_domains')
      .selectAll()
      .where('id', '=', id)
      .where('server_id', '=', server)
      .executeTakeFirst()
    if (!d) throw notFound('address')
    return d
  }
  names('GET /', {
    summary: 'Addresses of a website',
    policy: { server: 'server.network.read' },
    response: z.object({
      items: z.array(address),
      domains: z.array(z.object({ id: z.string(), name: z.string() })),
      limit: z.number(),
      /** Where the records of an own domain have to point. */
      target: z.object({ host: z.string(), ips: z.array(z.string()) }),
    }),
    handler: async ({ access }) => ({
      items: (
        await db
          .selectFrom('site_domains')
          .selectAll()
          .where('server_id', '=', access.server.id)
          .orderBy('main', 'desc')
          .orderBy('host')
          .execute()
      ).map(viewAddress),
      domains: await db
        .selectFrom('dns_domains')
        .select(['id', 'name'])
        .where('enabled', '=', true)
        .orderBy('name')
        .execute(),
      limit: featureLimits.parse(access.server.feature_limits).subdomains,
      target: { host: config.url.hostname, ips: await panelIps() },
    }),
  })
  names('POST /', {
    summary: 'Add an address to a website',
    policy: { server: 'server.network.manage' },
    rate: 10,
    status: 201,
    body: newAddress,
    response: address,
    handler: async ({ actor, access, body }) => {
      await need(access.server.id)
      const n = await db
        .selectFrom('site_domains')
        .select('id')
        .where('server_id', '=', access.server.id)
        .execute()
      const limit = featureLimits.parse(access.server.feature_limits).subdomains
      if (n.length >= limit) throw conflict('subdomain_limit')
      const id = await addAddress(access.server.id, body, canAdmin(actor, 'admin.servers.manage'))
      const d = await one(access.server.id, id)
      await audit(actor, {
        action: 'server.address.create',
        targetType: 'address',
        targetId: id,
        serverId: access.server.id,
        changes: { name: d.host },
      })
      return viewAddress(d)
    },
  })
  names('POST /:addressId/check', {
    summary: 'Check the DNS records of an address. An own domain works once its TXT record is found.',
    policy: { server: 'server.network.manage' },
    rate: 30,
    response: z.object({ verified: z.boolean(), pointsHere: z.boolean() }),
    handler: async ({ access, params }) => {
      const d = await one(access.server.id, (params as any).addressId)
      if (!d.verified_at) await verifyAddress(d)
      return { verified: true, pointsHere: await pointsHere(d.host) }
    },
  })
  names('POST /:addressId/main', {
    summary: 'Make this the main address',
    policy: { server: 'server.network.manage' },
    handler: async ({ actor, access, params }) => {
      const d = await one(access.server.id, (params as any).addressId)
      if (!d.verified_at) throw conflict('domain_not_proven', { name: proofName(d.host) })
      await db.transaction().execute(async (trx) => {
        await trx
          .updateTable('site_domains')
          .set({ main: false })
          .where('server_id', '=', access.server.id)
          .execute()
        await trx.updateTable('site_domains').set({ main: true }).where('id', '=', d.id).execute()
      })
      forgetWeb()
      await audit(actor, {
        action: 'server.address.main',
        targetType: 'address',
        targetId: d.id,
        serverId: access.server.id,
        changes: { name: d.host },
      })
    },
  })
  names('DELETE /:addressId', {
    summary: 'Remove an address',
    policy: { server: 'server.network.manage' },
    handler: async ({ actor, access, params }) => {
      const d = await one(access.server.id, (params as any).addressId)
      await dropAddress(d)
      await audit(actor, {
        action: 'server.address.delete',
        targetType: 'address',
        targetId: d.id,
        serverId: access.server.id,
        changes: { name: d.host },
      })
    },
  })

  const adm = router(app, '/admin/sites', 'Websites')
  adm('GET /options', {
    summary: 'What can be chosen for a new website',
    policy: { admin: 'admin.servers.create' },
    response: z.object({
      domains: z.array(z.object({ id: z.string(), name: z.string() })),
      nodes: z.array(z.object({ id: z.string(), name: z.string(), online: z.boolean() })),
      /** Whether a MySQL host is connected. */
      database: z.boolean(),
      target: z.object({ host: z.string(), ips: z.array(z.string()) }),
    }),
    handler: async () => ({
      domains: await db
        .selectFrom('dns_domains')
        .select(['id', 'name'])
        .where('enabled', '=', true)
        .orderBy('name')
        .execute(),
      nodes: (await db.selectFrom('nodes').select(['id', 'name']).orderBy('name').execute()).map((n) => ({
        ...n,
        online: isOnline(n.id),
      })),
      database: !!(await db
        .selectFrom('database_hosts')
        .select('id')
        .where('engine', '=', 'mysql')
        .executeTakeFirst()),
      target: { host: config.url.hostname, ips: await panelIps() },
    }),
  })
  adm('POST /', {
    summary: 'Create a website for any user',
    policy: { admin: 'admin.servers.create' },
    status: 201,
    body: z.object({
      name: createBody.shape.name,
      ownerId: z.uuid().optional(),
      nodeId: z.uuid().optional(),
      type: z.enum(['auto', ...siteTypes]).default('auto'),
      limits: serverLimits,
      shared: createBody.shape.shared,
      featureLimits: featureLimits.prefault({ subdomains: 5, backups: 5, databases: 1 }),
      address: newAddress.optional(),
      /** The owner chose the address, not an administrator: reserved names are refused, and an own domain needs its proof. */
      ownerChose: z.boolean().default(false),
      git: z
        .object({ url: z.string(), branch: z.string().default(''), secret: z.string().max(2000).default('') })
        .optional(),
      wordpress: z
        .object({
          title: z.string().trim().min(1).max(100),
          username: z.string().regex(/^[\w.@-]{3,60}$/),
          password: z.string().min(10).max(100),
          email: z.email(),
          /** A database of the panel. Without one, WordPress keeps its data in a file. */
          database: z.boolean().default(false),
        })
        .optional(),
    }),
    response: z.object({ id: z.string(), jobId: z.string().nullable() }),
    handler: async ({ actor, body: b }) => {
      const owner = b.ownerId ?? actor.userId
      if (!(await db.selectFrom('users').select('id').where('id', '=', owner).executeTakeFirst()))
        throw notFound('user')
      if (b.type === 'wordpress' && !b.wordpress) throw invalid('wordpress_required')
      const type = b.type === 'auto' ? 'static' : b.type
      const features = { ...b.featureLimits, allocations: 0 }
      if (b.wordpress?.database) features.databases = Math.max(1, features.databases)
      const { id } = await createServer(
        actor,
        createBody.parse({
          name: b.name,
          imageId: await websiteImage(actor),
          dockerImage: runImage(type, ''),
          limits: b.limits,
          shared: b.shared,
          featureLimits: features,
          nodeId: b.nodeId,
          skipInstall: true,
        }),
        owner,
        true,
        undefined,
        'site',
      )
      try {
        await db
          .insertInto('sites')
          .values({
            server_id: id,
            type: b.type,
            setup_enc: b.wordpress ? encrypt(JSON.stringify(b.wordpress), setupKey(id)) : null,
          })
          .execute()
        if (b.address) await addAddress(id, b.address, !b.ownerChose)
        if (b.git) await saveGit(id, b.git)
        const server = await db
          .selectFrom('servers')
          .selectAll()
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
        if (b.wordpress?.database)
          await createDatabase(actor, server, { name: 'wordpress', allowedHosts: '%' })
        await touchServer(id)
        return { id, jobId: await start(server, actor.userId) }
      } catch (e) {
        // Nothing half-finished stays behind, and the name is free again.
        await softDelete(actor, id).catch(() => {})
        await purge(id).catch(() => {})
        throw e
      }
    },
  })
}

import { randomBytes } from 'node:crypto'
import {
  changeOf,
  checkRules,
  crashPolicy,
  featureLimits,
  type ImageSpec,
  serverLimits,
  trafficLimit,
  userQuota,
} from '@airlink/schemas'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import ipaddr from 'ipaddr.js'
import { sql } from 'kysely'
import WebSocket from 'ws'
import { z } from 'zod'
import { audit, diff } from '../core/audit.ts'
import { bus } from '../core/bus.ts'
import { config } from '../core/config.ts'
import { randomToken, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, forbidden, invalid, isUnique, notFound } from '../core/errors.ts'
import {
  agentFor,
  capabilities,
  command,
  isOnline,
  nodeRequest,
  nodeToken,
  notify,
  onNode,
  resumeNodeJobs,
  setRemovedLookup,
  setSyncBuilder,
} from '../core/gateway.ts'
import { askGuards } from '../core/guards.ts'
import { authorize, iso, like, page, pageQuery, paginate, router, routes } from '../core/http.ts'
import { defineCron, defineJob, enqueue } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import { personId } from '../core/nobody.ts'
import {
  type Actor,
  assertGrantable,
  canAdmin,
  requireAdmin,
  requireServer,
  type ServerAccess,
  serverScope,
} from '../core/policy.ts'
import { getSetting } from '../core/settings.ts'
import { buildSpec, environment, previewStartup, resolveServer } from '../core/spec.ts'
import { directUrl, lockPorts, portUsable, publicAddress } from '../core/tunnel.ts'
import { type Db, db } from '../db/index.ts'
import { auditCsv, auditQuery, auditView, listAudit } from './audit.ts'
import { nodeRoutes } from './node-api.ts'
import { capacity, nodeQuery, pickStorage, placeServer, poolId } from './nodes.ts'
import { checkTraffic, onTrafficChange, trafficView, viewTraffic } from './traffic.ts'

const statuses = z.enum([
  'offline',
  'starting',
  'running',
  'stopping',
  'installing',
  'install_failed',
  'suspended',
  'transferring',
  'sleeping',
  'crashed',
  'unknown',
])
const address = z.object({
  id: z.string(),
  ip: z.string(),
  port: z.number(),
  alias: z.string().nullable(),
  notes: z.string(),
  primary: z.boolean(),
  /** What people use to connect. Behind a tunnel, the public address at its other end. */
  host: z.string(),
})
const summary = z.object({
  id: z.string(),
  shortId: z.string(),
  kind: z.enum(['server', 'site']),
  /** Only for websites. */
  site: z.object({ type: z.string(), host: z.string().nullable(), url: z.string().nullable() }).nullable(),
  name: z.string(),
  description: z.string(),
  status: statuses,
  /** The storage is only there for administrators. */
  node: z.object({
    id: z.string(),
    name: z.string(),
    online: z.boolean(),
    storageId: z.string().nullable(),
  }),
  owner: z.object({ id: z.string(), username: z.string() }),
  image: z.object({ id: z.string(), name: z.string(), features: z.array(z.string()), players: z.boolean() }),
  address: address.nullable(),
  limits: serverLimits,
  usage: z
    .object({
      cpu: z.number(),
      memory: z.number(),
      disk: z.number(),
      netRx: z.number(),
      netTx: z.number(),
      players: z.number().nullable(),
    })
    .nullable(),
  suspended: z.object({ reason: z.string().nullable(), until: iso.nullable() }).nullable(),
  relation: z.enum(['owner', 'subuser', 'admin']),
  prefs: z.any(),
  /** Picture behind the card: the one of the server, or the one of its egg. */
  background: z.string(),
  createdAt: iso,
})
/** An uploaded picture or one from elsewhere. Empty for none. */
export const pictureUrl = z
  .string()
  .max(300)
  .regex(/^$|^\/api\/v1\/pictures\/[0-9a-f-]{36}$|^https:\/\/\S+$/)
/** What players type. An address that listens everywhere is replaced by the one of the node. */
export const hostOf = (a: { ip: string; alias: string | null }, node: string | null) => {
  const h = a.alias || (/^(0\.0\.0\.0|::)$/.test(a.ip) ? (node ?? a.ip) : a.ip)
  return h.includes(':') ? `[${h}]` : h
}
const crashRepair = z.enum(['off', 'suggest', 'fix']).nullable()
const inner = ['private', 'uniqueLocal', 'linkLocal', 'loopback', 'carrierGradeNat', 'unspecified']
/** A name for players still counts behind a tunnel. The address of the node or one of its own network does not. */
export const outside = (alias: string | null, own: string | null) =>
  !alias || alias === own || (ipaddr.isValid(alias) && inner.includes(ipaddr.parse(alias).range()))
    ? null
    : alias
/** Behind a gateway, the addresses of the node itself mean nothing to people. */
const reachedAt = (
  a: { ip: string; alias: string | null },
  n: { sftp_port: number | null; own_address: string | null; node_address: string | null },
) => hostOf(n.sftp_port ? { ip: '0.0.0.0', alias: outside(a.alias, n.own_address) } : a, n.node_address)
export const detail = summary.extend({
  permissions: z.array(z.string()),
  featureLimits,
  crashPolicy,
  /** What the assistant does after a crash. Null follows the setting of the panel. */
  crashRepair,
  features: z.record(z.string(), z.any()),
  dockerImage: z.string(),
  imageVersion: z.object({ version: z.number(), outdated: z.boolean() }),
  /** Only the picture of this server, without the one of the egg. */
  ownBackground: z.string(),
  sftp: z.object({ host: z.string(), port: z.number(), username: z.string() }).nullable(),
  eula: z.boolean(),
  traffic: trafficView,
})

/** Newest measurement per server, kept in memory because it changes every few seconds. */
export const usage = new Map<
  string,
  { cpu: number; memory: number; disk: number; netRx: number; netTx: number; players: number | null }
>()

const baseQuery = () =>
  db
    .selectFrom('servers')
    .innerJoin('nodes', 'nodes.id', 'servers.node_id')
    .innerJoin('users', 'users.id', 'servers.owner_id')
    .innerJoin('image_versions as iv', 'iv.id', 'servers.image_version_id')
    .innerJoin('images', 'images.id', 'iv.image_id')
    .where('servers.deleted_at', 'is', null)
    .selectAll('servers')
    .select([
      'nodes.name as node_name',
      'nodes.status as node_status',
      publicAddress().as('node_address'),
      'nodes.address as own_address',
      sql<number | null>`(select sftp_port from node_tunnels where node_id = nodes.id)`.as('sftp_port'),
      'nodes.info as node_info',
      'nodes.location_id',
      'users.username',
      'images.id as image_id',
      'images.name as image_name',
      'images.background as image_background',
      'images.current_version_id',
      'iv.version as image_v',
      'iv.normalized',
    ])
    .select((e) =>
      e
        .selectFrom('allocations as a')
        .select(
          sql<any>`json_build_object('id', a.id, 'ip', host(a.ip), 'port', a.port, 'alias', a.alias, 'notes', a.notes, 'primary', true)`.as(
            'a',
          ),
        )
        .whereRef('a.server_id', '=', 'servers.id')
        .where('a.is_primary', '=', true)
        .as('address'),
    )
    .select((e) =>
      e
        .selectFrom('sites')
        .select(
          sql<any>`json_build_object('type', case type when 'auto' then coalesce(detected, 'static') else type end, 'host', (select host from site_domains d where d.server_id = sites.server_id and d.main))`.as(
            's',
          ),
        )
        .whereRef('sites.server_id', '=', 'servers.id')
        .as('site'),
    )
type Row = Awaited<ReturnType<ReturnType<typeof baseQuery>['execute']>>[number]

function status(s: Row): z.infer<typeof statuses> {
  if (s.suspended_at) return 'suspended'
  if (s.transferring_to) return 'transferring'
  if (s.install_state === 'failed') return 'install_failed'
  if (s.install_state !== 'ready') return 'installing'
  if (s.node_status !== 'online') return 'unknown'
  return (statuses.options as string[]).includes(s.state) ? (s.state as 'offline') : 'offline'
}
const toSummary = (s: Row, actor: Actor, prefs: any = null): z.output<typeof summary> => ({
  id: s.id,
  shortId: s.short_id,
  kind: s.is_site ? 'site' : 'server',
  site: s.site && {
    ...(s.site as any),
    url: (s.site as any).host && `${config.secure ? 'https' : 'http'}://${(s.site as any).host}/`,
  },
  name: s.name,
  description: s.description,
  status: status(s),
  node: {
    id: s.node_id,
    name: s.node_name,
    online: s.node_status === 'online',
    storageId: canAdmin(actor, 'admin.servers.read', {
      nodeId: s.node_id,
      locationId: s.location_id,
      serverId: s.id,
    })
      ? s.pool_id
      : null,
  },
  owner: { id: s.owner_id, username: s.username },
  image: {
    id: s.image_id,
    name: s.image_name,
    features: (s.normalized as unknown as ImageSpec).features,
    // Whether the egg can say who plays. Only then automations about players make sense.
    players: (s.normalized as unknown as ImageSpec).query === 'minecraft',
  },
  address: s.address && {
    ...(s.address as any),
    host: reachedAt(s.address as any, s),
  },
  limits: serverLimits.parse(s.limits),
  usage: usage.get(s.id) ?? null,
  suspended: s.suspended_at ? { reason: s.suspend_reason, until: s.suspend_until } : null,
  relation:
    s.owner_id === actor.userId
      ? 'owner'
      : canAdmin(actor, 'admin.servers.read', {
            nodeId: s.node_id,
            locationId: s.location_id,
            serverId: s.id,
          })
        ? 'admin'
        : 'subuser',
  prefs,
  background: s.background || s.image_background,
  createdAt: s.created_at,
})

const pushing = new Set<string>()
/** Raises the generation and sends the new state to the node. Offline nodes get it when they reconnect. */
export async function touchServer(id: string) {
  const s = await db
    .updateTable('servers')
    .set({ generation: sql`generation + 1` })
    .where('id', '=', id)
    .returning(['node_id'])
    .executeTakeFirst()
  if (!s) return
  bus.live({ topic: `server:${id}`, type: 'server', data: { id } })
  if (pushing.has(id)) return
  pushing.add(id)
  setImmediate(async () => {
    pushing.delete(id)
    try {
      notify(s.node_id, { case: 'applyServer', value: { spec: (await buildSpec(id)) as any } })
    } catch (err) {
      log.error({ err, id }, 'could not push server')
    }
  })
}
/** Same, but waits until the node has accepted the new state. */
export async function applyNow(id: string) {
  const s = await db
    .updateTable('servers')
    .set({ generation: sql`generation + 1` })
    .where('id', '=', id)
    .returning(['node_id'])
    .executeTakeFirstOrThrow()
  await command(s.node_id, { case: 'applyServer', value: { spec: (await buildSpec(id)) as any } })
}
onTrafficChange('server', touchServer)
setSyncBuilder(async (nodeId) => {
  const rows = await db
    .selectFrom('servers')
    .select('id')
    .where((e) => e.or([e('node_id', '=', nodeId), e('transferring_to', '=', nodeId)]))
    .where('deleted_at', 'is', null)
    .execute()
  const out: any[] = []
  for (const r of rows)
    try {
      out.push(await buildSpec(r.id))
    } catch (err) {
      log.error({ err, id: r.id }, 'server left out of sync')
    }
  return out
})
setRemovedLookup(async (nodeId) =>
  (
    await db
      .selectFrom('servers')
      .select('id')
      .where('node_id', '=', nodeId)
      .where('deleted_at', 'is not', null)
      .execute()
  ).map((s) => s.id),
)
const onNodeServer = async (nodeId: string, serverId: string) =>
  /^[0-9a-f-]{36}$/.test(serverId) &&
  !!(await db
    .selectFrom('servers')
    .select('id')
    .where('id', '=', serverId)
    .where('node_id', '=', nodeId)
    .executeTakeFirst())

async function setState(nodeId: string, id: string, state: string, detail?: any) {
  if (!/^[a-z_]{1,20}$/.test(state)) return
  const r = await sql<{
    previous: string
    state: string
  }>`with old as (select id, state from servers where id = ${id} and node_id = ${nodeId} for update) update servers s set state = ${state} from old where s.id = old.id and old.state <> ${state} returning old.state as previous, s.state`.execute(
    db,
  )
  if (!r.rows[0]) return
  if (state === 'offline' || state === 'crashed') usage.delete(id)
  bus.live({ topic: `server:${id}`, type: 'server.state', data: { id, state } })
  bus.emit('server.state', { serverId: id, state, previous: r.rows[0].previous, detail })
}
/** The node knows best where the files are, for example after it was interrupted right after moving them. */
async function setStorage(nodeId: string, servers: { serverId: string; storage: string }[]) {
  const at = new Map(servers.map((s) => [s.serverId, s.storage]))
  const pools = await db
    .selectFrom('vm_pools')
    .select(['id', 'mount'])
    .where('node_id', '=', nodeId)
    .execute()
  for (const s of await db
    .selectFrom('servers')
    .leftJoin('vm_pools as p', 'p.id', 'servers.pool_id')
    .select(['servers.id', 'p.mount'])
    .where('servers.node_id', '=', nodeId)
    .where('transferring_to', 'is', null)
    .execute()) {
    const mount = at.get(s.id)
    if (mount === undefined || mount === (s.mount ?? '')) continue
    const pool = mount ? pools.find((p) => p.mount === mount) : null
    if (pool !== undefined)
      await db
        .updateTable('servers')
        .set({ pool_id: pool?.id ?? null })
        .where('id', '=', s.id)
        .where('transferring_to', 'is', null)
        .execute()
  }
}
onNode('stateReport', async (nodeId, r) => {
  for (const s of r.servers) await setState(nodeId, s.serverId, s.state)
  if (capabilities(nodeId).includes('storage')) await setStorage(nodeId, r.servers)
  await resumeNodeJobs(nodeId, r.jobs)
})
onNode('serverEvent', async (nodeId, e) => {
  if (!(await onNodeServer(nodeId, e.serverId))) return
  let detail: any = {}
  try {
    detail = e.detailJson ? JSON.parse(e.detailJson) : {}
  } catch {
    /* untrusted input */
  }
  if (e.state) await setState(nodeId, e.serverId, e.state, detail)
  if (e.kind === 'crash') {
    bus.emit('server.crash', { serverId: e.serverId, detail })
    bus.live({ topic: `server:${e.serverId}`, type: 'server.crash', data: { id: e.serverId, detail } })
    await audit(null, {
      action: 'server.crash',
      targetType: 'server',
      targetId: e.serverId,
      serverId: e.serverId,
      changes: detail,
    })
  }
  if (e.kind === 'player_join' || e.kind === 'player_leave')
    bus.emit('server.player', {
      serverId: e.serverId,
      kind: e.kind === 'player_join' ? 'join' : 'leave',
      player: String(detail.player ?? '').slice(0, 64),
    })
})
onNode('consoleMatch', async (nodeId, m) => {
  if (await onNodeServer(nodeId, m.serverId))
    bus.emit('server.console', { serverId: m.serverId, pattern: m.pattern, line: m.line.slice(0, 2000) })
})
onNode('auditEvent', async (nodeId, e) => {
  if (!(await onNodeServer(nodeId, e.serverId)) || !/^[a-z._]{1,60}$/.test(e.action)) return
  const u = /^[0-9a-f-]{36}$/.test(e.userId)
    ? await db.selectFrom('users').select(['id', 'username']).where('id', '=', e.userId).executeTakeFirst()
    : undefined
  let changes: any = {}
  try {
    changes = JSON.parse(e.detailJson || '{}')
  } catch {
    /* untrusted input */
  }
  await audit(
    u
      ? ({
          type: 'user',
          userId: u.id,
          username: u.username,
          impersonatorId: null,
          ip: e.ip || null,
        } as Actor)
      : null,
    {
      action: `server.${e.action}`,
      targetType: 'server',
      targetId: e.serverId,
      serverId: e.serverId,
      changes,
    },
  )
})

defineJob('server.install', {
  where: 'node',
  async build(job) {
    const r = await resolveServer(job.server_id!)
    const i = job.input as { wipe?: boolean; start?: boolean }
    await db
      .updateTable('servers')
      .set({ install_state: 'installing' })
      .where('id', '=', job.server_id!)
      .execute()
    bus.live({ topic: `server:${job.server_id}`, type: 'server', data: { id: job.server_id } })
    return {
      case: 'install',
      value: {
        image: r.image.install?.image ?? '',
        entrypoint: r.image.install?.entrypoint ?? '',
        script: r.image.install?.script ?? '',
        env: environment(r),
        wipe: !!i.wipe,
        startAfter:
          !!i.start &&
          (await askGuards('server.start', {
            origin: 'system',
            userId: job.actor_id,
            locale: 'en',
            serverId: job.server_id!,
            action: 'start',
          }).then(
            () => true,
            () => false,
          )),
      },
    } as any
  },
  async onDone(job, status) {
    await db
      .updateTable('servers')
      .set({ install_state: status === 'succeeded' ? 'ready' : 'failed' })
      .where('id', '=', job.server_id!)
      .execute()
    bus.live({ topic: `server:${job.server_id}`, type: 'server', data: { id: job.server_id } })
  },
})

export function checkVariables(
  image: ImageSpec,
  given: Record<string, string>,
  opts: { admin: boolean; current?: Record<string, string> },
) {
  const errors: { key: string; rule: string; args: string[] }[] = []
  const out: Record<string, string> = {}
  for (const v of image.variables) {
    const supplied = given[v.key]
    if (supplied !== undefined && !v.editable && !opts.admin && supplied !== opts.current?.[v.key])
      throw new ApiError(403, 'variable_not_editable', { key: v.key })
    const value = supplied ?? opts.current?.[v.key] ?? v.default
    if (/[\0\r\n]/.test(value) && !v.rules.some((r) => r.name === 'multiline'))
      errors.push({ key: v.key, rule: 'single_line', args: [] })
    else {
      const e = checkRules(v.rules, value)
      if (e) errors.push({ key: v.key, ...e })
    }
    if (supplied !== undefined) out[v.key] = value
  }
  if (errors.length) throw invalid('invalid_variables', { errors })
  return out
}

export const createBody = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500).default(''),
  imageId: z.uuid(),
  dockerImage: z.string().max(300).optional(),
  startup: z.string().max(10_000).optional(),
  variables: z.record(z.string(), z.string().max(20_000)).default({}),
  limits: serverLimits,
  featureLimits: featureLimits.prefault({}),
  ownerId: z.uuid().optional(),
  nodeId: z.uuid().optional(),
  locationId: z.uuid().optional(),
  tags: z.array(z.string()).optional(),
  allocationId: z.uuid().optional(),
  /** Storage of the node that keeps the files. Without it, the one with the most room. */
  storageId: z.uuid().optional(),
  extraPorts: z.number().int().min(0).max(50).default(0),
  start: z.boolean().default(false),
  /** Memory and CPU that other servers have booked do not matter, for servers that take turns. Storage and ports do. */
  shared: z.boolean().default(false),
  externalId: z.string().max(191).optional(),
  background: pictureUrl.default(''),
  skipInstall: z.boolean().default(false),
})
type Create = z.output<typeof createBody>

/** Takes free ports on a node. Row locks keep two servers from getting the same one. */
export async function takePorts(trx: Db, nodeId: string, serverId: string, count: number, first?: string) {
  // Ports on nodes with the same public address, for example through the panel tunnel, are given out one at a time.
  await lockPorts(trx)
  const rows = await trx
    .selectFrom('allocations')
    .select(['id', 'ip', 'port'])
    .where('node_id', '=', nodeId)
    .where('server_id', 'is', null)
    .where(portUsable)
    .$if(!!first, (q) => q.where((e) => e.or([e('id', '=', first!), sql<boolean>`true`])))
    .orderBy(sql`(id = ${first ?? null}::uuid) desc nulls last`)
    .orderBy('ip')
    .orderBy('port')
    .limit(count)
    .forUpdate()
    .skipLocked()
    .execute()
  if (rows.length < count || (first && rows[0]?.id !== first)) {
    if (first) {
      const p = await trx
        .selectFrom('allocations')
        .select('port')
        .where('id', '=', first)
        .where('node_id', '=', nodeId)
        .where('server_id', 'is', null)
        .executeTakeFirst()
      if (p) {
        const shared = await sql<{
          t: boolean
        }>`select shared_port_taken(${nodeId}::uuid, ${p.port}) as t`.execute(trx)
        throw conflict(shared.rows[0]?.t ? 'port_shared' : 'port_taken', { ports: String(p.port) })
      }
    }
    throw conflict('no_free_ports')
  }
  await trx
    .updateTable('allocations')
    .set({ server_id: serverId })
    .where(
      'id',
      'in',
      rows.map((r) => r.id),
    )
    .execute()
  return rows
}

export async function createServer(
  actor: Actor,
  b: Create,
  ownerId: string,
  admin: boolean,
  versionId?: string,
  kind: 'server' | 'site' = 'server',
) {
  await askGuards(
    'server.create',
    {
      origin: actor.type,
      userId: personId(actor.userId),
      locale: actor.locale,
      ownerId,
      imageId: b.imageId,
      limits: b.limits,
      admin,
    },
    pluginOf(actor),
  )
  const img = await db
    .selectFrom('images')
    .innerJoin('image_versions as v', (j) =>
      versionId
        ? j.onRef('v.image_id', '=', 'images.id').on('v.id', '=', versionId)
        : j.onRef('v.id', '=', 'images.current_version_id'),
    )
    .select(['v.id', 'v.normalized'])
    .where('images.id', '=', b.imageId)
    .executeTakeFirst()
  if (!img) throw notFound('image')
  const spec = img.normalized as unknown as ImageSpec
  const docker = b.dockerImage ?? spec.images[0]!.ref
  if (!admin && !spec.images.some((i) => i.ref === docker)) throw invalid('docker_image_not_allowed')
  if (!admin && b.startup && b.startup !== spec.startup) throw forbidden()
  const variables = checkVariables(spec, b.variables, { admin })
  const id = uuidv7()
  await db.transaction().execute(async (trx) => {
    // Serializes placement, so parallel creations cannot overfill a node.
    await sql`select pg_advisory_xact_lock(727276)`.execute(trx)
    // Websites are reached through the panel, so they need no port.
    const ports = kind === 'site' ? 0 : 1 + spec.ports.length + b.extraPorts
    const nodeId =
      b.nodeId ??
      (await placeServer(
        { ...b.limits, shared: b.shared, locationId: b.locationId, tags: b.tags, ports },
        trx,
      ))
    const n = await nodeQuery(trx).where('nodes.id', '=', nodeId).executeTakeFirst()
    if (!n) throw notFound('node')
    if (b.nodeId) {
      if (n.maintenance || n.draining) throw conflict('node_in_maintenance')
      const c = capacity(n)
      if (c.total.memory && ((!b.shared && c.memory < b.limits.memory) || c.disk < b.limits.disk))
        throw conflict('node_full')
    }
    const storage = pickStorage(n, b.limits.disk, b.storageId)
    if (!storage) throw conflict('storage_full')
    if (admin)
      requireAdmin(actor, 'admin.servers.create', {
        nodeId,
        locationId: (
          await trx.selectFrom('nodes').select('location_id').where('id', '=', nodeId).executeTakeFirst()
        )?.location_id,
      })
    await trx
      .insertInto('servers')
      .values({
        id,
        is_site: kind === 'site',
        short_id: randomBytes(4).toString('hex'),
        external_id: b.externalId ?? null,
        owner_id: ownerId,
        node_id: nodeId,
        pool_id: poolId(storage),
        image_version_id: img.id,
        name: b.name,
        description: b.description,
        background: b.background,
        limits: JSON.stringify(b.limits),
        feature_limits: JSON.stringify({
          ...b.featureLimits,
          allocations: Math.max(b.featureLimits.allocations, ports),
        }),
        startup: b.startup ?? spec.startup,
        docker_image: docker,
        crash_policy: JSON.stringify(crashPolicy.parse({})),
        install_state: b.skipInstall ? 'ready' : 'pending',
      })
      .execute()
      .catch((e) => {
        throw isUnique(e) ? conflict('external_id_taken') : e
      })
    const got = ports ? await takePorts(trx, nodeId, id, ports, b.allocationId) : []
    if (got[0])
      await trx.updateTable('allocations').set({ is_primary: true }).where('id', '=', got[0].id).execute()
    spec.ports.forEach((p, i) => {
      if (p.variable && b.variables[p.variable] === undefined)
        variables[p.variable] = String(got[i + 1]!.port)
    })
    if (Object.keys(variables).length)
      await trx
        .insertInto('server_variables')
        .values(Object.entries(variables).map(([key, value]) => ({ server_id: id, key, value })))
        .execute()
    await audit(
      actor,
      {
        action: 'server.create',
        targetType: 'server',
        targetId: id,
        serverId: id,
        changes: { name: b.name, image: spec.name, nodeId, ownerId },
      },
      trx,
    )
  })
  const s = await db.selectFrom('servers').select('node_id').where('id', '=', id).executeTakeFirstOrThrow()
  notify(s.node_id, { case: 'applyServer', value: { spec: (await buildSpec(id)) as any } })
  const jobId = b.skipInstall
    ? null
    : await enqueue({
        type: 'server.install',
        actorId: actor.userId,
        serverId: id,
        nodeId: s.node_id,
        input: { start: b.start, label: b.name },
        concurrencyKey: `server:${id}`,
      })
  bus.emit('server.created', { serverId: id })
  return { id, jobId }
}

export async function checkQuota(
  userId: string,
  add: { memory: number; disk: number; cpu: number; servers: number },
  ignoreServer?: string,
) {
  const u = await db.selectFrom('users').select('quota').where('id', '=', userId).executeTakeFirstOrThrow()
  const q = userQuota.parse(u.quota)
  const used = await db
    .selectFrom('servers')
    .select(
      sql<any>`json_build_object('servers', count(*), 'memory', coalesce(sum((limits->>'memory')::bigint),0), 'disk', coalesce(sum((limits->>'disk')::bigint),0), 'cpu', coalesce(sum((limits->>'cpu')::bigint),0))`.as(
        'u',
      ),
    )
    .where('owner_id', '=', userId)
    .where('deleted_at', 'is', null)
    .$if(!!ignoreServer, (x) => x.where('id', '!=', ignoreServer!))
    .executeTakeFirstOrThrow()
  for (const k of ['servers', 'memory', 'disk', 'cpu'] as const) {
    if (Number(used.u[k]) + add[k] > q[k])
      throw new ApiError(403, 'quota_exceeded', { resource: k, limit: q[k], used: Number(used.u[k]) })
    // A server without a limit would escape the quota entirely.
    if (k !== 'servers' && add[k] === 0 && add.servers) throw invalid('limit_required', { resource: k })
  }
  return q
}

const pluginOf = (a: Actor) => (a.type === 'plugin' ? a.username : undefined)
export async function softDelete(actor: Actor, id: string) {
  await askGuards(
    'server.delete',
    { origin: actor.type, userId: personId(actor.userId), locale: actor.locale, serverId: id },
    pluginOf(actor),
  )
  const s = await db
    .updateTable('servers')
    .set({ deleted_at: new Date() })
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .returning(['node_id', 'name'])
    .executeTakeFirst()
  if (!s) throw notFound('server')
  notify(s.node_id, { case: 'removeServer', value: { serverId: id, deleteFiles: false } })
  await audit(actor, {
    action: 'server.delete',
    targetType: 'server',
    targetId: id,
    serverId: id,
    changes: { name: s.name },
  })
  bus.emit('server.trashed', { serverId: id })
}
const cleanups: ((serverId: string) => Promise<void>)[] = []
/** Lets modules remove external things (DNS records, databases, backups) before the row disappears. */
export const onPurge = (fn: (id: string) => Promise<void>) => void cleanups.push(fn)
export async function purge(id: string) {
  const s = await db
    .selectFrom('servers')
    .select(['id', 'node_id'])
    .where('id', '=', id)
    .where('deleted_at', 'is not', null)
    .executeTakeFirst()
  if (!s) return
  for (const c of cleanups) await c(id)
  await command(s.node_id, { case: 'removeServer', value: { serverId: id, deleteFiles: true } }, 60_000)
  await db.deleteFrom('servers').where('id', '=', id).execute()
  bus.emit('server.deleted', { serverId: id })
}
defineCron('purge-servers', '*/10 * * * *', async () => {
  const { deleteGraceHours } = await getSetting('servers')
  for (const s of await db
    .selectFrom('servers')
    .select('id')
    .where('deleted_at', '<', new Date(Date.now() - deleteGraceHours * 3_600_000))
    .execute())
    await purge(s.id).catch((err) => log.warn({ err, id: s.id }, 'server could not be purged yet'))
  for (const s of await db
    .updateTable('servers')
    .set({ suspended_at: null, suspend_reason: null, suspend_until: null })
    .where('suspend_until', '<', new Date())
    .returning('id')
    .execute()) {
    await touchServer(s.id)
    await audit(null, {
      action: 'server.unsuspend',
      targetType: 'server',
      targetId: s.id,
      serverId: s.id,
      changes: { reason: 'expired' },
    })
  }
})

/** Operations that would conflict with an install, transfer or restore wait until it is done. */
export async function assertIdle(id: string) {
  const s = await db
    .selectFrom('servers')
    .select(['install_state', 'transferring_to'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow()
  if (s.transferring_to) throw conflict('server_transferring')
  if (s.install_state === 'pending' || s.install_state === 'installing') throw conflict('server_installing')
}
export async function power(
  access: ServerAccess,
  action: 'start' | 'stop' | 'restart' | 'kill',
  actor: Actor,
) {
  const s = access.server
  if (s.suspended_at) throw new ApiError(409, 'server_suspended', { reason: s.suspend_reason })
  await assertIdle(s.id)
  if (action !== 'kill' && s.install_state === 'failed') throw conflict('install_failed')
  await command(s.node_id, { case: 'power', value: { serverId: s.id, action } }, undefined, actor)
  await audit(actor, {
    action: `server.power.${action}`,
    targetType: 'server',
    targetId: s.id,
    serverId: s.id,
  })
}

export function relay(req: FastifyRequest, reply: FastifyReply, nodeId: string, path: string, token: string) {
  const {
    host: _h,
    authorization: _a,
    cookie: _c,
    origin: _o,
    connection: _n,
    'idempotency-key': _i,
    ...headers
  } = req.headers
  const up = nodeRequest(nodeId, {
    method: req.method,
    path,
    token,
    headers: { ...headers, 'x-forwarded-for': req.ip },
  })
  reply.hijack()
  const res = reply.raw
  // A preview names the version of the file, so the browser may keep it for a while.
  const keep = /\/files\/download\?/.test(path) && /[?&]inline=/.test(path) && /[?&]v=./.test(path)
  up.on('response', (r) => {
    // Browser security headers are the panel's job; a node may only describe its content.
    const allowed = [
      'content-type',
      'content-length',
      'content-disposition',
      'etag',
      'last-modified',
      'accept-ranges',
      'content-range',
      'upload-offset',
    ]
    res.writeHead(r.statusCode!, {
      ...Object.fromEntries(allowed.filter((h) => r.headers[h]).map((h) => [h, r.headers[h]!])),
      'x-content-type-options': 'nosniff',
      'content-security-policy':
        "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
      'cache-control': keep && r.statusCode! < 300 ? 'private, max-age=600' : 'private, no-store',
    })
    r.pipe(res)
    r.on('error', () => res.destroy())
  })
  up.on('error', (err) => {
    if (res.headersSent) return res.destroy()
    const e = err instanceof ApiError ? err : new ApiError(502, 'node_unreachable')
    res.writeHead(e.status, { 'content-type': 'application/problem+json' })
    res.end(
      JSON.stringify({
        type: `urn:airlink:error:${e.code}`,
        title: e.code,
        status: e.status,
        code: e.code,
        params: e.params,
      }),
    )
  })
  res.on('close', () => up.destroy())
  req.raw.pipe(up)
}

export default function servers(app: FastifyInstance) {
  const route = router(app, '/servers', 'Servers')
  const adm = router(app, '/admin/servers', 'Servers')
  const listQuery = pageQuery.extend({
    scope: z
      .enum(['mine', 'all', 'others'])
      .default('mine')
      .describe('`others`: servers of other people that you may open because of a role or a ticket'),
    kind: z
      .enum(['server', 'site', 'all'])
      .default('server')
      .describe('`site`: websites, which are listed on their own'),
    status: z.string().optional(),
    nodeId: z.uuid().optional(),
    ownerId: z.uuid().optional(),
    imageId: z.uuid().optional(),
    externalId: z.string().max(191).optional().describe('The id that a billing system gave the server'),
    sort: z.enum(['name', 'created']).default('name'),
  })
  route('GET /', {
    summary: 'List servers',
    policy: { user: true },
    query: listQuery,
    response: page(summary),
    handler: async ({ actor, query: q }) => {
      let b = baseQuery()
      if (q.scope === 'others')
        b = b
          .where((e) => e.not(serverScope(actor, true)(e as any) as any))
          .where((e) =>
            e.or([
              serverScope(actor, false)(e as any) as any,
              ...(canAdmin(actor, 'admin.tickets.read')
                ? [
                    e.exists(
                      e
                        .selectFrom('support_grants as g')
                        .select('g.id')
                        .whereRef('g.server_id', '=', 'servers.id')
                        .where('g.expires_at', '>', new Date()),
                    ),
                  ]
                : []),
            ]),
          )
      else b = b.where(serverScope(actor, q.scope === 'mine') as any)
      if (q.kind !== 'all') b = b.where('servers.is_site', '=', q.kind === 'site')
      if (q.search)
        b = b.where((e) =>
          e.or([
            e('servers.name', 'ilike', like(q.search!)),
            e('servers.short_id', 'ilike', like(q.search!)),
            e('servers.description', 'ilike', like(q.search!)),
            e('users.username', 'ilike', like(q.search!)),
            e('images.name', 'ilike', like(q.search!)),
            e.exists(
              e
                .selectFrom('site_domains')
                .select('id')
                .whereRef('server_id', '=', 'servers.id')
                .where(sql<string>`host::text`, 'ilike', like(q.search!)),
            ),
            e.exists(
              e
                .selectFrom('allocations')
                .select('id')
                .whereRef('server_id', '=', 'servers.id')
                .where(sql<boolean>`port::text = ${q.search}`),
            ),
          ]),
        )
      if (q.nodeId) b = b.where('servers.node_id', '=', q.nodeId)
      if (q.ownerId) b = b.where('servers.owner_id', '=', q.ownerId)
      if (q.imageId) b = b.where('images.id', '=', q.imageId)
      if (q.externalId) b = b.where('servers.external_id', '=', q.externalId)
      if (q.status)
        b =
          q.status === 'suspended'
            ? b.where('servers.suspended_at', 'is not', null)
            : b.where('servers.state', '=', q.status).where('servers.suspended_at', 'is', null)
      if (q.sort === 'created') {
        if (q.cursor) b = b.where('servers.id', '<', q.cursor)
        b = b.orderBy('servers.id', 'desc')
      } else {
        if (q.cursor) {
          const [n, id] = JSON.parse(Buffer.from(q.cursor, 'base64url').toString()) as [string, string]
          b = b.where(sql<boolean>`(lower(servers.name), servers.id) > (${n}, ${id}::uuid)`)
        }
        b = b.orderBy(sql`lower(servers.name)`).orderBy('servers.id')
      }
      const rows = await b.limit(q.limit + 1).execute()
      const prefs = await loadPrefs(
        actor.userId,
        rows.map((r) => r.id),
      )
      return paginate(
        rows.map((r) => toSummary(r, actor, prefs.get(r.id))),
        q.limit,
        (r) =>
          q.sort === 'created'
            ? r.id
            : Buffer.from(JSON.stringify([r.name.toLowerCase(), r.id])).toString('base64url'),
      )
    },
  })
  const created = z.object({ id: z.string(), jobId: z.string().nullable() })
  adm('POST /', {
    summary: 'Create a server for any user',
    policy: { admin: 'admin.servers.create' },
    status: 201,
    body: createBody,
    response: created,
    handler: async ({ actor, body }) => {
      const owner = body.ownerId ?? actor.userId
      if (!(await db.selectFrom('users').select('id').where('id', '=', owner).executeTakeFirst()))
        throw notFound('user')
      return createServer(actor, body, owner, true)
    },
  })
  route('POST /', {
    summary: 'Create a server within the account quota',
    policy: { user: true },
    status: 201,
    rate: 20,
    body: createBody.omit({
      ownerId: true,
      nodeId: true,
      externalId: true,
      allocationId: true,
      storageId: true,
      skipInstall: true,
      shared: true,
      background: true,
    }),
    response: created,
    handler: async ({ actor, body }) => {
      if (!(await getSetting('servers')).selfService) throw new ApiError(403, 'self_service_disabled')
      return db.transaction().execute(async (trx) => {
        await sql`select pg_advisory_xact_lock(hashtext(${actor.userId}))`.execute(trx)
        const q = await checkQuota(actor.userId, { ...body.limits, servers: 1 })
        return createServer(
          actor,
          {
            ...body,
            skipInstall: false,
            shared: false,
            background: '',
            limits: {
              ...body.limits,
              swap: 0,
              network: 0,
              traffic: trafficLimit.parse({}),
              cpuset: '',
              oomKill: true,
              io: 500,
              pids: 512,
            },
            extraPorts: 0,
            featureLimits: {
              databases: q.databases,
              backups: q.backups,
              allocations: q.allocations,
              subdomains: 1,
              locked: [],
              siteTypes: null,
            },
          },
          actor.userId,
          false,
        )
      })
    },
  })
  route('GET /images', {
    summary: 'Images available for self-service',
    policy: { user: true },
    response: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string(),
        tags: z.array(z.string()),
        images: z.array(z.object({ name: z.string(), ref: z.string() })),
        variables: z.array(z.any()),
      }),
    ),
    handler: async ({ actor }) => {
      if (!(await getSetting('servers')).selfService && !canAdmin(actor, 'admin.servers.create'))
        throw new ApiError(403, 'self_service_disabled')
      return (
        await db
          .selectFrom('images')
          .innerJoin('image_versions as v', 'v.id', 'images.current_version_id')
          .select(['images.id', 'images.name', 'images.description', 'v.normalized'])
          .where('images.builtin', 'is', null)
          .orderBy('images.name')
          .execute()
      ).map((i) => {
        const n = i.normalized as unknown as ImageSpec
        return {
          id: i.id,
          name: i.name,
          description: i.description,
          tags: n.tags,
          images: n.images,
          variables: n.variables.filter((v) => v.viewable),
        }
      })
    },
  })
  route('GET /:serverId', {
    summary: 'Server details',
    policy: { server: true },
    response: detail,
    handler: async ({ actor, access }) => {
      const s = await baseQuery().where('servers.id', '=', access.server.id).executeTakeFirstOrThrow()
      const info = s.node_info as any
      return {
        ...toSummary(s, actor, (await loadPrefs(actor.userId, [s.id])).get(s.id)),
        permissions: [...access.permissions].sort(),
        featureLimits: featureLimits.parse(s.feature_limits),
        crashPolicy: crashPolicy.parse(s.crash_policy),
        crashRepair: s.crash_repair as 'off' | null,
        features: s.features as any,
        dockerImage: s.docker_image,
        imageVersion: { version: s.image_v, outdated: s.current_version_id !== s.image_version_id },
        sftp:
          access.permissions.has('server.files.sftp') && info?.sftpPort
            ? {
                host: s.node_address ?? (s.address as any)?.ip ?? s.node_name,
                port: s.sftp_port ?? info.sftpPort,
                username: `${actor.username}.${s.short_id}`,
              }
            : null,
        ownBackground: s.background,
        eula: (s.normalized as unknown as ImageSpec).features.includes('eula'),
        traffic: await viewTraffic(s.id, (s.limits as any)?.traffic),
      }
    },
  })
  route('PATCH /:serverId', {
    summary: 'Rename a server or change its crash policy',
    policy: { server: 'server.settings.update' },
    body: z.object({
      name: z.string().trim().min(1).max(100).optional(),
      description: z.string().max(500).optional(),
      crashPolicy: crashPolicy.optional(),
      crashRepair: crashRepair.optional(),
      sleep: z.object({ enabled: z.boolean(), minutes: z.number().int().min(1).max(1440) }).optional(),
    }),
    handler: async ({ actor, access, body: b }) => {
      const s = access.server
      await db
        .updateTable('servers')
        .set({
          name: b.name,
          description: b.description,
          ...(b.crashPolicy ? { crash_policy: JSON.stringify(b.crashPolicy) } : {}),
          ...(b.crashRepair !== undefined ? { crash_repair: b.crashRepair } : {}),
          ...(b.sleep
            ? {
                features: JSON.stringify({
                  ...(s.features as object),
                  sleep: b.sleep.enabled,
                  sleepMinutes: b.sleep.minutes,
                }),
              }
            : {}),
          updated_at: new Date(),
        })
        .where('id', '=', s.id)
        .execute()
      await audit(actor, {
        action: 'server.update',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: diff(s, {
          name: b.name,
          description: b.description,
          crash_policy: b.crashPolicy,
          crash_repair: b.crashRepair,
        }),
      })
      await touchServer(s.id)
    },
  })
  adm('PATCH /:serverId/build', {
    summary: 'Change name, limits, owner, image, start command, who may change it, or card background',
    policy: { admin: 'admin.servers.manage' },
    body: z.object({
      name: z.string().trim().min(1).max(100).optional(),
      description: z.string().max(500).optional(),
      background: pictureUrl.optional(),
      limits: changeOf(serverLimits).optional(),
      featureLimits: changeOf(featureLimits).optional(),
      ownerId: z.uuid().optional(),
      dockerImage: z.string().min(1).max(300).optional(),
      startup: z.string().min(1).max(10_000).optional(),
      /** Lets everyone who may change startup settings change the start command too. */
      startupEditable: z.boolean().optional(),
      imageId: z.uuid().optional(),
      externalId: z.string().max(191).nullable().optional(),
      features: z.record(z.string(), z.any()).optional(),
    }),
    handler: async ({ actor, params, body: b }) => {
      const s = (await requireServer(actor, (params as any).serverId)).server
      requireAdmin(actor, 'admin.servers.manage', {
        nodeId: s.node_id,
        locationId: s.location_id,
        serverId: s.id,
      })
      const limits = b.limits ? serverLimits.parse({ ...(s.limits as object), ...b.limits }) : undefined
      const fl = b.featureLimits
        ? featureLimits.parse({ ...(s.feature_limits as object), ...b.featureLimits })
        : undefined
      let version: string | undefined
      let { startup, dockerImage } = b
      if (b.imageId) {
        const v = await db
          .selectFrom('images')
          .select('current_version_id')
          .where('id', '=', b.imageId)
          .executeTakeFirst()
        if (!v?.current_version_id) throw notFound('image')
        version = v.current_version_id
        // What still was as in the old image follows the new one.
        const specs = await db
          .selectFrom('image_versions')
          .select(['id', 'normalized'])
          .where('id', 'in', [version, s.image_version_id])
          .execute()
        const spec = (id: string) => specs.find((x) => x.id === id)!.normalized as unknown as ImageSpec
        if (s.startup === spec(s.image_version_id).startup) startup ??= spec(version).startup
        if (!spec(version).images.some((i) => i.ref === s.docker_image))
          dockerImage ??= spec(version).images[0]!.ref
      }
      await db
        .updateTable('servers')
        .set({
          limits: limits && JSON.stringify(limits),
          feature_limits: fl && JSON.stringify(fl),
          name: b.name,
          description: b.description,
          background: b.background,
          owner_id: b.ownerId,
          docker_image: dockerImage,
          startup,
          startup_editable: b.startupEditable,
          image_version_id: version,
          external_id: b.externalId,
          features: b.features && JSON.stringify({ ...(s.features as object), ...b.features }),
          updated_at: new Date(),
        })
        .where('id', '=', s.id)
        .execute()
      if (b.ownerId)
        await db
          .deleteFrom('subusers')
          .where('server_id', '=', s.id)
          .where('user_id', '=', b.ownerId)
          .execute()
      await audit(actor, {
        action: 'server.build',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: diff(
          {
            name: s.name,
            description: s.description,
            background: s.background,
            limits: s.limits,
            featureLimits: s.feature_limits,
            ownerId: s.owner_id,
            dockerImage: s.docker_image,
            startup: s.startup,
            startupEditable: s.startup_editable,
          },
          {
            limits,
            featureLimits: fl,
            name: b.name,
            description: b.description,
            background: b.background,
            ownerId: b.ownerId,
            dockerImage,
            startup,
            startupEditable: b.startupEditable,
            imageId: b.imageId,
          },
        ),
      })
      if (limits) await checkTraffic('server', [s.id], false)
      await touchServer(s.id)
    },
  })
  route('POST /:serverId/transfer-ownership', {
    summary: 'Give the server to another user',
    policy: { server: true, elevated: true },
    body: z.object({ username: z.string(), keepAccess: z.boolean().default(false) }),
    handler: async ({ actor, access, body: b }) => {
      const s = access.server
      if (s.owner_id !== actor.userId)
        requireAdmin(actor, 'admin.servers.manage', {
          nodeId: s.node_id,
          locationId: s.location_id,
          serverId: s.id,
        })
      // Who may not share the server cannot give it away either.
      else if (!access.permissions.has('server.users.manage')) throw forbidden('server.users.manage')
      const u = await db
        .selectFrom('users')
        .select(['id'])
        .where('username', '=', b.username)
        .where('suspended_at', 'is', null)
        .executeTakeFirst()
      if (!u) throw notFound('user')
      await db.transaction().execute(async (trx) => {
        await trx.updateTable('servers').set({ owner_id: u.id }).where('id', '=', s.id).execute()
        await trx.deleteFrom('subusers').where('server_id', '=', s.id).where('user_id', '=', u.id).execute()
        if (b.keepAccess && s.owner_id !== u.id)
          await trx
            .insertInto('subusers')
            .values({
              id: uuidv7(),
              server_id: s.id,
              user_id: s.owner_id,
              permissions: [...access.permissions],
            })
            .execute()
      })
      revoke(s.node_id, s.id, s.owner_id)
      await audit(actor, {
        action: 'server.transfer_ownership',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: { from: s.owner_id, to: u.id },
      })
    },
  })
  for (const action of ['start', 'stop', 'restart', 'kill'] as const)
    route(`POST /:serverId/power/${action}`, {
      summary: `${action[0]!.toUpperCase()}${action.slice(1)} the server`,
      policy: { server: `server.power.${action}` },
      handler: async ({ actor, access }) => power(access, action, actor),
    })
  route('POST /power', {
    summary: 'Power action on several servers',
    policy: { user: true },
    body: z.object({
      serverIds: z.array(z.uuid()).min(1).max(100),
      action: z.enum(['start', 'stop', 'restart', 'kill']),
    }),
    response: z.array(z.object({ id: z.string(), ok: z.boolean(), code: z.string().nullable() })),
    handler: async ({ actor, body }) =>
      Promise.all(
        body.serverIds.map(async (id) => {
          try {
            await power(await requireServer(actor, id, `server.power.${body.action}`), body.action, actor)
            return { id, ok: true, code: null }
          } catch (e) {
            return { id, ok: false, code: e instanceof ApiError ? e.code : 'internal' }
          }
        }),
      ),
  })
  route('POST /:serverId/command', {
    summary: 'Send a console command',
    policy: { server: 'server.console.send' },
    body: z.object({
      command: z
        .string()
        .min(1)
        .max(4000)
        .refine((c) => !/[\r\n\0]/.test(c)),
    }),
    handler: async ({ actor, access, body }) => {
      await command(access.server.node_id, {
        case: 'sendCommand',
        value: { serverId: access.server.id, command: body.command },
      })
      await audit(actor, {
        action: 'server.console.command',
        targetType: 'server',
        targetId: access.server.id,
        serverId: access.server.id,
        changes: { command: body.command },
      })
    },
  })
  route('POST /:serverId/connect', {
    summary: 'Get a short-lived token for direct access to the node',
    policy: { server: true },
    response: z.object({
      directUrl: z.string().nullable(),
      relayUrl: z.string(),
      token: z.string(),
      expiresAt: iso,
      online: z.boolean(),
    }),
    handler: async ({ actor, access }) => {
      const s = access.server
      const n = await db
        .selectFrom('nodes')
        .select(directUrl().as('direct_url'))
        .where('id', '=', s.node_id)
        .executeTakeFirstOrThrow()
      return {
        directUrl: n.direct_url ? `${n.direct_url.replace(/\/$/, '')}/v1/servers/${s.id}` : null,
        relayUrl: `/api/v1/servers/${s.id}`,
        token: nodeToken(s.node_id, {
          userId: actor.userId,
          serverId: s.id,
          permissions: access.permissions,
        }),
        expiresAt: new Date(Date.now() + 60_000),
        online: isOnline(s.node_id),
      }
    },
  })
  route('POST /:serverId/download-link', {
    summary: 'Single-use download link, for links that cannot carry a header',
    policy: { server: 'server.files.read' },
    secret: true,
    body: z.object({
      path: z.string().max(4096).optional(),
      paths: z.array(z.string().max(4096)).max(1000).optional(),
      root: z.string().max(4096).default('/'),
    }),
    response: z.object({ url: z.string() }),
    handler: async ({ actor, access, body }) => {
      const id = randomToken(24)
      links.set(id, {
        nodeId: access.server.node_id,
        serverId: access.server.id,
        userId: actor.userId,
        body,
        expires: Date.now() + 60_000,
      })
      return { url: `/api/v1/download/${id}` }
    },
  })
  const links = new Map<
    string,
    {
      nodeId: string
      serverId: string
      userId: string
      body: { path?: string; paths?: string[]; root: string }
      expires: number
    }
  >()
  setInterval(() => {
    for (const [k, v] of links) if (v.expires < Date.now()) links.delete(k)
  }, 60_000).unref()
  router(
    app,
    '/download',
    'Servers',
  )('GET /:link', {
    summary: 'Use a download link',
    policy: { public: 'The unguessable, single-use link is the credential.' },
    raw: true,
    rate: 120,
    handler: ({ params, req, reply }) => {
      const l = links.get((params as any).link)
      links.delete((params as any).link)
      if (!l || l.expires < Date.now()) throw notFound('download')
      const q = new URLSearchParams(
        l.body.path
          ? { path: l.body.path }
          : { root: l.body.root, paths: JSON.stringify(l.body.paths ?? []) },
      )
      relay(
        req,
        reply,
        l.nodeId,
        `/v1/servers/${l.serverId}/files/download?${q}`,
        nodeToken(l.nodeId, { userId: l.userId, serverId: l.serverId, permissions: ['server.files.read'] }),
      )
    },
  })

  app.register(async (scope) => {
    // Bodies are streamed to the node and never buffered here.
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', (_r, _p, done) => done(null))
    const r = router(scope, '/servers', 'Files and console')
    for (const [method, path, permission, text, docs] of nodeRoutes) {
      r(`${method as 'GET'} /:serverId${path}`, {
        summary: text,
        policy: { server: permission },
        raw: true,
        docs,
        handler: ({ actor, access, req, reply }) => {
          const s = access.server
          const rest = req.url.slice(req.url.indexOf('/servers/') + 9).replace(/^[^/]+/, '')
          relay(
            req,
            reply,
            s.node_id,
            `/v1/servers/${s.id}${rest}`,
            nodeToken(s.node_id, { userId: actor.userId, serverId: s.id, permissions: access.permissions }),
          )
        },
      })
    }
  })
  routes.push({
    method: 'GET',
    url: '/api/v1/servers/:serverId/console',
    policy: { server: 'server.console.read' },
  })
  app.get(
    '/api/v1/servers/:serverId/console',
    {
      websocket: true,
      schema: { hide: true } as any,
      preValidation: async (req: FastifyRequest) => {
        ;(req as any).access = (await authorize(req, { server: 'server.console.read' })).access
      },
    },
    (ws, req) => {
      const { server: s, permissions } = (req as any).access as ServerAccess
      if (!isOnline(s.node_id)) return ws.close(4503, 'node_offline')
      const up = new WebSocket(`ws://node/v1/servers/${s.id}/console`, {
        agent: agentFor(s.node_id),
        headers: {
          authorization: `Bearer ${nodeToken(s.node_id, { userId: req.actor!.userId, serverId: s.id, permissions, extra: { ses: 600 } })}`,
          'x-forwarded-for': req.ip,
        },
      })
      const early: string[] = []
      ws.on('message', (m) => {
        const t = m.toString()
        if (up.readyState === WebSocket.OPEN) up.send(t)
        else if (early.length < 20) early.push(t)
      })
      up.on('open', () => early.forEach((m) => up.send(m)))
      up.on('message', (m) => {
        if (ws.bufferedAmount < 4_000_000) ws.send(m.toString())
      })
      up.on('close', (code, why) => ws.close(code >= 4000 ? code : 1011, why.toString().slice(0, 100)))
      up.on('error', (err) => {
        log.warn({ err: err.message }, 'console relay failed')
        ws.close(4502, 'node_unreachable')
      })
      ws.on('close', () => up.terminate())
    },
  )

  route('GET /:serverId/startup', {
    summary: 'Startup command and variables',
    policy: { server: 'server.startup.read' },
    response: z.object({
      command: z.string(),
      preview: z.string(),
      dockerImage: z.string(),
      images: z.array(z.object({ name: z.string(), ref: z.string() })),
      commandEditable: z.boolean(),
      defaultCommand: z.string(),
      variables: z.array(
        z.object({
          key: z.string(),
          name: z.string(),
          description: z.string(),
          default: z.string(),
          value: z.string(),
          editable: z.boolean(),
          rules: z.array(z.any()),
        }),
      ),
    }),
    handler: async ({ actor, access }) => {
      const r = await resolveServer(access.server.id)
      const s = access.server
      const admin = canAdmin(actor, 'admin.servers.manage', {
        nodeId: s.node_id,
        locationId: s.location_id,
        serverId: s.id,
      })
      return {
        command: s.startup,
        preview: previewStartup(r, undefined, admin),
        dockerImage: s.docker_image,
        images: r.image.images,
        commandEditable: s.startup_editable,
        defaultCommand: r.image.startup,
        variables: r.image.variables
          .filter((v) => v.viewable || admin)
          .map((v) => ({
            key: v.key,
            name: v.name,
            description: v.description,
            default: v.default,
            value: r.variables[v.key]!,
            editable: v.editable || admin,
            rules: v.rules,
          })),
      }
    },
  })
  route('PATCH /:serverId/startup', {
    summary: 'Change variables, container image or the start command',
    policy: { server: 'server.startup.update' },
    body: z.object({
      variables: z.record(z.string(), z.string().max(20_000)).optional(),
      dockerImage: z.string().max(300).optional(),
      command: z.string().min(1).max(10_000).optional(),
    }),
    handler: async ({ actor, access, body: b }) => {
      const s = access.server
      const r = await resolveServer(s.id)
      const admin = canAdmin(actor, 'admin.servers.manage', {
        nodeId: s.node_id,
        locationId: s.location_id,
        serverId: s.id,
      })
      if (b.command !== undefined && b.command !== s.startup && !s.startup_editable && !admin)
        throw forbidden('admin.servers.manage')
      if (b.dockerImage && !admin && !r.image.images.some((i) => i.ref === b.dockerImage))
        throw invalid('docker_image_not_allowed')
      const unknown = Object.keys(b.variables ?? {}).find((k) => !r.image.variables.some((v) => v.key === k))
      if (unknown) throw invalid('unknown_variable', { key: unknown })
      const vars = checkVariables(r.image, b.variables ?? {}, { admin, current: r.variables })
      await db.transaction().execute(async (trx) => {
        for (const [key, value] of Object.entries(vars))
          await trx
            .insertInto('server_variables')
            .values({ server_id: s.id, key, value })
            .onConflict((c) => c.columns(['server_id', 'key']).doUpdateSet({ value }))
            .execute()
        if (b.dockerImage || b.command)
          await trx
            .updateTable('servers')
            .set({ docker_image: b.dockerImage, startup: b.command })
            .where('id', '=', s.id)
            .execute()
      })
      const hidden = new Set(r.image.variables.filter((v) => !v.viewable).map((v) => v.key))
      await audit(actor, {
        action: 'server.startup.update',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: diff(
          { ...r.variables, dockerImage: s.docker_image, command: s.startup },
          {
            ...Object.fromEntries(Object.entries(vars).filter(([k]) => !hidden.has(k))),
            dockerImage: b.dockerImage,
            command: b.command,
          },
        ),
      })
      await touchServer(s.id)
    },
  })
  route('POST /:serverId/startup/preview', {
    summary: 'Preview the final command',
    policy: { server: 'server.startup.read' },
    body: z.object({
      command: z.string().max(10_000).optional(),
      variables: z.record(z.string(), z.string()).default({}),
    }),
    response: z.object({ preview: z.string() }),
    handler: async ({ access, body }) => {
      const r = await resolveServer(access.server.id)
      const visible = new Set(r.image.variables.filter((v) => v.viewable).map((v) => v.key))
      for (const [k, v] of Object.entries(body.variables)) if (visible.has(k)) r.variables[k] = v
      return { preview: previewStartup(r, body.command) }
    },
  })

  route('GET /:serverId/network', {
    summary: 'Ports of the server',
    policy: { server: 'server.network.read' },
    response: z.object({ allocations: z.array(address), limit: z.number() }),
    handler: async ({ access }) => ({
      allocations: await listPorts(access.server.id),
      limit: featureLimits.parse(access.server.feature_limits).allocations,
    }),
  })
  route('POST /:serverId/network', {
    summary: 'Add a free port',
    policy: { server: 'server.network.manage' },
    status: 201,
    body: z.object({ allocationId: z.uuid().optional(), notes: z.string().max(200).default('') }),
    response: address,
    handler: async ({ actor, access, body }) => {
      const s = access.server
      const admin = canAdmin(actor, 'admin.servers.manage', {
        nodeId: s.node_id,
        locationId: s.location_id,
        serverId: s.id,
      })
      if (body.allocationId && !admin) throw forbidden('admin.servers.manage')
      const got = await db.transaction().execute(async (trx) => {
        await trx.selectFrom('servers').select('id').where('id', '=', s.id).forUpdate().execute()
        const n = await trx
          .selectFrom('allocations')
          .select((e) => e.fn.countAll<number>().as('n'))
          .where('server_id', '=', s.id)
          .executeTakeFirstOrThrow()
        if (!admin && Number(n.n) >= featureLimits.parse(s.feature_limits).allocations)
          throw new ApiError(403, 'limit_reached', { resource: 'allocations' })
        const [a] = await takePorts(trx, s.node_id, s.id, 1, body.allocationId)
        await trx.updateTable('allocations').set({ notes: body.notes }).where('id', '=', a!.id).execute()
        return a!
      })
      await audit(actor, {
        action: 'server.network.add',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: { port: got.port },
      })
      await touchServer(s.id)
      return (await listPorts(s.id)).find((p) => p.id === got.id)!
    },
  })
  route('PATCH /:serverId/network/:allocationId', {
    summary: 'Change notes or make a port primary',
    policy: { server: 'server.network.manage' },
    body: z.object({ notes: z.string().max(200).optional(), primary: z.literal(true).optional() }),
    handler: async ({ actor, access, params, body }) => {
      const s = access.server
      const id = (params as any).allocationId
      await db.transaction().execute(async (trx) => {
        if (
          !(await trx
            .selectFrom('allocations')
            .select('id')
            .where('id', '=', id)
            .where('server_id', '=', s.id)
            .forUpdate()
            .executeTakeFirst())
        )
          throw notFound('allocation')
        if (body.primary) {
          await trx
            .updateTable('allocations')
            .set({ is_primary: false })
            .where('server_id', '=', s.id)
            .execute()
          await trx.updateTable('allocations').set({ is_primary: true }).where('id', '=', id).execute()
        }
        if (body.notes !== undefined)
          await trx.updateTable('allocations').set({ notes: body.notes }).where('id', '=', id).execute()
      })
      await audit(actor, {
        action: 'server.network.update',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: body,
      })
      if (body.primary) await touchServer(s.id)
    },
  })
  route('DELETE /:serverId/network/:allocationId', {
    summary: 'Remove a port',
    policy: { server: 'server.network.manage' },
    handler: async ({ actor, access, params }) => {
      const a = await db
        .updateTable('allocations')
        .set({ server_id: null, notes: '' })
        .where('id', '=', (params as any).allocationId)
        .where('server_id', '=', access.server.id)
        .where('is_primary', '=', false)
        .returning('port')
        .executeTakeFirst()
      if (!a) throw conflict('primary_or_missing_port')
      await audit(actor, {
        action: 'server.network.remove',
        targetType: 'server',
        targetId: access.server.id,
        serverId: access.server.id,
        changes: { port: a.port },
      })
      await touchServer(access.server.id)
    },
  })

  route('POST /:serverId/reinstall', {
    summary: 'Run the install script again',
    policy: { server: 'server.settings.reinstall' },
    status: 202,
    body: z.object({ wipe: z.boolean().default(false) }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access, body }) => {
      const s = access.server
      await assertIdle(s.id)
      if (s.suspended_at) throw new ApiError(409, 'server_suspended')
      await db.updateTable('servers').set({ install_state: 'pending' }).where('id', '=', s.id).execute()
      await audit(actor, {
        action: 'server.reinstall',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: { wipe: body.wipe },
      })
      return {
        jobId: await enqueue({
          type: 'server.install',
          actorId: actor.userId,
          serverId: s.id,
          nodeId: s.node_id,
          input: { wipe: body.wipe, label: s.name },
          concurrencyKey: `server:${s.id}`,
        }),
      }
    },
  })
  adm('POST /:serverId/suspend', {
    summary: 'Suspend a server',
    policy: { admin: 'admin.servers.manage' },
    body: z.object({ reason: z.string().max(500).default(''), until: iso.nullable().default(null) }),
    handler: async ({ actor, params, body }) => {
      const s = (await requireServer(actor, (params as any).serverId)).server
      requireAdmin(actor, 'admin.servers.manage', {
        nodeId: s.node_id,
        locationId: s.location_id,
        serverId: s.id,
      })
      await db
        .updateTable('servers')
        .set({
          suspended_at: sql`coalesce(suspended_at, now())`,
          suspend_reason: body.reason,
          suspend_until: body.until,
        })
        .where('id', '=', s.id)
        .execute()
      revoke(s.node_id, s.id)
      await audit(actor, {
        action: 'server.suspend',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: { reason: body.reason, until: body.until },
      })
      await touchServer(s.id)
    },
  })
  adm('POST /:serverId/unsuspend', {
    summary: 'Lift a suspension',
    policy: { admin: 'admin.servers.manage' },
    handler: async ({ actor, params }) => {
      const s = (await requireServer(actor, (params as any).serverId)).server
      requireAdmin(actor, 'admin.servers.manage', {
        nodeId: s.node_id,
        locationId: s.location_id,
        serverId: s.id,
      })
      await db
        .updateTable('servers')
        .set({ suspended_at: null, suspend_reason: null, suspend_until: null })
        .where('id', '=', s.id)
        .execute()
      await audit(actor, { action: 'server.unsuspend', targetType: 'server', targetId: s.id, serverId: s.id })
      await touchServer(s.id)
    },
  })
  route('DELETE /:serverId', {
    summary: 'Delete a server. It can be restored until the grace period ends.',
    policy: { server: true, elevated: true },
    handler: async ({ actor, access }) => {
      const s = access.server
      const admin = canAdmin(actor, 'admin.servers.delete', {
        nodeId: s.node_id,
        locationId: s.location_id,
        serverId: s.id,
      })
      if (
        !admin &&
        !(s.owner_id === actor.userId && (await getSetting('servers')).selfService && !s.suspended_at)
      )
        throw forbidden('admin.servers.delete')
      await softDelete(actor, s.id)
    },
  })
  const bin = router(app, '/deleted-servers', 'Servers')
  bin('GET /', {
    summary: 'Servers that can still be restored',
    policy: { user: true },
    response: z.array(z.object({ id: z.string(), name: z.string(), deletedAt: iso, purgeAt: iso })),
    handler: async ({ actor }) => {
      const { deleteGraceHours } = await getSetting('servers')
      const me = await db
        .selectFrom('users')
        .select('quota')
        .where('id', '=', actor.userId)
        .executeTakeFirst()
      // Whoever may not have own servers cannot bring one back either.
      const may = !!me && userQuota.parse(me.quota).servers > 0
      return (
        await db
          .selectFrom('servers')
          .innerJoin('nodes', 'nodes.id', 'servers.node_id')
          .selectAll('servers')
          .select('location_id')
          .where('deleted_at', 'is not', null)
          .orderBy('deleted_at', 'desc')
          .execute()
      )
        .filter(
          (s) =>
            (may && s.owner_id === actor.userId) ||
            canAdmin(actor, 'admin.servers.delete', {
              nodeId: s.node_id,
              locationId: s.location_id,
              serverId: s.id,
            }),
        )
        .map((s) => ({
          id: s.id,
          name: s.name,
          deletedAt: s.deleted_at!,
          purgeAt: new Date(s.deleted_at!.getTime() + deleteGraceHours * 3_600_000),
        }))
    },
  })
  bin('POST /:id/restore', {
    summary: 'Undo a deletion',
    policy: { user: true },
    handler: async ({ actor, params }) => {
      const s = await db
        .selectFrom('servers')
        .innerJoin('nodes', 'nodes.id', 'servers.node_id')
        .selectAll('servers')
        .select('location_id')
        .where('servers.id', '=', (params as any).id)
        .where('deleted_at', 'is not', null)
        .executeTakeFirst()
      const admin =
        s &&
        canAdmin(actor, 'admin.servers.delete', {
          nodeId: s.node_id,
          locationId: s.location_id,
          serverId: s.id,
        })
      if (!s || (s.owner_id !== actor.userId && !admin)) throw notFound('server')
      if (!admin) await checkQuota(actor.userId, { ...(s.limits as any), servers: 1 })
      await db.updateTable('servers').set({ deleted_at: null }).where('id', '=', s.id).execute()
      await audit(actor, { action: 'server.restore', targetType: 'server', targetId: s.id, serverId: s.id })
      bus.emit('server.restored', { serverId: s.id })
      await touchServer(s.id)
    },
  })
  route('GET /:serverId/activity', {
    summary: 'Activity of the server',
    policy: { server: 'server.activity.read' },
    query: auditQuery,
    response: page(auditView),
    handler: async ({ query, access }) =>
      paginate(await listAudit({ ...query, serverId: access.server.id }), query.limit, (r) => r.id),
  })
  route('GET /:serverId/activity/export', {
    summary: 'Export server activity as CSV',
    policy: { server: 'server.activity.read' },
    query: auditQuery,
    raw: true,
    rate: 10,
    handler: async ({ query, access, reply }) => {
      const { Readable } = await import('node:stream')
      reply
        .type('text/csv')
        .header('content-disposition', 'attachment; filename="activity.csv"')
        .send(Readable.from(auditCsv({ ...query, serverId: access.server.id })))
    },
  })
  route('GET /:serverId/metrics', {
    summary: 'Resource history',
    policy: { server: 'server.console.read' },
    query: z.object({ range: z.enum(['1h', '24h', '7d', '30d', '1y']).default('24h') }),
    response: z.array(
      z.object({
        at: iso,
        cpu: z.number(),
        mem: z.number(),
        disk: z.number(),
        netRx: z.number(),
        netTx: z.number(),
        players: z.number().nullable(),
      }),
    ),
    handler: async ({ access, query }) => {
      const { history } = await import('./metrics.ts')
      return history(access.server.id, query.range)
    },
  })
  void assertGrantable
}
export const listPorts = async (serverId: string) =>
  (
    await db
      .selectFrom('allocations')
      .innerJoin('nodes', 'nodes.id', 'allocations.node_id')
      .selectAll('allocations')
      .select([
        'nodes.address as own_address',
        publicAddress().as('node_address'),
        sql<number | null>`(select sftp_port from node_tunnels where node_id = nodes.id)`.as('sftp_port'),
      ])
      .where('server_id', '=', serverId)
      .orderBy('is_primary', 'desc')
      .orderBy('port')
      .execute()
  ).map((a) => {
    const ip = a.ip.split('/')[0]!
    return {
      id: a.id,
      ip,
      port: a.port,
      alias: a.alias,
      notes: a.notes,
      primary: a.is_primary,
      host: reachedAt({ ip, alias: a.alias }, a),
    }
  })
/** Closes open consoles and SFTP sessions after rights changed. */
export const revoke = (nodeId: string, serverId: string, userId = '') =>
  void notify(nodeId, { case: 'revokeSessions', value: { serverId, userId } })
/** Replaced by the dashboard module: folders, favourites and card backgrounds per user. */
let loadPrefs: (userId: string, serverIds: string[]) => Promise<Map<string, unknown>> = async () => new Map()
export const setPrefsLoader = (fn: typeof loadPrefs) => {
  loadPrefs = fn
}

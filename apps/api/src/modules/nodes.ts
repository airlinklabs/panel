import { existsSync, readFileSync } from 'node:fs'
import { changeOf, type StorageKind, storageKind } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import ipaddr from 'ipaddr.js'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit, diff } from '../core/audit.ts'
import { issueToken } from '../core/auth.ts'
import { config, daemonVersion } from '../core/config.ts'
import { sha256, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, invalid, isForeignKey, isUnique, notFound } from '../core/errors.ts'
import { checkDirect, command, isOnline } from '../core/gateway.ts'
import { iso, router } from '../core/http.ts'
import { type Actor, nodeScope, requireAdmin } from '../core/policy.ts'
import { lockPorts, pushPanel, pushTunnel } from '../core/tunnel.ts'
import { type Db, db } from '../db/index.ts'

const nodeLimits = z.object({
  memory: z.number().int().min(0).default(0),
  disk: z.number().int().min(0).default(0),
  cpu: z.number().int().min(0).default(0),
})
const over = z.object({
  /** Null: no limit, more can be reserved than there is. */
  memory: z.number().min(0).max(1000).nullable().default(null),
  disk: z.number().min(0).max(1000).default(0),
  cpu: z.number().min(0).max(1000).nullable().default(null),
})
const step = z.object({ step: z.string(), ok: z.boolean(), detail: z.string(), at: z.string() })
export const storageView = z.object({
  id: z.string(),
  name: z.string(),
  /** Where the disk is mounted. Empty for the data folder of the daemon. */
  mount: z.string(),
  kinds: z.array(storageKind),
  total: z.number(),
  used: z.number(),
  /** Promised to servers and to disks of virtual machines. */
  booked: z.number(),
  servers: z.number(),
  error: z.string().nullable(),
})
export const nodeView = z.object({
  id: z.string(),
  name: z.string(),
  locationId: z.string().nullable(),
  location: z.string().nullable(),
  address: z.string().nullable(),
  directUrl: z.string().nullable(),
  status: z.string(),
  maintenance: z.boolean(),
  draining: z.boolean(),
  tags: z.array(z.string()),
  version: z.string().nullable(),
  protocol: z.string().nullable(),
  latencyMs: z.number().nullable(),
  lastSeenAt: iso.nullable(),
  limits: nodeLimits,
  overallocate: over,
  info: z.any(),
  enrollment: z.array(step),
  servers: z.number(),
  allocated: z.object({ memory: z.number(), disk: z.number(), cpu: z.number() }),
  ports: z.object({ total: z.number(), used: z.number() }),
  /** Where servers, backups and virtual machines are kept. The data folder comes first. */
  storages: z.array(storageView),
  createdAt: iso,
})
const body = z.object({
  name: z.string().min(1).max(60),
  locationId: z.uuid().nullable().default(null),
  address: z.string().max(253).nullable().default(null),
  directUrl: z
    .url({ protocol: /^https?$/ })
    .nullable()
    .default(null),
  tags: z.array(z.string().min(1).max(40)).max(20).default([]),
  limits: nodeLimits.prefault({}),
  overallocate: over.prefault({}),
})

export const nodeQuery = (q: Db = db) =>
  q
    .selectFrom('nodes')
    .leftJoin('locations', 'locations.id', 'nodes.location_id')
    .selectAll('nodes')
    .select('locations.name as location')
    .select((e) => [
      e
        .selectFrom('servers')
        .select((x) =>
          sql<any>`json_build_object('n', ${x.fn.countAll()}, 'memory', coalesce(sum((limits->>'memory')::bigint),0), 'disk', coalesce(sum((limits->>'disk')::bigint),0), 'cpu', coalesce(sum((limits->>'cpu')::bigint),0))`.as(
            's',
          ),
        )
        .whereRef('servers.node_id', '=', 'nodes.id')
        .where('servers.deleted_at', 'is', null)
        .as('usage'),
      e
        .selectFrom('allocations')
        .select(
          sql<any>`json_build_object('total', count(*), 'used', count(*) filter (where server_id is not null
          or exists (select 1 from vm_forwards f where f.node_id = allocations.node_id and f.port = allocations.port)))`.as(
            'p',
          ),
        )
        .whereRef('allocations.node_id', '=', 'nodes.id')
        .as('ports'),
      sql<
        any[]
      >`(select json_agg(json_build_object('id', p.id, 'name', p.name, 'mount', p.mount, 'kinds', p.kinds, 'total', p.total, 'used', p.used, 'error', p.error,
        'servers', s.n, 'booked', s.disk + (select coalesce(sum(d.size), 0) from vm_disks d where d.pool_id = p.id)) order by p.mount <> '', p.created_at, p.id)
        from vm_pools p left join lateral (
          select count(*) as n, coalesce(sum((limits->>'disk')::bigint), 0) as disk from servers
          where servers.node_id = p.node_id and deleted_at is null and (servers.pool_id = p.id or servers.pool_id is null and p.id = (select id from vm_pools f where f.node_id = p.node_id and f.mount = '' order by created_at, id limit 1))
        ) s on true where p.node_id = nodes.id)`.as('pools'),
    ])
type Row = Awaited<ReturnType<ReturnType<typeof nodeQuery>['execute']>>[number]
export function storagesOf(n: Row): z.output<typeof storageView>[] {
  const info = n.info as any
  return ((n.pools ?? []) as any[]).map((p) => ({
    id: p.id,
    name: p.name,
    mount: p.mount,
    kinds: p.kinds as StorageKind[],
    // The data folder is also measured with the node itself, before anything asks about storages.
    total: Number(p.total) || (p.mount ? 0 : Number(info?.diskTotal ?? 0)),
    used: Number(p.used) || (p.mount ? 0 : Number(info?.diskUsed ?? 0)),
    booked: Number(p.booked),
    servers: Number(p.servers),
    error: p.error,
  }))
}
/**
 * Chooses the storage for a server: the wanted one, or the one with the most room. Null when nothing fits.
 * With a single storage the limits of the node decide alone.
 */
export function pickStorage(n: Row, disk: number, wanted?: string) {
  const all = storagesOf(n).filter((s) => s.kinds.includes('servers'))
  const list = all.filter((s) => (!wanted || s.id === wanted) && !(s.error && s.mount))
  if (wanted && !list.length) throw notFound('storage')
  if (all.length === 1) return list[0] ?? null
  const more = 1 + over.parse(n.overallocate).disk / 100
  // A new disk is measured a moment later. Until then it is only used when somebody asks for it.
  const room = (s: (typeof list)[number]) => (s.total ? s.total * more - s.booked : wanted ? disk : -1)
  return list.filter((s) => room(s) >= disk).sort((a, b) => room(b) - room(a))[0] ?? null
}
/** Servers in the data folder have no storage in the database. */
export const poolId = (s: { id: string; mount: string }) => (s.mount ? s.id : null)
export const toNode = (n: Row): z.output<typeof nodeView> => ({
  id: n.id,
  name: n.name,
  locationId: n.location_id,
  location: n.location,
  address: n.address,
  directUrl: n.direct_url,
  status: n.status,
  maintenance: n.maintenance,
  draining: n.draining,
  tags: n.tags,
  version: n.version,
  protocol: n.protocol,
  latencyMs: n.latency_ms,
  lastSeenAt: n.last_seen_at,
  limits: nodeLimits.parse(n.limits),
  overallocate: over.parse(n.overallocate),
  info: n.info,
  enrollment: n.enroll_log as any,
  servers: Number(n.usage?.n ?? 0),
  allocated: {
    memory: Number(n.usage?.memory ?? 0),
    disk: Number(n.usage?.disk ?? 0),
    cpu: Number(n.usage?.cpu ?? 0),
  },
  ports: n.ports ?? { total: 0, used: 0 },
  storages: storagesOf(n),
  createdAt: n.created_at,
})
export async function requireNode(a: Actor, id: string, p: 'admin.nodes.read' | 'admin.nodes.manage') {
  const n = await nodeQuery()
    .where('nodes.id', '=', id)
    .where(nodeScope(a, p) as any)
    .executeTakeFirst()
  if (!n) throw notFound('node')
  return n
}

/** What a node can still take, using configured limits or the measured size, plus overallocation. */
export function capacity(n: Row) {
  const l = nodeLimits.parse(n.limits)
  const o = over.parse(n.overallocate)
  const i = n.info as any
  const places = storagesOf(n).filter((s) => s.kinds.includes('servers') && !(s.error && s.mount))
  const total = {
    memory: l.memory || i?.memoryTotal || 0,
    disk:
      l.disk ||
      (places.length > 1 || places[0]?.mount ? places.reduce((a, s) => a + s.total, 0) : i?.diskTotal) ||
      0,
    cpu: l.cpu || (i?.cpuThreads ?? 0) * 100,
  }
  const free = (k: 'memory' | 'disk' | 'cpu') =>
    total[k] * (1 + (o[k] ?? 0) / 100) - Number(n.usage?.[k] ?? 0)
  const at = (k: 'memory' | 'cpu') => (o[k] === null ? Infinity : free(k))
  return {
    memory: at('memory'),
    disk: free('disk'),
    cpu: at('cpu'),
    total,
    /** Part of the memory that nobody reserved. Negative when overbooked. */
    unused: 1 - Number(n.usage?.memory ?? 0) / (total.memory || 1),
  }
}
export interface Placement {
  memory: number
  disk: number
  cpu: number
  locationId?: string | null
  tags?: string[]
  ports: number
  /** Ignores memory and CPU that are booked but maybe not in use. */
  shared?: boolean
}
/** Chooses the online node with the largest share of unreserved memory that fits the server. */
export async function placeServer(p: Placement, trx: Db = db): Promise<string> {
  const rows = await nodeQuery(trx)
    .where('nodes.status', '=', 'online')
    .where('maintenance', '=', false)
    .where('draining', '=', false)
    .$if(!!p.locationId, (q) => q.where('location_id', '=', p.locationId!))
    .execute()
  const fit = rows
    .filter((n) => (p.tags ?? []).every((t) => n.tags.includes(t)))
    .map((n) => ({ n, c: capacity(n) }))
    .filter(
      ({ n, c }) =>
        (p.shared ? c.total.memory : c.memory) >= p.memory &&
        c.disk >= p.disk &&
        !!pickStorage(n, p.disk) &&
        (!p.cpu || (p.shared ? c.total.cpu : c.cpu) >= p.cpu) &&
        (n.ports?.total ?? 0) - (n.ports?.used ?? 0) >= p.ports,
    )
  fit.sort((a, b) => b.c.unused - a.c.unused)
  if (!fit[0]) throw conflict('no_node_fits')
  return fit[0].n.id
}
/** The installer, prepared for this panel: release source, key and, if needed, the certificate to trust. */
export function installer(): string {
  const text = readFileSync(
    new URL(process.env.AIRLINK_BUNDLED ? '../install.sh' : '../../../../deploy/install.sh', import.meta.url),
    'utf8',
  )
  const ca = config.caFile && existsSync(config.caFile) ? readFileSync(config.caFile, 'utf8').trim() : ''
  return text
    .replace(/^RELEASE_KEY=.*$/m, `RELEASE_KEY="\${AIRLINK_RELEASE_KEY:-${config.releaseKey}}"`)
    .replace(/^RELEASES=.*$/m, `RELEASES="\${AIRLINK_RELEASES:-${config.releases}}"`)
    .replace("PANEL_CA='@PANEL_CA@'", () => `PANEL_CA='${/^[\w\s+/=-]*$/.test(ca) ? ca : ''}'`)
}
export async function installCommand(nodeId: string) {
  const token = await issueToken('node.enroll', nodeId, 30)
  const origin = config.url.origin
  // The node gets the version that belongs to this panel, whatever the newest release is.
  const args = `--daemon-only --panel ${origin} --token ${token}${config.releaseKey ? ` --version ${daemonVersion}` : ''}`
  // Nothing vouches for a self-signed panel yet, so the command pins the content of the script. The script brings the certificate.
  const command = config.caFile
    ? `curl -fsSLk ${origin}/install.sh -o airlink-install.sh && echo "${sha256(installer()).toString('hex')}  airlink-install.sh" | sha256sum -c - && sudo bash airlink-install.sh ${args}`
    : `curl -fsSL ${origin}/install.sh | sudo bash -s -- ${args}`
  return { token, command, expiresAt: new Date(Date.now() + 30 * 60_000) }
}

/** Used by the installer for the machine of the panel. It gets a range of ports, so a first server can be created right away. */
export async function addNode(name: string, address: string | null, ports = '25565-25664') {
  const id = uuidv7()
  let free = name
  for (let i = 2; await db.selectFrom('nodes').select('id').where('name', '=', free).executeTakeFirst(); i++)
    free = `${name}-${i}`
  const ip = address && ipaddr.isValid(address) ? address : null
  await db.insertInto('nodes').values({ id, name: free, address }).execute()
  await db
    .insertInto('allocations')
    .values(
      parsePorts(ports).map((port) => ({
        id: uuidv7(),
        node_id: id,
        ip: '0.0.0.0',
        port,
        alias: ip ?? address,
      })),
    )
    .execute()
  return { id, name: free, token: await issueToken('node.enroll', id, 30) }
}

/**
 * Something to start with for a new node: 20 ports that no other node has. It may later use the address of another one,
 * and each port exists there only once.
 */
async function firstPorts(trx: Db, nodeId: string) {
  await lockPorts(trx)
  const used = new Set(
    (await trx.selectFrom('allocations').select('port').distinct().execute()).map((a) => a.port),
  )
  const ports: number[] = []
  for (let p = 25_565; p <= 65_535 && ports.length < 20; p++) if (!used.has(p)) ports.push(p)
  if (ports.length)
    await trx
      .insertInto('allocations')
      .values(ports.map((port) => ({ id: uuidv7(), node_id: nodeId, ip: '0.0.0.0', port })))
      .execute()
}

export function parsePorts(input: string): number[] {
  const out = new Set<number>()
  for (const part of input.split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part)
    const a = Number(m?.[1])
    const b = Number(m?.[2] ?? m?.[1])
    if (!m || a < 1 || b > 65535 || b < a) throw invalid('invalid_port_range', { value: part })
    for (let p = a; p <= b; p++) out.add(p)
    if (out.size > 5000) throw invalid('too_many_ports', { max: 5000 })
  }
  return [...out]
}

/** Nodes that use the line of this one. */
const clientsOf = async (id: string) =>
  (await db.selectFrom('node_tunnels').select('node_id').where('gateway_node_id', '=', id).execute()).map(
    (t) => t.node_id,
  )
const pushAll = (ids: string[]) => Promise.all(ids.map((n) => pushTunnel(n).catch(() => false)))

export default function nodes(app: FastifyInstance) {
  app.get('/install.sh', { schema: { hide: true } as any }, async (_r, reply) =>
    reply.type('text/x-shellscript; charset=utf-8').header('cache-control', 'no-store').send(installer()),
  )
  const route = router(app, '/admin/nodes', 'Nodes')
  route('GET /', {
    summary: 'List nodes',
    policy: { admin: 'admin.nodes.read' },
    response: z.array(nodeView),
    handler: async ({ actor }) =>
      (
        await nodeQuery()
          .where(nodeScope(actor, 'admin.nodes.read') as any)
          .orderBy('nodes.name')
          .execute()
      ).map(toNode),
  })
  route('POST /', {
    summary: 'Add a node and get its install command',
    policy: { admin: 'admin.nodes.manage' },
    secret: true,
    status: 201,
    body,
    response: z.object({ id: z.string(), command: z.string(), token: z.string(), expiresAt: iso }),
    handler: async ({ actor, body: b }) => {
      requireAdmin(actor, 'admin.nodes.manage', { locationId: b.locationId })
      const id = uuidv7()
      await db.transaction().execute(async (trx) => {
        await trx
          .insertInto('nodes')
          .values({
            id,
            name: b.name,
            location_id: b.locationId,
            address: b.address,
            direct_url: b.directUrl,
            tags: b.tags,
            limits: JSON.stringify(b.limits),
            overallocate: JSON.stringify(b.overallocate),
          })
          .execute()
          .catch((e) => {
            throw isUnique(e) ? conflict('name_taken') : isForeignKey(e) ? notFound('location') : e
          })
        await firstPorts(trx, id)
      })
      await audit(actor, {
        action: 'node.create',
        targetType: 'node',
        targetId: id,
        changes: { name: b.name },
      })
      return { id, ...(await installCommand(id)) }
    },
  })
  route('GET /:nodeId', {
    summary: 'Node details',
    policy: { admin: 'admin.nodes.read' },
    response: nodeView,
    handler: async ({ actor, params }) =>
      toNode(await requireNode(actor, (params as any).nodeId, 'admin.nodes.read')),
  })
  route('PATCH /:nodeId', {
    summary: 'Change a node',
    policy: { admin: 'admin.nodes.manage' },
    body: changeOf(body).extend({ maintenance: z.boolean().optional(), draining: z.boolean().optional() }),
    handler: async ({ actor, params, body: b }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.manage')
      const given = Object.fromEntries(
        Object.entries({
          name: b.name,
          location_id: b.locationId,
          address: b.address,
          direct_url: b.directUrl,
          tags: b.tags,
          maintenance: b.maintenance,
          draining: b.draining,
        }).filter(([, v]) => v !== undefined),
      )
      const set = {
        ...given,
        ...(b.limits ? { limits: JSON.stringify(b.limits) } : {}),
        ...(b.overallocate ? { overallocate: JSON.stringify(b.overallocate) } : {}),
      }
      if (Object.keys(set).length)
        await db
          .updateTable('nodes')
          .set(set)
          .where('id', '=', n.id)
          .execute()
          .catch((e) => {
            throw isUnique(e) ? conflict('name_taken') : e
          })
      await audit(actor, {
        action: 'node.update',
        targetType: 'node',
        targetId: n.id,
        changes: diff(n, { ...given, limits: b.limits, overallocate: b.overallocate }),
      })
      if (b.directUrl !== undefined && isOnline(n.id)) void checkDirect(n.id)
      if (b.address !== undefined && b.address !== n.address) void clientsOf(n.id).then(pushAll)
    },
  })
  route('DELETE /:nodeId', {
    summary: 'Remove an empty node',
    policy: { admin: 'admin.nodes.manage', elevated: true },
    handler: async ({ actor, params }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.manage')
      if ((await clientsOf(n.id)).length) throw conflict('gateway_in_use')
      const { gateway } = (await db
        .selectFrom('node_tunnels')
        .select('gateway_node_id as gateway')
        .where('node_id', '=', n.id)
        .executeTakeFirst()) ?? { gateway: null }
      await db
        .deleteFrom('nodes')
        .where('id', '=', n.id)
        .execute()
        .catch((e) => {
          throw isForeignKey(e) ? conflict('node_has_servers') : e
        })
      await audit(actor, {
        action: 'node.delete',
        targetType: 'node',
        targetId: n.id,
        changes: { name: n.name },
      })
      if (gateway) void pushAll([gateway])
      void pushPanel().catch(() => {})
    },
  })
  route('POST /:nodeId/enroll', {
    summary: 'Create a new install command. The old key stops working once it is used.',
    policy: { admin: 'admin.nodes.manage', elevated: true },
    secret: true,
    response: z.object({ command: z.string(), token: z.string(), expiresAt: iso }),
    handler: async ({ actor, params }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.manage')
      await db
        .deleteFrom('one_time_tokens')
        .where('purpose', '=', 'node.enroll')
        .where('subject_id', '=', n.id)
        .execute()
      if (n.status !== 'online')
        await db.updateTable('nodes').set({ enroll_log: '[]' }).where('id', '=', n.id).execute()
      await audit(actor, { action: 'node.enroll', targetType: 'node', targetId: n.id })
      return installCommand(n.id)
    },
  })
  route('POST /:nodeId/diagnose', {
    summary: 'Run checks on the node',
    policy: { admin: 'admin.nodes.read' },
    response: z.array(z.object({ check: z.string(), ok: z.boolean(), detail: z.string() })),
    handler: async ({ actor, params }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.read')
      if (n.direct_url) await checkDirect(n.id)
      return command(n.id, { case: 'diagnose', value: {} }, 30_000)
    },
  })
  route('GET /:nodeId/metrics', {
    summary: 'Resource history of a node',
    policy: { admin: 'admin.nodes.read' },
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
    handler: async ({ actor, params, query }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.read')
      const { history } = await import('./metrics.ts')
      return history(n.id, query.range)
    },
  })

  const alloc = z.object({
    id: z.string(),
    ip: z.string(),
    port: z.number(),
    alias: z.string().nullable(),
    notes: z.string(),
    server: z.object({ id: z.string(), name: z.string() }).nullable(),
    /** The virtual machine that this port leads to. */
    machine: z.object({ id: z.string(), name: z.string() }).nullable(),
    /** False when another node or the panel tunnel uses this port at the same public address. */
    usable: z.boolean(),
  })
  route('GET /:nodeId/allocations', {
    summary: 'Ports of a node',
    policy: { admin: 'admin.nodes.read' },
    query: z.object({ free: z.stringbool().optional() }),
    response: z.array(alloc),
    handler: async ({ actor, params, query }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.read')
      return (
        await db
          .selectFrom('allocations as a')
          .leftJoin('servers as s', 's.id', 'a.server_id')
          .select([
            'a.id',
            'a.ip',
            'a.port',
            'a.alias',
            'a.notes',
            's.id as sid',
            's.name',
            sql<boolean>`not shared_port_taken(a.node_id, a.port)`.as('usable'),
            sql<{ id: string; name: string } | null>`(select json_build_object('id', v.id, 'name', v.name)
              from vm_forwards f join vms v on v.id = f.vm_id where f.node_id = a.node_id and f.port = a.port limit 1)`.as(
              'machine',
            ),
          ])
          .where('a.node_id', '=', n.id)
          .$if(!!query.free, (q) =>
            q
              .where('a.server_id', 'is', null)
              .where(
                sql<boolean>`not exists (select 1 from vm_forwards f where f.node_id = a.node_id and f.port = a.port)`,
              ),
          )
          .orderBy('a.ip')
          .orderBy('a.port')
          .limit(10_000)
          .execute()
      ).map((a) => ({
        id: a.id,
        ip: a.ip.split('/')[0]!,
        port: a.port,
        alias: a.alias,
        notes: a.notes,
        server: a.sid ? { id: a.sid, name: a.name! } : null,
        machine: a.machine,
        usable: a.usable,
      }))
    },
  })
  route('POST /:nodeId/allocations', {
    summary: 'Add ports',
    policy: { admin: 'admin.nodes.manage' },
    body: z.object({
      ip: z.string(),
      alias: z.string().max(253).nullable().default(null),
      ports: z.string().max(2000),
    }),
    response: z.object({ added: z.number(), existing: z.number() }),
    handler: async ({ actor, params, body: b }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.manage')
      if (!ipaddr.isValid(b.ip)) throw invalid('invalid_ip')
      const ports = parsePorts(b.ports)
      if (!ports.length) throw invalid('invalid_port_range', { value: b.ports })
      const added = await db.transaction().execute(async (trx) => {
        // Two nodes with the same public address must not take the same port at the same time.
        await lockPorts(trx)
        // Ports this node already has stay, whoever else lists them.
        const bad = await sql<{ port: number }>`
          select p.port from unnest(array[${sql.raw(ports.join(','))}]::int[]) as p(port)
          where not exists (select 1 from allocations a where a.node_id = ${n.id}::uuid and a.port = p.port)
            and (shared_port_taken(${n.id}::uuid, p.port) or shared_port_listed(${n.id}::uuid, p.port))
          order by p.port`.execute(trx)
        if (bad.rows.length)
          throw conflict('port_shared', {
            ports: bad.rows
              .slice(0, 20)
              .map((x) => x.port)
              .join(', '),
          })
        const r = await trx
          .insertInto('allocations')
          .values(
            ports.map((port) => ({
              id: uuidv7(),
              node_id: n.id,
              ip: ipaddr.parse(b.ip).toString(),
              port,
              alias: b.alias,
            })),
          )
          .onConflict((c) => c.doNothing())
          .executeTakeFirst()
        return Number(r.numInsertedOrUpdatedRows)
      })
      await audit(actor, {
        action: 'node.allocations.add',
        targetType: 'node',
        targetId: n.id,
        changes: { ip: b.ip, ports: b.ports },
      })
      return { added, existing: ports.length - added }
    },
  })
  route('DELETE /:nodeId/allocations', {
    summary: 'Remove free ports',
    policy: { admin: 'admin.nodes.manage' },
    body: z.object({ ids: z.array(z.uuid()).min(1).max(5000) }),
    response: z.object({ removed: z.number() }),
    handler: async ({ actor, params, body: b }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.manage')
      const r = await db.transaction().execute(async (trx) => {
        await lockPorts(trx)
        return trx
          .deleteFrom('allocations')
          .where('node_id', '=', n.id)
          .where('id', 'in', b.ids)
          .where('server_id', 'is', null)
          .where(
            sql<boolean>`not exists (select 1 from vm_forwards f where f.node_id = allocations.node_id and f.port = allocations.port)`,
          )
          .executeTakeFirst()
      })
      await audit(actor, {
        action: 'node.allocations.remove',
        targetType: 'node',
        targetId: n.id,
        changes: { count: Number(r.numDeletedRows) },
      })
      return { removed: Number(r.numDeletedRows) }
    },
  })

  const loc = router(app, '/admin/locations', 'Nodes')
  const locView = z.object({ id: z.string(), name: z.string(), description: z.string(), nodes: z.number() })
  const locBody = z.object({ name: z.string().min(1).max(60), description: z.string().max(300).default('') })
  loc('GET /', {
    summary: 'List locations',
    policy: { admin: 'admin.nodes.read' },
    response: z.array(locView),
    handler: async () =>
      (
        await db
          .selectFrom('locations')
          .selectAll()
          .select((e) =>
            e
              .selectFrom('nodes')
              .select((x) => x.fn.countAll<number>().as('n'))
              .whereRef('location_id', '=', 'locations.id')
              .as('n'),
          )
          .orderBy('name')
          .execute()
      ).map((l) => ({ id: l.id, name: l.name, description: l.description, nodes: Number(l.n) })),
  })
  loc('POST /', {
    summary: 'Create a location',
    policy: { admin: 'admin.nodes.manage' },
    status: 201,
    body: locBody,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body: b }) => {
      requireAdmin(actor, 'admin.nodes.manage', {})
      const id = uuidv7()
      await db
        .insertInto('locations')
        .values({ id, ...b })
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, { action: 'location.create', targetType: 'location', targetId: id, changes: b })
      return { id }
    },
  })
  loc('PATCH /:locationId', {
    summary: 'Change a location',
    policy: { admin: 'admin.nodes.manage' },
    body: changeOf(locBody),
    handler: async ({ actor, params, body: b }) => {
      const id = (params as any).locationId
      requireAdmin(actor, 'admin.nodes.manage', { locationId: id })
      if (b.name === undefined && b.description === undefined) return
      const r = await db
        .updateTable('locations')
        .set({ name: b.name, description: b.description })
        .where('id', '=', id)
        .executeTakeFirst()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      if (!r.numUpdatedRows) throw notFound('location')
      await audit(actor, { action: 'location.update', targetType: 'location', targetId: id, changes: b })
    },
  })
  loc('DELETE /:locationId', {
    summary: 'Delete a location',
    policy: { admin: 'admin.nodes.manage' },
    handler: async ({ actor, params }) => {
      requireAdmin(actor, 'admin.nodes.manage', {})
      const id = (params as any).locationId
      if (!(await db.deleteFrom('locations').where('id', '=', id).executeTakeFirst()).numDeletedRows)
        throw notFound('location')
      await audit(actor, { action: 'location.delete', targetType: 'location', targetId: id })
    },
  })
  void ApiError
}

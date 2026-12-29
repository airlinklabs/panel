import { type StorageKind, storageKind, vmNaming, vmOver, vmPoolKind, vmRole } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import ipaddr from 'ipaddr.js'
import { z } from 'zod'
import { audit } from '../../core/audit.ts'
import { encrypt, uuidv7 } from '../../core/crypto.ts'
import { ApiError, conflict, invalid, isForeignKey, isUnique, notFound } from '../../core/errors.ts'
import { capabilities, command, isOnline } from '../../core/gateway.ts'
import { iso, router } from '../../core/http.ts'
import { defineCron, enqueue } from '../../core/jobs.ts'
import { type Actor, canAdmin } from '../../core/policy.ts'
import { publicAddress } from '../../core/tunnel.ts'
import { db } from '../../db/index.ts'
import { addStorage, changeStorage, checkNode, removeStorage } from '../storage.ts'
import {
  booked,
  hostRow,
  linksOf,
  namingOf,
  peerFor,
  plain,
  push,
  pushAll,
  range,
  room,
  type Way,
  wgKeys,
  wgPublic,
} from './core.ts'

const gib = 1024 ** 3
/** Cloud images of well-known systems. The addresses always point to the newest build. */
export const catalogue = [
  {
    name: 'Debian 13',
    os: 'debian',
    username: 'debian',
    minDisk: 3 * gib,
    url: 'https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2',
  },
  {
    name: 'Debian 12',
    os: 'debian',
    username: 'debian',
    minDisk: 3 * gib,
    url: 'https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-amd64.qcow2',
  },
  {
    name: 'Ubuntu 26.04 LTS',
    os: 'ubuntu',
    username: 'ubuntu',
    minDisk: 4 * gib,
    url: 'https://cloud-images.ubuntu.com/releases/26.04/release/ubuntu-26.04-server-cloudimg-amd64.img',
  },
  {
    name: 'Ubuntu 24.04 LTS',
    os: 'ubuntu',
    username: 'ubuntu',
    minDisk: 4 * gib,
    url: 'https://cloud-images.ubuntu.com/releases/24.04/release/ubuntu-24.04-server-cloudimg-amd64.img',
  },
  {
    name: 'AlmaLinux 10',
    os: 'almalinux',
    username: 'almalinux',
    minDisk: 10 * gib,
    url: 'https://repo.almalinux.org/almalinux/10/cloud/x86_64/images/AlmaLinux-10-GenericCloud-latest.x86_64.qcow2',
  },
  {
    name: 'AlmaLinux 9',
    os: 'almalinux',
    username: 'almalinux',
    minDisk: 10 * gib,
    url: 'https://repo.almalinux.org/almalinux/9/cloud/x86_64/images/AlmaLinux-9-GenericCloud-latest.x86_64.qcow2',
  },
  {
    name: 'Rocky Linux 9',
    os: 'rocky',
    username: 'rocky',
    minDisk: 10 * gib,
    url: 'https://dl.rockylinux.org/pub/rocky/9/images/x86_64/Rocky-9-GenericCloud-Base.latest.x86_64.qcow2',
  },
  {
    name: 'Arch Linux',
    os: 'arch',
    username: 'arch',
    minDisk: 2 * gib,
    url: 'https://geo.mirror.pkgbuild.com/images/latest/Arch-Linux-x86_64-cloudimg.qcow2',
  },
  {
    name: 'Alpine 3.21',
    os: 'alpine',
    username: 'alpine',
    minDisk: gib / 4,
    url: 'https://dl-cdn.alpinelinux.org/alpine/v3.21/releases/cloud/nocloud_alpine-3.21.2-x86_64-bios-cloudinit-r0.qcow2',
  },
]

const isVmKind = (k: string) => (vmPoolKind.options as string[]).includes(k)
const contains = (cidr: string, ip: string) => {
  const [a, b] = [ipaddr.parse(ip), ipaddr.parseCIDR(cidr)]
  return a.kind() === b[0].kind() && (a as any).match(b)
}
const overlaps = (a: string, b: string) =>
  a.includes(':') === b.includes(':') && (contains(a, plain(b)) || contains(b, plain(a)))
const name = z.string().trim().min(1).max(60)
const ip = z.union([z.ipv4(), z.ipv6()])
const cidr = z.union([z.cidrv4(), z.cidrv6()])
const wgKey = z.string().regex(/^[A-Za-z0-9+/]{43}=$/)
const poolView = z.object({
  id: z.string(),
  nodeId: z.string(),
  name: z.string(),
  mount: z.string(),
  /** Also what it keeps for servers. */
  kinds: z.array(storageKind),
  total: z.number(),
  used: z.number(),
  promised: z.number(),
  error: z.string().nullable(),
})
const networkView = z.object({
  id: z.string(),
  nodeId: z.string(),
  name: z.string(),
  nat: z.boolean(),
  cidr: z.string(),
  gateway: z.string().nullable(),
  first: z.string().nullable(),
  last: z.string().nullable(),
  announce: z.boolean(),
  tunnelId: z.string().nullable(),
  dns: z.array(z.string()),
  used: z.number(),
  /** Null when there are more than anybody can count. */
  size: z.number().nullable(),
})
const tunnelView = z.object({
  id: z.string(),
  nodeId: z.string(),
  number: z.number(),
  name: z.string(),
  publicKey: z.string(),
  listenPort: z.number(),
  addresses: z.array(z.string()),
  mtu: z.number(),
  peerPublicKey: z.string(),
  endpoint: z.string(),
  allowedIps: z.array(z.string()),
  keepalive: z.number(),
  gatewayNodeId: z.string().nullable(),
})
const report = z.looseObject({})
const hostView = z.object({
  nodeId: z.string(),
  name: z.string(),
  online: z.boolean(),
  /** The daemon is new enough. */
  supported: z.boolean(),
  enabled: z.boolean(),
  emulation: z.boolean(),
  report,
  problems: z.array(z.string()),
  roles: z.array(vmRole),
  talkIp: z.string().nullable(),
  talkPort: z.number(),
  /** Where people reach the IPv4 ports of machines behind this node: its own address, its gateway, or the panel. */
  publicAddress: z.string().nullable(),
  clusterId: z.string().nullable(),
  over: vmOver,
  naming: vmNaming.nullable(),
  /** Machines never use the line of the node. */
  onlyTunnel: z.boolean(),
  /** The daemon can do that. */
  tunnels: z.boolean(),
  /** Servers and private networks of the node already go through a tunnel. */
  tunnel: z.object({ gateway: z.string().nullable() }).nullable(),
  vms: z.number(),
  room: z.object({
    cpu: z.object({ total: z.number(), max: z.number().nullable(), used: z.number() }),
    memory: z.object({ total: z.number(), max: z.number().nullable(), used: z.number(), games: z.number() }),
  }),
})
const link = z.object({
  from: z.string(),
  to: z.string(),
  ok: z.boolean(),
  latency: z.number().nullable(),
  speed: z.number().nullable(),
  error: z.string().nullable(),
})

async function nodeOf(
  actor: Actor,
  id: string,
  perm: 'admin.vms.read' | 'admin.vms.manage' = 'admin.vms.manage',
) {
  const n = await db
    .selectFrom('nodes')
    .select(['id', 'name', 'location_id'])
    .where('id', '=', id)
    .executeTakeFirst()
  if (!n || !canAdmin(actor, perm, { nodeId: n.id, locationId: n.location_id })) throw notFound('node')
  return n
}
/** Images and clusters belong to the whole panel, so a right for a single node is not enough. */
const whole = (a: Actor) => {
  if (!a.grants.some((g) => g.scopeType === 'all' && g.permissions.has('admin.vms.manage')))
    throw new ApiError(403, 'forbidden', { permission: 'admin.vms.manage' })
}
const taken = (e: unknown): never => {
  if (isUnique(e)) throw conflict('name_taken')
  if (isForeignKey(e)) throw conflict('in_use')
  throw e
}

async function checkCluster(id: string) {
  const nodes = await db
    .selectFrom('vm_hosts')
    .selectAll()
    .where('cluster_id', '=', id)
    .where('enabled', '=', true)
    .execute()
  const pairs = nodes.flatMap((a) => nodes.filter((b) => b !== a).map((b) => [a, b] as const))
  const links: Way[] = []
  for (const [a, b] of pairs) {
    const way = { from: a.node_id, to: b.node_id }
    try {
      const peer = await peerFor(a.node_id, b.node_id, 'ping', false)
      const r = await command(a.node_id, { case: 'vmReach', value: { peer } }, 60_000)
      links.push({ ...way, ok: true, latency: Number(r.latency), speed: Number(r.speed), error: null })
    } catch (e) {
      const m = String((e as ApiError).params?.message ?? '')
      links.push({
        ...way,
        ok: false,
        latency: null,
        speed: null,
        error: `${(e as ApiError).code ?? 'failed'}${m ? `: ${m}` : ''}`.slice(0, 400),
      })
    }
  }
  await db
    .updateTable('vm_clusters')
    .set({ links: JSON.stringify(links), checked_at: new Date() })
    .where('id', '=', id)
    .execute()
  return links
}
defineCron('vm-clusters', '*/30 * * * *', async () => {
  for (const c of await db.selectFrom('vm_clusters').select('id').execute()) await checkCluster(c.id)
})

export default function vmAdmin(app: FastifyInstance) {
  const route = router(app, '/admin/vm', 'Virtual machines')
  const read = { admin: 'admin.vms.read' } as const
  const manage = { admin: 'admin.vms.manage' } as const
  const strict = { admin: 'admin.vms.manage', elevated: true } as const
  const mine = async (a: Actor) => {
    const all = await db.selectFrom('nodes').select(['id', 'location_id']).execute()
    return all
      .filter((n) => canAdmin(a, 'admin.vms.read', { nodeId: n.id, locationId: n.location_id }))
      .map((n) => n.id)
  }

  route('GET /', {
    summary: 'Everything about virtualization: nodes, storage, networks, tunnels, images and clusters',
    policy: read,
    response: z.object({
      hosts: z.array(hostView),
      pools: z.array(poolView),
      networks: z.array(networkView),
      tunnels: z.array(tunnelView),
      clusters: z.array(
        z.object({ id: z.string(), name: z.string(), checkedAt: iso.nullable(), links: z.array(link) }),
      ),
      images: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          kind: z.enum(['cloud', 'iso']),
          url: z.string(),
          checksum: z.string(),
          os: z.string(),
          username: z.string(),
          size: z.number(),
          minDisk: z.number(),
          enabled: z.boolean(),
          files: z.array(z.object({ poolId: z.string(), status: z.string(), error: z.string().nullable() })),
        }),
      ),
      domains: z.array(z.object({ id: z.string(), name: z.string() })),
    }),
    handler: async ({ actor }) => {
      const ids = await mine(actor)
      if (!ids.length)
        return { hosts: [], pools: [], networks: [], tunnels: [], clusters: [], images: [], domains: [] }
      const [nodes, pools, networks, tunnels, clusters, images, files, domains, vms, disks, used] =
        await Promise.all([
          db
            .selectFrom('nodes as n')
            .leftJoin('vm_hosts as h', 'h.node_id', 'n.id')
            .selectAll('h')
            .leftJoin('node_tunnels as t', 't.node_id', 'n.id')
            .leftJoin('nodes as g', 'g.id', 't.gateway_node_id')
            .select(['n.id', 'n.name', 't.number as tunnel', 'g.name as gateway', publicAddress('n').as('public_address')])
            .where('n.id', 'in', ids)
            .orderBy('n.name')
            .execute(),
          db.selectFrom('vm_pools').selectAll().where('node_id', 'in', ids).orderBy('name').execute(),
          db.selectFrom('vm_networks').selectAll().where('node_id', 'in', ids).orderBy('name').execute(),
          db.selectFrom('vm_tunnels').selectAll().where('node_id', 'in', ids).orderBy('name').execute(),
          db.selectFrom('vm_clusters').selectAll().orderBy('name').execute(),
          db.selectFrom('vm_images').selectAll().orderBy('name').execute(),
          db.selectFrom('vm_image_files').selectAll().execute(),
          db
            .selectFrom('dns_domains')
            .select(['id', 'name'])
            .where('enabled', '=', true)
            .orderBy('name')
            .execute(),
          db
            .selectFrom('vms')
            .select(['node_id', (e) => e.fn.countAll<number>().as('n')])
            .groupBy('node_id')
            .execute(),
          booked(),
          db
            .selectFrom('vm_addresses')
            .select(['network_id', (e) => e.fn.countAll<number>().as('n')])
            .groupBy('network_id')
            .execute(),
        ])
      return {
        hosts: await Promise.all(
          nodes.map(async (n) => {
            const { over, ...r } = await room(n.id)
            return {
              nodeId: n.id,
              name: n.name,
              online: isOnline(n.id),
              supported: !isOnline(n.id) || capabilities(n.id).includes('kvm'),
              enabled: !!n.enabled,
              emulation: !!n.emulation,
              report: (n.report ?? {}) as any,
              problems: n.problems ?? [],
              roles: (n.roles ?? ['compute', 'images', 'backups']) as z.infer<typeof vmRole>[],
              talkIp: n.talk_ip ? plain(n.talk_ip) : null,
              talkPort: n.talk_port ?? 8444,
              publicAddress: n.public_address ?? null,
              clusterId: n.cluster_id,
              over,
              naming: namingOf(n.naming),
              onlyTunnel: !!n.only_tunnel,
              tunnels: !isOnline(n.id) || capabilities(n.id).includes('tunnel'),
              tunnel: n.tunnel === null ? null : { gateway: n.gateway },
              vms: Number(vms.find((v) => v.node_id === n.id)?.n ?? 0),
              room: r,
            }
          }),
        ),
        pools: pools.map((p) => ({
          id: p.id,
          nodeId: p.node_id,
          name: p.name,
          mount: p.mount,
          kinds: p.kinds as StorageKind[],
          total: Number(p.total),
          used: Number(p.used),
          promised: disks.get(p.id) ?? 0,
          error: p.error,
        })),
        networks: networks.map((n) => {
          const r = range(n)
          const size =
            r.to - r.from + 1n - (r.gateway !== null && r.gateway >= r.from && r.gateway <= r.to ? 1n : 0n)
          return {
            id: n.id,
            nodeId: n.node_id,
            name: n.name,
            nat: n.nat,
            cidr: n.cidr,
            gateway: n.gateway && plain(n.gateway),
            first: n.first && plain(n.first),
            last: n.last && plain(n.last),
            announce: n.announce,
            tunnelId: n.tunnel_id,
            dns: n.dns,
            used: Number(used.find((u) => u.network_id === n.id)?.n ?? 0),
            size: size > 1_000_000n ? null : Number(size),
          }
        }),
        tunnels: tunnels.map((t) => ({
          id: t.id,
          nodeId: t.node_id,
          number: t.number,
          name: t.name,
          publicKey: t.public_key,
          listenPort: t.listen_port,
          addresses: t.addresses,
          mtu: t.mtu,
          peerPublicKey: t.peer_public_key,
          endpoint: t.endpoint,
          allowedIps: t.allowed_ips,
          keepalive: t.keepalive,
          gatewayNodeId: t.gateway_node_id,
        })),
        clusters: clusters.map((c) => ({
          id: c.id,
          name: c.name,
          checkedAt: c.checked_at,
          links: linksOf(c.links),
        })),
        images: images.map((i) => ({
          id: i.id,
          name: i.name,
          kind: i.kind as 'cloud',
          url: i.url,
          checksum: i.checksum,
          os: i.os,
          username: i.username,
          size: Number(i.size),
          minDisk: Number(i.min_disk),
          enabled: i.enabled,
          files: files
            .filter((f) => f.image_id === i.id)
            .map((f) => ({ poolId: f.pool_id, status: f.status, error: f.error })),
        })),
        domains,
      }
    },
  })

  // ── Nodes ───────────────────────────────────────────────────────────────────
  route('POST /nodes/:nodeId/check', {
    summary: 'Ask a node what it can do',
    policy: manage,
    response: report,
    handler: async ({ actor, params }) => {
      const n = await nodeOf(actor, (params as any).nodeId)
      return checkNode(n.id)
    },
  })
  route('POST /nodes/:nodeId/enable', {
    summary: 'Switch virtual machines on. Missing programs are installed on the node.',
    policy: strict,
    body: z.object({ emulation: z.boolean().default(false) }),
    response: z.object({ jobId: z.string().nullable() }),
    handler: async ({ actor, params, body }) => {
      const n = await nodeOf(actor, (params as any).nodeId)
      if (isOnline(n.id) && !capabilities(n.id).includes('kvm')) throw conflict('daemon_too_old')
      const r = await command(n.id, { case: 'vmCheck', value: {} }, 60_000)
      if (!(r.compatible || (body.emulation && r.emulation))) throw conflict('vm_incompatible')
      if (!r.ready && !r.installable) throw conflict('setup_manual')
      const set = { report: JSON.stringify(r), emulation: body.emulation, enabled: !!r.ready }
      await db
        .insertInto('vm_hosts')
        .values({ node_id: n.id, ...set })
        .onConflict((c) => c.column('node_id').doUpdateSet(set))
        .execute()
      // Something to start with: the data folder as storage, and a private network behind the address of the node.
      const pools = await db
        .selectFrom('vm_pools')
        .select(['id', 'mount', 'kinds'])
        .where('node_id', '=', n.id)
        .orderBy('created_at')
        .execute()
      const data = pools.find((p) => !p.mount)
      if (data && !pools.some((p) => p.kinds.some(isVmKind)))
        await db
          .updateTable('vm_pools')
          .set({ kinds: [...data.kinds, ...vmPoolKind.options] })
          .where('id', '=', data.id)
          .execute()
      if (!(await db.selectFrom('vm_networks').select('id').where('node_id', '=', n.id).executeTakeFirst())) {
        const busy = ((r.addresses ?? []) as { ip: string; prefix: number }[]).map(
          (a) => `${a.ip}/${a.prefix}`,
        )
        for (let i = 99; i < 200; i++) {
          const net = `10.${i}.0.0/22`
          if (busy.some((b) => overlaps(net, b))) continue
          await db
            .insertInto('vm_networks')
            .values({
              id: uuidv7(),
              node_id: n.id,
              name: 'private',
              nat: true,
              cidr: net,
              gateway: `10.${i}.0.1`,
            })
            .execute()
          break
        }
      }
      await audit(actor, {
        action: 'vm.host.enable',
        targetType: 'node',
        targetId: n.id,
        changes: { node: n.name },
      })
      if (r.ready) {
        await push(n.id)
        return { jobId: null }
      }
      return {
        jobId: await enqueue({
          type: 'vm.setup',
          actorId: actor.userId,
          nodeId: n.id,
          concurrencyKey: `vm-host:${n.id}`,
          input: { op: 'setup', label: n.name },
        }),
      }
    },
  })
  route('POST /nodes/:nodeId/disable', {
    summary: 'Switch virtual machines off. Only possible when none is left.',
    policy: strict,
    handler: async ({ actor, params }) => {
      const n = await nodeOf(actor, (params as any).nodeId)
      if (await db.selectFrom('vms').select('id').where('node_id', '=', n.id).limit(1).executeTakeFirst())
        throw conflict('vm_host_in_use')
      await db.updateTable('vm_hosts').set({ enabled: false }).where('node_id', '=', n.id).execute()
      await push(n.id)
      await audit(actor, {
        action: 'vm.host.disable',
        targetType: 'node',
        targetId: n.id,
        changes: { node: n.name },
      })
    },
  })
  route('PATCH /nodes/:nodeId', {
    summary: 'Tasks, talk address, cluster, overallocation and naming of a node',
    policy: manage,
    body: z.object({
      roles: z.array(vmRole).optional(),
      talkIp: ip.nullable().optional(),
      talkPort: z.number().int().min(1).max(65535).optional(),
      clusterId: z.uuid().nullable().optional(),
      over: vmOver.optional(),
      naming: vmNaming.nullable().optional(),
      onlyTunnel: z.boolean().optional(),
    }),
    handler: async ({ actor, params, body: b }) => {
      const n = await nodeOf(actor, (params as any).nodeId)
      const h = await hostRow(n.id)
      if (!h) throw conflict('vm_disabled')
      if (
        b.talkIp &&
        !ipaddr
          .parse(b.talkIp)
          .range()
          .match(/^(unicast|private|uniqueLocal|carrierGradeNat)$/)
      )
        throw invalid('invalid_talk_ip')
      if (b.clusterId !== undefined && b.clusterId !== h.cluster_id) whole(actor)
      // A daemon that does not know the setting would let everything through and say nothing.
      if (b.onlyTunnel && !h.only_tunnel) {
        if (!isOnline(n.id)) throw new ApiError(503, 'node_offline')
        if (!capabilities(n.id).includes('tunnel')) throw conflict('daemon_too_old')
      }
      await db
        .updateTable('vm_hosts')
        .set({
          node_id: n.id,
          ...(b.roles ? { roles: b.roles } : {}),
          ...(b.talkIp !== undefined ? { talk_ip: b.talkIp } : {}),
          ...(b.talkPort ? { talk_port: b.talkPort } : {}),
          ...(b.clusterId !== undefined ? { cluster_id: b.clusterId } : {}),
          ...(b.over ? { over: JSON.stringify(b.over) } : {}),
          ...(b.onlyTunnel !== undefined ? { only_tunnel: b.onlyTunnel } : {}),
          ...(b.naming !== undefined ? { naming: b.naming ? JSON.stringify(b.naming) : null } : {}),
        })
        .where('node_id', '=', n.id)
        .execute()
        .catch((e) => {
          throw isForeignKey(e) ? notFound('cluster') : e
        })
      await push(n.id)
      await audit(actor, {
        action: 'vm.host.update',
        targetType: 'node',
        targetId: n.id,
        changes: { node: n.name, ...b },
      })
    },
  })

  // ── Storage ─────────────────────────────────────────────────────────────────
  route('POST /nodes/:nodeId/pools', {
    summary:
      'Use a mounted disk of a node as storage, format an empty one for it, or take free space from LVM',
    policy: strict,
    status: 201,
    body: z.object({
      name,
      kinds: z.array(vmPoolKind).min(1),
      mount: z.string().min(1).max(400).optional(),
      device: z.string().min(1).max(200).optional(),
    }),
    response: z.object({ jobId: z.string().nullable() }),
    handler: async ({ actor, params, body: b }) => {
      const n = await nodeOf(actor, (params as any).nodeId)
      if (!(await hostRow(n.id))?.enabled) throw conflict('vm_disabled')
      return addStorage(actor, n, b)
    },
  })
  const poolOf = async (actor: Actor, params: unknown) => {
    const p = await db
      .selectFrom('vm_pools')
      .selectAll()
      .where('id', '=', (params as any).poolId)
      .executeTakeFirst()
    if (!p) throw notFound('pool')
    await nodeOf(actor, p.node_id)
    return p
  }
  route('PATCH /pools/:poolId', {
    summary: 'Change what a storage is used for by virtual machines',
    policy: manage,
    body: z.object({ name: name.optional(), kinds: z.array(vmPoolKind).optional() }),
    handler: async ({ actor, params, body }) => {
      const p = await poolOf(actor, params)
      // What it keeps for servers is decided on the page of the node.
      const rest = p.kinds.filter((k) => !isVmKind(k)) as StorageKind[]
      await changeStorage(actor, p, {
        ...body,
        ...(body.kinds ? { kinds: [...rest, ...body.kinds] } : {}),
      })
    },
  })
  route('DELETE /pools/:poolId', {
    summary: 'Stop using a storage for virtual machines. Its files stay on the node.',
    policy: strict,
    handler: async ({ actor, params }) => {
      const p = await poolOf(actor, params)
      const rest = p.kinds.filter((k) => !isVmKind(k)) as StorageKind[]
      if (p.mount && !rest.length) return removeStorage(actor, p)
      // Servers still need it.
      for (const t of ['vm_disks', 'vm_backups'] as const)
        if (await db.selectFrom(t).select('id').where('pool_id', '=', p.id).limit(1).executeTakeFirst())
          throw conflict('in_use')
      await changeStorage(actor, p, { kinds: rest })
    },
  })

  // ── Networks ────────────────────────────────────────────────────────────────
  const networkBody = z.object({
    name,
    nat: z.boolean().default(false),
    cidr: cidr.transform((v) => {
      const [a, bits] = ipaddr.parseCIDR(v)
      const base =
        a.kind() === 'ipv4' ? ipaddr.IPv4.networkAddressFromCIDR(v) : ipaddr.IPv6.networkAddressFromCIDR(v)
      return `${base}/${bits}`
    }),
    gateway: ip.nullable().default(null),
    first: ip.nullable().default(null),
    last: ip.nullable().default(null),
    /** The provider expects the addresses directly at the network card of the node. */
    announce: z.boolean().default(false),
    tunnelId: z.uuid().nullable().default(null),
    dns: z.array(ip).max(4).default([]),
  })
  async function checkNetwork(nodeId: string, b: z.output<typeof networkBody>, except?: string) {
    const v6 = b.cidr.includes(':')
    const bits = Number(b.cidr.split('/')[1])
    if (bits < (v6 ? 32 : 16)) throw invalid('network_too_large')
    if (b.nat && (v6 || ipaddr.parse(plain(b.cidr)).range() !== 'private')) throw invalid('nat_needs_private')
    for (const x of [b.gateway, b.first, b.last])
      if (x && !contains(b.cidr, x)) throw invalid('address_not_in_network')
    if (b.tunnelId) {
      const t = await db
        .selectFrom('vm_tunnels')
        .select(['addresses', 'gateway_node_id'])
        .where('id', '=', b.tunnelId)
        .where('node_id', '=', nodeId)
        .executeTakeFirst()
      if (!t) throw notFound('tunnel')
      // Machines share the address of the tunnel. One to another node carries whole networks and has none.
      if (b.nat && (t.gateway_node_id || !t.addresses.some((a) => !a.includes(':'))))
        throw invalid('nat_needs_address')
      if (b.nat && isOnline(nodeId) && !capabilities(nodeId).includes('tunnel'))
        throw conflict('daemon_too_old')
    }
    // The same public address on two nodes can never work. Private ones are only seen by their own node.
    for (const o of await db
      .selectFrom('vm_networks')
      .select(['id', 'name', 'cidr', 'nat', 'node_id'])
      .$if(!!except, (q) => q.where('id', '!=', except!))
      .execute())
      if ((o.node_id === nodeId || (!o.nat && !b.nat)) && overlaps(o.cidr, b.cidr))
        throw conflict('network_overlaps', { network: o.name })
    const h = await hostRow(nodeId)
    for (const a of ((h?.report as any)?.addresses ?? []) as { ip: string; prefix: number }[])
      if (contains(b.cidr, a.ip) && bits !== (v6 ? 128 : 32) && b.nat)
        throw conflict('network_overlaps', { network: a.ip })
    // Without a gateway the first address is used, which only makes sense when there is room for one.
    const gateway =
      v6 || bits >= 31
        ? null
        : (b.gateway ??
          ipaddr
            .fromByteArray(
              ipaddr
                .parse(plain(b.cidr))
                .toByteArray()
                .map((x, i) => (i === 3 ? x + 1 : x)),
            )
            .toString())
    return {
      name: b.name,
      nat: b.nat,
      cidr: b.cidr,
      gateway,
      first: b.first,
      last: b.last,
      announce: b.announce && !b.nat,
      tunnel_id: b.tunnelId,
      dns: b.dns,
    }
  }
  route('POST /nodes/:nodeId/networks', {
    summary: 'Add addresses for virtual machines',
    policy: manage,
    status: 201,
    body: networkBody,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, params, body: b }) => {
      const n = await nodeOf(actor, (params as any).nodeId)
      if (!(await hostRow(n.id))) throw conflict('vm_disabled')
      const id = uuidv7()
      const row = await checkNetwork(n.id, b)
      await db
        .insertInto('vm_networks')
        .values({ id, node_id: n.id, ...row })
        .execute()
        .catch(taken)
      await pushAll(n.id)
      await audit(actor, {
        action: 'vm.network.create',
        targetType: 'node',
        targetId: n.id,
        changes: { node: n.name, name: b.name, cidr: b.cidr },
      })
      return { id }
    },
  })
  const networkOf = async (actor: Actor, params: unknown) => {
    const x = await db
      .selectFrom('vm_networks')
      .selectAll()
      .where('id', '=', (params as any).networkId)
      .executeTakeFirst()
    if (!x) throw notFound('network')
    await nodeOf(actor, x.node_id)
    return x
  }
  route('PUT /networks/:networkId', {
    summary: 'Change a network. Its range is fixed while machines use it.',
    policy: manage,
    body: networkBody,
    handler: async ({ actor, params, body: b }) => {
      const x = await networkOf(actor, params)
      const row = await checkNetwork(x.node_id, b, x.id)
      const used = await db
        .selectFrom('vm_addresses')
        .select('id')
        .where('network_id', '=', x.id)
        .limit(1)
        .executeTakeFirst()
      if (
        used &&
        (row.cidr !== x.cidr ||
          row.nat !== x.nat ||
          (row.gateway ?? null) !== (x.gateway && plain(x.gateway)))
      )
        throw conflict('in_use')
      await db.updateTable('vm_networks').set(row).where('id', '=', x.id).execute().catch(taken)
      await pushAll(x.node_id)
      await audit(actor, {
        action: 'vm.network.update',
        targetType: 'node',
        targetId: x.node_id,
        changes: { name: b.name, cidr: b.cidr },
      })
    },
  })
  route('DELETE /networks/:networkId', {
    summary: 'Remove a network that no machine uses',
    policy: manage,
    handler: async ({ actor, params }) => {
      const x = await networkOf(actor, params)
      await db.deleteFrom('vm_networks').where('id', '=', x.id).execute().catch(taken)
      await pushAll(x.node_id)
      await audit(actor, {
        action: 'vm.network.delete',
        targetType: 'node',
        targetId: x.node_id,
        changes: { name: x.name },
      })
    },
  })

  // ── WireGuard ───────────────────────────────────────────────────────────────
  const tunnelBody = z.object({
    name,
    /** Empty: a new key is made, or the old one stays. */
    privateKey: wgKey.optional(),
    listenPort: z.number().int().min(0).max(65535).default(0),
    addresses: z
      .array(z.union([cidr, ip]))
      .max(8)
      .default([]),
    mtu: z.number().int().min(1280).max(9000).default(1420),
    peerPublicKey: z.union([wgKey, z.literal('')]).default(''),
    presharedKey: wgKey.optional(),
    endpoint: z
      .string()
      .max(255)
      .regex(/^$|^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):\d{1,5}$/)
      .default(''),
    allowedIps: z.array(cidr).max(100).default(['0.0.0.0/0', '::/0']),
    keepalive: z.number().int().min(0).max(65535).default(25),
    /** Another node of this panel that has the addresses. Both ends are then set up by the panel. */
    gatewayNodeId: z.uuid().nullable().default(null),
  })
  const seal = (id: string, field: string, v: string) => encrypt(v, `vm_tunnels:${field}:${id}`)
  route('POST /nodes/:nodeId/tunnels', {
    summary: 'Connect a node by WireGuard to the place its addresses come from',
    policy: strict,
    status: 201,
    body: tunnelBody,
    response: z.object({ id: z.string(), publicKey: z.string() }),
    handler: async ({ actor, params, body: b }) => {
      const n = await nodeOf(actor, (params as any).nodeId)
      const h = await hostRow(n.id)
      if (!h?.enabled) throw conflict('vm_disabled')
      if (!(h.report as any)?.wireguard) {
        // The node may have it by now, or a newer daemon that installs it when the tunnel is built.
        const r = await command(n.id, { case: 'vmCheck', value: {} }, 60_000)
        await db
          .updateTable('vm_hosts')
          .set({ report: JSON.stringify(r) })
          .where('node_id', '=', n.id)
          .execute()
        if (!r.wireguard) throw conflict('wireguard_missing')
      }
      const id = uuidv7()
      const own = b.privateKey ? { privateKey: b.privateKey, publicKey: wgPublic(b.privateKey) } : wgKeys()
      let gate: { key: string; pub: string; port: number } | null = null
      if (b.gatewayNodeId) {
        const g = await nodeOf(actor, b.gatewayNodeId)
        if (g.id === n.id) throw invalid('same_node')
        const gh = await hostRow(g.id)
        if (!gh?.enabled) throw conflict('vm_disabled')
        const k = wgKeys()
        const last = await db
          .selectFrom('vm_tunnels')
          .select((e) => e.fn.max('gateway_port').as('p'))
          .where('gateway_node_id', '=', g.id)
          .executeTakeFirst()
        gate = {
          key: seal(id, 'gateway_key', k.privateKey),
          pub: k.publicKey,
          port: Math.max(51_819, last?.p ?? 0) + 1,
        }
      }
      await db
        .insertInto('vm_tunnels')
        .values({
          id,
          node_id: n.id,
          name: b.name,
          private_key_enc: seal(id, 'private_key', own.privateKey),
          public_key: own.publicKey,
          listen_port: b.listenPort,
          addresses: b.addresses,
          mtu: b.mtu,
          peer_public_key: gate?.pub ?? b.peerPublicKey,
          preshared_key_enc: b.presharedKey ? seal(id, 'preshared_key', b.presharedKey) : null,
          endpoint: b.endpoint,
          allowed_ips: gate ? ['0.0.0.0/0', '::/0'] : b.allowedIps,
          keepalive: b.keepalive,
          gateway_node_id: b.gatewayNodeId,
          gateway_key_enc: gate?.key ?? null,
          gateway_port: gate?.port ?? null,
        })
        .execute()
        .catch(taken)
      await pushAll(n.id)
      await audit(actor, {
        action: 'vm.tunnel.create',
        targetType: 'node',
        targetId: n.id,
        changes: { node: n.name, name: b.name },
      })
      return { id, publicKey: own.publicKey }
    },
  })
  const tunnelOf = async (actor: Actor, params: unknown) => {
    const x = await db
      .selectFrom('vm_tunnels')
      .selectAll()
      .where('id', '=', (params as any).tunnelId)
      .executeTakeFirst()
    if (!x) throw notFound('tunnel')
    await nodeOf(actor, x.node_id)
    return x
  }
  route('PUT /tunnels/:tunnelId', {
    summary: 'Change a tunnel',
    policy: strict,
    body: tunnelBody.omit({ gatewayNodeId: true }),
    handler: async ({ actor, params, body: b }) => {
      const x = await tunnelOf(actor, params)
      const other = !x.gateway_node_id
      await db
        .updateTable('vm_tunnels')
        .set({
          name: b.name,
          listen_port: b.listenPort,
          addresses: b.addresses,
          mtu: b.mtu,
          keepalive: b.keepalive,
          ...(b.privateKey
            ? { private_key_enc: seal(x.id, 'private_key', b.privateKey), public_key: wgPublic(b.privateKey) }
            : {}),
          ...(b.presharedKey ? { preshared_key_enc: seal(x.id, 'preshared_key', b.presharedKey) } : {}),
          ...(other
            ? { peer_public_key: b.peerPublicKey, endpoint: b.endpoint, allowed_ips: b.allowedIps }
            : {}),
        })
        .where('id', '=', x.id)
        .execute()
        .catch(taken)
      await pushAll(x.node_id)
      await audit(actor, {
        action: 'vm.tunnel.update',
        targetType: 'node',
        targetId: x.node_id,
        changes: { name: b.name },
      })
    },
  })
  route('DELETE /tunnels/:tunnelId', {
    summary: 'Remove a tunnel that no network uses',
    policy: strict,
    handler: async ({ actor, params }) => {
      const x = await tunnelOf(actor, params)
      await db.deleteFrom('vm_tunnels').where('id', '=', x.id).execute().catch(taken)
      await push(x.node_id)
      if (x.gateway_node_id) await push(x.gateway_node_id)
      await audit(actor, {
        action: 'vm.tunnel.delete',
        targetType: 'node',
        targetId: x.node_id,
        changes: { name: x.name },
      })
    },
  })

  // ── Images ──────────────────────────────────────────────────────────────────
  const imageBody = z.object({
    name: z.string().trim().min(1).max(100),
    kind: z.enum(['cloud', 'iso']),
    url: z.url({ protocol: /^https?$/ }).max(2000),
    checksum: z
      .string()
      .regex(/^$|^[0-9a-fA-F]{64}$|^[0-9a-fA-F]{128}$/)
      .default(''),
    os: z.string().max(30).default(''),
    username: z.string().max(32).default(''),
    minDisk: z.number().int().min(0).default(0),
    enabled: z.boolean().default(true),
  })
  const row = (b: z.output<typeof imageBody>) => ({
    name: b.name,
    kind: b.kind,
    url: b.url,
    checksum: b.checksum.toLowerCase(),
    os: b.os,
    username: b.username,
    min_disk: b.minDisk,
    enabled: b.enabled,
  })
  route('GET /catalogue', {
    summary: 'Systems that are ready to be added',
    policy: read,
    response: z.array(
      z.object({
        name: z.string(),
        os: z.string(),
        username: z.string(),
        minDisk: z.number(),
        url: z.string(),
      }),
    ),
    handler: () => catalogue,
  })
  route('POST /images', {
    summary: 'Add an image. Nodes load it when they need it.',
    policy: manage,
    status: 201,
    body: imageBody,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body: b }) => {
      whole(actor)
      const id = uuidv7()
      await db
        .insertInto('vm_images')
        .values({ id, ...row(b) })
        .execute()
        .catch(taken)
      await audit(actor, {
        action: 'vm.image.create',
        targetType: 'vm-image',
        targetId: id,
        changes: { name: b.name, url: b.url },
      })
      return { id }
    },
  })
  route('PUT /images/:imageId', {
    summary: 'Change an image. A new address is loaded again.',
    policy: manage,
    body: imageBody,
    handler: async ({ actor, params, body: b }) => {
      whole(actor)
      const id = (params as any).imageId
      const old = await db.selectFrom('vm_images').selectAll().where('id', '=', id).executeTakeFirst()
      if (!old) throw notFound('image')
      if (old.url !== b.url || old.checksum !== b.checksum.toLowerCase()) await dropFiles(actor, id, old.name)
      await db.updateTable('vm_images').set(row(b)).where('id', '=', id).execute().catch(taken)
      await audit(actor, {
        action: 'vm.image.update',
        targetType: 'vm-image',
        targetId: id,
        changes: { name: b.name, url: b.url },
      })
    },
  })
  /** The copies on the nodes. Installed machines do not need them, inserted disks do. */
  async function dropFiles(actor: Actor, id: string, label: string, poolId?: string) {
    if (await db.selectFrom('vms').select('id').where('iso_image_id', '=', id).limit(1).executeTakeFirst())
      throw conflict('in_use')
    const files = await db
      .selectFrom('vm_image_files as f')
      .innerJoin('vm_pools as p', 'p.id', 'f.pool_id')
      .select(['f.pool_id', 'p.node_id', 'f.status'])
      .where('image_id', '=', id)
      .$if(!!poolId, (q) => q.where('f.pool_id', '=', poolId!))
      .execute()
    for (const f of files) {
      if (f.status === 'ready')
        await enqueue({
          type: 'vm.task',
          actorId: actor.userId,
          nodeId: f.node_id,
          input: { op: 'delete', label, files: [{ to: { poolId: f.pool_id, kind: 'images', name: id } }] },
        })
      await db
        .deleteFrom('vm_image_files')
        .where('image_id', '=', id)
        .where('pool_id', '=', f.pool_id)
        .execute()
    }
  }
  route('DELETE /images/:imageId', {
    summary: 'Remove an image from the panel and all nodes',
    policy: manage,
    handler: async ({ actor, params }) => {
      whole(actor)
      const id = (params as any).imageId
      const i = await db.selectFrom('vm_images').selectAll().where('id', '=', id).executeTakeFirst()
      if (!i) throw notFound('image')
      await dropFiles(actor, id, i.name)
      await db.deleteFrom('vm_images').where('id', '=', id).execute()
      await audit(actor, {
        action: 'vm.image.delete',
        targetType: 'vm-image',
        targetId: id,
        changes: { name: i.name },
      })
    },
  })
  route('POST /images/:imageId/load', {
    summary: 'Load an image to a node in advance. With `fresh` an old copy is replaced.',
    policy: manage,
    body: z.object({ nodeId: z.uuid(), fresh: z.boolean().default(false) }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, params, body: b }) => {
      const n = await nodeOf(actor, b.nodeId)
      if (!isOnline(n.id)) throw new ApiError(503, 'node_offline')
      const i = await db
        .selectFrom('vm_images')
        .selectAll()
        .where('id', '=', (params as any).imageId)
        .executeTakeFirst()
      if (!i) throw notFound('image')
      if (b.fresh)
        await db
          .deleteFrom('vm_image_files')
          .where('image_id', '=', i.id)
          .where('pool_id', 'in', db.selectFrom('vm_pools').select('id').where('node_id', '=', n.id))
          .execute()
      return {
        jobId: await enqueue({
          type: 'vm.image',
          actorId: actor.userId,
          nodeId: n.id,
          input: { imageId: i.id, label: i.name },
        }),
      }
    },
  })

  // ── Clusters ────────────────────────────────────────────────────────────────
  route('POST /clusters', {
    summary: 'Create a cluster',
    policy: manage,
    status: 201,
    body: z.object({ name }),
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body }) => {
      whole(actor)
      const id = uuidv7()
      await db.insertInto('vm_clusters').values({ id, name: body.name }).execute().catch(taken)
      await audit(actor, {
        action: 'vm.cluster.create',
        targetType: 'vm-cluster',
        targetId: id,
        changes: body,
      })
      return { id }
    },
  })
  route('DELETE /clusters/:clusterId', {
    summary: 'Dissolve a cluster. Nodes and machines stay as they are.',
    policy: manage,
    handler: async ({ actor, params }) => {
      whole(actor)
      const r = await db
        .deleteFrom('vm_clusters')
        .where('id', '=', (params as any).clusterId)
        .returning(['id', 'name'])
        .executeTakeFirst()
      if (!r) throw notFound('cluster')
      await audit(actor, {
        action: 'vm.cluster.delete',
        targetType: 'vm-cluster',
        targetId: r.id,
        changes: { name: r.name },
      })
    },
  })
  route('POST /clusters/:clusterId/check', {
    summary: 'Test every connection between the nodes of a cluster',
    policy: manage,
    response: z.array(link),
    handler: async ({ params }) => {
      if (
        !(await db
          .selectFrom('vm_clusters')
          .select('id')
          .where('id', '=', (params as any).clusterId)
          .executeTakeFirst())
      )
        throw notFound('cluster')
      return checkCluster((params as any).clusterId)
    },
  })
}

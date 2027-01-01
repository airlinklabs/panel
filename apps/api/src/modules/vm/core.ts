import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { vmFirewall, vmLimits, vmNaming, vmOver } from '@airlink/schemas'
import ipaddr from 'ipaddr.js'
import { sql } from 'kysely'
import { bus } from '../../core/bus.ts'
import { decrypt, uuidv7 } from '../../core/crypto.ts'
import { ApiError, conflict, notFound } from '../../core/errors.ts'
import { capabilities, command, isOnline, nodeToken, onConnect, onNode } from '../../core/gateway.ts'
import { type Actor, askAssistantGate, canAdmin } from '../../core/policy.ts'
import { lockPorts, publicAddress } from '../../core/tunnel.ts'
import { type Db, db } from '../../db/index.ts'
import { networkNow, onTrafficChange, recordTraffic, trafficOf } from '../traffic.ts'
import { addressing, cloudInit, type StoredCloud } from './cloudinit.ts'

export const cidrOf = (v: string) => (v.includes('/') ? v : `${v}/${v.includes(':') ? 128 : 32}`)
export const plain = (ip: string) => ip.split('/')[0]!

// ── Who may do what ───────────────────────────────────────────────────────────
export const getVm = (id: string, trx: Db = db) =>
  trx
    .selectFrom('vms')
    .innerJoin('nodes', 'nodes.id', 'vms.node_id')
    .selectAll('vms')
    .select(['nodes.name as node_name', 'nodes.location_id', publicAddress().as('node_address')])
    .where('vms.id', '=', id)
    .executeTakeFirst()
export type VmRow = NonNullable<Awaited<ReturnType<typeof getVm>>>
/**
 * Scope of the key of the desktop app: reach the own machines, but not change, reinstall or delete them.
 * It is not in the list of permissions, so nobody can put it into other keys.
 */
export const VM_CONNECT = 'vms.connect'
export interface VmAccess {
  vm: VmRow
  /** Holds the administrator's right for this machine, not only its ownership. */
  admin: boolean
}
export async function vmAccess(
  a: Actor,
  id: string,
): Promise<(VmAccess & { read: boolean; connect: boolean }) | null> {
  const vm = await getVm(id)
  if (!vm) return null
  const where = { nodeId: vm.node_id, locationId: vm.location_id }
  const admin = canAdmin(a, 'admin.vms.manage', where)
  // Keys with limited scopes reach machines through ownership only to connect.
  const owner = vm.owner_id === a.userId && a.scopes === null
  const connect = vm.owner_id === a.userId && !!a.scopes?.has(VM_CONNECT)
  if (!admin && !owner && !connect && !canAdmin(a, 'admin.vms.read', where)) return null
  return { vm, admin, read: !admin && !owner, connect }
}
export async function requireVm(
  a: Actor,
  id: string,
  need: 'read' | 'connect' | 'use' | 'admin' = 'use',
): Promise<VmAccess> {
  const x = await vmAccess(a, id)
  if (!x) throw notFound('vm')
  if (a.assistant && !x.admin && !limitsOf(x.vm.limits).assistant) throw new ApiError(403, 'assistant_off')
  if (a.assistant)
    await askAssistantGate({ id: x.vm.id, node_id: x.vm.node_id, image_version_id: null }, null)
  if (need === 'admin' && !x.admin) throw new ApiError(403, 'forbidden', { permission: 'admin.vms.manage' })
  if (need === 'use' || need === 'connect') {
    if (x.read && !(need === 'connect' && x.connect))
      throw new ApiError(403, 'forbidden', { permission: 'admin.vms.manage' })
    if (x.vm.suspended_at && !x.admin)
      throw new ApiError(403, 'vm_suspended', { reason: x.vm.suspend_reason })
  }
  return x
}
/** Nothing may change while disks are being written. */
export function assertIdle(vm: VmRow) {
  if (vm.status !== 'ready' && vm.status !== 'failed') throw conflict('vm_busy')
}

// ── WireGuard keys ────────────────────────────────────────────────────────────
export function wgKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('x25519')
  const raw = (v: string) => Buffer.from(v, 'base64url').toString('base64')
  return {
    privateKey: raw(privateKey.export({ format: 'jwk' }).d!),
    publicKey: raw(publicKey.export({ format: 'jwk' }).x!),
  }
}
export function wgPublic(privateKey: string) {
  const der = Buffer.concat([
    Buffer.from('302e020100300506032b656e04220420', 'hex'),
    Buffer.from(privateKey, 'base64'),
  ])
  const k = createPublicKey(createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }))
  return Buffer.from(k.export({ format: 'jwk' }).x!, 'base64url').toString('base64')
}

// ── The wanted state of a node ────────────────────────────────────────────────
export const hostRow = (nodeId: string) =>
  db.selectFrom('vm_hosts').selectAll().where('node_id', '=', nodeId).executeTakeFirst()
export async function requireHost(nodeId: string) {
  const h = await hostRow(nodeId)
  if (!h?.enabled) throw conflict('vm_disabled')
  return h
}
const big = (v: unknown) => BigInt(Math.round(Number(v ?? 0)))

async function hostState(nodeId: string) {
  const h = await hostRow(nodeId)
  if (!h) return null
  const [pools, networks, own, through] = await Promise.all([
    db.selectFrom('vm_pools').selectAll().where('node_id', '=', nodeId).execute(),
    db.selectFrom('vm_networks').selectAll().where('node_id', '=', nodeId).execute(),
    db
      .selectFrom('vm_tunnels as t')
      .leftJoin('nodes as g', 'g.id', 't.gateway_node_id')
      .selectAll('t')
      .select('g.address as gateway_address')
      .where('t.node_id', '=', nodeId)
      .execute(),
    // Tunnels of other nodes that end here, because this node has the addresses.
    db.selectFrom('vm_tunnels').selectAll().where('gateway_node_id', '=', nodeId).execute(),
  ])
  const behind = through.length
    ? await db
        .selectFrom('vm_networks')
        .selectAll()
        .where(
          'tunnel_id',
          'in',
          through.map((t) => t.id),
        )
        .execute()
    : []
  // Whoever has the uplink answers for the addresses: this node, or the gateway at the end of the tunnel.
  const loud = [
    ...networks.filter((n) => n.announce && !n.tunnel_id),
    ...behind.filter((n) => n.announce),
  ].map((n) => n.id)
  const announce = loud.length
    ? await db.selectFrom('vm_addresses').select('ip').where('network_id', 'in', loud).execute()
    : []
  const used = own.length
    ? await db
        .selectFrom('vm_addresses as a')
        .innerJoin('vm_networks as n', 'n.id', 'a.network_id')
        .select(['a.ip', 'n.tunnel_id'])
        .where('n.node_id', '=', nodeId)
        .where('n.tunnel_id', 'is not', null)
        .execute()
    : []
  /** Many providers give a single address. When a machine has it, the node itself must not use it. */
  const free = (t: { id: string; addresses: string[] }) =>
    t.addresses.filter(
      (a) =>
        !used.some(
          (u) =>
            u.tunnel_id === t.id &&
            toBig(plain(u.ip)) === toBig(plain(a)) &&
            u.ip.includes(':') === a.includes(':'),
        ),
    )
  const key = (id: string, field: string, v: string) => decrypt(v, `vm_tunnels:${field}:${id}`)
  return {
    host: {
      enabled: h.enabled,
      onlyTunnel: h.only_tunnel,
      allowEmulation: h.emulation,
      talkIp: h.talk_ip ? plain(h.talk_ip) : '',
      talkPort: h.talk_port,
      pools: pools.map((p) => ({ id: p.id, mount: p.mount })),
      networks: networks.map((n) => ({
        number: n.number,
        nat: n.nat,
        cidr: n.cidr,
        tunnel: own.find((t) => t.id === n.tunnel_id)?.number ?? 0,
      })),
      tunnels: [
        ...own.map((t) => ({
          number: t.number,
          privateKey: key(t.id, 'private_key', t.private_key_enc),
          listenPort: t.listen_port,
          addresses: free(t),
          mtu: t.mtu,
          peers: t.peer_public_key
            ? [
                {
                  publicKey: t.peer_public_key,
                  presharedKey: t.preshared_key_enc ? key(t.id, 'preshared_key', t.preshared_key_enc) : '',
                  endpoint:
                    t.gateway_node_id && t.gateway_address
                      ? `${t.gateway_address.includes(':') ? `[${t.gateway_address}]` : t.gateway_address}:${t.gateway_port}`
                      : t.endpoint,
                  allowedIps: t.allowed_ips,
                  keepalive: t.keepalive,
                },
              ]
            : [],
          routes: [],
        })),
        ...through.map((t) => {
          const nets = behind.filter((n) => n.tunnel_id === t.id).map((n) => n.cidr)
          return {
            number: t.number,
            privateKey: key(t.id, 'gateway_key', t.gateway_key_enc!),
            listenPort: t.gateway_port ?? 0,
            addresses: [],
            mtu: t.mtu,
            peers: [
              {
                publicKey: t.public_key,
                presharedKey: t.preshared_key_enc ? key(t.id, 'preshared_key', t.preshared_key_enc) : '',
                endpoint: '',
                allowedIps: nets,
                keepalive: 0,
              },
            ],
            routes: nets,
          }
        }),
      ],
      announce: announce.map((a) => plain(a.ip)),
    },
    networks,
  }
}
const slug = (v: string) =>
  v
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'vm'

export { slug }

export async function vmParts(ids: string[]) {
  if (!ids.length) return { disks: [], addresses: [], forwards: [], names: [] }
  const [disks, addresses, forwards, names] = await Promise.all([
    db.selectFrom('vm_disks').selectAll().where('vm_id', 'in', ids).orderBy('position').execute(),
    db
      .selectFrom('vm_addresses as a')
      .innerJoin('vm_networks as n', 'n.id', 'a.network_id')
      .selectAll('a')
      .select(['n.cidr', 'n.gateway', 'n.nat', 'n.name as network', 'n.dns'])
      .where('a.vm_id', 'in', ids)
      .orderBy(sql`family(a.ip)`)
      .execute(),
    db.selectFrom('vm_forwards').selectAll().where('vm_id', 'in', ids).orderBy('port').execute(),
    db
      .selectFrom('vm_names as x')
      .innerJoin('dns_domains as d', 'd.id', 'x.domain_id')
      .selectAll('x')
      .select('d.name as domain')
      .where('x.vm_id', 'in', ids)
      .execute(),
  ])
  return { disks, addresses, forwards, names }
}
export const usesOf = (v: unknown) => v as { protocol: 'tcp' | 'udp'; port: number }[]
export const cloudOf = (vm: { id: string; cloud_enc: string | null }): StoredCloud | null =>
  vm.cloud_enc ? JSON.parse(decrypt(vm.cloud_enc, `vms:cloud:${vm.id}`)) : null
const resolvers = { v4: ['1.1.1.1', '9.9.9.9'], v6: ['2606:4700:4700::1111', '2620:fe::fe'] }

export async function buildVms(nodeId: string) {
  const h = await hostState(nodeId)
  if (!h) return null
  const vms = await db
    .selectFrom('vms')
    .leftJoin('vm_images as i', 'i.id', 'vms.image_id')
    .selectAll('vms')
    .select('i.os')
    .where('node_id', '=', nodeId)
    .where('status', '!=', 'deleting')
    .execute()
  const ids = vms.map((v) => v.id)
  const [parts, traffic] = await Promise.all([vmParts(ids), trafficOf(ids)])
  return {
    host: h.host,
    vms: vms.map((v) => {
      const mine = <T extends { vm_id: string }>(l: T[]) => l.filter((x) => x.vm_id === v.id)
      const addresses = mine(parts.addresses).map((a) => ({
        ip: plain(a.ip),
        cidr: a.cidr,
        gateway: a.gateway ? plain(a.gateway) : null,
        dns: a.dns,
      }))
      const name = mine(parts.names)[0]
      const fw = vmFirewall.parse(v.firewall)
      const own = [...new Set(addresses.flatMap((a) => a.dns))]
      const cloud = cloudOf(v)
      const seed = cloud
        ? cloudInit({
            id: v.id,
            revision: v.cloud_revision,
            hostname: slug(v.name),
            fqdn: name ? `${name.name}.${name.domain}` : null,
            os: v.os ?? '',
            mac: v.mac,
            cloud,
            addresses: addresses.map((a) => ({ ...a, gateway: a.gateway ?? '' })),
            dns: own.length
              ? own
              : [
                  ...(addresses.some((a) => !a.ip.includes(':')) ? resolvers.v4 : []),
                  ...(addresses.some((a) => a.ip.includes(':')) ? resolvers.v6 : []),
                ],
          })
        : { meta: '', user: '', network: '' }
      const uses = name ? usesOf(name.uses) : []
      return {
        id: v.id,
        number: v.number,
        name: v.name,
        vcpus: v.vcpus,
        memory: big(v.memory),
        cpuPercent: v.cpu_percent,
        ...networkNow(v.traffic, traffic.get(v.id), Number(v.network_bps)),
        mac: v.mac,
        disks: mine(parts.disks).map((d) => ({ id: d.id, poolId: d.pool_id, size: big(d.size) })),
        addresses: addresses.map((a) => ({
          ip: a.ip,
          gateway: addressing(a.ip, a.cidr, a.gateway).gateway,
        })),
        forwards: mine(parts.forwards).map((f) => ({ protocol: f.protocol, port: f.port, target: f.target })),
        firewall: {
          denyIn: fw.denyIn,
          denyOut: fw.denyOut,
          blockMail: fw.blockMail,
          rules: fw.rules.map(({ note: _, ...r }) => r),
          onlyOpen: !!name?.locked && uses.length > 0,
          open: uses,
        },
        uefi: v.uefi,
        iso: v.iso_image_id && v.iso_pool_id ? { id: v.iso_image_id, poolId: v.iso_pool_id } : undefined,
        bootIso: v.boot_iso,
        metaData: seed.meta,
        userData: seed.user,
        networkConfig: seed.network,
        suspended: !!v.suspended_at,
      }
    }),
  }
}
/** Sends the wanted state and waits until the node has it. Offline nodes get it when they connect. */
export async function push(nodeId: string) {
  if (!isOnline(nodeId) || !capabilities(nodeId).includes('kvm')) return false
  const value = await buildVms(nodeId)
  if (!value) return false
  await command(nodeId, { case: 'syncVms', value })
  return true
}
/** Also reaches the node at the other end of a tunnel. */
export async function pushAll(nodeId: string) {
  const ends = await db
    .selectFrom('vm_tunnels')
    .select(['node_id', 'gateway_node_id'])
    .where((e) => e.or([e('node_id', '=', nodeId), e('gateway_node_id', '=', nodeId)]))
    .execute()
  const all = new Set([nodeId, ...ends.flatMap((t) => [t.node_id, t.gateway_node_id])])
  await Promise.all([...all].filter((n): n is string => !!n).map((n) => push(n).catch(() => false)))
}
onConnect(async (nodeId) => void (await push(nodeId)))
onTrafficChange('vm', async (id) => {
  const v = await db.selectFrom('vms').select('node_id').where('id', '=', id).executeTakeFirst()
  if (v) await push(v.node_id)
})

// ── What nodes report ─────────────────────────────────────────────────────────
const safe = (n: unknown) => {
  const v = Number(n)
  return Number.isFinite(v) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, v)) : 0
}
const states = ['offline', 'starting', 'running', 'stopping']
const stored = new Map<string, number>()
onNode('vmReport', async (nodeId, r) => {
  const mine = new Map(
    (await db.selectFrom('vms').select(['id', 'state']).where('node_id', '=', nodeId).execute()).map((v) => [
      v.id,
      v.state,
    ]),
  )
  const at = new Date()
  const keep = Date.now() - (stored.get(nodeId) ?? 0) > 29_000
  if (keep) stored.set(nodeId, Date.now())
  for (const v of r.vms) {
    if (!mine.has(v.id) || !states.includes(v.state)) continue
    const stat = {
      cpu: Math.min(1e6, safe(v.cpuPercent)),
      memory: safe(v.memory),
      disk: safe(v.disk),
      netRx: safe(v.netRx),
      netTx: safe(v.netTx),
      uptime: safe(v.uptimeSeconds),
      error: v.error.slice(0, 1000).replaceAll('\0', ''),
    }
    await db
      .updateTable('vms')
      .set({ state: v.state, stat: JSON.stringify(stat) })
      .where('id', '=', v.id)
      .execute()
    bus.live({ topic: `vm:${v.id}`, type: 'vm', data: { id: v.id, state: v.state, stat } })
    if (mine.get(v.id) !== v.state) {
      bus.live({ topic: 'admin', type: 'vm.state', data: { id: v.id, state: v.state } })
      bus.emit('vm.state', { vmId: v.id, state: v.state, previous: mine.get(v.id)! })
    }
    if (keep && v.state !== 'offline')
      await db
        .insertInto('metrics_raw')
        .values({
          subject_id: v.id,
          kind: 'vm',
          at,
          cpu: stat.cpu,
          mem: stat.memory,
          disk: stat.disk,
          net_rx: stat.netRx,
          net_tx: stat.netTx,
        })
        .onConflict((c) => c.doNothing())
        .execute()
  }
  // Older daemons do not count.
  if (capabilities(nodeId).includes('traffic'))
    await recordTraffic(
      'vm',
      r.vms.filter((v) => mine.has(v.id)).map((v) => ({ id: v.id, rx: v.totalRx, tx: v.totalTx })),
    )
  for (const p of r.pools)
    if (/^[0-9a-f-]{36}$/.test(p.id))
      await db
        .updateTable('vm_pools')
        .set({ total: safe(p.total), used: safe(p.used), error: p.error.slice(0, 300) || null })
        .where('id', '=', p.id)
        .where('node_id', '=', nodeId)
        .execute()
  await db
    .updateTable('vm_hosts')
    .set({ problems: r.problems.slice(0, 20).map((p) => p.slice(0, 500)) })
    .where('node_id', '=', nodeId)
    .execute()
})

// ── Nodes among each other ────────────────────────────────────────────────────
export interface Way {
  from: string
  to: string
  ok: boolean
  latency: number | null
  speed: number | null
  error: string | null
}
export const linksOf = (v: unknown) => (v ?? []) as Way[]
/** Address and permit for one file on another node. Null when both nodes are the same. */
export async function peerFor(
  caller: string,
  owner: string,
  what: string,
  write: boolean,
): Promise<{ url: string; fingerprint: string; token: string } | undefined> {
  if (caller === owner) return
  const [a, b] = [await hostRow(caller), await hostRow(owner)]
  if (!a?.cluster_id || a.cluster_id !== b?.cluster_id) throw conflict('not_in_cluster')
  if (!b.talk_ip) throw conflict('no_talk_ip')
  const ip = plain(b.talk_ip)
  return {
    url: `https://${ip.includes(':') ? `[${ip}]` : ip}:${b.talk_port}`,
    fingerprint: String((b.report as any)?.fingerprint ?? ''),
    token: nodeToken(owner, {
      userId: '',
      serverId: what,
      permissions: [write ? 'node.vm.write' : 'node.vm.read'],
      ttl: what === 'ping' ? 60 : 6 * 3600,
    }),
  }
}
/** Whether `from` reached `to` at the last check. */
export async function connected(from: string, to: string) {
  if (from === to) return true
  const c = await db
    .selectFrom('vm_hosts as h')
    .innerJoin('vm_clusters as c', 'c.id', 'h.cluster_id')
    .select('c.links')
    .where('h.node_id', '=', from)
    .executeTakeFirst()
  return linksOf(c?.links).some((l) => l.from === from && l.to === to && l.ok)
}

// ── Room ──────────────────────────────────────────────────────────────────────
export async function room(nodeId: string, except?: string) {
  const n = await db
    .selectFrom('nodes')
    .leftJoin('vm_hosts as h', 'h.node_id', 'nodes.id')
    .select(['nodes.info', 'h.over'])
    .where('nodes.id', '=', nodeId)
    .executeTakeFirstOrThrow()
  const used = await db
    .selectFrom('vms')
    .select([sql<string>`coalesce(sum(vcpus), 0)`.as('cpu'), sql<string>`coalesce(sum(memory), 0)`.as('mem')])
    .where('node_id', '=', nodeId)
    .$if(!!except, (q) => q.where('id', '!=', except!))
    .executeTakeFirstOrThrow()
  const games = await db
    .selectFrom('servers')
    .select(sql<string>`coalesce(sum((limits->>'memory')::bigint), 0)`.as('mem'))
    .where('node_id', '=', nodeId)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow()
  const over = vmOver.parse(n.over ?? {})
  const info = n.info as any
  const max = (total: number, o: number | null) => (o === null ? null : Math.floor(total * (1 + o / 100)))
  return {
    cpu: {
      total: Number(info?.cpuThreads ?? 0),
      max: max(info?.cpuThreads ?? 0, over.cpu),
      used: Number(used.cpu),
    },
    memory: {
      total: Number(info?.memoryTotal ?? 0),
      max: max(info?.memoryTotal ?? 0, over.memory),
      used: Number(used.mem) + Number(games.mem),
      games: Number(games.mem),
    },
    over,
  }
}
/** What is promised on each storage: disks of machines, and the limits of servers outside of the data folder. */
export async function booked(poolId?: string) {
  const disks = await db
    .selectFrom('vm_disks')
    .select(['pool_id', sql<string>`sum(size)`.as('n')])
    .$if(!!poolId, (q) => q.where('pool_id', '=', poolId!))
    .groupBy('pool_id')
    .execute()
  const servers = await db
    .selectFrom('servers')
    .select(['pool_id', sql<string>`coalesce(sum((limits->>'disk')::bigint), 0)`.as('n')])
    .where('pool_id', poolId ? '=' : 'is not', poolId ?? null)
    .where('deleted_at', 'is', null)
    .groupBy('pool_id')
    .execute()
  const all = new Map<string, number>()
  for (const p of [...disks, ...servers]) all.set(p.pool_id!, (all.get(p.pool_id!) ?? 0) + Number(p.n))
  return all
}
export async function checkRoom(
  nodeId: string,
  need: { vcpus: number; memory: number; disks: { poolId: string; size: number }[] },
  except?: string,
  shared = false,
) {
  const r = await room(nodeId, except)
  if (!shared && r.cpu.max !== null && r.cpu.used + need.vcpus > r.cpu.max)
    throw conflict('vm_no_room', { what: 'cpu' })
  if (!shared && r.memory.max !== null && r.memory.used + need.memory > r.memory.max)
    throw conflict('vm_no_room', { what: 'memory' })
  for (const id of new Set(need.disks.map((d) => d.poolId))) {
    const p = await db
      .selectFrom('vm_pools')
      .selectAll()
      .where('id', '=', id)
      .where('node_id', '=', nodeId)
      .executeTakeFirst()
    if (!p?.kinds.includes('disks')) throw notFound('pool')
    if (r.over.disk === null || !Number(p.total)) continue
    const given = (await booked(id)).get(id) ?? 0
    const add = need.disks.filter((d) => d.poolId === id).reduce((n, d) => n + d.size, 0)
    if (given + add > Number(p.total) * (1 + r.over.disk / 100))
      throw conflict('vm_no_room', { what: 'disk' })
  }
}

// ── Addresses and ports ───────────────────────────────────────────────────────
const toBig = (ip: string) =>
  ipaddr
    .parse(ip)
    .toByteArray()
    .reduce((n, b) => (n << 8n) | BigInt(b), 0n)
const fromBig = (n: bigint, v6: boolean) => {
  const bytes = Array.from({ length: v6 ? 16 : 4 }, (_, i, a = v6 ? 16 : 4) =>
    Number((n >> BigInt(8 * (a - 1 - i))) & 255n),
  )
  return ipaddr.fromByteArray(bytes).toString()
}
export function range(n: {
  cidr: string
  gateway: string | null
  first: string | null
  last: string | null
}) {
  const [base, bits] = [plain(n.cidr), Number(n.cidr.split('/')[1])]
  const v6 = base.includes(':')
  const start = toBig(base)
  const size = 1n << BigInt((v6 ? 128 : 32) - bits)
  // The network and broadcast address of small networks stay unused.
  const whole = size <= 2n
  return {
    v6,
    from: n.first ? toBig(plain(n.first)) : start + (whole ? 0n : 1n),
    to: n.last ? toBig(plain(n.last)) : start + size - (whole || v6 ? 1n : 2n),
    gateway: n.gateway ? toBig(plain(n.gateway)) : null,
    start,
    end: start + size - 1n,
  }
}
export async function takeAddress(trx: Db, nodeId: string, networkId: string, vmId: string, want?: string) {
  // Machines take addresses and ports in any order. With one lock for both, they never wait for each other.
  await lockPorts(trx)
  // Two machines created at the same time must not get the same address.
  const n = await trx
    .selectFrom('vm_networks')
    .selectAll()
    .where('id', '=', networkId)
    .where('node_id', '=', nodeId)
    .forUpdate()
    .executeTakeFirst()
  if (!n) throw notFound('network')
  const r = range(n)
  const taken = new Set(
    (await trx.selectFrom('vm_addresses').select('ip').where('network_id', '=', n.id).execute()).map((a) =>
      toBig(plain(a.ip)),
    ),
  )
  let ip: bigint | null = null
  if (want) {
    const w = ipaddr.isValid(want) && want.includes(':') === r.v6 ? toBig(want) : null
    if (w === null || w < r.start || w > r.end || w === r.gateway) throw conflict('address_not_in_network')
    if (taken.has(w)) throw conflict('address_taken')
    ip = w
  } else
    for (let i = r.from, tries = 0; i <= r.to && tries < 100_000; i++, tries++)
      if (i !== r.gateway && !taken.has(i)) {
        ip = i
        break
      }
  if (ip === null) throw conflict('no_free_address', { network: n.name })
  const text = fromBig(ip, r.v6)
  await trx
    .insertInto('vm_addresses')
    .values({ id: uuidv7(), network_id: n.id, vm_id: vmId, ip: text })
    .execute()
  return { ip: text, nat: n.nat, v6: r.v6 }
}
/** True when another node or the panel tunnel already uses this port at the same public address. */
export async function portShared(trx: Db, nodeId: string, port: number) {
  const shared = await sql<{
    taken: boolean
  }>`select shared_port_taken(${nodeId}::uuid, ${port}) as taken`.execute(trx)
  return shared.rows[0]!.taken
}
/** Ports in the list of the node that no server uses at any of its addresses. */
const listed = (trx: Db, nodeId: string) =>
  trx
    .selectFrom('allocations')
    .select('port')
    .where('node_id', '=', nodeId)
    // The node, the panel and Airlink itself need these.
    .where('port', 'not in', [22, 80, 443, 2022, 8443, 8444])
    .groupBy('port')
    .having(sql<boolean>`count(server_id) = 0`)
/** Why a machine cannot have this port, as the code of an error. Null when it can. */
export async function portProblem(trx: Db, nodeId: string, protocol: string, port: number, vmId?: string) {
  await lockPorts(trx)
  const known = await trx
    .selectFrom('allocations')
    .select('id')
    .where('node_id', '=', nodeId)
    .where('port', '=', port)
    .executeTakeFirst()
  if (!known) return 'port_not_listed'
  if (!(await listed(trx, nodeId).where('port', '=', port).executeTakeFirst())) return 'port_taken'
  const others = await trx
    .selectFrom('vm_forwards')
    .select(['vm_id', 'protocol'])
    .where('node_id', '=', nodeId)
    .where('port', '=', port)
    .execute()
  // One port belongs to one machine, which may use it for TCP and UDP.
  if (others.some((o) => o.vm_id !== vmId || o.protocol === protocol)) return 'port_taken'
  return (await portShared(trx, nodeId, port)) ? 'port_shared' : null
}
export const portFree = async (trx: Db, nodeId: string, protocol: string, port: number) =>
  !(await portProblem(trx, nodeId, protocol, port))
/** A random free port from the list of the node. */
export async function takePort(trx: Db, nodeId: string) {
  await lockPorts(trx)
  const free = await listed(trx, nodeId)
    .where(
      sql<boolean>`not exists (select 1 from vm_forwards f where f.node_id = allocations.node_id and f.port = allocations.port)`,
    )
    .orderBy(sql`random()`)
    .execute()
  for (const { port } of free) if (!(await portShared(trx, nodeId, port))) return port
  throw conflict('no_free_port')
}
/**
 * Opens the first ports of a machine that shares an IPv4 address: what its name is for, and as many as its limits
 * say. One leads to SSH. The others lead to the same number inside the machine.
 */
export async function openPorts(
  trx: Db,
  vm: { id: string; nodeId: string },
  forwards: number,
  naming: { uses: { protocol: 'tcp' | 'udp'; port: number }[]; locked: boolean } | null,
) {
  const ssh = { protocol: 'tcp' as const, port: 22 }
  const uses = naming?.uses ?? []
  // A name that closes everything else can leave out SSH, and other ports would lead nowhere.
  const closed = uses.length > 0 && !!naming?.locked
  const list = closed ? uses : [ssh, ...uses]
  const seen = new Set<string>()
  const wanted = list.filter((u) => {
    const key = `${u.protocol}/${u.port}`
    return !seen.has(key) && !!seen.add(key)
  })
  while (!closed && wanted.length < forwards) wanted.push({ protocol: 'tcp', port: 0 })
  for (const u of wanted) {
    const port = await takePort(trx, vm.nodeId)
    await trx
      .insertInto('vm_forwards')
      .values({
        id: uuidv7(),
        vm_id: vm.id,
        node_id: vm.nodeId,
        protocol: u.protocol,
        target: u.port || port,
        port,
      })
      .execute()
  }
}
const inside = (cidr: string, ip: string) => {
  const [a, b] = [ipaddr.parse(ip), ipaddr.parseCIDR(cidr)]
  return a.kind() === b[0].kind() && (a as any).match(b)
}
export const overlaps = (a: string, b: string) => inside(a, plain(b)) || inside(b, plain(a))
/** Adds a private network behind the address of the node. Null when every range is in use there. */
export async function addPrivateNetwork(trx: Db, nodeId: string, report: unknown) {
  const own = await trx
    .selectFrom('vm_networks')
    .select(['name', 'cidr'])
    .where('node_id', '=', nodeId)
    .execute()
  const busy = [
    ...((report as any)?.addresses ?? []).map((a: any) => `${a.ip}/${a.prefix}`),
    ...own.map((n) => n.cidr),
  ]
  for (let i = 99; i < 200; i++) {
    const cidr = `10.${i}.0.0/22`
    if (busy.some((b) => overlaps(cidr, b))) continue
    let name = 'private'
    for (let k = 2; own.some((n) => n.name.toLowerCase() === name); k++) name = `private-${k}`
    const id = uuidv7()
    await trx
      .insertInto('vm_networks')
      .values({ id, node_id: nodeId, name, nat: true, cidr, gateway: `10.${i}.0.1` })
      .execute()
    return id
  }
  return null
}
/** An IPv4 address behind the node, so the machine reaches IPv4 and can be reached at ports of the shared address. */
export async function takeSharedIPv4(trx: Db, nodeId: string, vmId: string) {
  // Two machines must not both add the first private network.
  await lockPorts(trx)
  const h = await trx
    .selectFrom('vm_hosts')
    .leftJoin('node_tunnels as t', 't.node_id', 'vm_hosts.node_id')
    .select(['vm_hosts.report', 'vm_hosts.only_tunnel', 't.node_id as tunneled'])
    .where('vm_hosts.node_id', '=', nodeId)
    .executeTakeFirstOrThrow()
  const nets = await trx
    .selectFrom('vm_networks')
    .select(['id', 'tunnel_id'])
    .where('node_id', '=', nodeId)
    .where('nat', '=', true)
    .orderBy('created_at')
    .execute()
  // The line of the node first, unless machines may not use it.
  const direct = !h.only_tunnel || !!h.tunneled
  nets.sort((a, b) => Number(!!a.tunnel_id === direct) - Number(!!b.tunnel_id === direct))
  for (const n of nets)
    try {
      return await takeAddress(trx, nodeId, n.id, vmId)
    } catch (e) {
      if ((e as ApiError).code !== 'no_free_address') throw e
    }
  const id = await addPrivateNetwork(trx, nodeId, h.report)
  if (!id) throw conflict('no_free_address', { network: 'IPv4' })
  return takeAddress(trx, nodeId, id, vmId)
}
export const newMac = () => {
  const b = randomBytes(5)
  return `02:${[...b].map((x) => x.toString(16).padStart(2, '0')).join(':')}`
}
export const namingOf = (v: unknown) => (v ? vmNaming.parse(v) : null)
export const limitsOf = (v: unknown) => vmLimits.parse(v ?? {})

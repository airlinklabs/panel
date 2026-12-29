import {
  changeOf,
  trafficLimit,
  vmBackupPlan,
  vmCloud,
  vmDiskSize,
  vmFirewall,
  vmLimits,
  vmLogin,
  vmNaming,
  vmProtocol,
  vmResources,
  vmUse,
} from '@airlink/schemas'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import ipaddr from 'ipaddr.js'
import { sql } from 'kysely'
import { WebSocket } from 'ws'
import { z } from 'zod'
import { audit } from '../../core/audit.ts'
import { bus } from '../../core/bus.ts'
import { encrypt, uuidv7 } from '../../core/crypto.ts'
import { ApiError, conflict, invalid, notFound } from '../../core/errors.ts'
import { agentFor, command, isOnline, nodeToken } from '../../core/gateway.ts'
import { authorize, iso, like, router, routes } from '../../core/http.ts'
import { enqueue } from '../../core/jobs.ts'
import { type Actor, canAdmin, nodeScope } from '../../core/policy.ts'
import { nodeIPv4Soon, publicAddress } from '../../core/tunnel.ts'
import { type Db, db } from '../../db/index.ts'
import { history } from '../metrics.ts'
import { checkTraffic, trafficView, viewTraffic } from '../traffic.ts'
import { addressing, type StoredCloud, sha512crypt } from './cloudinit.ts'
import {
  assertIdle,
  checkRoom,
  cloudOf,
  connected,
  hostRow,
  limitsOf,
  namingOf,
  newMac,
  openPorts,
  plain,
  portProblem,
  push,
  requireHost,
  requireVm,
  takeAddress,
  takePort,
  takeSharedIPv4,
  usesOf,
  VM_CONNECT,
  type VmRow,
  vmParts,
} from './core.ts'
import { backupPools, closeScreens, dropName, giveName, removeBackup, startBackup, syncName } from './jobs.ts'

const job = z.object({ jobId: z.string() })
const stat = z.object({
  cpu: z.number(),
  memory: z.number(),
  disk: z.number(),
  netRx: z.number(),
  netTx: z.number(),
  uptime: z.number(),
  error: z.string(),
})
const summary = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  error: z.string().nullable(),
  state: z.string(),
  node: z.object({ id: z.string(), name: z.string(), online: z.boolean() }),
  owner: z.object({ id: z.string(), username: z.string() }),
  vcpus: z.number(),
  memory: z.number(),
  disk: z.number(),
  addresses: z.array(z.string()),
  /** The shared IPv4 address where `forwards` are reached. Null for a machine with addresses of its own only. */
  sharedIpv4: z.string().nullable(),
  host: z.string().nullable(),
  image: z.string().nullable(),
  os: z.string(),
  suspended: z.boolean(),
  stat: stat.partial(),
})
const detail = summary.extend({
  number: z.number(),
  admin: z.boolean(),
  suspendReason: z.string().nullable(),
  cpuPercent: z.number(),
  network: z.number(),
  uefi: z.boolean(),
  mac: z.string(),
  username: z.string().nullable(),
  /** Null when the system was installed by hand, because the panel does not know its login then. */
  login: z
    .object({
      username: z.string(),
      /** `shown`: you may read it. `kept`: only the owner may. `unknown`: set before the panel kept it. */
      password: z.enum(['shown', 'kept', 'unknown', 'none']),
      /** The machine still runs with the login from before the last change. */
      pending: z.boolean(),
    })
    .nullable(),
  iso: z.object({ id: z.string(), name: z.string(), first: z.boolean() }).nullable(),
  disks: z.array(z.object({ id: z.string(), size: z.number(), poolId: z.string(), pool: z.string() })),
  networks: z.array(
    z.object({
      id: z.string(),
      network: z.string(),
      nat: z.boolean(),
      ip: z.string(),
      prefix: z.number(),
      gateway: z.string(),
      onLink: z.boolean(),
    }),
  ),
  forwards: z.array(z.object({ id: z.string(), protocol: z.string(), port: z.number(), target: z.number() })),
  nodeAddress: z.string().nullable(),
  /** The way in over IPv4 when there is one: a name with an IPv4 record, or the IPv4 address. Port null: 22. */
  ssh: z.object({ host: z.string(), port: z.number().nullable() }).nullable(),
  dns: z
    .object({
      host: z.string(),
      domainId: z.string(),
      uses: z.array(vmUse),
      locked: z.boolean(),
      error: z.string().nullable(),
    })
    .nullable(),
  firewall: vmFirewall,
  limits: vmLimits,
  /** The limit for a month, and `traffic` what was used of it. */
  trafficLimit,
  traffic: trafficView,
  backup: vmBackupPlan,
  createdAt: iso,
})
const base = () =>
  db
    .selectFrom('vms')
    .innerJoin('nodes', 'nodes.id', 'vms.node_id')
    .innerJoin('users', 'users.id', 'vms.owner_id')
    .leftJoin('vm_images as i', 'i.id', 'vms.image_id')
    .selectAll('vms')
    .select([
      'nodes.name as node_name',
      publicAddress().as('node_address'),
      'users.username',
      'i.name as image',
      'i.os',
    ])
type Row = Awaited<ReturnType<ReturnType<typeof base>['execute']>>[number]
type Parts = Awaited<ReturnType<typeof vmParts>>
const is4 = (s: string | null | undefined) => !!s && ipaddr.isValid(s) && ipaddr.parse(s).kind() === 'ipv4'
async function toSummary(v: Row, all: Parts): Promise<z.output<typeof summary>> {
  const name = all.names.find((n) => n.vm_id === v.id)
  const online = isOnline(v.node_id)
  return {
    id: v.id,
    name: v.name,
    status: v.status,
    error: v.error,
    state: online ? v.state : 'unknown',
    node: { id: v.node_id, name: v.node_name, online },
    owner: { id: v.owner_id, username: v.username },
    vcpus: v.vcpus,
    memory: Number(v.memory),
    disk: all.disks.filter((d) => d.vm_id === v.id).reduce((n, d) => n + Number(d.size), 0),
    addresses: all.addresses.filter((a) => a.vm_id === v.id).map((a) => plain(a.ip)),
    sharedIpv4: all.addresses.some((a) => a.vm_id === v.id && a.nat)
      ? await nodeIPv4Soon(v.node_id, v.node_address)
      : null,
    host: name ? `${name.name}.${name.domain}` : null,
    image: v.image,
    os: v.os ?? '',
    suspended: !!v.suspended_at,
    stat: v.stat as any,
  }
}
export const createVm = z.object({
  name: z.string().trim().min(1).max(60),
  nodeId: z.uuid(),
  ownerId: z.uuid(),
  ...vmResources.shape,
  /** The first disk holds the system. */
  disks: z
    .array(z.object({ poolId: z.uuid(), size: vmDiskSize }))
    .min(1)
    .max(16),
  /** A cloud image is ready at once. An ISO starts its installer. */
  imageId: z.uuid(),
  networks: z.array(z.object({ id: z.uuid(), ip: z.string().max(60).optional() })).max(8),
  /** Without an IPv4 address among `networks`, the machine shares the one of its node and gets ports there. */
  ipv4: z.boolean().default(true),
  cloud: vmCloud.prefault({}),
  uefi: z.boolean().default(false),
  firewall: vmFirewall.prefault({}),
  limits: vmLimits.prefault({}),
  trafficLimit: trafficLimit.prefault({}),
  /** Memory and CPU that others have booked do not matter, for machines that take turns. Storage does. */
  shared: z.boolean().default(false),
  /** Give the machine a name by the rule of its node. */
  autoName: z.boolean().default(true),
  /** A name rule of its own, for example from the plugin Free hosting. Takes the place of the rule of the node. */
  naming: vmNaming.nullable().optional(),
})
/** Where SSH works over IPv4 if there is a way. A name with an IPv4 record comes first, then the address. */
export function sshEntry(
  nodeAddress: string | null,
  /** Shared IPv4 address. The node may be known by a name or an IPv6 address only. */
  shared: string | null,
  parts: Pick<Parts, 'addresses' | 'forwards' | 'names'>,
): { host: string; port: number | null } | null {
  const ssh = parts.forwards.find((f) => f.protocol === 'tcp' && f.target === 22)
  const nat = parts.addresses.some((a) => a.nat)
  const direct = parts.addresses.filter((a) => !a.nat)
  const v4 = direct.find((a) => is4(plain(a.ip)))
  const name = parts.names[0]
  const domain = name ? `${name.name}.${name.domain}` : null
  const records = (name?.records ?? []) as { type?: string }[]
  const named = domain && records.some((r) => r.type === 'A') ? domain : null
  // Behind the node the ports lead over its IPv4 address, or over the name that points there.
  if (nat && ssh && (named || shared)) return { host: named ?? shared!, port: ssh.port }
  if (v4) return { host: named ?? plain(v4.ip), port: null }
  if (direct.length) return { host: named ?? domain ?? plain(direct[0]!.ip), port: null }
  if (nat && ssh && (domain || nodeAddress)) return { host: (domain ?? nodeAddress)!, port: ssh.port }
  return domain ? { host: domain, port: null } : null
}
/** Only the owner reads the password. Administrators, plugins and support in somebody's name can set a new one. */
const readsPassword = (actor: Actor, vm: { owner_id: string }) =>
  vm.owner_id === actor.userId && actor.scopes === null && !actor.impersonatorId && actor.type !== 'plugin'
function loginOf(actor: Actor, v: Row, c: StoredCloud | null) {
  if (!c) return null
  // The settings reach a machine when its process starts. A restart from the inside is not enough.
  const began = Date.now() - Number((v.stat as any)?.uptime ?? 0) * 1000
  return {
    username: c.username,
    password: !c.hash
      ? ('none' as const)
      : !c.password
        ? ('unknown' as const)
        : readsPassword(actor, v)
          ? ('shown' as const)
          : ('kept' as const),
    pending: ['running', 'stopping'].includes(v.state) && isOnline(v.node_id) && (c.changedAt ?? 0) > began,
  }
}
const keep = (c: z.output<typeof vmCloud>, old: StoredCloud | null = null): StoredCloud => {
  const { password, ...rest } = c
  const renamed = !!old && old.username !== c.username
  // Undefined keeps the password, an empty one removes it.
  const fresh = password !== undefined && (!old || !password || password !== old.password)
  const former = [...new Set([...(old?.former ?? []), ...(renamed ? [old.username] : [])])]
  // cloud-init sets a new system up by itself. Only root cannot sign in over SSH with a password then.
  const changed = old ? renamed || fresh : c.username === 'root' && !!password
  const changedAt = changed ? Date.now() : old?.changedAt
  return {
    ...rest,
    hash: fresh ? (password ? sha512crypt(password) : null) : (old?.hash ?? null),
    password: fresh ? password || null : (old?.password ?? null),
    former: former.filter((n) => n !== c.username),
    ...(changedAt ? { changedAt } : {}),
  }
}
const sealed = (id: string, c: StoredCloud) => encrypt(JSON.stringify(c), `vms:cloud:${id}`)

async function create(actor: Actor, b: z.output<typeof createVm>) {
  const node = await db
    .selectFrom('nodes')
    .select(['id', 'name', 'location_id', 'maintenance'])
    .where('id', '=', b.nodeId)
    .executeTakeFirst()
  if (!node || !canAdmin(actor, 'admin.vms.manage', { nodeId: node.id, locationId: node.location_id }))
    throw notFound('node')
  const h = await requireHost(b.nodeId)
  if (!h.roles.includes('compute')) throw conflict('vm_role_missing')
  if (!isOnline(b.nodeId)) throw new ApiError(503, 'node_offline')
  if (node.maintenance) throw conflict('node_maintenance')
  if (!(await db.selectFrom('users').select('id').where('id', '=', b.ownerId).executeTakeFirst()))
    throw notFound('user')
  const image = await db.selectFrom('vm_images').selectAll().where('id', '=', b.imageId).executeTakeFirst()
  if (!image?.enabled) throw notFound('image')
  if (image.kind === 'cloud' && Number(image.min_disk) > b.disks[0]!.size)
    throw invalid('disk_too_small', { min: Number(image.min_disk) })
  if (image.kind === 'cloud' && !b.cloud.password && !b.cloud.sshKeys.length) throw invalid('vm_no_access')
  await checkRoom(b.nodeId, b, undefined, b.shared)
  const id = uuidv7()
  const cloud = image.kind === 'cloud' ? sealed(id, keep(b.cloud)) : null
  const limits = limitsOf(b.limits)
  const naming = b.naming !== undefined ? b.naming : b.autoName ? namingOf(h.naming) : null
  if (
    naming &&
    !(await db.selectFrom('dns_domains').select('id').where('id', '=', naming.domainId).executeTakeFirst())
  )
    throw notFound('domain')
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('vms')
      .values({
        id,
        name: b.name,
        node_id: b.nodeId,
        owner_id: b.ownerId,
        vcpus: b.vcpus,
        memory: b.memory,
        cpu_percent: b.cpuPercent,
        network_bps: b.network,
        traffic: JSON.stringify(b.trafficLimit),
        mac: newMac(),
        uefi: b.uefi,
        image_id: image.kind === 'cloud' ? image.id : null,
        cloud_enc: cloud,
        firewall: JSON.stringify(b.firewall),
        limits: JSON.stringify(b.limits),
      })
      .execute()
    await trx
      .insertInto('vm_disks')
      .values(
        b.disks.map((d, position) => ({
          id: uuidv7(),
          vm_id: id,
          pool_id: d.poolId,
          size: d.size,
          position,
        })),
      )
      .execute()
    let nat = false
    const families = new Set<boolean>()
    for (const n of b.networks) {
      const a = await takeAddress(trx, b.nodeId, n.id, id, n.ip)
      if (families.has(a.v6)) throw conflict('vm_one_address_per_family')
      families.add(a.v6)
      nat ||= a.nat
    }
    if (b.ipv4 && !families.has(false)) nat = (await takeSharedIPv4(trx, b.nodeId, id)).nat
    if (nat) await openPorts(trx, { id, nodeId: b.nodeId }, limits.forwards, naming)
    if (naming) await giveName(trx, { id, name: b.name, node: node.name }, naming)
  })
  const cloudImage = image.kind === 'cloud'
  const jobId = await enqueue({
    type: cloudImage ? 'vm.create' : 'vm.iso',
    actorId: actor.userId,
    nodeId: b.nodeId,
    concurrencyKey: `vm:${id}`,
    input: { vmId: id, label: b.name, ...(cloudImage ? {} : { imageId: image.id }) },
  })
  await audit(actor, {
    action: 'vm.create',
    targetType: 'vm',
    targetId: id,
    changes: { name: b.name, node: node.name, image: image.name, vcpus: b.vcpus, memory: b.memory },
  })
  bus.emit('vm.created', { vmId: id })
  return { id, jobId }
}
/** Sends the new state. An offline node gets it later, so that is no error. */
const changed = async (actor: Actor, vm: VmRow, action: string, changes: Record<string, unknown> = {}) => {
  await audit(actor, {
    action: `vm.${action}`,
    targetType: 'vm',
    targetId: vm.id,
    changes: { name: vm.name, ...changes },
  })
  await push(vm.node_id)
}
const work = (actor: Actor, vm: VmRow, type: string, input: object = {}) =>
  enqueue({
    type,
    actorId: actor.userId,
    nodeId: vm.node_id,
    concurrencyKey: `vm:${vm.id}`,
    input: { vmId: vm.id, label: vm.name, ...input },
  })
/** Two requests at the same time: only one of them may start. */
async function claim(vm: VmRow, status = 'busy') {
  const r = await db
    .updateTable('vms')
    .set({ status, error: null, updated_at: new Date() })
    .where('id', '=', vm.id)
    .where('status', 'in', ['ready', 'failed'])
    .returning('id')
    .executeTakeFirst()
  if (!r) throw conflict('vm_busy')
}
const mayInstall = (vm: VmRow, admin: boolean, image: string) => {
  const { images } = vmLimits.parse(vm.limits)
  if (!admin && images && !images.includes(image)) throw notFound('image')
}
const needNode = (vm: VmRow) => {
  if (!isOnline(vm.node_id)) throw new ApiError(503, 'node_offline')
}

/** A machine that just came behind the address of its node gets the same ports as a new one. */
async function firstPorts(trx: Db, vm: VmRow) {
  if (await trx.selectFrom('vm_forwards').select('id').where('vm_id', '=', vm.id).executeTakeFirst()) return
  const name = await trx
    .selectFrom('vm_names')
    .select(['uses', 'locked'])
    .where('vm_id', '=', vm.id)
    .executeTakeFirst()
  await openPorts(
    trx,
    { id: vm.id, nodeId: vm.node_id },
    limitsOf(vm.limits).forwards,
    name ? { uses: usesOf(name.uses), locked: name.locked } : null,
  )
}

export default function machines(app: FastifyInstance) {
  const route = router(app, '/vms', 'Virtual machines')
  const user = { user: true } as const
  route('GET /', {
    summary: 'Virtual machines. Your own, or all you may see.',
    policy: user,
    query: z.object({
      all: z.stringbool().default(false),
      search: z.string().max(100).optional(),
      nodeId: z.uuid().optional(),
    }),
    response: z.array(summary),
    handler: async ({ actor, query: q }) => {
      const rows = await base()
        .where((e) =>
          q.all
            ? e.or([
                e.exists(
                  e
                    .selectFrom('nodes as n2')
                    .select('n2.id')
                    .whereRef('n2.id', '=', 'vms.node_id')
                    .where(
                      'n2.id',
                      'in',
                      db
                        .selectFrom('nodes')
                        .select('nodes.id')
                        .where(nodeScope(actor, 'admin.vms.read') as any),
                    ),
                ),
              ])
            : actor.scopes === null || actor.scopes.has(VM_CONNECT)
              ? e('vms.owner_id', '=', actor.userId)
              : e.val(false),
        )
        .$if(!!q.nodeId, (x) => x.where('vms.node_id', '=', q.nodeId!))
        .$if(!!q.search, (x) =>
          x.where((e) =>
            e.or([
              e('vms.name', 'ilike', like(q.search!)),
              e('users.username', 'ilike', like(q.search!)),
              e.exists(
                e
                  .selectFrom('vm_addresses as a')
                  .select('a.ip')
                  .whereRef('a.vm_id', '=', 'vms.id')
                  .where(sql<string>`host(a.ip)`, 'ilike', like(q.search!)),
              ),
              e.exists(
                e
                  .selectFrom('vm_names as x')
                  .innerJoin('dns_domains as d', 'd.id', 'x.domain_id')
                  .select('x.name')
                  .whereRef('x.vm_id', '=', 'vms.id')
                  .where(sql<string>`x.name || '.' || d.name`, 'ilike', like(q.search!)),
              ),
            ]),
          ),
        )
        .orderBy('vms.name')
        .limit(1000)
        .execute()
      const parts = await vmParts(rows.map((r) => r.id))
      return Promise.all(rows.map((r) => toSummary(r, parts)))
    },
  })
  route('POST /', {
    summary: 'Create a virtual machine',
    policy: { admin: 'admin.vms.manage' },
    status: 201,
    body: createVm,
    response: z.object({ id: z.string(), jobId: z.string() }),
    handler: ({ actor, body }) => create(actor, body),
  })
  route('GET /images', {
    summary: 'Systems that can be installed',
    policy: user,
    response: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.string(),
        os: z.string(),
        username: z.string(),
        minDisk: z.number(),
      }),
    ),
    handler: async ({ actor }) => {
      const some = await db
        .selectFrom('vms')
        .select('id')
        .where('owner_id', '=', actor.userId)
        .limit(1)
        .executeTakeFirst()
      if (!some && !canAdmin(actor, 'admin.vms.read')) return []
      return (
        await db.selectFrom('vm_images').selectAll().where('enabled', '=', true).orderBy('name').execute()
      ).map((i) => ({
        id: i.id,
        name: i.name,
        kind: i.kind,
        os: i.os,
        username: i.username,
        minDisk: Number(i.min_disk),
      }))
    },
  })
  const one = async (actor: Actor, params: unknown, need?: 'read' | 'connect' | 'use' | 'admin') =>
    requireVm(actor, (params as { vmId: string }).vmId, need)

  route('GET /:vmId', {
    summary: 'One virtual machine',
    policy: user,
    response: detail,
    handler: async ({ actor, params }) => {
      const { vm, admin } = await one(actor, params, 'read')
      const v = (await base().where('vms.id', '=', vm.id).executeTakeFirst())!
      const p = await vmParts([v.id])
      const pools = await db.selectFrom('vm_pools').select(['id', 'name']).execute()
      const isoImage = v.iso_image_id
        ? await db
            .selectFrom('vm_images')
            .select(['id', 'name'])
            .where('id', '=', v.iso_image_id)
            .executeTakeFirst()
        : null
      const n = p.names[0]
      const cloud = cloudOf(v)
      const s = await toSummary(v, p)
      return {
        ...s,
        number: v.number,
        admin,
        suspendReason: v.suspend_reason,
        cpuPercent: v.cpu_percent,
        network: Number(v.network_bps),
        uefi: v.uefi,
        mac: v.mac,
        username: cloud?.username ?? null,
        login: loginOf(actor, v, cloud),
        iso: isoImage ? { ...isoImage, first: v.boot_iso } : null,
        disks: p.disks.map((d) => ({
          id: d.id,
          size: Number(d.size),
          poolId: d.pool_id,
          pool: pools.find((x) => x.id === d.pool_id)?.name ?? '',
        })),
        networks: p.addresses.map((a) => ({
          id: a.network_id,
          network: a.network,
          nat: a.nat,
          ...addressing(plain(a.ip), a.cidr, a.gateway ? plain(a.gateway) : null),
        })),
        forwards: p.forwards.map(({ id, protocol, port, target }) => ({ id, protocol, port, target })),
        nodeAddress: v.node_address,
        ssh: sshEntry(v.node_address, s.sharedIpv4, p),
        dns: n
          ? {
              host: `${n.name}.${n.domain}`,
              domainId: n.domain_id,
              uses: usesOf(n.uses),
              locked: n.locked,
              error: n.error,
            }
          : null,
        firewall: vmFirewall.parse(v.firewall),
        limits: limitsOf(v.limits),
        trafficLimit: trafficLimit.parse(v.traffic ?? {}),
        traffic: await viewTraffic(v.id, v.traffic),
        backup: vmBackupPlan.parse(v.backup),
        createdAt: v.created_at,
      }
    },
  })
  route('PATCH /:vmId', {
    summary: 'Change a virtual machine. Owners may change its name, administrators also its size.',
    policy: user,
    body: z.object({
      name: z.string().trim().min(1).max(60).optional(),
      ownerId: z.uuid().optional(),
      vcpus: vmResources.shape.vcpus.optional(),
      memory: vmResources.shape.memory.optional(),
      cpuPercent: z.number().int().min(0).max(25_600).optional(),
      network: z
        .number()
        .int()
        .min(0)
        .max(10 ** 12)
        .optional(),
      uefi: z.boolean().optional(),
      limits: changeOf(vmLimits).optional(),
      trafficLimit: changeOf(trafficLimit).optional(),
    }),
    handler: async ({ actor, params, body: b }) => {
      const { name, ...rest } = b
      const more = Object.values(rest).some((v) => v !== undefined)
      const { vm } = await one(actor, params, more ? 'admin' : 'use')
      if (
        b.ownerId &&
        !(await db.selectFrom('users').select('id').where('id', '=', b.ownerId).executeTakeFirst())
      )
        throw notFound('user')
      const cloud = cloudOf(vm)
      if (b.vcpus || b.memory)
        await checkRoom(
          vm.node_id,
          { vcpus: b.vcpus ?? vm.vcpus, memory: b.memory ?? Number(vm.memory), disks: [] },
          vm.id,
        )
      await db
        .updateTable('vms')
        .set({
          updated_at: new Date(),
          ...(name ? { name } : {}),
          ...(b.ownerId ? { owner_id: b.ownerId } : {}),
          // The password was chosen by the owner before, so the next one does not get to read it.
          ...(cloud && b.ownerId && b.ownerId !== vm.owner_id
            ? { cloud_enc: sealed(vm.id, { ...cloud, password: null }) }
            : {}),
          ...(b.vcpus ? { vcpus: b.vcpus } : {}),
          ...(b.memory ? { memory: b.memory } : {}),
          ...(b.cpuPercent !== undefined ? { cpu_percent: b.cpuPercent } : {}),
          ...(b.network !== undefined ? { network_bps: b.network } : {}),
          ...(b.uefi !== undefined ? { uefi: b.uefi } : {}),
          ...(b.trafficLimit
            ? {
                traffic: JSON.stringify({ ...trafficLimit.parse(vm.traffic ?? {}), ...b.trafficLimit }),
              }
            : {}),
          ...(b.limits ? { limits: JSON.stringify({ ...vmLimits.parse(vm.limits), ...b.limits }) } : {}),
        })
        .where('id', '=', vm.id)
        .execute()
      if (b.ownerId && b.ownerId !== vm.owner_id) closeScreens(vm.node_id, vm.id, vm.owner_id)
      if (b.trafficLimit) await checkTraffic('vm', [vm.id], false)
      await changed(actor, vm, 'update', b)
    },
  })
  route('DELETE /:vmId', {
    summary: 'Delete a virtual machine with its disks and backups',
    policy: { admin: 'admin.vms.manage', elevated: true },
    query: z.object({ force: z.stringbool().default(false) }),
    response: job,
    handler: async ({ actor, params, query }) => {
      const { vm } = await one(actor, params, 'admin')
      if (!query.force) needNode(vm)
      await claim(vm, 'deleting')
      closeScreens(vm.node_id, vm.id)
      const jobId = await work(actor, vm, 'vm.delete', { force: query.force })
      await audit(actor, {
        action: 'vm.delete',
        targetType: 'vm',
        targetId: vm.id,
        changes: { name: vm.name },
      })
      return { jobId }
    },
  })
  route('POST /:vmId/power', {
    summary: 'Start, stop or restart',
    policy: user,
    body: z.object({ action: z.enum(['start', 'stop', 'restart', 'reset', 'kill']) }),
    handler: async ({ actor, params, body }) => {
      const { vm } = await one(actor, params, 'connect')
      if (body.action === 'start') {
        if (vm.suspended_at) throw new ApiError(403, 'vm_suspended', { reason: vm.suspend_reason })
        if (vm.status !== 'ready') throw conflict(vm.status === 'failed' ? 'vm_not_installed' : 'vm_busy')
        // Settings may have changed while the node was away.
        await push(vm.node_id)
      }
      await command(
        vm.node_id,
        { case: 'vmPower', value: { vmId: vm.id, action: body.action } },
        40_000,
        actor,
      )
      await audit(actor, {
        action: `vm.power.${body.action}`,
        targetType: 'vm',
        targetId: vm.id,
        changes: { name: vm.name },
      })
    },
  })
  route('POST /:vmId/suspend', {
    summary: 'Suspend or release a virtual machine',
    policy: { admin: 'admin.vms.manage' },
    body: z.object({ suspended: z.boolean(), reason: z.string().max(500).default('') }),
    handler: async ({ actor, params, body }) => {
      const { vm } = await one(actor, params, 'admin')
      await db
        .updateTable('vms')
        .set({ suspended_at: body.suspended ? new Date() : null, suspend_reason: body.reason || null })
        .where('id', '=', vm.id)
        .execute()
      await changed(actor, vm, body.suspended ? 'suspend' : 'release', { reason: body.reason })
    },
  })
  route('GET /:vmId/log', {
    summary: 'What the machine wrote to its serial port since it was started',
    policy: user,
    response: z.object({ log: z.string() }),
    handler: async ({ actor, params }) => {
      const { vm } = await one(actor, params)
      const r = await command(vm.node_id, { case: 'vmLog', value: { vmId: vm.id } })
      return { log: String(r?.log ?? '').slice(-65_536) }
    },
  })
  route('GET /:vmId/metrics', {
    summary: 'Usage over time',
    policy: user,
    query: z.object({ range: z.enum(['1h', '24h', '7d', '30d', '1y']).default('1h') }),
    response: z.array(
      z.object({
        at: iso,
        cpu: z.number(),
        mem: z.number(),
        disk: z.number(),
        netRx: z.number(),
        netTx: z.number(),
      }),
    ),
    handler: async ({ actor, params, query }) => {
      const { vm } = await one(actor, params, 'read')
      return (await history(vm.id, query.range)).map(({ players: _, ...r }: any) => r)
    },
  })

  // ── Network ─────────────────────────────────────────────────────────────────
  route('PUT /:vmId/firewall', {
    summary: 'Set the firewall. It works on the node, so nothing inside the machine can switch it off.',
    policy: user,
    body: vmFirewall,
    handler: async ({ actor, params, body }) => {
      const { vm, admin } = await one(actor, params)
      if (!body.blockMail && !admin && !vmLimits.parse(vm.limits).mail)
        throw new ApiError(403, 'vm_mail_blocked')
      await db
        .updateTable('vms')
        .set({ firewall: JSON.stringify(body) })
        .where('id', '=', vm.id)
        .execute()
      await changed(actor, vm, 'firewall', {
        rules: body.rules.length,
        denyIn: body.denyIn,
        denyOut: body.denyOut,
      })
    },
  })
  route('POST /:vmId/forwards', {
    summary: 'Open a port of the node for a machine behind its address',
    policy: user,
    status: 201,
    body: z.object({
      protocol: vmProtocol,
      target: z.number().int().min(1).max(65535),
      /** Only administrators choose the port on the node. */
      port: z.number().int().min(1).max(65535).optional(),
    }),
    response: z.object({ id: z.string(), port: z.number() }),
    handler: async ({ actor, params, body: b }) => {
      const { vm, admin } = await one(actor, params, 'connect')
      if (b.port && !admin) throw new ApiError(403, 'forbidden', { permission: 'admin.vms.manage' })
      const p = await vmParts([vm.id])
      if (!p.addresses.some((a) => a.nat)) throw conflict('vm_no_nat')
      if (!admin && p.forwards.length >= limitsOf(vm.limits).forwards) throw conflict('vm_forward_limit')
      const id = uuidv7()
      const port = await db.transaction().execute(async (trx) => {
        await trx
          .selectFrom('vm_hosts')
          .select('node_id')
          .where('node_id', '=', vm.node_id)
          .forUpdate()
          .execute()
        const problem = b.port && (await portProblem(trx, vm.node_id, b.protocol, b.port, vm.id))
        if (problem) throw conflict(problem, { ports: String(b.port) })
        const port = b.port ?? (await takePort(trx, vm.node_id))
        await trx
          .insertInto('vm_forwards')
          .values({ id, vm_id: vm.id, node_id: vm.node_id, protocol: b.protocol, port, target: b.target })
          .execute()
        return port
      })
      await changed(actor, vm, 'forward.create', { port, target: b.target })
      return { id, port }
    },
  })
  route('DELETE /:vmId/forwards/:forwardId', {
    summary: 'Close a port again',
    policy: user,
    handler: async ({ actor, params }) => {
      const { vm } = await one(actor, params, 'connect')
      const r = await db
        .deleteFrom('vm_forwards')
        .where('id', '=', (params as any).forwardId)
        .where('vm_id', '=', vm.id)
        .returning('port')
        .executeTakeFirst()
      if (!r) throw notFound('forward')
      await changed(actor, vm, 'forward.delete', { port: r.port })
    },
  })
  route('PUT /:vmId/networks', {
    summary: 'Change the addresses of a machine. They are active after the next start.',
    policy: { admin: 'admin.vms.manage' },
    body: z.object({
      networks: createVm.shape.networks,
      /** Without an IPv4 address among `networks`, share the one of the node and get ports there. */
      ipv4: z.boolean().default(false),
    }),
    handler: async ({ actor, params, body }) => {
      const { vm } = await one(actor, params, 'admin')
      assertIdle(vm)
      if (vm.state !== 'offline') throw conflict('vm_running')
      await db.transaction().execute(async (trx) => {
        const old = await trx
          .selectFrom('vm_addresses')
          .innerJoin('vm_networks as n', 'n.id', 'vm_addresses.network_id')
          .select(['vm_addresses.network_id', 'vm_addresses.ip', 'n.nat'])
          .where('vm_id', '=', vm.id)
          .execute()
        // Its owner may have closed ports on purpose.
        const shared = old.some((o) => o.nat)
        const families = new Set<boolean>()
        await trx.deleteFrom('vm_addresses').where('vm_id', '=', vm.id).execute()
        let nat = false
        for (const n of body.networks) {
          const same = old.find((o) => o.network_id === n.id)
          const a = await takeAddress(
            trx,
            vm.node_id,
            n.id,
            vm.id,
            n.ip ?? (same ? plain(same.ip) : undefined),
          )
          if (families.has(a.v6)) throw conflict('vm_one_address_per_family')
          families.add(a.v6)
          nat ||= a.nat
        }
        if (body.ipv4 && !families.has(false)) nat = (await takeSharedIPv4(trx, vm.node_id, vm.id)).nat
        if (!nat) await trx.deleteFrom('vm_forwards').where('vm_id', '=', vm.id).execute()
        else if (!shared) await firstPorts(trx, vm)
        await trx
          .updateTable('vms')
          .set({ cloud_revision: vm.cloud_revision + 1 })
          .where('id', '=', vm.id)
          .execute()
      })
      await syncName(vm.id)
      await changed(actor, vm, 'network')
    },
  })
  route('POST /:vmId/ipv4', {
    summary:
      'Let a machine without IPv4 share the address of its node, with ports there. Active after the next start.',
    policy: { admin: 'admin.vms.manage' },
    response: z.object({ added: z.boolean() }),
    handler: async ({ actor, params }) => {
      const { vm } = await one(actor, params, 'admin')
      assertIdle(vm)
      const added = await db.transaction().execute(async (trx) => {
        await trx.selectFrom('vms').select('id').where('id', '=', vm.id).forUpdate().execute()
        const has = await trx.selectFrom('vm_addresses').select('ip').where('vm_id', '=', vm.id).execute()
        if (has.some((a) => is4(plain(a.ip)))) return false
        await takeSharedIPv4(trx, vm.node_id, vm.id)
        await firstPorts(trx, vm)
        await trx
          .updateTable('vms')
          .set({ cloud_revision: vm.cloud_revision + 1 })
          .where('id', '=', vm.id)
          .execute()
        return true
      })
      if (added) {
        await syncName(vm.id)
        await changed(actor, vm, 'network')
      }
      return { added }
    },
  })
  route('PUT /:vmId/name', {
    summary: 'Give the machine a domain name, or remove it',
    policy: { admin: 'admin.vms.manage' },
    body: z.object({ name: vmNaming.nullable() }),
    handler: async ({ actor, params, body }) => {
      const { vm } = await one(actor, params, 'admin')
      const old = (await vmParts([vm.id])).names[0]
      const n = body.name
      if (
        n &&
        !(await db.selectFrom('dns_domains').select('id').where('id', '=', n.domainId).executeTakeFirst())
      )
        throw notFound('domain')
      // The same name with other uses keeps its records.
      if (n && old && old.domain_id === n.domainId && old.name === n.pattern)
        await db
          .updateTable('vm_names')
          .set({ uses: JSON.stringify(n.uses), locked: n.locked })
          .where('vm_id', '=', vm.id)
          .execute()
      else {
        await dropName(vm.id)
        if (n) await giveName(db, { id: vm.id, name: vm.name, node: vm.node_name }, n)
      }
      await syncName(vm.id)
      await changed(actor, vm, 'name', { name: n?.pattern ?? null, locked: n?.locked })
    },
  })

  // ── System and disks ────────────────────────────────────────────────────────
  route('GET /:vmId/cloud', {
    summary: 'First-start settings, without the password',
    policy: user,
    response: vmCloud.omit({ password: true }).extend({ password: z.boolean() }).nullable(),
    handler: async ({ actor, params }) => {
      const { vm } = await one(actor, params)
      const c = cloudOf(vm)
      if (!c) return null
      const { hash, password: _, former: _f, changedAt: _c, ...rest } = c
      return { ...rest, password: !!hash }
    },
  })
  route('GET /:vmId/credentials', {
    summary: 'Show the login. Only the owner gets the password.',
    policy: user,
    secret: true,
    response: z.object({ username: z.string(), password: z.string().nullable() }),
    handler: async ({ actor, params }) => {
      const { vm } = await one(actor, params)
      if (!readsPassword(actor, vm)) throw new ApiError(403, 'vm_password_owner')
      const c = cloudOf(vm)
      if (!c) throw conflict('vm_no_cloud')
      await audit(actor, {
        action: 'vm.credentials',
        targetType: 'vm',
        targetId: vm.id,
        changes: { name: vm.name },
      })
      return { username: c.username, password: c.password ?? null }
    },
  })
  route('PUT /:vmId/login', {
    summary: 'Change the user name or password. Active after the next start, or after a restart here.',
    policy: user,
    body: vmLogin,
    handler: async ({ actor, params, body }) => {
      const { vm } = await one(actor, params)
      const old = cloudOf(vm)
      if (!old) throw conflict('vm_no_cloud')
      assertIdle(vm)
      const c = keep({ ...old, username: body.username ?? old.username, password: body.password }, old)
      await db
        .updateTable('vms')
        .set({ cloud_enc: sealed(vm.id, c) })
        .where('id', '=', vm.id)
        .execute()
      // What changed, but never the password itself.
      await changed(actor, vm, 'login', { username: c.username, password: body.password !== undefined })
    },
  })
  route('PUT /:vmId/cloud', {
    summary: 'Change the first-start settings. cloud-init applies them at the next start.',
    policy: user,
    body: vmCloud,
    handler: async ({ actor, params, body }) => {
      const { vm } = await one(actor, params)
      const old = cloudOf(vm)
      if (!old) throw conflict('vm_no_cloud')
      await db
        .updateTable('vms')
        .set({ cloud_enc: sealed(vm.id, keep(body, old)), cloud_revision: vm.cloud_revision + 1 })
        .where('id', '=', vm.id)
        .execute()
      await changed(actor, vm, 'cloud')
    },
  })
  route('POST /:vmId/reinstall', {
    summary: 'Install a system from scratch. The first disk is erased, further disks and backups stay.',
    policy: user,
    body: z.object({ imageId: z.uuid(), cloud: vmCloud }),
    response: job,
    handler: async ({ actor, params, body: b }) => {
      const { vm, admin } = await one(actor, params)
      mayInstall(vm, admin, b.imageId)
      needNode(vm)
      if (vm.suspended_at) throw new ApiError(403, 'vm_suspended', { reason: vm.suspend_reason })
      const i = await db.selectFrom('vm_images').selectAll().where('id', '=', b.imageId).executeTakeFirst()
      if (!i?.enabled || i.kind !== 'cloud') throw notFound('image')
      const first = (await vmParts([vm.id])).disks[0]
      if (Number(i.min_disk) > Number(first?.size ?? 0))
        throw invalid('disk_too_small', { min: Number(i.min_disk) })
      // The password may stay, everything else starts from zero.
      const old = cloudOf(vm)
      const { former: _, changedAt: _c, ...cloud } = keep(b.cloud, old)
      if (cloud.username === 'root' && cloud.hash) Object.assign(cloud, { changedAt: Date.now() })
      if (!cloud.hash && !cloud.sshKeys.length) throw invalid('vm_no_access')
      await claim(vm)
      await db
        .updateTable('vms')
        .set({
          image_id: i.id,
          cloud_enc: sealed(vm.id, cloud),
          // A new system is a new machine for cloud-init and gets new host keys.
          cloud_revision: 1,
          iso_image_id: null,
          iso_pool_id: null,
          boot_iso: false,
        })
        .where('id', '=', vm.id)
        .execute()
      await audit(actor, {
        action: 'vm.reinstall',
        targetType: 'vm',
        targetId: vm.id,
        changes: { name: vm.name, image: i.name },
      })
      return { jobId: await work(actor, vm, 'vm.create', { again: true }) }
    },
  })
  route('PUT /:vmId/iso', {
    summary: 'Insert an installation disk, or remove it. Active after the next start.',
    policy: user,
    body: z.object({ imageId: z.uuid().nullable(), first: z.boolean().default(true) }),
    response: z.object({ jobId: z.string().nullable() }),
    handler: async ({ actor, params, body: b }) => {
      const { vm, admin } = await one(actor, params)
      if (!b.imageId || b.imageId === vm.iso_image_id) {
        await db
          .updateTable('vms')
          .set({
            boot_iso: !!b.imageId && b.first,
            ...(b.imageId ? {} : { iso_image_id: null, iso_pool_id: null }),
          })
          .where('id', '=', vm.id)
          .execute()
        await changed(actor, vm, 'iso')
        return { jobId: null }
      }
      mayInstall(vm, admin, b.imageId)
      needNode(vm)
      const i = await db.selectFrom('vm_images').selectAll().where('id', '=', b.imageId).executeTakeFirst()
      if (!i?.enabled || i.kind !== 'iso') throw notFound('image')
      await db.updateTable('vms').set({ boot_iso: b.first }).where('id', '=', vm.id).execute()
      await audit(actor, {
        action: 'vm.iso',
        targetType: 'vm',
        targetId: vm.id,
        changes: { name: vm.name, image: i.name },
      })
      return { jobId: await work(actor, vm, 'vm.image', { imageId: i.id }) }
    },
  })
  route('POST /:vmId/disks', {
    summary: 'Add an empty disk to a machine that is off',
    policy: { admin: 'admin.vms.manage' },
    status: 201,
    body: z.object({ poolId: z.uuid(), size: vmDiskSize }),
    response: z.object({ id: z.string(), jobId: z.string() }),
    handler: async ({ actor, params, body: b }) => {
      const { vm } = await one(actor, params, 'admin')
      assertIdle(vm)
      needNode(vm)
      if (vm.state !== 'offline') throw conflict('vm_running')
      await checkRoom(vm.node_id, { vcpus: 0, memory: 0, disks: [b] }, vm.id)
      const { disks } = await vmParts([vm.id])
      if (disks.length >= 16) throw conflict('vm_disk_limit')
      const id = uuidv7()
      await db
        .insertInto('vm_disks')
        .values({
          id,
          vm_id: vm.id,
          pool_id: b.poolId,
          size: b.size,
          position: (disks.at(-1)?.position ?? -1) + 1,
        })
        .execute()
      const jobId = await work(actor, vm, 'vm.task', {
        op: 'copy',
        files: [{ to: { poolId: b.poolId, kind: 'disks', name: id }, size: b.size }],
      })
      await changed(actor, vm, 'disk.create', { size: b.size })
      return { id, jobId }
    },
  })
  const disk = async (vm: VmRow, params: unknown) => {
    const { disks } = await vmParts([vm.id])
    const i = disks.findIndex((d) => d.id === (params as any).diskId)
    if (i < 0) throw notFound('disk')
    return { d: disks[i]!, first: i === 0 }
  }
  route('PATCH /:vmId/disks/:diskId', {
    summary: 'Make a disk larger, also while the machine runs',
    policy: { admin: 'admin.vms.manage' },
    body: z.object({ size: vmDiskSize }),
    response: job,
    handler: async ({ actor, params, body: b }) => {
      const { vm } = await one(actor, params, 'admin')
      assertIdle(vm)
      needNode(vm)
      const { d } = await disk(vm, params)
      if (b.size <= Number(d.size)) throw invalid('disk_only_grows')
      await checkRoom(
        vm.node_id,
        { vcpus: 0, memory: 0, disks: [{ poolId: d.pool_id, size: b.size - Number(d.size) }] },
        vm.id,
      )
      await db.updateTable('vm_disks').set({ size: b.size }).where('id', '=', d.id).execute()
      const jobId = await work(actor, vm, 'vm.task', {
        op: 'grow',
        files: [{ to: { poolId: d.pool_id, kind: 'disks', name: d.id }, size: b.size }],
      })
      await changed(actor, vm, 'disk.grow', { size: b.size })
      return { jobId }
    },
  })
  route('DELETE /:vmId/disks/:diskId', {
    summary: 'Delete a further disk of a machine that is off',
    policy: { admin: 'admin.vms.manage', elevated: true },
    response: job,
    handler: async ({ actor, params }) => {
      const { vm } = await one(actor, params, 'admin')
      assertIdle(vm)
      needNode(vm)
      if (vm.state !== 'offline') throw conflict('vm_running')
      const { d, first } = await disk(vm, params)
      if (first) throw conflict('vm_first_disk')
      await db.deleteFrom('vm_disks').where('id', '=', d.id).execute()
      const jobId = await work(actor, vm, 'vm.task', {
        op: 'delete',
        files: [{ to: { poolId: d.pool_id, kind: 'disks', name: d.id } }],
      })
      await changed(actor, vm, 'disk.delete', { size: Number(d.size) })
      return { jobId }
    },
  })
  route('GET /:vmId/targets', {
    summary: 'Nodes of the cluster this machine can move to',
    policy: { admin: 'admin.vms.manage' },
    response: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        ok: z.boolean(),
        pools: z.array(z.object({ id: z.string(), name: z.string(), free: z.number() })),
        networks: z.array(z.object({ id: z.string(), name: z.string(), v6: z.boolean() })),
      }),
    ),
    handler: async ({ actor, params }) => {
      const { vm } = await one(actor, params, 'admin')
      const h = await hostRow(vm.node_id)
      if (!h?.cluster_id) return []
      const all = await db
        .selectFrom('vm_hosts as h')
        .innerJoin('nodes as n', 'n.id', 'h.node_id')
        .select(['n.id', 'n.name', 'h.roles'])
        .where('h.cluster_id', '=', h.cluster_id)
        .where('h.enabled', '=', true)
        .where('n.id', '!=', vm.node_id)
        .orderBy('n.name')
        .execute()
      const out = []
      for (const n of all.filter((x) => x.roles.includes('compute')))
        out.push({
          id: n.id,
          name: n.name,
          ok: isOnline(n.id) && (await connected(n.id, vm.node_id)),
          pools: (await db.selectFrom('vm_pools').selectAll().where('node_id', '=', n.id).execute())
            .filter((p) => p.kinds.includes('disks'))
            .map((p) => ({ id: p.id, name: p.name, free: Number(p.total) - Number(p.used) })),
          networks: (
            await db
              .selectFrom('vm_networks')
              .select(['id', 'name', 'cidr'])
              .where('node_id', '=', n.id)
              .execute()
          ).map((x) => ({ id: x.id, name: x.name, v6: x.cidr.includes(':') })),
        })
      return out
    },
  })
  route('POST /:vmId/move', {
    summary: 'Move a machine to another node of the cluster. It is off while its disks are copied.',
    policy: { admin: 'admin.vms.manage' },
    body: z.object({ nodeId: z.uuid(), poolId: z.uuid(), networkIds: z.array(z.uuid()).max(8) }),
    response: job,
    handler: async ({ actor, params, body: b }) => {
      const { vm } = await one(actor, params, 'admin')
      const n = await db
        .selectFrom('nodes')
        .select(['id', 'name', 'location_id'])
        .where('id', '=', b.nodeId)
        .executeTakeFirst()
      if (!n || !canAdmin(actor, 'admin.vms.manage', { nodeId: n.id, locationId: n.location_id }))
        throw notFound('node')
      needNode(vm)
      if (n.id === vm.node_id) throw conflict('same_node')
      const h = await requireHost(n.id)
      if (!h.roles.includes('compute')) throw conflict('vm_role_missing')
      if (!isOnline(n.id)) throw new ApiError(503, 'node_offline')
      if (!(await connected(n.id, vm.node_id))) throw conflict('not_connected')
      const { disks } = await vmParts([vm.id])
      await checkRoom(n.id, {
        vcpus: vm.vcpus,
        memory: Number(vm.memory),
        disks: disks.map((d) => ({ poolId: b.poolId, size: Number(d.size) })),
      })
      await claim(vm)
      await audit(actor, {
        action: 'vm.move',
        targetType: 'vm',
        targetId: vm.id,
        changes: { name: vm.name, node: n.name },
      })
      return { jobId: await work(actor, vm, 'vm.move', b) }
    },
  })

  // ── Backups ─────────────────────────────────────────────────────────────────
  route('GET /:vmId/backups', {
    summary: 'Backups of a machine',
    policy: user,
    response: z.object({
      items: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          status: z.string(),
          automatic: z.boolean(),
          size: z.number(),
          error: z.string().nullable(),
          place: z.string(),
          elsewhere: z.boolean(),
          createdAt: iso,
        }),
      ),
      pools: z.array(z.object({ id: z.string(), name: z.string(), elsewhere: z.boolean() })),
      limit: z.number(),
    }),
    handler: async ({ actor, params }) => {
      const { vm } = await one(actor, params, 'read')
      const rows = await db
        .selectFrom('vm_backups as b')
        .innerJoin('vm_pools as p', 'p.id', 'b.pool_id')
        .innerJoin('nodes as n', 'n.id', 'p.node_id')
        .selectAll('b')
        .select(['p.name as pool', 'n.name as node', 'p.node_id'])
        .where('vm_id', '=', vm.id)
        .orderBy('b.id', 'desc')
        .execute()
      return {
        items: rows.map((b) => ({
          id: b.id,
          name: b.name,
          status: b.status,
          automatic: b.automatic,
          size: Number(b.size),
          error: b.error,
          place: `${b.node} · ${b.pool}`,
          elsewhere: b.node_id !== vm.node_id,
          createdAt: b.created_at,
        })),
        pools: (await backupPools(vm.node_id)).map((p) => ({
          id: p.id,
          name: `${p.node_name} · ${p.name}`,
          elsewhere: p.node_id !== vm.node_id,
        })),
        limit: limitsOf(vm.limits).backups,
      }
    },
  })
  route('POST /:vmId/backups', {
    summary: 'Back up all disks. The machine keeps running.',
    policy: user,
    status: 201,
    body: z.object({ name: z.string().trim().max(100).default(''), poolId: z.uuid().optional() }),
    response: z.object({ id: z.string(), jobId: z.string() }),
    handler: async ({ actor, params, body }) => {
      const { vm, admin } = await one(actor, params)
      const n = await db
        .selectFrom('vm_backups')
        .select((e) => e.fn.countAll<number>().as('n'))
        .where('vm_id', '=', vm.id)
        .where('automatic', '=', false)
        .where('status', '!=', 'failed')
        .executeTakeFirstOrThrow()
      if (!admin && Number(n.n) >= limitsOf(vm.limits).backups) throw conflict('backup_limit')
      const r = await startBackup(vm, { actorId: actor.userId, name: body.name, poolId: body.poolId })
      await audit(actor, {
        action: 'vm.backup.create',
        targetType: 'vm',
        targetId: vm.id,
        changes: { name: vm.name },
      })
      return r
    },
  })
  const backupOf = async (vm: VmRow, params: unknown) => {
    const b = await db
      .selectFrom('vm_backups')
      .selectAll()
      .where('id', '=', (params as any).backupId)
      .where('vm_id', '=', vm.id)
      .executeTakeFirst()
    if (!b) throw notFound('backup')
    return b
  }
  route('DELETE /:vmId/backups/:backupId', {
    summary: 'Delete a backup',
    policy: user,
    response: job,
    handler: async ({ actor, params }) => {
      const { vm } = await one(actor, params)
      const b = await backupOf(vm, params)
      const r = await removeBackup(b.id, actor.userId)
      await audit(actor, {
        action: 'vm.backup.delete',
        targetType: 'vm',
        targetId: vm.id,
        changes: { name: vm.name },
      })
      return r
    },
  })
  route('POST /:vmId/backups/:backupId/restore', {
    summary: 'Bring all disks back to a backup. What was written since then is lost.',
    policy: user,
    response: job,
    handler: async ({ actor, params }) => {
      const { vm } = await one(actor, params)
      needNode(vm)
      const b = await backupOf(vm, params)
      if (b.status !== 'ready') throw conflict('backup_not_ready')
      await claim(vm)
      await audit(actor, {
        action: 'vm.backup.restore',
        targetType: 'vm',
        targetId: vm.id,
        changes: { name: vm.name },
      })
      return { jobId: await work(actor, vm, 'vm.restore', { backupId: b.id }) }
    },
  })
  route('PUT /:vmId/backup-plan', {
    summary: 'Back up on a schedule',
    policy: user,
    body: vmBackupPlan,
    handler: async ({ actor, params, body }) => {
      const { vm, admin } = await one(actor, params)
      if (!admin && body.every !== 'never' && body.keep > limitsOf(vm.limits).backups)
        throw conflict('backup_limit')
      if (body.poolId && !(await backupPools(vm.node_id)).some((p) => p.id === body.poolId))
        throw notFound('pool')
      await db
        .updateTable('vms')
        .set({ backup: JSON.stringify(body) })
        .where('id', '=', vm.id)
        .execute()
      await audit(actor, {
        action: 'vm.backup.plan',
        targetType: 'vm',
        targetId: vm.id,
        changes: { name: vm.name, ...body },
      })
    },
  })

  // ── Screen ──────────────────────────────────────────────────────────────────
  // `console` is the serial line as a terminal, `screen` the picture of the graphics card.
  for (const kind of ['console', 'screen']) {
    routes.push({ method: 'GET', url: `/api/v1/vms/:vmId/${kind}`, policy: { user: true } })
    app.get(
      `/api/v1/vms/:vmId/${kind}`,
      {
        websocket: true,
        schema: { hide: true } as any,
        preValidation: async (req: FastifyRequest) => {
          const { actor } = await authorize(req, { user: true })
          const id = (req.params as { vmId: string }).vmId
          if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound('vm')
          ;(req as any).vm = (await requireVm(actor!, id, 'connect')).vm
        },
      },
      (ws, req) => {
        const vm = (req as any).vm as VmRow
        if (!isOnline(vm.node_id)) return ws.close(4503, 'node_offline')
        const up = new WebSocket(`ws://node/v1/vms/${vm.id}/${kind}`, {
          agent: agentFor(vm.node_id),
          headers: {
            authorization: `Bearer ${nodeToken(vm.node_id, { userId: req.actor!.userId, serverId: vm.id, permissions: ['vm.screen'] })}`,
          },
        })
        const early: Buffer[] = []
        ws.on('message', (m: Buffer) => {
          if (up.readyState === WebSocket.OPEN) up.send(m)
          else if (early.length < 50) early.push(m)
        })
        up.on('open', () => early.forEach((m) => up.send(m)))
        up.on('message', (m: Buffer, binary: boolean) => {
          ws.send(m, { binary })
          // Slow lines get fewer pictures instead of an ever-growing queue: the machine waits until this is through.
          if (ws.bufferedAmount > 2_000_000) {
            up.pause()
            const t = setInterval(() => {
              if (ws.bufferedAmount < 500_000 || ws.readyState !== WebSocket.OPEN) {
                clearInterval(t)
                up.resume()
              }
            }, 50)
          }
        })
        up.on('close', () => ws.close(4409, 'vm_off'))
        up.on('error', () => ws.close(4409, 'vm_off'))
        ws.on('close', () => up.terminate())
      },
    )
  }
}

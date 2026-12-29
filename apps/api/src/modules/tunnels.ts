import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { config } from '../core/config.ts'
import { encrypt } from '../core/crypto.ts'
import { ApiError, conflict, invalid } from '../core/errors.ts'
import { capabilities, command, isOnline } from '../core/gateway.ts'
import { router } from '../core/http.ts'
import { type Actor, nodeScope } from '../core/policy.ts'
import {
  addressOf,
  onPanelMachine,
  panelCanLend,
  panelState,
  pushPanel,
  pushTunnel,
  seal,
  sealGate,
  sealPanel,
} from '../core/tunnel.ts'
import { type Db, db } from '../db/index.ts'
import { requireNode } from './nodes.ts'
import { wgKeys, wgPublic } from './vm/core.ts'
import { syncName } from './vm/jobs.ts'

const wgKey = z.string().regex(/^[A-Za-z0-9+/]{43}=$/)
export const wgEndpoint = z.string().regex(/^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]{1,253}):\d{1,5}$/)
const body = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('gateway'), gatewayNodeId: z.uuid() }),
  z.object({
    kind: z.literal('panel'),
    /** Where the server of the panel is reached directly, not through a service in between. */
    address: z.string().regex(/^([A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|[0-9a-fA-F:]+)$/),
  }),
  z.object({
    kind: z.literal('wireguard'),
    /** Without one the stored key stays, or a new one is made. */
    privateKey: wgKey.optional(),
    /** An empty text removes it. */
    presharedKey: z.union([wgKey, z.literal('')]).optional(),
    addresses: z
      .array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]))
      .min(1)
      .max(8),
    mtu: z.number().int().min(1280).max(9000).default(1420),
    peerPublicKey: wgKey,
    endpoint: wgEndpoint,
    keepalive: z.number().int().min(0).max(65535).default(25),
  }),
])
const peer = z.object({
  /** Seconds since the other end answered last. Null: never. */
  seconds: z.number().nullable(),
  rx: z.number(),
  tx: z.number(),
})
const view = z.object({
  supported: z.boolean(),
  tunnel: z
    .object({
      kind: z.enum(['panel', 'gateway', 'wireguard']),
      gateway: z.object({ id: z.string(), name: z.string(), port: z.number() }).nullable(),
      sftpPort: z.number().nullable(),
      publicKey: z.string(),
      addresses: z.array(z.string()),
      mtu: z.number(),
      peerPublicKey: z.string(),
      endpoint: z.string(),
      keepalive: z.number(),
      presharedKey: z.boolean(),
    })
    .nullable(),
  /** Null when the node does not answer. */
  state: z.object({ problem: z.string().nullable(), peer: peer.nullable() }).nullable(),
  /** Nodes that use the line of this one. */
  clients: z.array(
    z.object({ id: z.string(), name: z.string(), sftpPort: z.number().nullable(), peer: peer.nullable() }),
  ),
  /** Ports that this node needs itself and does not pass on. */
  refused: z.array(z.number()),
  /** The server of the panel as the way out. It needs no daemon. */
  panel: z.object({
    address: z.string(),
    port: z.number(),
    /** Why it cannot be chosen, as the code of an error. */
    reason: z.string().nullable(),
  }),
  /** Nodes this one could go through. */
  gateways: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      address: z.string().nullable(),
      panel: z.boolean(),
      online: z.boolean(),
      /** Why it cannot be chosen, as the code of an error. */
      reason: z.string().nullable(),
    }),
  ),
})

const ready = (nodeId: string) => {
  if (!isOnline(nodeId)) throw new ApiError(503, 'node_offline')
  if (!capabilities(nodeId).includes('tunnel')) throw conflict('daemon_too_old')
}
const asPeer = (p: any): z.infer<typeof peer> | null =>
  p
    ? {
        seconds: typeof p.seconds === 'number' ? p.seconds : null,
        rx: Number(p.rx) || 0,
        tx: Number(p.tx) || 0,
      }
    : null
/** A port at the gateway for the SFTP server of the node, because the gateway has one of its own. */
async function sftpPort(trx: Db) {
  const used = await sql<{ port: number }>`
    select port from allocations where port between 20022 and 21999
    union select port from vm_forwards where port between 20022 and 21999
    union select sftp_port from node_tunnels where sftp_port is not null`.execute(trx)
  const taken = new Set(used.rows.map((r) => r.port))
  for (let p = 20_022; p < 22_000; p++) if (!taken.has(p)) return p
  throw conflict('no_free_port')
}
/** Ports that both sides already use for servers. Free ones that clash are simply not given out. */
async function clashes(trx: Db, nodeId: string) {
  const r = await sql<{ port: number }>`
    select port from (select port from allocations where node_id = ${nodeId}::uuid and server_id is not null
      union select port from vm_forwards where node_id = ${nodeId}::uuid) p where shared_port_taken(${nodeId}::uuid, port) order by port`.execute(
    trx,
  )
  return r.rows.map((x) => x.port)
}
async function names(nodeId: string) {
  const rows = await db
    .selectFrom('vm_names')
    .innerJoin('vms', 'vms.id', 'vm_names.vm_id')
    .select('vms.id')
    .where('vms.node_id', '=', nodeId)
    .execute()
  for (const v of rows) await syncName(v.id).catch(() => {})
}
const gatewayOf = async (nodeId: string) =>
  (
    await db
      .selectFrom('node_tunnels')
      .select('gateway_node_id')
      .where('node_id', '=', nodeId)
      .executeTakeFirst()
  )?.gateway_node_id ?? null

export default function tunnels(app: FastifyInstance) {
  const route = router(app, '/admin/nodes', 'Nodes')
  const manage = { admin: 'admin.nodes.manage', elevated: true } as const
  const id = (p: unknown) => (p as { nodeId: string }).nodeId

  route('GET /:nodeId/tunnel', {
    summary: 'How servers and private machines of a node reach the internet',
    policy: { admin: 'admin.nodes.read' },
    response: view,
    handler: async ({ actor, params }) => {
      const n = await requireNode(actor, id(params), 'admin.nodes.read')
      const [t, all, tunnels, lent] = await Promise.all([
        db
          .selectFrom('node_tunnels as t')
          .leftJoin('nodes as g', 'g.id', 't.gateway_node_id')
          .leftJoin('node_gateways as k', 'k.node_id', 't.gateway_node_id')
          .selectAll('t')
          .select(['g.name as gateway', 'k.port'])
          .where('t.node_id', '=', n.id)
          .executeTakeFirst(),
        db
          .selectFrom('nodes')
          .select(['id', 'name', 'address'])
          .where('id', '!=', n.id)
          .where(nodeScope(actor, 'admin.nodes.manage') as any)
          .orderBy('name')
          .execute(),
        db
          .selectFrom('node_tunnels as t')
          .innerJoin('nodes as n', 'n.id', 't.node_id')
          .select(['t.node_id', 't.gateway_node_id', 't.public_key', 't.sftp_port', 'n.name'])
          .execute(),
        db.selectFrom('panel_gateway').select(['address', 'port']).executeTakeFirst(),
      ])
      const own = t?.via_panel ? await panelState() : null
      const supported = !isOnline(n.id) || capabilities(n.id).includes('tunnel')
      const clients = tunnels.filter((x) => x.gateway_node_id === n.id)
      const s =
        (t || clients.length) && isOnline(n.id) && supported
          ? await command(n.id, { case: 'tunnelCheck', value: {} }, 5000).catch(() => null)
          : null
      return {
        supported,
        tunnel: t
          ? {
              kind: t.via_panel
                ? ('panel' as const)
                : t.gateway_node_id
                  ? ('gateway' as const)
                  : ('wireguard' as const),
              gateway: t.gateway_node_id
                ? { id: t.gateway_node_id, name: t.gateway!, port: t.port ?? 0 }
                : null,
              sftpPort: t.sftp_port,
              publicKey: t.public_key,
              addresses: t.sftp_port ? [addressOf(t.number, t.via_panel)] : t.addresses,
              mtu: t.mtu,
              peerPublicKey: t.peer_public_key,
              endpoint: t.endpoint,
              keepalive: t.keepalive,
              presharedKey: !!t.preshared_key_enc,
            }
          : null,
        state: s
          ? {
              problem: own?.problem ?? (typeof s.problem === 'string' ? s.problem.slice(0, 500) : null),
              peer: asPeer(s.up),
            }
          : null,
        clients: clients.map((c) => ({
          id: c.node_id,
          name: c.name,
          sftpPort: c.sftp_port,
          peer: asPeer((s?.clients as any[] | undefined)?.find((p) => p?.publicKey === c.public_key)),
        })),
        refused:
          own?.refused ??
          (Array.isArray(s?.refused) ? s.refused.map(Number).filter(Number.isInteger).slice(0, 100) : []),
        panel: {
          address: lent?.address ?? config.url.hostname.replace(/^\[|\]$/g, ''),
          port: lent?.port ?? 51818,
          reason: !panelCanLend() ? 'panel_tunnel_manual' : clients.length ? 'tunnel_chain' : null,
        },
        gateways: await Promise.all(
          all.map(async (g) => ({
            id: g.id,
            name: g.name,
            address: g.address,
            panel: await onPanelMachine(g.address),
            online: isOnline(g.id),
            reason: tunnels.some((x) => x.node_id === g.id)
              ? 'tunnel_chain'
              : !g.address
                ? 'gateway_needs_address'
                : !isOnline(g.id)
                  ? 'node_offline'
                  : !capabilities(g.id).includes('tunnel')
                    ? 'daemon_too_old'
                    : null,
          })),
        ),
      }
    },
  })

  const refresh = async (nodeId: string) => {
    const { touchServer } = await import('./servers.ts')
    const rows = await db
      .selectFrom('servers')
      .select('id')
      .where('node_id', '=', nodeId)
      .where('deleted_at', 'is', null)
      .execute()
    await Promise.all(rows.map((r) => touchServer(r.id).catch(() => {})))
  }
  route('PUT /:nodeId/tunnel', {
    summary: 'Send servers and private machines of a node through another node or a WireGuard server',
    policy: manage,
    body,
    handler: async ({ actor, params, body: b }) => {
      const n = await requireNode(actor, id(params), 'admin.nodes.manage')
      ready(n.id)
      const before = await gatewayOf(n.id)
      if (b.kind === 'gateway') await through(actor, n.id, b.gatewayNodeId)
      else if (b.kind === 'panel') await throughPanel(n.id, b.address)
      else await direct(n.id, b)
      await audit(actor, {
        action: 'node.tunnel',
        targetType: 'node',
        targetId: n.id,
        changes: {
          name: n.name,
          through: b.kind === 'gateway' ? b.gatewayNodeId : b.kind === 'panel' ? b.address : b.endpoint,
        },
      })
      // The gateway first, so it already knows the node when that one calls.
      if (b.kind === 'gateway') await pushTunnel(b.gatewayNodeId)
      // The first time it installs WireGuard.
      await pushPanel(b.kind === 'panel', b.kind === 'panel' ? 60 : 0)
      await pushTunnel(n.id, true)
      if (before && (b.kind !== 'gateway' || before !== b.gatewayNodeId))
        await pushTunnel(before).catch(() => {})
      await refresh(n.id)
      void names(n.id)
    },
  })
  async function through(actor: Actor, nodeId: string, gateway: string) {
    if (gateway === nodeId) throw invalid('same_node')
    const g = await requireNode(actor, gateway, 'admin.nodes.manage')
    if (!g.address) throw conflict('gateway_needs_address')
    ready(g.id)
    await db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(727275)`.execute(trx)
      const chain = await trx
        .selectFrom('node_tunnels')
        .select('node_id')
        .where((e) => e.or([e('node_id', '=', gateway), e('gateway_node_id', '=', nodeId)]))
        .executeTakeFirst()
      if (chain) throw conflict('tunnel_chain')
      const old = await trx
        .selectFrom('node_tunnels')
        .select('gateway_node_id')
        .where('node_id', '=', nodeId)
        .executeTakeFirst()
      if (old?.gateway_node_id === gateway) return
      const end = wgKeys()
      await trx
        .insertInto('node_gateways')
        .values({
          node_id: gateway,
          private_key_enc: encrypt(end.privateKey, sealGate(gateway)),
          public_key: end.publicKey,
        })
        .onConflict((c) => c.doNothing())
        .execute()
      await trx.deleteFrom('node_tunnels').where('node_id', '=', nodeId).execute()
      const k = wgKeys()
      await trx
        .insertInto('node_tunnels')
        .values({
          node_id: nodeId,
          gateway_node_id: gateway,
          sftp_port: await sftpPort(trx),
          private_key_enc: encrypt(k.privateKey, seal(nodeId, 'private_key')),
          public_key: k.publicKey,
        })
        .execute()
      const both = await clashes(trx, nodeId)
      if (both.length) throw conflict('tunnel_ports_taken', { ports: both.slice(0, 20).join(', ') })
    })
  }
  async function throughPanel(nodeId: string, address: string) {
    if (!panelCanLend()) throw conflict('panel_tunnel_manual')
    const moved = await db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(727275)`.execute(trx)
      const chain = await trx
        .selectFrom('node_tunnels')
        .select('node_id')
        .where('gateway_node_id', '=', nodeId)
        .executeTakeFirst()
      if (chain) throw conflict('tunnel_chain')
      const end = wgKeys()
      const before = await trx.selectFrom('panel_gateway').select('address').executeTakeFirst()
      await trx
        .insertInto('panel_gateway')
        .values({ private_key_enc: encrypt(end.privateKey, sealPanel), public_key: end.publicKey, address })
        .onConflict((c) => c.column('id').doUpdateSet({ address }))
        .execute()
      const old = await trx
        .selectFrom('node_tunnels')
        .select('via_panel')
        .where('node_id', '=', nodeId)
        .executeTakeFirst()
      if (!old?.via_panel) {
        await trx.deleteFrom('node_tunnels').where('node_id', '=', nodeId).execute()
        const k = wgKeys()
        await trx
          .insertInto('node_tunnels')
          .values({
            node_id: nodeId,
            via_panel: true,
            sftp_port: await sftpPort(trx),
            private_key_enc: encrypt(k.privateKey, seal(nodeId, 'private_key')),
            public_key: k.publicKey,
          })
          .execute()
      }
      const both = await clashes(trx, nodeId)
      if (both.length) throw conflict('tunnel_ports_taken', { ports: both.slice(0, 20).join(', ') })
      return !!before && before.address !== address
    })
    // The address counts for every node that uses the server of the panel.
    if (moved)
      for (const o of await db
        .selectFrom('node_tunnels')
        .select('node_id')
        .where('via_panel', '=', true)
        .where('node_id', '!=', nodeId)
        .execute())
        await pushTunnel(o.node_id).catch(() => {})
  }
  async function direct(nodeId: string, b: Extract<z.output<typeof body>, { kind: 'wireguard' }>) {
    if (!b.addresses.some((a) => !a.includes(':'))) throw invalid('tunnel_needs_address')
    if (
      await db
        .selectFrom('node_tunnels')
        .select('node_id')
        .where('gateway_node_id', '=', nodeId)
        .executeTakeFirst()
    )
      throw conflict('tunnel_chain')
    const old = await db
      .selectFrom('node_tunnels')
      .selectAll()
      .where('node_id', '=', nodeId)
      .where('sftp_port', 'is', null)
      .executeTakeFirst()
    const k = b.privateKey
      ? { privateKey: b.privateKey, publicKey: wgPublic(b.privateKey) }
      : old
        ? null
        : wgKeys()
    const set = {
      gateway_node_id: null,
      via_panel: false,
      sftp_port: null,
      addresses: b.addresses,
      mtu: b.mtu,
      peer_public_key: b.peerPublicKey,
      endpoint: b.endpoint,
      keepalive: b.keepalive,
      private_key_enc: k ? encrypt(k.privateKey, seal(nodeId, 'private_key')) : old!.private_key_enc,
      public_key: k ? k.publicKey : old!.public_key,
      preshared_key_enc:
        b.presharedKey === undefined
          ? (old?.preshared_key_enc ?? null)
          : b.presharedKey
            ? encrypt(b.presharedKey, seal(nodeId, 'preshared_key'))
            : null,
    }
    await db
      .insertInto('node_tunnels')
      .values({ node_id: nodeId, ...set })
      .onConflict((c) => c.column('node_id').doUpdateSet(set))
      .execute()
  }

  route('DELETE /:nodeId/tunnel', {
    summary: 'Use the own line of a node again',
    policy: manage,
    handler: async ({ actor, params }) => {
      const n = await requireNode(actor, id(params), 'admin.nodes.manage')
      // An offline node would keep the tunnel while the gateway already closed it.
      ready(n.id)
      const before = await gatewayOf(n.id)
      await db.deleteFrom('node_tunnels').where('node_id', '=', n.id).execute()
      await audit(actor, {
        action: 'node.tunnel',
        targetType: 'node',
        targetId: n.id,
        changes: { name: n.name, through: null },
      })
      await pushTunnel(n.id, true)
      if (before) await pushTunnel(before).catch(() => {})
      await pushPanel()
      await refresh(n.id)
      void names(n.id)
    },
  })
}

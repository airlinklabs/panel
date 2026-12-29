import { lookup } from 'node:dns/promises'
import { type RawBuilder, sql } from 'kysely'
import { db } from '../db/index.ts'
import { config } from './config.ts'
import { decrypt } from './crypto.ts'
import { capabilities, command, isOnline, onConnect, onSent } from './gateway.ts'
import { defineCron } from './jobs.ts'
import { log } from './log.ts'

/** Addresses inside the tunnels. This range is reserved for tests, so no real network uses it. */
export const RANGE = '198.19.0.0/16'
const GATE = '198.19.0.1'
export const addressOf = (number: number) => `198.19.${(number + 1) >> 8}.${(number + 1) & 255}`
export const seal = (nodeId: string, field: string) => `node_tunnels:${field}:${nodeId}`
export const sealGate = (nodeId: string) => `node_gateways:private_key:${nodeId}`

/** Where people reach a node: its own address, or the one of the gateway it is connected through. */
export const publicAddress = (nodes = 'nodes'): RawBuilder<string | null> =>
  sql<
    string | null
  >`coalesce((select g.address from node_tunnels t join nodes g on g.id = t.gateway_node_id where t.node_id = ${sql.ref(`${nodes}.id`)}), ${sql.ref(`${nodes}.address`)})`
/** True for a port of `allocations` that nobody else uses at the same public address. */
export const portUsable = sql<boolean>`not shared_port_taken(allocations.node_id, allocations.port)`
export const endpoint = (host: string, port: number) => `${host.includes(':') ? `[${host}]` : host}:${port}`

/** The panel and this node are the same machine, as far as their addresses tell. */
export async function onPanelMachine(address: string | null) {
  if (!address) return false
  const host = config.url.hostname
  if (address === host) return true
  const ips = async (h: string) =>
    (await lookup(h.replace(/^\[|\]$/g, ''), { all: true }).catch(() => [])).map((a) => a.address)
  const [a, b] = await Promise.all([ips(address), ips(host)])
  return a.some((x) => b.includes(x))
}

async function ports(nodeId: string, ip: string, sftpPort: number, sftp: number) {
  const [servers, machines] = await Promise.all([
    db
      .selectFrom('allocations')
      .select('port')
      .where('node_id', '=', nodeId)
      .where('server_id', 'is not', null)
      .orderBy('port')
      .execute(),
    db
      .selectFrom('vm_forwards')
      .select(['port', 'protocol'])
      .where('node_id', '=', nodeId)
      .orderBy('port')
      .execute(),
  ])
  return [
    ...[...new Set(servers.map((s) => s.port))].flatMap((port) =>
      ['tcp', 'udp'].map((protocol) => ({ ip, protocol, port, target: port })),
    ),
    ...machines.map((m) => ({ ip, protocol: m.protocol, port: m.port, target: m.port })),
    ...(sftp ? [{ ip, protocol: 'tcp', port: sftpPort, target: sftp }] : []),
  ]
}
export async function tunnelState(nodeId: string) {
  const own = await db
    .selectFrom('node_tunnels as t')
    .leftJoin('nodes as g', 'g.id', 't.gateway_node_id')
    .leftJoin('node_gateways as k', 'k.node_id', 't.gateway_node_id')
    .selectAll('t')
    .select(['g.address as gateway_address', 'k.public_key as gateway_key', 'k.port as gateway_port'])
    .where('t.node_id', '=', nodeId)
    .executeTakeFirst()
  if (own) {
    const psk = own.preshared_key_enc ? decrypt(own.preshared_key_enc, seal(nodeId, 'preshared_key')) : ''
    const gate = !!own.gateway_node_id
    return {
      up: {
        tunnel: {
          privateKey: decrypt(own.private_key_enc, seal(nodeId, 'private_key')),
          addresses: gate ? [`${addressOf(own.number)}/32`] : own.addresses,
          mtu: own.mtu,
          peers: [
            {
              publicKey: gate ? own.gateway_key! : own.peer_public_key,
              presharedKey: psk,
              endpoint: gate ? endpoint(own.gateway_address ?? '', own.gateway_port!) : own.endpoint,
              allowedIps: ['0.0.0.0/0'],
              keepalive: own.keepalive,
            },
          ],
        },
      },
    }
  }
  const clients = await db
    .selectFrom('node_tunnels as t')
    .innerJoin('nodes as n', 'n.id', 't.node_id')
    .selectAll('t')
    .select('n.info')
    .where('t.gateway_node_id', '=', nodeId)
    .orderBy('t.number')
    .execute()
  const key = clients.length
    ? await db.selectFrom('node_gateways').selectAll().where('node_id', '=', nodeId).executeTakeFirst()
    : null
  if (!key) return {}
  return {
    gate: {
      range: RANGE,
      ports: (
        await Promise.all(
          clients.map((c) =>
            ports(c.node_id, addressOf(c.number), c.sftp_port!, Number((c.info as any)?.sftpPort ?? 0)),
          ),
        )
      ).flat(),
      tunnel: {
        privateKey: decrypt(key.private_key_enc, sealGate(nodeId)),
        listenPort: key.port,
        addresses: [`${GATE}/16`],
        mtu: Math.min(...clients.map((c) => c.mtu)),
        peers: clients.map((c) => ({
          publicKey: c.public_key,
          presharedKey: c.preshared_key_enc
            ? decrypt(c.preshared_key_enc, seal(c.node_id, 'preshared_key'))
            : '',
          allowedIps: [`${addressOf(c.number)}/32`],
        })),
      },
    },
  }
}

/** What each node got last, so a change to a server that opens no port sends nothing. */
const sent = new Map<string, string>()
export async function pushTunnel(nodeId: string, always = false) {
  if (!isOnline(nodeId) || !capabilities(nodeId).includes('tunnel')) return false
  const value = await tunnelState(nodeId)
  const text = JSON.stringify(value)
  if (!always && (sent.get(nodeId) ?? '{}') === text) return true
  // The node may have to install WireGuard first.
  sent.delete(nodeId)
  await command(nodeId, { case: 'syncTunnel', value }, 180_000)
  sent.set(nodeId, text)
  return true
}
const soon = new Map<string, NodeJS.Timeout>()
/** Ports come and go with servers and machines. The gateway follows shortly after. */
function follow(nodeId: string) {
  if (soon.has(nodeId)) return
  soon.set(
    nodeId,
    setTimeout(async () => {
      soon.delete(nodeId)
      try {
        const t = await db
          .selectFrom('node_tunnels')
          .select('gateway_node_id')
          .where('node_id', '=', nodeId)
          .executeTakeFirst()
        if (t?.gateway_node_id) await pushTunnel(t.gateway_node_id)
      } catch (err) {
        log.warn({ err, nodeId }, 'could not update the gateway')
      }
    }, 300).unref(),
  )
}
onSent((nodeId, kind) => {
  if (kind === 'applyServer' || kind === 'removeServer' || kind === 'syncVms') follow(nodeId)
})
onConnect(async (nodeId) => {
  await pushTunnel(nodeId, true)
  // Its SFTP port may be known only now.
  follow(nodeId)
})
defineCron('node-tunnels', '*/5 * * * *', async () => {
  for (const g of await db
    .selectFrom('node_tunnels')
    .select('gateway_node_id')
    .distinct()
    .where('gateway_node_id', 'is not', null)
    .execute())
    await pushTunnel(g.gateway_node_id!).catch((err) => log.warn({ err }, 'could not update a gateway'))
})

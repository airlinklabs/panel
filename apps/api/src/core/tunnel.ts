import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { existsSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { type RawBuilder, sql } from 'kysely'
import { type Db, db } from '../db/index.ts'
import { cached } from './cached.ts'
import { config } from './config.ts'
import { decrypt } from './crypto.ts'
import { capabilities, command, isOnline, onConnect, onSent } from './gateway.ts'
import { defineCron } from './jobs.ts'
import { log } from './log.ts'

/** Addresses inside the tunnels. This range is reserved for tests, so no real network uses it. */
export const RANGE = '198.19.0.0/16'
const GATE = '198.19.0.1'
/** The other half of that range, so a daemon on the server of the panel is not in the way. */
const PANEL_RANGE = '198.18.0.0/16'
export const addressOf = (number: number, panel = false) =>
  `198.${panel ? 18 : 19}.${(number + 1) >> 8}.${(number + 1) & 255}`
export const seal = (nodeId: string, field: string) => `node_tunnels:${field}:${nodeId}`
export const sealPanel = 'panel_gateway:private_key'
export const sealGate = (nodeId: string) => `node_gateways:private_key:${nodeId}`

/** Where people reach a node: its own address, or the one of the gateway it is connected through. */
export const publicAddress = (nodes = 'nodes'): RawBuilder<string | null> =>
  sql<string | null>`node_public_address(${sql.ref(`${nodes}.id`)})`
/** IPv4 address of a host name, an address, or a bracketed IPv6 address. Null when it has none. */
export async function ipv4Of(host: string | null): Promise<string | null> {
  if (!host) return null
  const h = host.replace(/^\[|\]$/g, '')
  if (isIP(h) === 4) return h
  if (isIP(h) === 6) return null
  return (await lookup(h, { family: 4 }).catch(() => null))?.address ?? null
}
/**
 * Public IPv4 on which the ports of a machine on a NAT network are reached. A node that borrows the line of the
 * panel may be known only by an IPv6 address, while the panel has an IPv4 address of its own.
 */
export async function nodeIPv4(nodeId: string, nodeAddress: string | null): Promise<string | null> {
  const t = await db
    .selectFrom('node_tunnels')
    .select(['via_panel', 'gateway_node_id'])
    .where('node_id', '=', nodeId)
    .executeTakeFirst()
  if (t?.via_panel) {
    const g = await db.selectFrom('panel_gateway').select('address').executeTakeFirst()
    return (await ipv4Of(g?.address ?? null)) ?? (await ipv4Of(config.url.hostname))
  }
  if (t?.gateway_node_id) {
    const g = await db
      .selectFrom('nodes')
      .select('address')
      .where('id', '=', t.gateway_node_id)
      .executeTakeFirst()
    return ipv4Of(g?.address ?? null)
  }
  return ipv4Of(nodeAddress)
}
/** The same for pages that ask often. A name is looked up at most once a minute. */
const lookedUp = cached(60_000, (key: string) => {
  const [id, address] = key.split(' ') as [string, string]
  return nodeIPv4(id, address || null)
})
export const nodeIPv4Soon = (nodeId: string, address: string | null) => lookedUp(`${nodeId} ${address ?? ''}`)
/** The way of browsers straight to a node. With the line of another server, everything goes through the panel. */
export const directUrl = (nodes = 'nodes'): RawBuilder<string | null> =>
  sql<
    string | null
  >`case when exists (select 1 from node_tunnels t where t.node_id = ${sql.ref(`${nodes}.id`)} and t.sftp_port is not null) then null else ${sql.ref(`${nodes}.direct_url`)} end`
/** True for a port of `allocations` that no machine has, and that nobody else uses at the same public address. */
export const portUsable = sql<boolean>`(not exists (select 1 from vm_forwards f where f.node_id = allocations.node_id and f.port = allocations.port)
  and not shared_port_taken(allocations.node_id, allocations.port))`
/** Everything that gives out or removes ports waits here, so no port is given out twice. Held until the end of the transaction. */
export const lockPorts = (trx: Db) => sql`select pg_advisory_xact_lock(727276)`.execute(trx)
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
    const panel = own.via_panel
      ? await db.selectFrom('panel_gateway').selectAll().executeTakeFirstOrThrow()
      : null
    const gate = !!own.gateway_node_id || !!panel
    return {
      up: {
        tunnel: {
          privateKey: decrypt(own.private_key_enc, seal(nodeId, 'private_key')),
          addresses: gate ? [`${addressOf(own.number, own.via_panel)}/32`] : own.addresses,
          mtu: own.mtu,
          peers: [
            {
              publicKey: panel?.public_key ?? own.gateway_key ?? own.peer_public_key,
              presharedKey: psk,
              endpoint: panel
                ? endpoint(panel.address, panel.port)
                : gate
                  ? endpoint(own.gateway_address ?? '', own.gateway_port!)
                  : own.endpoint,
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

// ── The server of the panel ───────────────────────────────────────────────────
// The panel has no rights over its machine. It writes down what it wants, and the `airlink` command, which also
// installs updates, checks that and sets it up.
const wanted = () => join(config.updateDir, 'tunnel.json')
export const panelCanLend = () => !!config.updateDir && existsSync(config.updateDir)
const readState = async (): Promise<any> =>
  readFile(join(config.updateDir, 'tunnel-state.json'), 'utf8')
    .then(JSON.parse)
    .catch(() => null)
export async function panelState() {
  const s = panelCanLend() ? await readState() : null
  return {
    problem: typeof s?.problem === 'string' && s.problem ? s.problem.slice(0, 500) : null,
    refused: Array.isArray(s?.refused)
      ? (s.refused as unknown[]).map(Number).filter(Number.isInteger).slice(0, 100)
      : [],
  }
}
async function buildPanel() {
  const clients = await db
    .selectFrom('node_tunnels as t')
    .innerJoin('nodes as n', 'n.id', 't.node_id')
    .selectAll('t')
    .select('n.info')
    .where('t.via_panel', '=', true)
    .orderBy('t.number')
    .execute()
  const g = await db.selectFrom('panel_gateway').selectAll().executeTakeFirst()
  if (!g || !clients.length) return { peers: [], ports: [] }
  return {
    privateKey: decrypt(g.private_key_enc, sealPanel),
    listenPort: g.port,
    address: '198.18.0.1/16',
    range: PANEL_RANGE,
    mtu: Math.min(...clients.map((c) => c.mtu)),
    peers: clients.map((c) => ({ publicKey: c.public_key, ip: addressOf(c.number, true) })),
    ports: (
      await Promise.all(
        clients.map((c) =>
          ports(c.node_id, addressOf(c.number, true), c.sftp_port!, Number((c.info as any)?.sftpPort ?? 0)),
        ),
      )
    ).flat(),
  }
}
/** Hands the wanted state to the machine of the panel. `wait` until it is in place, or the seconds are over. */
export async function pushPanel(always = false, wait = 0) {
  if (!panelCanLend()) return
  // One after the other, so an older state never replaces a newer one.
  const mine = writing.catch(() => {}).then(() => hand(always))
  writing = mine.catch(() => {})
  const id = await mine
  for (let i = 0; id && i < wait * 2 && (await readState())?.id !== id; i++)
    await new Promise((r) => setTimeout(r, 500))
}
let writing: Promise<unknown> = Promise.resolve()
async function hand(always: boolean) {
  const text = JSON.stringify(await buildPanel())
  const old = await readFile(wanted(), 'utf8').catch(() => null)
  const empty = text === '{"peers":[],"ports":[]}'
  // Panels that never used it are left alone.
  if (empty && (old === null || old === text)) return
  if (old === text && !always) return
  const id = createHash('sha256').update(text).digest('hex')
  if (old !== text) {
    await writeFile(`${wanted()}.tmp`, text, { mode: 0o600 })
    await rename(`${wanted()}.tmp`, wanted())
  }
  // Never replaces a request that is still waiting, for example an update. That one takes the tunnel along.
  await writeFile(join(config.updateDir, 'request.json'), JSON.stringify({ component: 'tunnel' }), {
    flag: 'wx',
  }).catch((e) => {
    if (e.code !== 'EEXIST') throw e
  })
  return id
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
          .select(['gateway_node_id', 'via_panel'])
          .where('node_id', '=', nodeId)
          .executeTakeFirst()
        if (t?.gateway_node_id) await pushTunnel(t.gateway_node_id)
        if (t?.via_panel) await pushPanel()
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
  // After a restart of the machine of the panel, nodes are the first to notice.
  const t = await db
    .selectFrom('node_tunnels')
    .select('via_panel')
    .where('node_id', '=', nodeId)
    .executeTakeFirst()
  if (t?.via_panel) await pushPanel(true)
})
defineCron('node-tunnels', '*/5 * * * *', async () => {
  // Again even without a change: a restart of the machine or another firewall may have removed it.
  await pushPanel(true).catch((err) => log.warn({ err }, 'could not update the tunnel of the panel'))
  for (const g of await db
    .selectFrom('node_tunnels')
    .select('gateway_node_id')
    .distinct()
    .where('gateway_node_id', 'is not', null)
    .execute())
    await pushTunnel(g.gateway_node_id!).catch((err) => log.warn({ err }, 'could not update a gateway'))
})

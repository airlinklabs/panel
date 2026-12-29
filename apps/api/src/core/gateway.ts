import { randomBytes } from 'node:crypto'
import http from 'node:http'
import type { Duplex } from 'node:stream'
import { create, fromBinary, type MessageInitShape, toBinary } from '@bufbuild/protobuf'
import type {} from '@fastify/websocket'
import type { FastifyInstance } from 'fastify'
import { createWebSocketStream, type WebSocket } from 'ws'
import { z } from 'zod'
import { db } from '../db/index.ts'
import { type Ack, type Envelope, EnvelopeSchema, type NodeInfo } from '../gen/airlink/node/v1/node_pb.ts'
import { bus } from './bus.ts'
import { config } from './config.ts'
import { hashToken, newSigningKey, randomToken, signer, verifyEd25519 } from './crypto.ts'
import { ApiError } from './errors.ts'
import { askGuards } from './guards.ts'
import { routes } from './http.ts'
import { nodeUpdate, resumeNodeJobs, setNodeSender } from './jobs.ts'
import { log } from './log.ts'
import { personId } from './nobody.ts'
import type { Actor } from './policy.ts'
import { getSecret, getSetting, setSecret } from './settings.ts'

export const PROTOCOL = { major: 1, minor: 0 }
const SUPPORTED = [1]

let pem = await getSecret('panel.signingKey')
if (!pem) await setSecret('panel.signingKey', (pem = newSigningKey()))
const panelKey = signer(pem)
export const panelId = panelKey.publicKey

type Body = MessageInitShape<typeof EnvelopeSchema>['body']
type Case = NonNullable<Envelope['body']['case']>
type Value<C extends Case> = Extract<Envelope['body'], { case: C }>['value']

class NodeConnection {
  readonly nodeId: string
  readonly ws: WebSocket
  #next = 1n
  #pending = new Map<
    bigint,
    { resolve: (b: Envelope['body']) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >()
  ready = false
  info: NodeInfo | undefined
  capabilities: string[] = []
  constructor(nodeId: string, ws: WebSocket) {
    this.nodeId = nodeId
    this.ws = ws
  }
  send(body: Body, replyTo = 0n): bigint {
    const id = this.#next++
    this.ws.send(toBinary(EnvelopeSchema, create(EnvelopeSchema, { id, replyTo, body })))
    return id
  }
  request(body: Body, timeout = 15_000): Promise<Envelope['body']> {
    return new Promise((resolve, reject) => {
      const id = this.send(body)
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new ApiError(504, 'node_timeout'))
      }, timeout)
      this.#pending.set(id, { resolve, reject, timer })
    })
  }
  settle(e: Envelope) {
    const p = this.#pending.get(e.replyTo)
    if (!p) return
    this.#pending.delete(e.replyTo)
    clearTimeout(p.timer)
    p.resolve(e.body)
  }
  close() {
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer)
      p.reject(new ApiError(503, 'node_offline'))
    }
    this.#pending.clear()
  }
}
const nodes = new Map<string, NodeConnection>()
/** When the panel stops, its nodes are fine. They connect again after the start. */
let closing = false
export const panelStops = () => {
  closing = true
}
export const isOnline = (nodeId: string) => nodes.get(nodeId)?.ready ?? false
export const nodeInfo = (nodeId: string) => nodes.get(nodeId)?.info

/** Who asks. Plugins that hold back starts get to know it. */
export type StartedBy = Pick<Actor, 'type' | 'userId' | 'username' | 'locale'>
const listeners: ((nodeId: string, kind: Case) => void)[] = []
/** Runs after something was sent to a node, for work on other nodes that depends on it. */
export const onSent = (fn: (typeof listeners)[number]) => void listeners.push(fn)
const told = (nodeId: string, kind: Case | undefined) => {
  if (kind) for (const f of listeners) f(nodeId, kind)
}
/** Sends a command and throws when the node is offline or refuses it. */
export async function command(nodeId: string, body: Body, timeout?: number, by?: StartedBy): Promise<any> {
  const c = nodes.get(nodeId)
  if (!c?.ready) throw new ApiError(503, 'node_offline')
  // Every way to start a server ends here, so a plugin that holds back starts cannot be passed by.
  const p = body?.case === 'power' ? (body.value as { serverId: string; action: string }) : null
  if (p?.action === 'start' || p?.action === 'restart')
    await askGuards(
      'server.start',
      {
        origin: by?.type ?? 'system',
        userId: personId(by?.userId),
        locale: by?.locale ?? 'en',
        serverId: p.serverId,
        action: p.action,
      },
      by?.type === 'plugin' ? by.username : undefined,
    )
  const v = body?.case === 'vmPower' ? (body.value as { vmId: string; action: string }) : null
  if (v?.action === 'start' || v?.action === 'restart')
    await askGuards(
      'vm.start',
      {
        origin: by?.type ?? 'system',
        userId: personId(by?.userId),
        locale: by?.locale ?? 'en',
        vmId: v.vmId,
        action: v.action,
      },
      by?.type === 'plugin' ? by.username : undefined,
    )
  const r = await c.request(body, timeout)
  told(nodeId, body?.case)
  const ack = r.value as Ack
  if (r.case !== 'ack' || !ack.ok)
    throw new ApiError(409, ack?.errorCode || 'node_refused', { message: ack?.message })
  return ack.dataJson ? JSON.parse(ack.dataJson) : null
}
/** Best effort: an offline node catches up through SyncState when it reconnects. */
export function notify(nodeId: string, body: Body) {
  const c = nodes.get(nodeId)
  if (c?.ready) {
    c.send(body)
    told(nodeId, body?.case)
  }
  return !!c?.ready
}
setNodeSender((id, msg) => notify(id, msg as Body))

type Handler<C extends Case> = (
  nodeId: string,
  value: Value<C>,
  conn: NodeConnection,
) => Promise<Body | void> | Body | void
const handlers = new Map<Case, Handler<any>>()
export const onNode = <C extends Case>(c: C, h: Handler<C>) => void handlers.set(c, h)
/** Handles a message as if this node had sent it. For tests. */
export const messageFrom = (nodeId: string, c: Case, value: object) =>
  handlers.get(c)!(nodeId, value as any, {} as NodeConnection)
/** Provided by the servers module: the full desired state of one node. */
let buildSync: (nodeId: string) => Promise<any[]> = async () => []
let removedOn: (nodeId: string) => Promise<string[]> = async () => []
export const setRemovedLookup = (fn: typeof removedOn) => {
  removedOn = fn
}
export const setSyncBuilder = (fn: typeof buildSync) => {
  buildSync = fn
}

const greeters: ((nodeId: string) => Promise<void>)[] = []
/** Runs every time a node connects, after its servers were sent. */
export const onConnect = (fn: (nodeId: string) => Promise<void>) => void greeters.push(fn)
export const capabilities = (nodeId: string) => nodes.get(nodeId)?.capabilities ?? []

async function setStatus(nodeId: string, status: string) {
  const row = await db
    .updateTable('nodes')
    .set({ status, last_seen_at: new Date() })
    .where('id', '=', nodeId)
    .where('status', '!=', status)
    .returning('name')
    .executeTakeFirst()
  if (!row) return
  bus.live({ topic: 'admin', type: 'node', data: { id: nodeId, status } })
  if (status === 'online' || status === 'offline') bus.emit('node.status', { nodeId, status })
}
export async function enrollStep(nodeId: string, step: string, ok: boolean, detail = '') {
  const row = await db.selectFrom('nodes').select('enroll_log').where('id', '=', nodeId).executeTakeFirst()
  const steps = ((row?.enroll_log as any[]) ?? []).filter((s) => s.step !== step)
  steps.push({ step, ok, detail: detail.slice(0, 500), at: new Date().toISOString() })
  await db
    .updateTable('nodes')
    .set({ enroll_log: JSON.stringify(steps) })
    .where('id', '=', nodeId)
    .execute()
  bus.live({ topic: 'admin', type: 'node.enroll', data: { id: nodeId, steps } })
}

interface TunnelWait {
  nodeId: string
  secret: Buffer
  resolve: (s: Duplex) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout
}
const tunnels = new Map<string, TunnelWait>()
function openTunnel(nodeId: string): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const tunnelId = randomToken(16)
    const secret = randomToken()
    const timer = setTimeout(() => {
      tunnels.delete(tunnelId)
      reject(new ApiError(504, 'node_timeout'))
    }, 10_000)
    tunnels.set(tunnelId, { nodeId, secret: hashToken(secret), resolve, reject, timer })
    if (!notify(nodeId, { case: 'openTunnel', value: { tunnelId, secret } })) {
      clearTimeout(timer)
      tunnels.delete(tunnelId)
      reject(new ApiError(503, 'node_offline'))
    }
  })
}
class TunnelAgent extends http.Agent {
  #node: string
  constructor(node: string) {
    super({ keepAlive: true, maxFreeSockets: 4, maxSockets: 64 })
    this.#node = node
  }
  override createConnection(_o: unknown, cb: (e: Error | null, s?: Duplex) => void) {
    openTunnel(this.#node).then(
      (s) => cb(null, s),
      (e) => cb(e),
    )
    return undefined
  }
}
const agents = new Map<string, TunnelAgent>()
export function agentFor(nodeId: string): http.Agent {
  let a = agents.get(nodeId)
  if (!a) agents.set(nodeId, (a = new TunnelAgent(nodeId)))
  return a
}
export interface NodeToken {
  userId: string
  serverId: string
  permissions: Iterable<string>
  ttl?: number
  single?: boolean
  extra?: object
}
export const nodeToken = (nodeId: string, t: NodeToken) =>
  panelKey.jws({
    iss: panelId,
    aud: nodeId,
    sub: t.userId,
    srv: t.serverId,
    scp: [...t.permissions],
    jti: randomToken(12),
    one: t.single || undefined,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + (t.ttl ?? 60),
    ...t.extra,
  })

export function nodeRequest(
  nodeId: string,
  opts: { method: string; path: string; token: string; headers?: http.OutgoingHttpHeaders },
): http.ClientRequest {
  if (!isOnline(nodeId)) throw new ApiError(503, 'node_offline')
  return http.request({
    agent: agentFor(nodeId),
    host: 'node',
    method: opts.method,
    path: opts.path,
    headers: { ...opts.headers, host: 'node', authorization: `Bearer ${opts.token}` },
  })
}
const maxAnswer = 128 * 1024 * 1024
/** JSON call to a node over the tunnel, for use inside the panel. */
export async function nodeJson<T = any>(
  nodeId: string,
  method: string,
  path: string,
  token: string,
  body?: unknown,
  signal?: AbortSignal,
  headers: http.OutgoingHttpHeaders = {},
): Promise<T> {
  const raw = typeof body === 'string' || Buffer.isBuffer(body)
  const req = nodeRequest(nodeId, {
    method,
    path,
    token,
    headers: {
      ...headers,
      ...(body === undefined
        ? {}
        : { 'content-type': raw ? 'application/octet-stream' : 'application/json' }),
    },
  })
  signal?.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true })
  req.end(body === undefined ? undefined : raw ? body : JSON.stringify(body))
  const res = await new Promise<http.IncomingMessage>((ok, no) => req.on('response', ok).on('error', no))
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of res) {
    size += c.length
    // A hijacked node must not be able to fill the memory of the panel.
    if (size > maxAnswer) {
      res.destroy()
      throw new ApiError(502, 'node_answer_too_large')
    }
    chunks.push(c)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (res.statusCode! >= 400) {
    let p: any = {}
    try {
      p = JSON.parse(text)
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.statusCode!, p.code ?? 'node_error', p.params ?? {})
  }
  return (res.headers['content-type']?.includes('json') ? JSON.parse(text) : text) as T
}

export function registerGateway(app: FastifyInstance) {
  for (const url of [
    '/api/node/v1/enroll',
    '/api/node/v1/connect',
    '/api/node/v1/tunnel',
    '/api/node/v1/step',
  ])
    routes.push({
      method: url.endsWith('enroll') || url.endsWith('step') ? 'POST' : 'GET',
      url,
      policy: { public: 'Authenticated by an enrolment token or node key.' },
    })
  const enrollBody = z.object({
    token: z.string(),
    publicKey: z.string().length(43),
    version: z.string().max(64),
    os: z.string().max(200).default(''),
  })
  app.post('/api/node/v1/enroll', { schema: { hide: true, body: enrollBody } as any }, async (req) => {
    const b = req.body as z.infer<typeof enrollBody>
    const t = await db
      .updateTable('one_time_tokens')
      .set({ used_at: new Date() })
      .where('purpose', '=', 'node.enroll')
      .where('token_hash', '=', hashToken(b.token))
      .where('used_at', 'is', null)
      .where('expires_at', '>', new Date())
      .returning('subject_id')
      .executeTakeFirst()
    if (!t?.subject_id) throw new ApiError(401, 'invalid_enroll_token')
    await db
      .updateTable('nodes')
      .set({ public_key: b.publicKey, version: b.version })
      .where('id', '=', t.subject_id)
      .execute()
    nodes.get(t.subject_id)?.ws.close(4001, 'replaced')
    await enrollStep(t.subject_id, 'installed', true, `airlinkd ${b.version}${b.os ? ` · ${b.os}` : ''}`)
    return { nodeId: t.subject_id, panelId }
  })
  // The installer reports problems before the daemon can connect.
  const stepBody = z.object({
    token: z.string(),
    step: z.enum(['requirements', 'download', 'docker', 'service']),
    ok: z.boolean(),
    detail: z.string().max(500).default(''),
  })
  app.post('/api/node/v1/step', { schema: { hide: true, body: stepBody } as any }, async (req, reply) => {
    const b = req.body as z.infer<typeof stepBody>
    const t = await db
      .selectFrom('one_time_tokens')
      .select('subject_id')
      .where('purpose', '=', 'node.enroll')
      .where('token_hash', '=', hashToken(b.token))
      .where('expires_at', '>', new Date())
      .executeTakeFirst()
    if (!t?.subject_id) throw new ApiError(401, 'invalid_enroll_token')
    await enrollStep(t.subject_id, b.step, b.ok, b.detail)
    return reply.code(204).send()
  })
  app.get('/api/node/v1/connect', { websocket: true, schema: { hide: true } as any }, (ws) => handshake(ws))
  app.get('/api/node/v1/tunnel', { websocket: true, schema: { hide: true } as any }, (ws, req) => {
    const id = String(req.headers['x-tunnel-id'] ?? '')
    const t = tunnels.get(id)
    if (!t || !hashToken(String(req.headers['x-tunnel-secret'] ?? '')).equals(t.secret))
      return ws.close(4003, 'unknown tunnel')
    tunnels.delete(id)
    clearTimeout(t.timer)
    const s = createWebSocketStream(ws)
    const self = () => s
    Object.assign(s, { setKeepAlive: self, setNoDelay: self, setTimeout: self, ref: self, unref: self })
    s.on('error', () => s.destroy())
    t.resolve(s)
  })
}

function handshake(ws: WebSocket) {
  const nonce = randomBytes(32)
  const reject = (code: string, message: string) => {
    ws.send(
      toBinary(
        EnvelopeSchema,
        create(EnvelopeSchema, { body: { case: 'reject', value: { code, message } } }),
      ),
    )
    ws.close(4002, code)
  }
  ws.send(
    toBinary(
      EnvelopeSchema,
      create(EnvelopeSchema, {
        body: { case: 'challenge', value: { nonce, panelId, supportedMajors: SUPPORTED } },
      }),
    ),
  )
  const timer = setTimeout(() => ws.close(4008, 'handshake timeout'), 10_000)
  ws.once('message', async (raw) => {
    clearTimeout(timer)
    try {
      const e = fromBinary(EnvelopeSchema, raw as Buffer)
      if (e.body.case !== 'hello') return reject('bad_handshake', 'Expected Hello.')
      const h = e.body.value
      const node = await db
        .selectFrom('nodes')
        .select(['public_key', 'name', 'address'])
        .where('id', '=', h.nodeId)
        .executeTakeFirst()
        .catch(() => undefined)
      if (
        !node?.public_key ||
        !verifyEd25519(
          node.public_key,
          Buffer.concat([
            Buffer.from('airlink-node-auth'),
            nonce,
            Buffer.from(panelId),
            Buffer.from(h.nodeId),
          ]),
          h.signature,
        )
      )
        return reject(
          'unknown_node',
          'This panel does not know this node key. Connect the node again from the admin area.',
        )
      const major = h.protocol?.major ?? 0
      if (!SUPPORTED.includes(major)) {
        await setStatus(h.nodeId, 'incompatible')
        return reject(
          'incompatible_protocol',
          `Node '${node.name}' speaks protocol ${major}, this panel needs ${SUPPORTED.join(' or ')}. Update the ${major < SUPPORTED[0]! ? 'daemon: airlink update' : 'panel'}.`,
        )
      }
      await accept(h.nodeId, ws, h.info, h.capabilities, `${major}.${h.protocol!.minor}`, h.daemonVersion)
    } catch (err) {
      log.warn({ err }, 'node handshake failed')
      ws.close(1011)
    }
  })
}

async function accept(
  nodeId: string,
  ws: WebSocket,
  info: NodeInfo | undefined,
  capabilities: string[],
  protocol: string,
  daemonVersion: string,
) {
  nodes.get(nodeId)?.ws.close(4001, 'replaced')
  const c = new NodeConnection(nodeId, ws)
  c.info = info
  c.capabilities = capabilities
  nodes.set(nodeId, c)
  let alive = true
  let pinged = 0
  const ping = setInterval(() => {
    if (!alive) return ws.terminate()
    alive = false
    pinged = performance.now()
    ws.ping()
  }, 15_000)
  ws.on('pong', () => {
    alive = true
    if (pinged)
      void db
        .updateTable('nodes')
        .set({ latency_ms: Math.round(performance.now() - pinged), last_seen_at: new Date() })
        .where('id', '=', nodeId)
        .execute()
        .catch(() => {})
  })
  ws.on('close', () => {
    clearInterval(ping)
    c.close()
    if (nodes.get(nodeId) !== c || closing) return
    nodes.delete(nodeId)
    agents.get(nodeId)?.destroy()
    agents.delete(nodeId)
    void setStatus(nodeId, 'offline').catch((err) => log.error({ err }, 'could not mark node offline'))
  })
  // Messages of one node are handled in order.
  let chain = Promise.resolve()
  ws.on('message', (raw) => {
    let e: Envelope
    try {
      e = fromBinary(EnvelopeSchema, raw as Buffer)
    } catch {
      return ws.close(1007, 'invalid message')
    }
    if (e.replyTo) return c.settle(e)
    const h = e.body.case && handlers.get(e.body.case)
    if (!h) return
    // Requests that need an answer do not wait for the queue.
    const work = async () => {
      try {
        const answer = await h(nodeId, e.body.value, c)
        if (answer) c.send(answer, e.id)
      } catch (err) {
        log.warn({ err, nodeId, kind: e.body.case }, 'node message failed')
        c.send(
          { case: 'ack', value: { ok: false, errorCode: err instanceof ApiError ? err.code : 'internal' } },
          e.id,
        )
      }
    }
    if (e.body.case === 'sftpAuth' || e.body.case === 'blobRequest') void work()
    else chain = chain.then(work)
  })
  const s = await getSetting('servers')
  c.send({
    case: 'welcome',
    value: {
      tokenPublicKey: panelKey.publicKey,
      serverTimeMs: BigInt(Date.now()),
      settings: { trashRetentionHours: s.trashHours, fileVersions: s.fileVersions },
    },
  })
  c.send({ case: 'syncState', value: { servers: await buildSync(nodeId), removed: await removedOn(nodeId) } })
  c.ready = true
  for (const f of greeters) void f(nodeId).catch((err) => log.error({ err, nodeId }, 'node greeting failed'))
  await db
    .updateTable('nodes')
    .set({ protocol, version: daemonVersion, info: infoJson(info) })
    .where('id', '=', nodeId)
    .execute()
  await setStatus(nodeId, 'online')
  await enrollStep(nodeId, 'connected', true, `Protocol ${protocol}`)
  if (info)
    await enrollStep(
      nodeId,
      'runtime',
      !!info.runtimeVersion,
      info.runtimeVersion
        ? `${info.runtime} ${info.runtimeVersion}, cgroup ${info.cgroup}`
        : 'Docker is not reachable.',
    )
  void checkDirect(nodeId)
}
export const infoJson = (i: NodeInfo | undefined) =>
  JSON.stringify(i ?? {}, (k, v) => (k.startsWith('$') ? undefined : typeof v === 'bigint' ? Number(v) : v))

/** Can browsers reach the node directly? Only checked from the panel's point of view. */
export async function checkDirect(nodeId: string) {
  const n = await db.selectFrom('nodes').select(['direct_url']).where('id', '=', nodeId).executeTakeFirst()
  if (!n?.direct_url) return enrollStep(nodeId, 'direct', true, 'relay')
  try {
    const r = await fetch(new URL('/v1/ping', n.direct_url), { signal: AbortSignal.timeout(4000) })
    await enrollStep(
      nodeId,
      'direct',
      r.ok && ((await r.json()) as { node?: string }).node === nodeId,
      n.direct_url,
    )
  } catch (e) {
    await enrollStep(nodeId, 'direct', false, `${n.direct_url}: ${(e as Error).message}`)
  }
}

onNode('jobUpdate', async (nodeId, u) => {
  await nodeUpdate(nodeId, u)
  return { case: 'ack', value: { ok: true } }
})
onNode('nodeInfo', async (nodeId, i, c) => {
  c.info = i
  await db
    .updateTable('nodes')
    .set({ info: infoJson(i) })
    .where('id', '=', nodeId)
    .execute()
})

export { resumeNodeJobs }
/** After a panel restart nobody is connected yet. */
export const resetNodeStatus = () =>
  db.updateTable('nodes').set({ status: 'offline' }).where('status', '=', 'online').execute()
export const directOrigins = async () =>
  (await db.selectFrom('nodes').select('direct_url').where('direct_url', 'is not', null).execute()).flatMap(
    (n) => {
      const u = new URL(n.direct_url!)
      return [u.origin, u.origin.replace(/^http/, 'ws')]
    },
  )
export const nodeUrl = config.url

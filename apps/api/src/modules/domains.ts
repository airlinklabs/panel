import { changeOf, featureLimits, type ImageSpec } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import ipaddr from 'ipaddr.js'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { config } from '../core/config.ts'
import { decrypt, encrypt, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, invalid, isUnique, notFound } from '../core/errors.ts'
import { nodeRequest, nodeToken } from '../core/gateway.ts'
import { router, routes } from '../core/http.ts'
import { log } from '../core/log.ts'
import { publicAddress } from '../core/tunnel.ts'
import { db } from '../db/index.ts'
import { onPurge, outside } from './servers.ts'
import { sitePort } from './sites/publish.ts'

export interface DnsRecord {
  type: 'A' | 'AAAA' | 'CNAME' | 'SRV'
  name: string
  value: string
  port?: number
}
/** Add another DNS service by implementing these three functions. */
export interface DnsProvider {
  zone(token: string, domain: string): Promise<string>
  create(token: string, zone: string, r: DnsRecord): Promise<string>
  remove(token: string, zone: string, id: string): Promise<void>
}
const cf = async (token: string, method: string, path: string, body?: object): Promise<any> => {
  const r = await fetch(
    `${process.env.AIRLINK_CLOUDFLARE_API ?? 'https://api.cloudflare.com/client/v4'}${path}`,
    {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'Airlink',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    },
  ).catch((e) => {
    throw new ApiError(502, 'dns_unreachable', { message: (e as Error).message })
  })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok && !(method === 'DELETE' && r.status === 404))
    throw new ApiError(502, 'dns_error', {
      message: j.errors?.map((e: any) => e.message).join('; ') || `HTTP ${r.status}`,
    })
  return j.result
}
export const providers: Record<string, DnsProvider> = {
  cloudflare: {
    async zone(token, domain) {
      // The domain itself may be a part of the zone, such as play.example.com in example.com.
      for (let d = domain; d.includes('.'); d = d.slice(d.indexOf('.') + 1)) {
        const z = await cf(token, 'GET', `/zones?name=${encodeURIComponent(d)}`)
        if (z?.length) return z[0].id
      }
      throw invalid('zone_not_found', { domain })
    },
    create: async (token, zone, r) =>
      (
        await cf(
          token,
          'POST',
          `/zones/${zone}/dns_records`,
          r.type === 'SRV'
            ? {
                type: 'SRV',
                name: r.name,
                ttl: 60,
                data: { priority: 0, weight: 5, port: r.port, target: r.value },
              }
            : { type: r.type, name: r.name, content: r.value, ttl: 60, proxied: false },
        )
      ).id,
    remove: (token, zone, id) => cf(token, 'DELETE', `/zones/${zone}/dns_records/${id}`),
  },
  // A wildcard record at any provider leads every name to the panel, so there is nothing to do for each of them.
  manual: { zone: async () => '', create: async () => '', remove: async () => {} },
}
export const secretOf = (d: { id: string; token_enc: string }) =>
  decrypt(d.token_enc, `dns_domains:token_enc:${d.id}`)
export const recordType = (host: string): DnsRecord['type'] =>
  ipaddr.isValid(host) ? (ipaddr.parse(host).kind() === 'ipv4' ? 'A' : 'AAAA') : 'CNAME'
export const reservedName = (list: string[], name: string) =>
  list.some((r) =>
    new RegExp(
      `^${r
        .toLowerCase()
        .split('*')
        .map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*')}$`,
    ).test(name),
  )
const srvNames: Record<string, string> = { minecraft: '_minecraft._tcp' }
async function drop(s: { id: string; records: unknown; domain_id: string }) {
  const d = await db.selectFrom('dns_domains').selectAll().where('id', '=', s.domain_id).executeTakeFirst()
  if (d)
    for (const id of s.records as string[]) await providers[d.provider]!.remove(secretOf(d), d.zone_id, id)
  await db.deleteFrom('subdomains').where('id', '=', s.id).execute()
}
/** The record that tells players the port of a server follows when the port changes. */
export async function moveNames(allocationId: string, port: number) {
  const l = await db
    .selectFrom('subdomains as s')
    .innerJoin('dns_domains as d', 'd.id', 's.domain_id')
    .innerJoin('servers', 'servers.id', 's.server_id')
    .innerJoin('image_versions as iv', 'iv.id', 'servers.image_version_id')
    .selectAll('d')
    .select(['s.id as sub', 's.name as sub_name', 's.records', 'iv.normalized'])
    .where('s.allocation_id', '=', allocationId)
    .execute()
  for (const s of l) {
    const [host, old] = s.records as string[]
    const srv = srvNames[(s.normalized as unknown as ImageSpec).query ?? '']
    if (!host || !old || !srv) continue
    const p = providers[s.provider]!
    const value = `${s.sub_name}.${s.name}`
    try {
      const made = await p.create(secretOf(s), s.zone_id, {
        type: 'SRV',
        name: `${srv}.${value}`,
        value,
        port,
      })
      await db
        .updateTable('subdomains')
        .set({ records: JSON.stringify([host, made]) })
        .where('id', '=', s.sub)
        .execute()
      await p.remove(secretOf(s), s.zone_id, old)
    } catch (err) {
      log.error({ err: (err as Error).message, name: value }, 'could not move a name to the new port')
    }
  }
}
onPurge(async (id) => {
  for (const s of await db.selectFrom('subdomains').selectAll().where('server_id', '=', id).execute())
    await drop(s)
})

// ── Web pages of servers, for example live maps ────────────────────────────
interface Target {
  server: string
  node: string
  port: number
  /** Another name of the same website that visitors should see instead. */
  main: string | null
}
const web = new Map<string, { at: number; hit: Target | null }>()
export const forgetWeb = () => web.clear()
async function find(host: string): Promise<Target | null> {
  const site = await db
    .selectFrom('site_domains as x')
    .innerJoin('servers as s', 's.id', 'x.server_id')
    .innerJoin('sites as i', 'i.server_id', 's.id')
    .leftJoin('site_domains as m', (j) => j.onRef('m.server_id', '=', 's.id').on('m.main', '=', true))
    .select(['s.id', 's.node_id', 'i.redirect', 'm.host as main'])
    .where('x.host', '=', host)
    .where('x.verified_at', 'is not', null)
    .where('s.deleted_at', 'is', null)
    .where('s.suspended_at', 'is', null)
    .executeTakeFirst()
  if (site)
    return {
      server: site.id,
      node: site.node_id,
      port: sitePort,
      main: site.redirect && site.main && site.main !== host ? site.main : null,
    }
  const i = host.indexOf('.')
  if (i < 1) return null
  const r = await db
    .selectFrom('subdomains as x')
    .innerJoin('dns_domains as d', 'd.id', 'x.domain_id')
    .innerJoin('servers as s', 's.id', 'x.server_id')
    .select(['s.id', 's.node_id', 'x.web_port'])
    .where('x.kind', '=', 'web')
    .where('x.name', '=', host.slice(0, i))
    .where('d.name', '=', host.slice(i + 1))
    .where('s.deleted_at', 'is', null)
    .where('s.suspended_at', 'is', null)
    .executeTakeFirst()
  return r?.web_port ? { server: r.id, node: r.node_id, port: r.web_port, main: null } : null
}
async function webTarget(host: string) {
  const c = web.get(host)
  if (c && Date.now() - c.at < 10_000) return c.hit
  const hit = await find(host)
  if (web.size > 5000) web.clear()
  web.set(host, { at: Date.now(), hit })
  return hit
}

/** The panel shows a small preview of a website, also if the website forbids frames. Everybody else stays locked out. */
export function allowPreview(h: Record<string, string | string[] | undefined>) {
  const csp = [h['content-security-policy'] ?? []].flat()
  const me = config.url.origin
  if (csp.some((x) => /frame-ancestors/i.test(x)))
    h['content-security-policy'] = csp.map((x) =>
      x.replace(
        /(frame-ancestors)([^;,]*)/gi,
        (_, k, l) => `${k}${l.replace(/\s*'none'/i, '').trimEnd()} ${me}`,
      ),
    )
  else if (h['x-frame-options'])
    h['content-security-policy'] = [
      ...csp,
      `frame-ancestors ${/sameorigin/i.test(String(h['x-frame-options'])) ? "'self' " : ''}${me}`,
    ]
  else return
  // Browsers follow the newer header, but an old one next to it only confuses.
  delete h['x-frame-options']
}

export default function domains(app: FastifyInstance) {
  // Runs before anything else: pages of servers must never reach the panel's own routes.
  app.addHook('onRequest', async (req, reply) => {
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '')
    if (host === config.url.hostname || !host.includes('.') || ipaddr.isValid(host)) return
    const t = await webTarget(host)
    if (!t) return
    if (t.main)
      return reply
        .header('cache-control', 'no-store')
        .redirect(`${config.secure ? 'https' : 'http'}://${t.main}${req.raw.url}`, 302)
    const { host: _h, authorization, connection: _c, upgrade, ...headers } = req.headers
    delete headers['x-airlink-authorization']
    reply.hijack()
    const res = reply.raw
    const socket = req.raw.socket
    const fail = (status: number, text: string) => {
      if (upgrade) return void socket.end(`HTTP/1.1 ${status} Unavailable\r\nconnection: close\r\n\r\n`)
      if (res.headersSent) return void res.destroy()
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end(text)
    }
    try {
      const up = nodeRequest(t.node, {
        method: req.method,
        path: `/v1/servers/${t.server}/web/${t.port}${req.raw.url}`,
        token: nodeToken(t.node, { userId: '', serverId: t.server, permissions: ['node.web'] }),
        headers: {
          ...headers,
          ...(authorization ? { 'x-airlink-authorization': authorization } : {}),
          ...(upgrade ? { connection: 'upgrade', upgrade } : {}),
          'x-forwarded-for': req.ip,
          'x-forwarded-host': host,
          'x-forwarded-proto': config.secure ? 'https' : 'http',
        },
      })
      up.on('response', (r) => {
        if (!r.headers['x-airlink-web'] || upgrade) {
          r.resume()
          return fail(upgrade ? 502 : 503, 'This page is not available right now.')
        }
        const { connection: _x, 'x-airlink-web': _w, 'strict-transport-security': _s, ...h } = r.headers
        allowPreview(h)
        res.writeHead(r.statusCode!, h)
        r.pipe(res).on('error', () => res.destroy())
      })
      // A WebSocket: from here on both sides only pass bytes on.
      up.on('upgrade', (r, node, head) => {
        const { 'x-airlink-web': _w, ...h } = r.headers
        const lines = Object.entries(h).flatMap(([k, v]) => [v].flat().map((x) => `${k}: ${x}`))
        socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`)
        if (head.length) socket.write(head)
        const first = Object.getOwnPropertySymbols(req.raw).find((x) => x.description === 'ws-head')
        const early = first && (req.raw as any)[first]
        if (early?.length) node.write(early)
        socket.setTimeout(0)
        node.pipe(socket).pipe(node)
        for (const [a, b] of [
          [node, socket],
          [socket, node],
        ] as const) {
          a.on('error', () => b.destroy())
          a.on('close', () => b.destroy())
        }
      })
      up.on('error', () => fail(502, 'This page is not available right now.'))
      if (upgrade) return void up.end()
      res.on('close', () => up.destroy())
      req.raw.pipe(up)
    } catch {
      fail(503, 'This page is not available right now.')
    }
  })
  // The reverse proxy asks here before it requests a certificate, so nobody can make it request certificates for foreign names.
  routes.push({
    method: 'GET',
    url: '/api/tls-allowed',
    policy: { public: 'Only says whether a name belongs to this installation.' },
  })
  app.get('/api/tls-allowed', { schema: { hide: true } as any }, async (req, reply) => {
    const d = String((req.query as { domain?: string }).domain ?? '').toLowerCase()
    const own = d === config.url.hostname
    return reply.code(own || (await webTarget(d)) ? 200 : 404).send()
  })

  const route = router(app, '/servers/:serverId/subdomains', 'Subdomains')
  const view = z.object({
    id: z.string(),
    name: z.string(),
    domain: z.string(),
    host: z.string(),
    kind: z.string(),
    port: z.number().nullable(),
    url: z.string().nullable(),
  })
  route('GET /', {
    summary: 'Names of the server',
    policy: { server: 'server.network.read' },
    response: z.object({
      items: z.array(view),
      domains: z.array(z.object({ id: z.string(), name: z.string() })),
      limit: z.number(),
    }),
    handler: async ({ access }) => ({
      items: (
        await db
          .selectFrom('subdomains as s')
          .innerJoin('dns_domains as d', 'd.id', 's.domain_id')
          .leftJoin('allocations as a', 'a.id', 's.allocation_id')
          .selectAll('s')
          .select(['d.name as domain', 'a.port'])
          .where('s.server_id', '=', access.server.id)
          .orderBy('s.name')
          .execute()
      ).map((s) => ({
        id: s.id,
        name: s.name,
        domain: s.domain,
        host: `${s.name}.${s.domain}`,
        kind: s.kind,
        port: s.kind === 'web' ? s.web_port : s.port,
        url: s.kind === 'web' ? `${config.secure ? 'https' : 'http'}://${s.name}.${s.domain}/` : null,
      })),
      domains: await db
        .selectFrom('dns_domains')
        .select(['id', 'name'])
        .where('enabled', '=', true)
        .where('provider', '!=', 'manual')
        .orderBy('name')
        .execute(),
      limit: featureLimits.parse(access.server.feature_limits).subdomains ?? 1,
    }),
  })
  route('POST /', {
    summary: 'Claim a name',
    policy: { server: 'server.network.manage' },
    rate: 10,
    status: 201,
    body: z.object({
      domainId: z.uuid(),
      name: z
        .string()
        .toLowerCase()
        .regex(/^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/),
      kind: z.enum(['game', 'web']).default('game'),
      allocationId: z.uuid().optional(),
      webPort: z.number().int().min(1).max(65535).optional(),
    }),
    response: z.object({ id: z.string() }),
    handler: async ({ actor, access, body: b }) => {
      const s = access.server
      const d = await db
        .selectFrom('dns_domains')
        .selectAll()
        .where('id', '=', b.domainId)
        .where('enabled', '=', true)
        .executeTakeFirst()
      if (!d || d.provider === 'manual') throw notFound('domain')
      const site = await db
        .selectFrom('site_domains')
        .select('id')
        .where('host', '=', `${b.name}.${d.name}`)
        .executeTakeFirst()
      if (site) throw conflict('name_taken')
      // Reserved entries may use * as a wildcard and also work as a blocklist.
      if (reservedName(d.reserved, b.name)) throw conflict('name_reserved')
      const mine = await db
        .selectFrom('subdomains')
        .select('domain_id')
        .where('server_id', '=', s.id)
        .execute()
      if (mine.length >= (featureLimits.parse(s.feature_limits).subdomains ?? 1))
        throw conflict('subdomain_limit')
      if (mine.filter((m) => m.domain_id === d.id).length >= d.per_server) throw conflict('subdomain_limit')
      if (b.kind === 'web' && !b.webPort) throw invalid('port_required')
      const a = await db
        .selectFrom('allocations as a')
        .innerJoin('nodes as n', 'n.id', 'a.node_id')
        .select([
          'a.id',
          'a.ip',
          'a.port',
          'a.alias',
          'n.address as own',
          publicAddress('n').as('address'),
          sql<boolean>`exists (select 1 from node_tunnels t where t.node_id = n.id and t.sftp_port is not null)`.as(
            'gated',
          ),
        ])
        .where('a.server_id', '=', s.id)
        .$if(!!b.allocationId, (q) => q.where('a.id', '=', b.allocationId!))
        .orderBy('a.is_primary', 'desc')
        .executeTakeFirst()
      const ip = a?.ip.split('/')[0]
      const host =
        b.kind === 'web'
          ? config.url.hostname
          : ((a?.gated ? outside(a.alias, a.own) : a?.alias !== a?.own ? a?.alias : null) ??
            // Behind a tunnel, people cannot reach the addresses of the node.
            (ip && !a?.gated && !['0.0.0.0', '::'].includes(ip) && ipaddr.parse(ip).range() === 'unicast'
              ? ip
              : a?.address))
      if (!host || host === 'localhost') throw conflict('no_public_address')
      const id = uuidv7()
      await db
        .insertInto('subdomains')
        .values({
          id,
          server_id: s.id,
          domain_id: d.id,
          name: b.name,
          kind: b.kind,
          allocation_id: b.kind === 'game' ? a!.id : null,
          web_port: b.kind === 'web' ? b.webPort! : null,
        })
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      const full = `${b.name}.${d.name}`
      const image = (
        await db
          .selectFrom('image_versions')
          .select('normalized')
          .where('id', '=', s.image_version_id)
          .executeTakeFirstOrThrow()
      ).normalized as unknown as ImageSpec
      const srv = b.kind === 'game' ? srvNames[image.query] : undefined
      const records: DnsRecord[] = [
        { type: recordType(host), name: full, value: host },
        ...(srv ? [{ type: 'SRV' as const, name: `${srv}.${full}`, value: full, port: a!.port }] : []),
      ]
      const made: string[] = []
      try {
        for (const r of records) made.push(await providers[d.provider]!.create(secretOf(d), d.zone_id, r))
      } catch (e) {
        for (const r of made)
          await providers[d.provider]!.remove(secretOf(d), d.zone_id, r).catch((err) =>
            log.error({ err, record: r }, 'DNS record left behind'),
          )
        await db.deleteFrom('subdomains').where('id', '=', id).execute()
        throw e
      }
      await db
        .updateTable('subdomains')
        .set({ records: JSON.stringify(made) })
        .where('id', '=', id)
        .execute()
      web.delete(full)
      await audit(actor, {
        action: 'server.subdomain.create',
        targetType: 'subdomain',
        targetId: id,
        serverId: s.id,
        changes: { name: full, kind: b.kind },
      })
      return { id }
    },
  })
  route('DELETE /:subdomainId', {
    summary: 'Give up a name',
    policy: { server: 'server.network.manage' },
    handler: async ({ actor, access, params }) => {
      const s = await db
        .selectFrom('subdomains')
        .selectAll()
        .where('id', '=', (params as any).subdomainId)
        .where('server_id', '=', access.server.id)
        .executeTakeFirst()
      if (!s) throw notFound('subdomain')
      await drop(s)
      web.clear()
      await audit(actor, {
        action: 'server.subdomain.delete',
        targetType: 'subdomain',
        targetId: s.id,
        serverId: access.server.id,
        changes: { name: s.name },
      })
    },
  })

  const adm = router(app, '/admin/domains', 'Subdomains')
  const domain = z.object({
    name: z
      .string()
      .toLowerCase()
      .regex(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/),
    provider: z.enum(Object.keys(providers) as [string]).default('cloudflare'),
    token: z.string().max(500).default(''),
    reserved: z.array(z.string().max(40)).max(1000).default(['www', 'mail', 'panel', 'api', 'admin', 'ns*']),
    perServer: z.number().int().min(1).max(50).default(1),
    enabled: z.boolean().default(true),
  })
  adm('GET /', {
    summary: 'Domains for servers',
    policy: { admin: 'admin.domains.manage' },
    response: z.array(domain.omit({ token: true }).extend({ id: z.string(), names: z.number() })),
    handler: async () =>
      (
        await db
          .selectFrom('dns_domains as d')
          .selectAll('d')
          .select((e) =>
            e
              .selectFrom('subdomains')
              .select((x) => x.fn.countAll<number>().as('n'))
              .whereRef('domain_id', '=', 'd.id')
              .as('n'),
          )
          .select((e) =>
            e
              .selectFrom('site_domains')
              .select((x) => x.fn.countAll<number>().as('n'))
              .whereRef('domain_id', '=', 'd.id')
              .as('sites'),
          )
          .orderBy('name')
          .execute()
      ).map((d) => ({
        id: d.id,
        name: d.name,
        provider: d.provider,
        reserved: d.reserved,
        perServer: d.per_server,
        enabled: d.enabled,
        names: Number(d.n) + Number(d.sites),
      })),
  })
  adm('POST /', {
    summary: 'Connect a domain. The token is checked first.',
    policy: { admin: 'admin.domains.manage', elevated: true },
    status: 201,
    body: domain,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body: b }) => {
      const zone_id = await providers[b.provider]!.zone(b.token, b.name)
      const id = uuidv7()
      await db
        .insertInto('dns_domains')
        .values({
          id,
          name: b.name,
          provider: b.provider,
          zone_id,
          token_enc: encrypt(b.token, `dns_domains:token_enc:${id}`),
          reserved: b.reserved,
          per_server: b.perServer,
          enabled: b.enabled,
        })
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, {
        action: 'domain.create',
        targetType: 'domain',
        targetId: id,
        changes: { name: b.name },
      })
      return { id }
    },
  })
  adm('PATCH /:domainId', {
    summary: 'Change a domain',
    policy: { admin: 'admin.domains.manage', elevated: true },
    body: changeOf(domain.omit({ name: true, provider: true })),
    handler: async ({ actor, params, body, req }) => {
      const id = (params as any).domainId
      const d = await db.selectFrom('dns_domains').selectAll().where('id', '=', id).executeTakeFirst()
      if (!d) throw notFound('domain')
      const has = (k: string) => k in (req.body as object)
      if (body.token) await providers[d.provider]!.zone(body.token, d.name)
      await db
        .updateTable('dns_domains')
        .set({
          id,
          ...(has('reserved') ? { reserved: body.reserved } : {}),
          ...(has('perServer') ? { per_server: body.perServer } : {}),
          ...(has('enabled') ? { enabled: body.enabled } : {}),
          ...(body.token ? { token_enc: encrypt(body.token, `dns_domains:token_enc:${id}`) } : {}),
        })
        .where('id', '=', id)
        .execute()
      await audit(actor, {
        action: 'domain.update',
        targetType: 'domain',
        targetId: id,
        changes: { ...body, token: undefined },
      })
    },
  })
  adm('DELETE /:domainId', {
    summary: 'Disconnect a domain and remove its names',
    policy: { admin: 'admin.domains.manage', elevated: true },
    handler: async ({ actor, params }) => {
      const id = (params as any).domainId
      for (const s of await db.selectFrom('subdomains').selectAll().where('domain_id', '=', id).execute())
        await drop(s)
      const { dropAddress } = await import('./sites/addresses.ts')
      for (const a of await db.selectFrom('site_domains').selectAll().where('domain_id', '=', id).execute())
        await dropAddress(a)
      await db.deleteFrom('dns_domains').where('id', '=', id).execute()
      web.clear()
      await audit(actor, { action: 'domain.delete', targetType: 'domain', targetId: id })
    },
  })
}

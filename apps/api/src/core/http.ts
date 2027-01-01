import type { AdminPermission, ServerPermission } from '@airlink/schemas'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { sha256 } from './crypto.ts'
import { ApiError } from './errors.ts'
import { idempotent } from './idempotency.ts'
import {
  type Actor,
  askAssistantGate,
  canAdmin,
  loadServer,
  requireServer,
  type ServerAccess,
} from './policy.ts'
import { getSetting } from './settings.ts'

/**
 * Who may call a route. There is no default: a route without a policy cannot be registered.
 * - public: anyone, with a stated reason
 * - user: any signed-in account; the handler only touches the account's own data
 * - server: a permission on the server named by the `serverId` parameter; `true` means any access
 * - admin: a role permission. Scoped permissions must be narrowed by the handler.
 */
export type Policy =
  | { public: string }
  | {
      user: true
      elevated?: boolean
      allowPending2fa?: boolean
      allowFirstPassword?: boolean
      noApiKey?: boolean
    }
  | { server: ServerPermission | true; elevated?: boolean; noApiKey?: boolean }
  | { admin: AdminPermission; elevated?: boolean }

export interface RouteInfo {
  method: string
  url: string
  policy: Policy
  query?: z.ZodType
  body?: z.ZodType
}
export const routes: RouteInfo[] = []

type S = z.ZodType
type Out<T> = T extends S ? z.output<T> : undefined
type ActorOf<P> = P extends { public: string } ? Actor | null : Actor
type AccessOf<P> = P extends { server: any } ? ServerAccess : undefined
export interface Ctx<P, Pa, Q, B> {
  actor: ActorOf<P>
  access: AccessOf<P>
  params: Out<Pa>
  query: Out<Q>
  body: Out<B>
  req: FastifyRequest
  reply: FastifyReply
}

/** Describes a `raw` route in the API document. Nothing here is checked when a request arrives. */
export interface RouteDocs {
  about?: string
  querystring?: S
  body?: S
  consumes?: string[]
  response?: Record<number, S | { content: Record<string, { schema: S }> }>
}

export interface RouteDef<P extends Policy, Pa, Q, B, R> {
  summary: string
  policy: P
  params?: Pa
  query?: Q
  body?: B
  /** Omit for 204 responses. */
  response?: R
  status?: number
  /** Requests per minute and client. */
  rate?: number
  hidden?: boolean
  raw?: boolean
  docs?: RouteDocs
  /** The answer contains a secret shown once, so it is never kept for idempotent replays. */
  secret?: boolean
  bodyLimit?: number
  handler: (
    c: Ctx<P, Pa, Q, B>,
  ) => Promise<R extends S ? z.output<R> : void> | (R extends S ? z.output<R> : void)
}

declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor | null
    pending2fa: boolean
    /** The password came from the installer and has to be replaced before anything else. */
    firstPassword: boolean
  }
}

/** What the API document says about a route besides its input and output. */
function describe(policy: Policy, rate?: number, about?: string) {
  const list = [
    about,
    'public' in policy && 'Works without a key.',
    'server' in policy && policy.server !== true && `Requires \`${policy.server}\`.`,
    'admin' in policy && `Requires \`${policy.admin}\`.`,
    'noApiKey' in policy && policy.noApiKey && 'Only for people who are signed in. API keys are refused.',
    rate && `At most ${rate} ${rate === 1 ? 'request' : 'requests'} per minute.`,
  ].filter(Boolean)
  return list.length ? list.join(' ') : undefined
}

const buckets = new Map<string, { n: number; reset: number }>()
setInterval(() => {
  const now = Date.now()
  for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k)
}, 60_000).unref()
export function rateLimit(key: string, max: number, reply?: FastifyReply, windowMs = 60_000) {
  const now = Date.now()
  let b = buckets.get(key)
  if (!b || b.reset < now) buckets.set(key, (b = { n: 0, reset: now + windowMs }))
  b.n++
  const wait = Math.ceil((b.reset - now) / 1000)
  reply?.headers({
    'ratelimit-limit': max,
    'ratelimit-remaining': Math.max(0, max - b.n),
    'ratelimit-reset': wait,
  })
  if (b.n > max) {
    reply?.header('retry-after', wait)
    throw new ApiError(429, 'rate_limited', { retryAfter: wait })
  }
}

export function router(app: FastifyInstance, prefix: string, tag: string) {
  return function route<
    const P extends Policy,
    Pa extends S | undefined = undefined,
    Q extends S | undefined = undefined,
    B extends S | undefined = undefined,
    R extends S | undefined = undefined,
  >(spec: `${'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'} ${string}`, def: RouteDef<P, Pa, Q, B, R>) {
    const [method, path] = spec.split(' ') as [string, string]
    const url = `/api/v1${prefix}${path === '/' ? '' : path}`
    const policy = def.policy as Policy
    if (!policy || typeof policy !== 'object') throw new Error(`Route ${method} ${url} has no policy`)
    if ('server' in policy && !url.includes(':serverId'))
      throw new Error(`Route ${method} ${url} needs a :serverId parameter`)
    routes.push({ method, url, policy, query: def.query, body: def.body })
    const names = [...url.matchAll(/:(\w+)/g)].map((m) => m[1]!)
    const base = z.object(
      Object.fromEntries(
        names.map((n) => [
          n,
          n === 'serverId'
            ? z.string().regex(/^([0-9a-f]{8}|[0-9a-f-]{36})$/i)
            : n.endsWith('Id') || n === 'id'
              ? z.uuid()
              : z.string(),
        ]),
      ),
    )
    const params = def.params ?? base
    const status = def.status ?? (def.response ? 200 : 204)
    const problem = z.object({
      type: z.string(),
      title: z.string(),
      status: z.number(),
      code: z.string(),
      params: z.record(z.string(), z.any()),
    })
    app.route({
      method: method as 'GET',
      url,
      bodyLimit: def.bodyLimit,
      schema: {
        tags: [tag],
        summary: def.summary,
        hide: def.hidden,
        description: describe(policy, def.rate, def.docs?.about),
        docs: def.docs,
        operationId: `${method.toLowerCase()}${url.replace('/api/v1', '').replace(/[:/_-]+(\w)?/g, (_, c) => (c ?? '').toUpperCase())}`,
        security: 'public' in policy ? [] : [{ bearer: [] }],
        ...(names.length ? { params } : {}),
        ...(def.query ? { querystring: def.query } : {}),
        ...(def.body ? { body: def.body } : {}),
        response: {
          ...(def.raw ? {} : { [status]: def.response ?? z.null().describe('No content') }),
          '4xx': problem,
        },
      } as any,
      handler: async (req, reply) => {
        const { actor, access } = await authorize(req, policy)
        if (actor?.assistant) await limitAssistant(actor, method, url, req, policy, !!def.secret)
        rateLimit(
          `${actor ? (actor.apiKeyId ?? actor.userId) : req.ip}:${def.rate ? url : '*'}`,
          def.rate ?? (await getSetting('limits'))[actor ? 'signedIn' : 'guests'],
          reply,
        )
        const run = () =>
          def.handler({
            actor,
            access,
            params: req.params,
            query: req.query,
            body: req.body,
            req,
            reply,
          } as any)
        const key = req.headers['idempotency-key']
        const out =
          actor && method !== 'GET' && !def.raw && typeof key === 'string'
            ? await idempotent(
                `${actor.userId}`,
                key,
                sha256(`${method} ${req.url} ${JSON.stringify(req.body ?? null)}`).toString('hex'),
                async () => ({ status, body: await run() }),
                def.secret,
              )
            : await run()
        if (def.raw || reply.sent) return reply
        reply.code(status)
        return status === 204 ? null : out
      },
    })
  }
}

/** Accounts, sign-in, keys, permissions of people and the assistant itself. Only a person changes these, on their page. */
const personal =
  /^\/api\/v1\/(auth|account|assistant|desktop)(\/|$)|^\/api\/v1\/admin\/(assistant|identity-providers|settings\/(secrets|assistant))(\/|$)|\/(impersonate|login-link|stop-impersonating)$|\/vms\/[^/]+\/(credentials|login)$|\/extensions\/(upload|report)$/
const readable = new Set(['/api/v1/account', '/api/v1/account/activity'])
/** Whether the assistant may use this route at all, whatever its person may do. */
export const assistantMayCall = (method: string, url: string, policy: Policy) =>
  !('noApiKey' in policy && policy.noApiKey) &&
  (!personal.test(url) || (method === 'GET' && readable.has(url)))
export async function limitAssistant(
  actor: Actor,
  method: string,
  url: string,
  req: FastifyRequest,
  policy: Policy,
  secret = false,
) {
  // Secrets that are shown once belong to the person, not to the provider of a model.
  if (secret || !assistantMayCall(method, url, policy)) throw new ApiError(403, 'assistant_not_here')
  const id = (req.params as { serverId?: string } | undefined)?.serverId
  const only = actor.assistant?.only
  if (!id) {
    if (only && method !== 'GET') throw new ApiError(403, 'assistant_not_here')
    return
  }
  // Server routes were checked with the access. Routes of the administration name a server too.
  if (!('server' in policy) || only) {
    const s = await loadServer(id)
    if (s && !('server' in policy)) await askAssistantGate(s, null)
    if (only && s?.id !== only && method !== 'GET') throw new ApiError(403, 'assistant_not_here')
  }
}

export async function authorize(
  req: FastifyRequest,
  policy: Policy,
): Promise<{ actor: Actor | null; access?: ServerAccess }> {
  const actor = req.actor
  if ('public' in policy) return { actor }
  if (!actor) throw new ApiError(401, 'unauthenticated')
  if (req.firstPassword && !('user' in policy && policy.allowFirstPassword))
    throw new ApiError(403, 'password_change_required')
  if (req.pending2fa && !('user' in policy && policy.allowPending2fa))
    throw new ApiError(403, 'two_factor_setup_required')
  if ('noApiKey' in policy && policy.noApiKey && actor.type === 'apikey')
    throw new ApiError(403, 'session_required')
  if (policy.elevated && !actor.elevated) throw new ApiError(403, 'elevation_required')
  if ('server' in policy)
    return {
      actor,
      access: await requireServer(
        actor,
        (req.params as { serverId: string }).serverId,
        policy.server === true ? undefined : policy.server,
      ),
    }
  if ('admin' in policy && !canAdmin(actor, policy.admin))
    throw new ApiError(403, 'forbidden', { permission: policy.admin })
  return { actor }
}

export const pageQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  search: z.string().max(200).optional(),
})
export const page = <T extends S>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() })
/** Keyset pagination over an id or timestamp the caller has already ordered by. Rows are fetched with limit + 1. */
export function paginate<T>(rows: T[], limit: number, cursor: (r: T) => string) {
  const items = rows.slice(0, limit)
  return { items, nextCursor: rows.length > limit ? cursor(items.at(-1)!) : null }
}
/** Dates in handlers, ISO strings on the wire. */
export const iso = z.codec(z.iso.datetime(), z.date(), {
  decode: (s) => new Date(s),
  encode: (d) => d.toISOString(),
})
export const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`

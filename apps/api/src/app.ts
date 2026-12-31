import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import fastifyStatic from '@fastify/static'
import swagger from '@fastify/swagger'
import websocket from '@fastify/websocket'
import Fastify, { type FastifyError, type FastifyInstance, LogController } from 'fastify'
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod'
import { resolveActor } from './core/auth.ts'
import { config, version } from './core/config.ts'
import { ApiError } from './core/errors.ts'
import { directOrigins, registerGateway } from './core/gateway.ts'
import { type RouteDocs, routes } from './core/http.ts'
import { setApp } from './core/internal.ts'
import { log } from './core/log.ts'
import { getSetting } from './core/settings.ts'
import { db } from './db/index.ts'
import { modules } from './modules/index.ts'

const problem = (status: number, code: string, params: Record<string, unknown> = {}) => ({
  type: `urn:airlink:error:${code}`,
  title: code.replaceAll('_', ' '),
  status,
  code,
  params,
})

/** What clients need to say in their own language what is wrong. */
const pick = (p: { minimum?: unknown; maximum?: unknown; origin?: unknown; format?: unknown } = {}) => ({
  ...(p.minimum === undefined ? {} : { min: Number(p.minimum) }),
  ...(p.maximum === undefined ? {} : { max: Number(p.maximum) }),
  ...(p.origin === undefined ? {} : { origin: String(p.origin) }),
  ...(p.format === undefined ? {} : { format: String(p.format) }),
})
export async function buildApp(): Promise<FastifyInstance> {
  routes.length = 0
  const app = Fastify({
    loggerInstance: log as any,
    trustProxy: config.trustProxy,
    bodyLimit: 1_000_000,
    routerOptions: { maxParamLength: 300 },
    logController: new LogController({ disableRequestLogging: true }),
  })
  trackRoutes(app)
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  app.setErrorHandler((err: FastifyError & { validation?: any[] }, req, reply) => {
    reply.type('application/problem+json').serializer((v: unknown) => JSON.stringify(v))
    if (err instanceof ApiError) return reply.code(err.status).send(problem(err.status, err.code, err.params))
    if (err.validation)
      return reply.code(422).send(
        problem(422, 'validation_failed', {
          issues: err.validation.map((v) => ({
            path: (v.instancePath ?? '').replace(/^\//, '').replaceAll('/', '.'),
            message: v.message,
            code: v.keyword,
            ...pick(v.params as any),
          })),
        }),
      )
    if (err.statusCode && err.statusCode < 500)
      return reply
        .code(err.statusCode)
        .send(problem(err.statusCode, (err.code ?? 'bad_request').toLowerCase()))
    req.log.error({ err, method: req.method, url: req.url.split('?')[0] }, 'request failed')
    return reply.code(500).send(problem(500, 'internal'))
  })
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Airlink API',
        version,
        description: 'Everything the panel can do. Authenticate with `Authorization: Bearer <API key>`.',
        license: { name: 'MIT' },
      },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    },
    // Routes that pass requests on describe them only for this document.
    transform: ({ schema, ...r }) => {
      const { docs, ...s } = (schema ?? {}) as { docs?: RouteDocs; response?: object }
      const { about: _, ...d } = docs ?? {}
      return jsonSchemaTransform({ ...r, schema: { ...s, ...d, response: { ...s.response, ...d.response } } })
    },
    transformObject: jsonSchemaTransformObject,
  })
  await app.register(websocket, { options: { maxPayload: 16 * 1024 * 1024 } })
  // An empty JSON body means "no options", which many clients send for actions.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_r, raw, done) => {
    if (!raw) return done(null, {})
    try {
      done(
        null,
        JSON.parse(raw as string, (k, v) => (k === '__proto__' ? undefined : v)),
      )
    } catch {
      done(new ApiError(400, 'invalid_json'))
    }
  })
  app.decorateRequest('actor', null)
  app.decorateRequest('pending2fa', false)
  app.decorateRequest('firstPassword', false)
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'x-frame-options': 'DENY',
      'cross-origin-opener-policy': 'same-origin',
    })
    if (config.secure) reply.header('strict-transport-security', 'max-age=31536000')
    if (!req.url.startsWith('/api/') && !/^\/mcp(\?|$)/.test(req.url)) return
    reply.header('cache-control', 'no-store')
    if (!req.url.startsWith('/api/node/')) await resolveActor(req)
  })
  app.get('/health/live', { schema: { hide: true } as any }, async () => ({ ok: true }))
  app.get('/health/ready', { schema: { hide: true } as any }, async (_r, reply) => {
    try {
      await db.selectFrom('settings').select('key').limit(1).execute()
      return { ok: true, version }
    } catch {
      return reply.code(503).send({ ok: false })
    }
  })
  app.get('/api/v1/openapi.json', { schema: { hide: true } as any }, async (_r, reply) => {
    reply.header('cache-control', 'public, max-age=300')
    // Only here, because the file in the repository belongs to no panel. The paths already contain /api/v1.
    return { ...app.swagger(), servers: [{ url: config.url.origin, description: 'This panel' }] }
  })
  routes.push({ method: 'GET', url: '/api/v1/openapi.json', policy: { public: 'API description.' } })

  setApp(app)
  registerGateway(app)
  for (const m of modules) await m(app)
  await serveWeb(app)
  await app.ready()
  verifyPolicies(app)
  return app
}

/** The process refuses to start when any API route bypassed the policy layer. */
function verifyPolicies(app: FastifyInstance) {
  const known = new Set(routes.map((r) => `${r.method} ${r.url}`))
  const missing = registered.get(app)!.filter((r) => r.includes(' /api/') && !known.has(r))
  if (missing.length) throw new Error(`Routes without a policy: ${missing.join(', ')}`)
}
const registered = new WeakMap<FastifyInstance, string[]>()

async function serveWeb(app: FastifyInstance) {
  const root = resolve(config.webDir)
  if (!existsSync(`${root}/index.html`)) {
    app.setNotFoundHandler((_r, reply) =>
      reply.code(404).type('application/problem+json').send(problem(404, 'not_found')),
    )
    return
  }
  const { createHash } = await import('node:crypto')
  const html = readFileSync(`${root}/index.html`, 'utf8')
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    (m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`,
  )
  await app.register(fastifyStatic, {
    root,
    wildcard: false,
    index: false,
    setHeaders: (res: any, path) => {
      ;(res.setHeader ?? res.header).call(
        res,
        'cache-control',
        path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      )
    },
  })
  let origins: { at: number; list: string[] } = { at: 0, list: [] }
  app.setNotFoundHandler(async (req, reply) => {
    if (
      req.url.startsWith('/api/') ||
      (req.method !== 'GET' && req.method !== 'HEAD') ||
      /\.\w{2,5}$/.test(req.url.split('?')[0]!)
    )
      return reply.code(404).type('application/problem+json').send(problem(404, 'not_found'))
    if (Date.now() - origins.at > 10_000)
      origins = { at: Date.now(), list: await directOrigins().catch(() => []) }
    const { captcha } = await getSetting('security')
    const cap =
      captcha === 'turnstile'
        ? ' https://challenges.cloudflare.com'
        : captcha === 'hcaptcha'
          ? ' https://*.hcaptcha.com https://hcaptcha.com'
          : ''
    reply.header(
      'content-security-policy',
      [
        `default-src 'none'`,
        `script-src 'self' ${hashes.join(' ')}${cap}`,
        `style-src 'self' 'unsafe-inline'`,
        `img-src 'self' data: blob: https:`,
        `media-src 'self' blob:`,
        `font-src 'self'`,
        `connect-src 'self' ${origins.list.join(' ')}`,
        `worker-src 'self'`,
        `manifest-src 'self'`,
        // Previews of websites, which can have any domain.
        `frame-src https:${config.secure ? '' : ' http:'}`,
        `base-uri 'none'`,
        `form-action 'self'`,
        `frame-ancestors 'none'`,
        `object-src 'none'`,
        `require-trusted-types-for 'script'`,
        `trusted-types default airlink dompurify 'allow-duplicates'`,
      ].join('; '),
    )
    return reply.type('text/html').header('cache-control', 'no-cache').send(html)
  })
}
function trackRoutes(app: FastifyInstance) {
  const list: string[] = []
  registered.set(app, list)
  app.addHook('onRoute', (r) => {
    for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') list.push(`${m} ${r.url}`)
  })
}

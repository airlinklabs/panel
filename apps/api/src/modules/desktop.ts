import { randomInt } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { securityNotice } from '../core/auth.ts'
import { config } from '../core/config.ts'
import { hashToken, randomToken, sha256, uuidv7 } from '../core/crypto.ts'
import { ApiError, notFound } from '../core/errors.ts'
import { router } from '../core/http.ts'
import { getSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'
import { VM_CONNECT } from './vm/core.ts'

/** Tickets wait in memory for the program on the computer of the user. They work once and for a minute. */
interface Ticket {
  userId: string
  serverId: string
  serverName: string
  kind: 'edit' | 'console'
  path: string
  write: boolean
  until: number
}
const tickets = new Map<string, Ticket>()
/** Tickets with which the desktop app connects itself: whose they are and until when */
const invites = new Map<string, { userId: string; until: number }>()
const NAME = 'Airlink for Windows'
const HOURS = 12
const file = (name: string) =>
  readFileSync(
    new URL(
      process.env.AIRLINK_BUNDLED ? `./windows/${name}` : `../../../../deploy/windows/${name}`,
      import.meta.url,
    ),
    'utf8',
  )
/** The number in the program itself. Programs from before there was a number are older. */
const newest = () => Number(/const int Version = (\d+)/.exec(file('Airlink.cs'))?.[1] ?? 1)
const ca = () =>
  config.caFile && existsSync(config.caFile) ? readFileSync(config.caFile, 'utf8').trim() : ''

/**
 * The desktop app asks for a key, and somebody who is signed in says yes in the browser. The key goes only to
 * whoever knows the secret behind the challenge, so the code in the address is worth nothing alone.
 */
interface Request {
  id: string
  code: string
  device: string
  challenge: string
  ip: string
  until: number
  userId: string | null
}
const requests = new Map<string, Request>()
const APP = 'Airlink Desktop'
const APP_DAYS = 365
const APP_SCOPES = [
  'server.console.read',
  'server.console.send',
  'server.power.start',
  'server.power.stop',
  'server.power.restart',
  'server.power.kill',
  'server.files.read',
  'server.files.write',
  'server.files.delete',
  VM_CONNECT,
]
/** Without letters and digits that look alike. */
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ23456789'
const part = () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('')
function waiting(code: string) {
  const r = [...requests.values()].find((x) => x.code === code.toUpperCase())
  if (!r || r.until < Date.now() || r.userId) throw notFound('link')
  return r
}

/** The key of the desktop app for a user who agreed */
async function admit(userId: string, device: string, ip: string) {
  const user = await db
    .selectFrom('users')
    .select(['id', 'username'])
    .where('id', '=', userId)
    .where('suspended_at', 'is', null)
    .executeTakeFirst()
  if (!user) throw new ApiError(401, 'invalid_or_expired_token')
  const name = `${APP} (${device})`
  const key = `alk_${randomToken()}`
  const id = uuidv7()
  await db
    .insertInto('api_keys')
    .values({
      id,
      user_id: user.id,
      name,
      prefix: key.slice(0, 10),
      key_hash: hashToken(key),
      scopes: APP_SCOPES,
      ip_allow: [],
      expires_at: new Date(Date.now() + APP_DAYS * 86_400_000),
      mcp: false,
    })
    .execute()
  await audit({ type: 'user', userId: user.id, ip } as any, {
    action: 'account.api_key.create',
    targetType: 'api_key',
    targetId: id,
    changes: { name, scopes: APP_SCOPES },
  })
  await securityNotice(user.id, 'api_key_created', { name }, ip)
  return { key, keyId: id, user: user.username, panel: (await getSetting('general')).name, ca: ca() || null }
}
const deviceName = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .transform((s) => s.replace(/[\p{C}]/gu, ' '))
const admitted = {
  key: z.string(),
  keyId: z.string(),
  user: z.string(),
  panel: z.string(),
  ca: z.string().nullable(),
}

function issue(t: Omit<Ticket, 'until'>) {
  const now = Date.now()
  for (const [k, x] of tickets) if (x.until < now) tickets.delete(k)
  const id = randomToken()
  tickets.set(id, { ...t, until: now + 60_000 })
  return { url: `airlink://${config.url.host}/${id}` }
}

export default function desktop(app: FastifyInstance) {
  const route = router(app, '/desktop', 'Desktop')
  const server = router(app, '/servers/:serverId/desktop', 'Desktop')
  const link = z.object({ url: z.string() })
  server('POST /edit', {
    summary: 'Link that opens a file in the editor of the computer. It works once.',
    policy: { server: 'server.files.read', noApiKey: true },
    secret: true,
    body: z.object({ path: z.string().min(1).max(4096) }),
    response: link,
    handler: async ({ actor, access, body }) =>
      issue({
        userId: actor.userId,
        serverId: access.server.id,
        serverName: access.server.name,
        kind: 'edit',
        path: body.path,
        write: access.permissions.has('server.files.write'),
      }),
  })
  server('POST /console', {
    summary: 'Link that opens the console in a terminal window of the computer. It works once.',
    policy: { server: 'server.console.read', noApiKey: true },
    secret: true,
    response: link,
    handler: async ({ actor, access }) =>
      issue({
        userId: actor.userId,
        serverId: access.server.id,
        serverName: access.server.name,
        kind: 'console',
        path: '',
        write: access.permissions.has('server.console.send'),
      }),
  })
  route('POST /open', {
    summary: 'Exchange a link for a key that only reaches files or the console and ends after 12 hours',
    policy: { public: 'The ticket is random, works once and ends after a minute.' },
    rate: 30,
    secret: true,
    body: z.object({
      ticket: z.string().min(20).max(100),
      version: z.number().int().default(1),
      /** The desktop app has a key of its own and only wants to know what to open. */
      keyless: z.boolean().default(false),
    }),
    response: z.object({
      key: z.string(),
      serverId: z.string(),
      serverName: z.string(),
      kind: z.enum(['edit', 'console']),
      path: z.string(),
      write: z.boolean(),
      outdated: z.boolean(),
    }),
    handler: async ({ body, req }) => {
      const t = tickets.get(body.ticket)
      tickets.delete(body.ticket)
      if (!t || t.until < Date.now()) throw new ApiError(401, 'invalid_token')
      const { until: _, userId: __, ...rest } = t
      if (body.keyless) return { key: '', ...rest, outdated: false }
      const key = `alk_${randomToken()}`
      const id = uuidv7()
      const scopes =
        t.kind === 'edit'
          ? ['server.files.read', ...(t.write ? ['server.files.write'] : [])]
          : ['server.console.read', ...(t.write ? ['server.console.send'] : [])]
      await db
        .deleteFrom('api_keys')
        .where('user_id', '=', t.userId)
        .where('name', '=', NAME)
        .where('expires_at', '<', new Date())
        .execute()
      await db
        .insertInto('api_keys')
        .values({
          id,
          user_id: t.userId,
          name: NAME,
          prefix: key.slice(0, 10),
          key_hash: hashToken(key),
          scopes,
          ip_allow: [],
          expires_at: new Date(Date.now() + HOURS * 3_600_000),
          mcp: false,
        })
        .execute()
      await audit({ type: 'user', userId: t.userId, ip: req.ip } as any, {
        action: 'account.desktop.open',
        targetType: 'api_key',
        targetId: id,
        changes: { name: t.serverName, ...(t.path ? { path: t.path } : {}) },
      })
      return { key, ...rest, outdated: body.version < newest() }
    },
  })
  route('POST /connect', {
    summary: 'Link that connects the desktop app of this computer. It works once.',
    policy: { user: true, noApiKey: true, elevated: true },
    rate: 30,
    secret: true,
    response: link,
    handler: async ({ actor }) => {
      const now = Date.now()
      for (const [k, x] of invites) if (x.until < now) invites.delete(k)
      const id = randomToken()
      // Longer than for a file, because the app may ask about the certificate first.
      invites.set(id, { userId: actor.userId, until: now + 5 * 60_000 })
      return { url: `airlink://${config.url.host}/connect/${id}` }
    },
  })
  route('POST /connect/claim', {
    summary: 'The desktop app exchanges the link for its key',
    policy: {
      public: 'The ticket is random, works once, ends after minutes and was made by a signed-in user.',
    },
    rate: 30,
    secret: true,
    body: z.object({ ticket: z.string().min(20).max(100), device: deviceName }),
    response: z.object(admitted),
    handler: async ({ body, req }) => {
      const t = invites.get(body.ticket)
      invites.delete(body.ticket)
      if (!t || t.until < Date.now()) throw new ApiError(401, 'invalid_or_expired_token')
      return admit(t.userId, body.device, req.ip)
    },
  })
  route('POST /links', {
    summary: 'The desktop app asks for access. Somebody has to agree in the browser.',
    policy: { public: 'Gives nothing by itself: access needs the consent of a signed-in user.' },
    rate: 10,
    secret: true,
    body: z.object({
      device: deviceName,
      /** SHA-256 of a secret that only the app knows, in hexadecimal */
      challenge: z.string().regex(/^[0-9a-f]{64}$/),
    }),
    response: z.object({ id: z.string(), code: z.string() }),
    handler: async ({ body, req }) => {
      const now = Date.now()
      for (const [k, x] of requests) if (x.until < now) requests.delete(k)
      if (requests.size >= 1000) throw new ApiError(429, 'rate_limited', { retryAfter: 60 })
      const r: Request = {
        id: randomToken(),
        code: `${part()}-${part()}`,
        device: body.device,
        challenge: body.challenge,
        ip: req.ip,
        until: now + 10 * 60_000,
        userId: null,
      }
      requests.set(r.id, r)
      return { id: r.id, code: r.code }
    },
  })
  const params = z.object({ code: z.string().max(20) })
  route('GET /links/:code', {
    params,
    summary: 'Which device asks for access',
    policy: { user: true, noApiKey: true },
    rate: 30,
    response: z.object({ code: z.string(), device: z.string(), ip: z.string(), here: z.boolean() }),
    handler: async ({ params, req }) => {
      const r = waiting(params.code)
      return { code: r.code, device: r.device, ip: r.ip, here: r.ip === req.ip }
    },
  })
  route('POST /links/:code/approve', {
    params,
    summary: 'Let the desktop app in',
    policy: { user: true, noApiKey: true, elevated: true },
    rate: 30,
    handler: async ({ actor, params }) => {
      const r = waiting(params.code)
      r.userId = actor.userId
      // The app asks every two seconds, so it does not need long any more.
      r.until = Date.now() + 60_000
    },
  })
  route('POST /links/:code/deny', {
    params,
    summary: 'Do not let the desktop app in',
    policy: { user: true, noApiKey: true },
    rate: 30,
    handler: async ({ params }) => {
      requests.delete(waiting(params.code).id)
    },
  })
  route('POST /links/claim', {
    summary: 'The desktop app picks up its key. It works once.',
    policy: { public: 'Needs the secret behind the challenge and the consent of a user.' },
    rate: 120,
    secret: true,
    body: z.object({ id: z.string().max(100), secret: z.string().max(200) }),
    response: z.discriminatedUnion('state', [
      z.object({ state: z.literal('pending') }),
      z.object({ state: z.literal('ready'), ...admitted }),
    ]),
    handler: async ({ body, req }) => {
      const r = requests.get(body.id)
      if (!r || r.until < Date.now() || sha256(body.secret).toString('hex') !== r.challenge)
        throw new ApiError(401, 'invalid_or_expired_token')
      if (!r.userId) return { state: 'pending' as const }
      requests.delete(r.id)
      return { state: 'ready' as const, ...(await admit(r.userId, r.device, req.ip)) }
    },
  })
  route('GET /setup', {
    summary: 'Setup for Windows, prepared for this panel',
    policy: { user: true },
    raw: true,
    handler: async ({ reply }) => {
      const data = JSON.stringify({
        url: config.url.origin,
        host: config.url.host,
        ca: ca(),
        version: newest(),
        source: Buffer.from(file('Airlink.cs')).toString('base64'),
      })
      reply
        .type('application/octet-stream')
        .header('content-disposition', 'attachment; filename="airlink-setup.cmd"')
        .send(
          file('setup.cmd')
            .replace('@URL@', () => config.url.origin)
            .replace('@DATA@', () => Buffer.from(data).toString('base64'))
            .replaceAll(/\r?\n/g, '\r\n'),
        )
    },
  })
}

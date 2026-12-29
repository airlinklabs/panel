import type { FastifyReply, FastifyRequest } from 'fastify'
import ipaddr from 'ipaddr.js'
import { sql } from 'kysely'
import { db } from '../db/index.ts'
import { config } from './config.ts'
import { hashToken, randomToken, sha256, uuidv7 } from './crypto.ts'
import { ApiError } from './errors.ts'
import { countryOf } from './geo.ts'
import { t } from './i18n.ts'
import { internalActor } from './internal.ts'
import { sendMail } from './mail.ts'
import { type Actor, loadGrants } from './policy.ts'
import { getSetting } from './settings.ts'

export const cookieName = config.secure ? '__Host-airlink' : 'airlink'
const deviceCookie = config.secure ? '__Host-airlink-device' : 'airlink-device'
const cookies = (h: string | undefined) =>
  Object.fromEntries(
    (h ?? '')
      .split(';')
      .map((c) => c.trim().split('='))
      .filter((p) => p.length === 2),
  ) as Record<string, string>
const setCookie = (reply: FastifyReply, name: string, value: string, maxAge: number) => {
  const prev = reply.getHeader('set-cookie')
  reply.header('set-cookie', [
    ...(prev ? [prev].flat() : []),
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.secure ? '; Secure' : ''}`,
  ] as string[])
}
export function isSameOrigin(req: FastifyRequest) {
  const o = req.headers.origin
  return !!o && (o === config.url.origin || o === `${req.protocol}://${req.host}`)
}

/** A readable device name without keeping a fingerprinting library around. */
export function deviceName(ua: string | null | undefined) {
  if (!ua) return 'Unknown device'
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS/.test(ua)
          ? 'macOS'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : ''
  const br = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : ''
  return [br, os].filter(Boolean).join(' · ') || ua.slice(0, 60)
}

export async function resolveActor(req: FastifyRequest): Promise<void> {
  req.actor = null
  req.pending2fa = false
  req.firstPassword = false
  const nonce = req.headers['x-airlink-internal']
  if (typeof nonce === 'string') {
    req.actor = internalActor(nonce)
    return
  }
  const bearer = /^Bearer (alk_[\w-]+)$/.exec(req.headers.authorization ?? '')?.[1]
  if (bearer) return void (req.actor = await fromApiKey(bearer, req))
  const token = cookies(req.headers.cookie)[cookieName]
  if (!token) return
  // Browsers always send Origin on unsafe requests and WebSocket upgrades. Anything else is cross-site.
  if ((!['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.headers.upgrade) && !isSameOrigin(req))
    throw new ApiError(403, 'bad_origin')
  const row = await db
    .selectFrom('sessions')
    .innerJoin('users', 'users.id', 'sessions.user_id')
    .leftJoin('totp_secrets', (j) =>
      j.onRef('totp_secrets.user_id', '=', 'users.id').on('totp_secrets.confirmed_at', 'is not', null),
    )
    .select([
      'sessions.id',
      'users.id as user_id',
      'username',
      'locale',
      'suspended_at',
      'must_change_password',
      'impersonator_id',
      'elevated_until',
      'last_used_at',
      'totp_secrets.user_id as totp',
    ])
    .select((eb) =>
      eb
        .exists(
          eb
            .selectFrom('webauthn_credentials')
            .select('webauthn_credentials.id')
            .whereRef('webauthn_credentials.user_id', '=', 'users.id'),
        )
        .as('passkey'),
    )
    .where('token_hash', '=', hashToken(token))
    .where('expires_at', '>', sql<Date>`now()`)
    .executeTakeFirst()
  if (!row || (row.suspended_at && !row.impersonator_id)) return
  if (Date.now() - row.last_used_at.getTime() > 60_000)
    void db
      .updateTable('sessions')
      .set({ last_used_at: new Date(), ip: req.ip })
      .where('id', '=', row.id)
      .execute()
      .catch(() => {})
  const grants = await loadGrants(row.user_id)
  req.actor = {
    type: 'user',
    userId: row.user_id,
    username: row.username,
    locale: row.locale,
    sessionId: row.id,
    apiKeyId: null,
    impersonatorId: row.impersonator_id,
    scopes: null,
    grants,
    elevated: !row.impersonator_id && !!row.elevated_until && row.elevated_until > new Date(),
    ip: req.ip,
  }
  req.firstPassword = row.must_change_password && !row.impersonator_id
  if (!row.totp && !row.passkey && !row.impersonator_id) {
    const { require2fa } = await getSetting('security')
    req.pending2fa = require2fa === 'everyone' || (require2fa === 'admins' && grants.length > 0)
  }
}

export function ipAllowed(ip: string, list: string[]) {
  if (!list.length) return true
  const a = ipaddr.process(ip)
  return list.some((c) => {
    try {
      const [net, bits] = c.includes('/')
        ? ipaddr.parseCIDR(c)
        : ([ipaddr.parse(c), ipaddr.parse(c).kind() === 'ipv4' ? 32 : 128] as [
            ipaddr.IPv4 | ipaddr.IPv6,
            number,
          ])
      return a.kind() === net.kind() && (a as ipaddr.IPv4).match(net as ipaddr.IPv4, bits)
    } catch {
      return false
    }
  })
}
async function fromApiKey(key: string, req: FastifyRequest): Promise<Actor> {
  const row = await db
    .selectFrom('api_keys')
    .innerJoin('users', 'users.id', 'api_keys.user_id')
    .select([
      'api_keys.id',
      'user_id',
      'username',
      'locale',
      'scopes',
      'ip_allow',
      'expires_at',
      'suspended_at',
      'last_used_at',
      'mcp',
    ])
    .where('key_hash', '=', hashToken(key))
    .executeTakeFirst()
  if (!row || row.suspended_at || (row.expires_at && row.expires_at < new Date()))
    throw new ApiError(401, 'invalid_api_key')
  if (!ipAllowed(req.ip, row.ip_allow)) throw new ApiError(403, 'ip_not_allowed')
  if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > 60_000)
    void db
      .updateTable('api_keys')
      .set({ last_used_at: new Date(), last_used_ip: req.ip })
      .where('id', '=', row.id)
      .execute()
      .catch(() => {})
  return {
    type: 'apikey',
    userId: row.user_id,
    username: row.username,
    locale: row.locale,
    sessionId: null,
    apiKeyId: row.id,
    impersonatorId: null,
    scopes: new Set(row.scopes),
    grants: await loadGrants(row.user_id),
    elevated: true,
    ip: req.ip,
    mcp: row.mcp,
  }
}
/** Builds an actor for work done later on a user's behalf, with the rights the user holds now. */
export async function actorFor(userId: string, type: Actor['type'] = 'automation'): Promise<Actor | null> {
  const u = await db
    .selectFrom('users')
    .select(['id', 'username', 'locale', 'suspended_at'])
    .where('id', '=', userId)
    .executeTakeFirst()
  if (!u || u.suspended_at) return null
  return {
    type,
    userId: u.id,
    username: u.username,
    locale: u.locale,
    sessionId: null,
    apiKeyId: null,
    impersonatorId: null,
    scopes: null,
    grants: await loadGrants(u.id),
    elevated: false,
    ip: null,
  }
}

export async function createSession(
  req: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  impersonatorId: string | null = null,
) {
  const token = randomToken()
  const days = impersonatorId ? 1 / 12 : (await getSetting('security')).sessionDays
  const ua = req.headers['user-agent']?.slice(0, 400) ?? null
  let device = cookies(req.headers.cookie)[deviceCookie]
  if (!device || device.length < 20) device = randomToken(18)
  const device_hash = sha256(`${userId}:${device}`)
  if (!impersonatorId) {
    const known = await db
      .selectFrom('sessions')
      .select(['id', 'device_hash'])
      .where('user_id', '=', userId)
      .where('impersonator_id', 'is', null)
      .execute()
    if (known.length && !known.some((s) => s.device_hash?.equals(device_hash)))
      await securityNotice(userId, 'new_device', { device: deviceName(ua) }, req.ip)
    setCookie(reply, deviceCookie, device, 400 * 86_400)
    const old = req.actor?.sessionId
    if (old) await db.deleteFrom('sessions').where('id', '=', old).execute()
  }
  await db
    .insertInto('sessions')
    .values({
      id: uuidv7(),
      user_id: userId,
      token_hash: hashToken(token),
      ip: req.ip,
      location: await countryOf(req.ip),
      user_agent: ua,
      device_hash,
      impersonator_id: impersonatorId,
      elevated_until: impersonatorId ? null : new Date(Date.now() + 15 * 60_000),
      expires_at: new Date(Date.now() + days * 86_400_000),
    })
    .execute()
  setCookie(reply, cookieName, token, Math.round(days * 86_400))
}
export const clearSession = (reply: FastifyReply) => setCookie(reply, cookieName, '', 0)

export async function securityNotice(
  userId: string,
  event: string,
  params: Record<string, string>,
  ip: string | null,
) {
  const u = await db
    .selectFrom('users')
    .select(['email', 'username', 'locale', 'timezone'])
    .where('id', '=', userId)
    .executeTakeFirstOrThrow()
  await sendMail({
    to: u.email,
    locale: u.locale,
    template: 'security',
    link: '/account/security',
    params: {
      username: u.username,
      event: t(u.locale, `security.${event}`, params),
      ip: ip ?? '-',
      time: new Intl.DateTimeFormat(u.locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: u.timezone,
      }).format(new Date()),
    },
  })
  notifySecurity(userId, event, params)
}
/** Replaced by the notifications module, which also shows the event inside the panel. */
let notifySecurity: (userId: string, event: string, params: Record<string, string>) => void = () => {}
export const setSecurityNotifier = (fn: typeof notifySecurity) => {
  notifySecurity = fn
}

/** Counts failures per account and per address. Blocks grow with each further failure. */
export async function guardLogin(keys: string[]) {
  const row = await db
    .selectFrom('login_attempts')
    .select(sql<Date | null>`max(blocked_until)`.as('until'))
    .where('key', 'in', keys)
    .executeTakeFirst()
  if (row?.until && row.until > new Date())
    throw new ApiError(429, 'too_many_attempts', {
      retryAfter: Math.ceil((row.until.getTime() - Date.now()) / 1000),
    })
}
export async function recordFailure(keys: string[]) {
  const { maxLoginFailures } = await getSetting('security')
  for (const key of keys) {
    // An address may belong to many people, so it gets more room than an account.
    const max = key.startsWith('ip:') ? maxLoginFailures * 5 : maxLoginFailures
    await sql`insert into login_attempts as l (key, failures) values (${key}, 1) on conflict (key) do update set
      failures = case when l.updated_at < now() - interval '1 hour' then 1 else l.failures + 1 end, updated_at = now(),
      blocked_until = case when l.updated_at >= now() - interval '1 hour' and l.failures + 1 >= ${max} then now() + least(3600, 30 * power(2, l.failures + 1 - ${max})) * interval '1 second' end`.execute(
      db,
    )
  }
}
export const clearFailures = (key: string) => db.deleteFrom('login_attempts').where('key', '=', key).execute()

export async function issueToken(
  purpose: string,
  subjectId: string | null,
  minutes: number,
  payload: object = {},
) {
  const token = randomToken()
  await db
    .insertInto('one_time_tokens')
    .values({
      id: uuidv7(),
      purpose,
      subject_id: subjectId,
      token_hash: hashToken(token),
      payload: JSON.stringify(payload),
      expires_at: new Date(Date.now() + minutes * 60_000),
    })
    .execute()
  return token
}
export async function redeemToken(purpose: string, token: string) {
  const row = await db
    .updateTable('one_time_tokens')
    .set({ used_at: new Date() })
    .where('purpose', '=', purpose)
    .where('token_hash', '=', hashToken(token))
    .where('used_at', 'is', null)
    .where('expires_at', '>', new Date())
    .returning(['subject_id', 'payload'])
    .executeTakeFirst()
  if (!row) throw new ApiError(400, 'invalid_or_expired_token')
  return row as { subject_id: string | null; payload: any }
}

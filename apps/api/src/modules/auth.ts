import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { sql } from 'kysely'
import * as oidc from 'openid-client'
import { TOTP } from 'otpauth'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import {
  actorFor,
  clearFailures,
  clearSession,
  createSession,
  guardLogin,
  issueToken,
  recordFailure,
  redeemToken,
  securityNotice,
} from '../core/auth.ts'
import { bus } from '../core/bus.ts'
import { config, version } from '../core/config.ts'
import {
  decrypt,
  dummyHash,
  hashPassword,
  hashToken,
  isForeignHash,
  uuidv7,
  verifyPassword,
} from '../core/crypto.ts'
import { ApiError, conflict, invalid, isUnique } from '../core/errors.ts'
import { askGuards } from '../core/guards.ts'
import { router } from '../core/http.ts'
import { locales } from '../core/i18n.ts'
import { log } from '../core/log.ts'
import { sendMail } from '../core/mail.ts'
import { safeFetch } from '../core/net.ts'
import { getSecret, getSetting } from '../core/settings.ts'
import { type Db, db } from '../db/index.ts'

export const username = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}._-]{1,31}$/u)
export const password = z.string().min(10).max(256)
export const email = z.email().max(254)

export async function createUser(
  u: {
    email: string
    username: string
    password?: string | null
    locale?: string
    verified?: boolean
    quota?: object
    mustChangePassword?: boolean
  },
  trx: Db = db,
) {
  const id = uuidv7()
  try {
    await trx
      .insertInto('users')
      .values({
        id,
        email: u.email,
        username: u.username,
        password_hash: u.password ? await hashPassword(u.password) : null,
        locale: u.locale ?? (await getSetting('general')).locale,
        email_verified_at: u.verified ? new Date() : null,
        quota: JSON.stringify(u.quota ?? {}),
        must_change_password: !!u.mustChangePassword,
      })
      .execute()
  } catch (e) {
    if (isUnique(e))
      throw conflict(
        /username/.test((e as { constraint?: string }).constraint ?? '') ? 'username_taken' : 'email_taken',
      )
    throw e
  }
  bus.emit('user.created', { userId: id })
  return id
}
export async function grantAdministrator(userId: string, trx: Db = db) {
  let role = await trx.selectFrom('roles').select('id').where('is_system', '=', true).executeTakeFirst()
  if (!role)
    await trx
      .insertInto('roles')
      .values((role = { id: uuidv7() }) && { id: role.id, name: 'Administrator', is_system: true })
      .execute()
  await trx
    .insertInto('user_roles')
    .values({ id: uuidv7(), user_id: userId, role_id: role.id })
    .onConflict((c) => c.doNothing())
    .execute()
}
export const setupRequired = async () =>
  !(await db.selectFrom('users').select('id').limit(1).executeTakeFirst())

async function checkCaptcha(token: string | undefined, ip: string) {
  const { captcha } = await getSetting('security')
  if (captcha === 'none') return
  const url =
    captcha === 'turnstile'
      ? 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
      : 'https://api.hcaptcha.com/siteverify'
  const body = new URLSearchParams({
    secret: (await getSecret('security.captchaSecret')) ?? '',
    response: token ?? '',
    remoteip: ip,
  }).toString()
  const ok =
    token &&
    (await safeFetch(url, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    }).then(
      (r) => r.json().success,
      () => false,
    ))
  if (!ok) throw new ApiError(400, 'captcha_failed')
}

/** Accepts each TOTP step once, so an observed code cannot be replayed. */
export async function checkSecondFactor(userId: string, code: string): Promise<boolean> {
  const c = code.replace(/[\s-]/g, '')
  if (/^\d{6}$/.test(c)) {
    const row = await db
      .selectFrom('totp_secrets')
      .selectAll()
      .where('user_id', '=', userId)
      .where('confirmed_at', 'is not', null)
      .executeTakeFirst()
    if (!row) return false
    const delta = new TOTP({ secret: decrypt(row.secret_enc, `totp_secrets:secret_enc:${userId}`) }).validate(
      { token: c, window: 1 },
    )
    if (delta === null) return false
    const step = Math.floor(Date.now() / 30_000) + delta
    const r = await db
      .updateTable('totp_secrets')
      .set({ last_step: step })
      .where('user_id', '=', userId)
      .where('last_step', '<', step)
      .executeTakeFirst()
    return r.numUpdatedRows === 1n
  }
  const r = await db
    .updateTable('recovery_codes')
    .set({ used_at: new Date() })
    .where('user_id', '=', userId)
    .where('code_hash', '=', hashToken(c.toLowerCase()))
    .where('used_at', 'is', null)
    .executeTakeFirst()
  return r.numUpdatedRows === 1n
}
const hasTotp = async (id: string) =>
  !!(await db
    .selectFrom('totp_secrets')
    .select('user_id')
    .where('user_id', '=', id)
    .where('confirmed_at', 'is not', null)
    .executeTakeFirst())

/**
 * Login services that may stand in for the password. A fresh login through them gives the same rights, so this is no
 * weaker. With an authenticator that login would ask for a code, so then only the code counts.
 */
export const confirmProviders = async (userId: string) =>
  (await hasTotp(userId))
    ? []
    : await db
        .selectFrom('identity_providers as p')
        .select(['p.slug', 'p.name', 'p.kind'])
        .where('p.enabled', '=', true)
        .where((e) =>
          e.exists(
            e
              .selectFrom('identities as i')
              .select('i.id')
              .whereRef('i.provider_id', '=', 'p.id')
              .where('i.user_id', '=', userId),
          ),
        )
        .orderBy('p.name')
        .execute()

const result = z.object({
  status: z.enum(['ok', 'two_factor', 'verify_email']),
  challenge: z.string().optional(),
})
/** Everything after the first factor: second factor when set up, otherwise a session. */
export async function completeLogin(
  req: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  how: string,
): Promise<z.infer<typeof result>> {
  const u = await db
    .selectFrom('users')
    .select(['suspended_at', 'email_verified_at', 'email', 'username', 'locale'])
    .where('id', '=', userId)
    .executeTakeFirstOrThrow()
  if (u.suspended_at) throw new ApiError(403, 'account_suspended')
  if (
    !u.email_verified_at &&
    (await getSetting('mail')).enabled &&
    (await getSetting('registration')).verifyEmail
  ) {
    await sendVerification(userId, u)
    return { status: 'verify_email' }
  }
  if (how !== 'passkey' && (await hasTotp(userId)))
    return { status: 'two_factor', challenge: await issueToken('login.2fa', userId, 5) }
  await createSession(req, reply, userId)
  await audit(
    { ...(await actorFor(userId, 'user'))!, ip: req.ip },
    { action: 'auth.login', changes: { method: how } },
  )
  return { status: 'ok' }
}
const sendVerification = async (id: string, u: { email: string; username: string; locale: string }) =>
  sendMail({
    to: u.email,
    locale: u.locale,
    template: 'verify',
    params: { username: u.username },
    link: `/verify?token=${await issueToken('email.verify', id, 1440, { email: u.email })}`,
  })

const oidcPresets: Record<
  string,
  {
    issuer: string
    oauth2?: { authorize: string; token: string; userinfo: string }
    scopes: string
    /** Makes the service ask the person again instead of answering at once. */
    ask: string
  }
> = {
  google: { issuer: 'https://accounts.google.com', scopes: 'openid email profile', ask: 'select_account' },
  discord: {
    issuer: 'https://discord.com',
    oauth2: {
      authorize: 'https://discord.com/oauth2/authorize',
      token: 'https://discord.com/api/oauth2/token',
      userinfo: 'https://discord.com/api/users/@me',
    },
    scopes: 'identify email',
    ask: 'consent',
  },
  github: {
    issuer: 'https://github.com',
    oauth2: {
      authorize: 'https://github.com/login/oauth/authorize',
      token: 'https://github.com/login/oauth/access_token',
      userinfo: 'https://api.github.com/user',
    },
    scopes: 'read:user user:email',
    ask: 'select_account',
  },
}
export const defaultScopes = (kind: string) => oidcPresets[kind]?.scopes ?? 'openid email profile'
async function oidcClient(p: {
  id: string
  kind: string
  issuer: string | null
  client_id: string
  client_secret_enc: string
}) {
  const secret = decrypt(p.client_secret_enc, `identity_providers:client_secret_enc:${p.id}`)
  const preset = oidcPresets[p.kind]
  if (preset?.oauth2)
    return new oidc.Configuration(
      {
        issuer: preset.issuer,
        authorization_endpoint: preset.oauth2.authorize,
        token_endpoint: preset.oauth2.token,
        userinfo_endpoint: preset.oauth2.userinfo,
      },
      p.client_id,
      secret,
    )
  return oidc.discovery(new URL(p.issuer ?? preset!.issuer), p.client_id, secret)
}
async function profile(
  kind: string,
  conf: oidc.Configuration,
  tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers,
): Promise<{ sub: string; email?: string; verified: boolean; name: string; picture?: string }> {
  const claims = tokens.claims()
  if (kind === 'discord' || kind === 'github') {
    const h = { authorization: `Bearer ${tokens.access_token}`, accept: 'application/json' }
    const me = (await safeFetch(conf.serverMetadata().userinfo_endpoint!, { headers: h })).json()
    if (kind === 'discord')
      return {
        sub: me.id,
        email: me.email,
        verified: !!me.verified,
        name: me.global_name ?? me.username,
        ...(me.avatar
          ? { picture: `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=256` }
          : {}),
      }
    const mails = (await safeFetch('https://api.github.com/user/emails', { headers: h })).json() as {
      email: string
      primary: boolean
      verified: boolean
    }[]
    const m = Array.isArray(mails) ? mails.find((x) => x.primary) : undefined
    return {
      sub: String(me.id),
      email: m?.email,
      verified: !!m?.verified,
      name: me.login,
      picture: me.avatar_url,
    }
  }
  const i = await oidc.fetchUserInfo(conf, tokens.access_token, claims!.sub)
  return {
    sub: i.sub,
    email: i.email,
    verified: !!i.email_verified,
    name: i.preferred_username ?? i.name ?? i.email ?? i.sub,
    ...(i.picture ? { picture: i.picture } : {}),
  }
}
/** Adds the person to the Discord server of the panel. A login never waits for it or fails because of it. */
async function joinGuild(
  p: { id: string; guild_id: string; bot_token_enc: string | null },
  discordId: string,
  accessToken: string,
) {
  try {
    const bot = decrypt(p.bot_token_enc!, `identity_providers:bot_token_enc:${p.id}`)
    const r = await safeFetch(`https://discord.com/api/guilds/${p.guild_id}/members/${discordId}`, {
      method: 'PUT',
      headers: { authorization: `Bot ${bot}`, 'content-type': 'application/json' },
      body: JSON.stringify({ access_token: accessToken }),
      timeout: 5000,
    })
    // 201: added, 204: was already there
    if (r.status !== 201 && r.status !== 204)
      log.warn({ status: r.status, answer: r.text().slice(0, 300) }, 'could not add to the Discord server')
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'could not add to the Discord server')
  }
}
/** Takes the picture of the outside account, unless the person chose one here. A login never waits for it or fails because of it. */
async function takePicture(userId: string, url: string | undefined) {
  if (!url?.startsWith('https://')) return
  try {
    const own = await db.selectFrom('avatars').select('own').where('user_id', '=', userId).executeTakeFirst()
    if (own?.own) return
    const r = await safeFetch(url, { maxBytes: 1_000_000, timeout: 5000 })
    if (r.status !== 200 || !imageType(r.body)) return
    const row = {
      data: r.body,
      sha1: createHash('sha1').update(r.body).digest('hex'),
      own: false,
      updated_at: new Date(),
    }
    await db
      .insertInto('avatars')
      .values({ user_id: userId, ...row })
      .onConflict((c) => c.column('user_id').doUpdateSet(row).where('avatars.own', '=', false))
      .execute()
  } catch (err) {
    log.debug({ err: (err as Error).message }, 'profile picture was not loaded')
  }
}
/** Only formats that cannot contain scripts. */
export const imageType = (b: Buffer) =>
  b.length < 24
    ? null
    : b.readUInt32BE(0) === 0x89504e47
      ? 'image/png'
      : b.readUInt16BE(0) === 0xffd8
        ? 'image/jpeg'
        : b.toString('latin1', 0, 4) === 'GIF8'
          ? 'image/gif'
          : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'
            ? 'image/webp'
            : null

const joins = (p: { kind: string; join_guild: boolean }) => p.kind === 'discord' && p.join_guild

export default function auth(app: FastifyInstance) {
  const route = router(app, '/auth', 'Authentication')
  route('GET /config', {
    summary: 'What the login page needs to know',
    policy: { public: 'Shown before login.' },
    response: z.object({
      name: z.string(),
      version: z.string(),
      setupRequired: z.boolean(),
      registration: z.boolean(),
      passkeys: z.boolean(),
      locales: z.array(z.string()),
      locale: z.string(),
      safeMode: z.boolean(),
      captcha: z.object({ kind: z.string(), siteKey: z.string() }).nullable(),
      branding: z.object({
        logoUrl: z.string(),
        faviconUrl: z.string(),
        brandColor: z.string(),
        loginBackground: z.string(),
        footer: z.boolean(),
      }),
      legal: z.object({ terms: z.string(), privacy: z.string(), imprint: z.string() }),
      providers: z.array(z.object({ slug: z.string(), name: z.string(), kind: z.string() })),
      features: z.record(z.string(), z.boolean()),
      selfService: z.boolean(),
      statusPage: z.boolean(),
      theme: z.string(),
    }),
    handler: async () => {
      const [g, b, r, s, f, sv, sp, ap] = await Promise.all([
        getSetting('general'),
        getSetting('branding'),
        getSetting('registration'),
        getSetting('security'),
        getSetting('features'),
        getSetting('servers'),
        getSetting('statuspage'),
        getSetting('appearance'),
      ])
      return {
        name: g.name,
        version,
        setupRequired: await setupRequired(),
        registration: r.enabled,
        locales,
        locale: g.locale,
        safeMode: config.safeMode,
        // WebAuthn needs a domain name and a secure context.
        passkeys:
          (config.secure || config.url.hostname === 'localhost') && !/^[\d.]+$|:/.test(config.url.hostname),
        captcha: s.captcha === 'none' ? null : { kind: s.captcha, siteKey: s.captchaSiteKey },
        branding: b,
        legal: g.legal,
        features: f,
        selfService: sv.selfService,
        statusPage: sp.enabled,
        theme: config.safeMode ? '' : ap.theme,
        providers: await db
          .selectFrom('identity_providers')
          .select(['slug', 'name', 'kind'])
          .where('enabled', '=', true)
          .orderBy('name')
          .execute(),
      }
    },
  })
  route('POST /setup', {
    summary: 'Create the first administrator',
    policy: { public: 'Needs the setup token printed by the installer.' },
    rate: 10,
    body: z.object({ token: z.string(), email, username, password, locale: z.string().default('en') }),
    response: result,
    handler: async ({ body, req, reply }) => {
      if (!(await setupRequired())) throw conflict('setup_complete')
      await redeemToken('setup', body.token)
      const id = await db.transaction().execute(async (trx) => {
        await sql`select pg_advisory_xact_lock(727275)`.execute(trx)
        if (await trx.selectFrom('users').select('id').limit(1).executeTakeFirst())
          throw conflict('setup_complete')
        const u = await createUser({ ...body, verified: true }, trx)
        await grantAdministrator(u, trx)
        return u
      })
      return completeLogin(req, reply, id, 'setup')
    },
  })
  route('POST /login', {
    summary: 'Log in with a password',
    policy: { public: 'Login.' },
    rate: 30,
    body: z.object({
      login: z.string().max(254),
      password: z.string().max(256),
      captcha: z.string().optional(),
    }),
    response: result,
    handler: async ({ body, req, reply }) => {
      const account = `user:${body.login.toLowerCase()}`
      const keys = [account, `ip:${req.ip}`]
      await guardLogin(keys)
      await checkCaptcha(body.captcha, req.ip)
      const u = await db
        .selectFrom('users')
        .select(['id', 'password_hash'])
        .where((e) => e.or([e('email', '=', body.login), e('username', '=', body.login)]))
        .executeTakeFirst()
      const ok = await verifyPassword(body.password, u?.password_hash ?? dummyHash)
      if (!u?.password_hash || !ok) {
        await recordFailure(keys)
        throw new ApiError(401, 'invalid_credentials')
      }
      if (isForeignHash(u.password_hash))
        await db
          .updateTable('users')
          .set({ password_hash: await hashPassword(body.password) })
          .where('id', '=', u.id)
          .execute()
      await clearFailures(account)
      return completeLogin(req, reply, u.id, 'password')
    },
  })
  route('POST /login/second-factor', {
    summary: 'Finish a login with a TOTP or recovery code',
    policy: { public: 'Needs a challenge from the first step.' },
    rate: 20,
    body: z.object({ challenge: z.string(), code: z.string().max(64) }),
    response: result,
    handler: async ({ body, req, reply }) => {
      const row = await db
        .selectFrom('one_time_tokens')
        .select('subject_id')
        .where('purpose', '=', 'login.2fa')
        .where('token_hash', '=', hashToken(body.challenge))
        .where('used_at', 'is', null)
        .where('expires_at', '>', new Date())
        .executeTakeFirst()
      if (!row?.subject_id) throw new ApiError(400, 'invalid_or_expired_token')
      const keys = [`2fa:${row.subject_id}`, `ip:${req.ip}`]
      await guardLogin(keys)
      if (!(await checkSecondFactor(row.subject_id, body.code))) {
        await recordFailure(keys)
        throw new ApiError(401, 'invalid_code')
      }
      await redeemToken('login.2fa', body.challenge)
      await clearFailures(keys[0]!)
      await createSession(req, reply, row.subject_id)
      await audit(
        { ...(await actorFor(row.subject_id, 'user'))!, ip: req.ip },
        { action: 'auth.login', changes: { method: 'two_factor' } },
      )
      return { status: 'ok' as const }
    },
  })
  route('POST /logout', {
    summary: 'Log out',
    policy: { user: true, allowPending2fa: true, allowFirstPassword: true, noApiKey: true },
    handler: async ({ actor, reply }) => {
      await db.deleteFrom('sessions').where('id', '=', actor.sessionId!).execute()
      clearSession(reply)
    },
  })
  route('POST /elevate', {
    summary: 'Confirm identity for sensitive actions',
    policy: { user: true, noApiKey: true },
    rate: 20,
    body: z.object({ password: z.string().max(256).optional(), code: z.string().max(64).optional() }),
    handler: async ({ actor, body }) => {
      if (actor.impersonatorId) throw new ApiError(403, 'not_while_impersonating')
      const keys = [`elevate:${actor.userId}`]
      await guardLogin(keys)
      const u = await db
        .selectFrom('users')
        .select('password_hash')
        .where('id', '=', actor.userId)
        .executeTakeFirstOrThrow()
      const ok = body.code
        ? await checkSecondFactor(actor.userId, body.code)
        : u.password_hash
          ? await verifyPassword(body.password ?? '', u.password_hash)
          : false
      if (!ok) {
        await recordFailure(keys)
        throw new ApiError(401, 'invalid_credentials')
      }
      await db
        .updateTable('sessions')
        .set({ elevated_until: new Date(Date.now() + 15 * 60_000) })
        .where('id', '=', actor.sessionId!)
        .execute()
    },
  })
  route('POST /register', {
    summary: 'Create an account',
    policy: { public: 'Only when registration is enabled, or with an invitation.' },
    rate: 10,
    body: z.object({
      email,
      username,
      password,
      invite: z.string().optional(),
      captcha: z.string().optional(),
      locale: z.string().default('en'),
    }),
    response: result,
    handler: async ({ body, req, reply }) => {
      const reg = await getSetting('registration')
      const invite = body.invite
        ? await db
            .selectFrom('invites')
            .selectAll()
            .where('token_hash', '=', hashToken(body.invite))
            .where('accepted_at', 'is', null)
            .where('expires_at', '>', new Date())
            .executeTakeFirst()
        : undefined
      if (body.invite && !invite) throw new ApiError(400, 'invalid_or_expired_token')
      if (!reg.enabled && !invite) throw new ApiError(403, 'registration_disabled')
      await checkCaptcha(body.captcha, req.ip)
      await askGuards('user.register', {
        origin: 'user',
        locale: body.locale,
        email: body.email,
        username: body.username,
        ip: req.ip,
        invited: !!invite,
      })
      const verified = invite?.email.toLowerCase() === body.email.toLowerCase()
      const id = await createUser({
        ...body,
        verified: verified || !(await getSetting('mail')).enabled || !reg.verifyEmail,
        quota: reg.defaultQuota,
      })
      if (invite) await acceptInvite(invite.id, id)
      return completeLogin(req, reply, id, 'register')
    },
  })
  route('GET /invite', {
    summary: 'Look up an invitation',
    policy: { public: 'Needs the invitation token.' },
    rate: 30,
    query: z.object({ token: z.string() }),
    response: z.object({ email: z.string(), kind: z.string(), server: z.string().nullable() }),
    handler: async ({ query }) => {
      const i = await db
        .selectFrom('invites')
        .leftJoin('servers', 'servers.id', 'invites.server_id')
        .select(['email', 'kind', 'servers.name'])
        .where('token_hash', '=', hashToken(query.token))
        .where('accepted_at', 'is', null)
        .where('expires_at', '>', new Date())
        .executeTakeFirst()
      if (!i) throw new ApiError(400, 'invalid_or_expired_token')
      return { email: i.email, kind: i.kind, server: i.name }
    },
  })
  route('POST /invite/accept', {
    summary: 'Accept an invitation with the current account',
    policy: { user: true, noApiKey: true },
    body: z.object({ token: z.string() }),
    handler: async ({ actor, body }) => {
      const i = await db
        .selectFrom('invites')
        .select('id')
        .where('token_hash', '=', hashToken(body.token))
        .where('accepted_at', 'is', null)
        .where('expires_at', '>', new Date())
        .executeTakeFirst()
      if (!i) throw new ApiError(400, 'invalid_or_expired_token')
      await acceptInvite(i.id, actor.userId)
    },
  })
  route('POST /verify', {
    summary: 'Confirm an email address',
    policy: { public: 'Needs the token from the email.' },
    rate: 20,
    body: z.object({ token: z.string() }),
    handler: async ({ body }) => {
      const t = await redeemToken('email.verify', body.token)
      const before = await db
        .selectFrom('users')
        .select('email')
        .where('id', '=', t.subject_id!)
        .executeTakeFirstOrThrow()
      if (before.email !== t.payload.email)
        await securityNotice(t.subject_id!, 'email_changed', { email: t.payload.email }, null)
      await db
        .updateTable('users')
        .set({ email: t.payload.email, email_verified_at: new Date() })
        .where('id', '=', t.subject_id!)
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('email_taken') : e
        })
    },
  })
  route('POST /password/forgot', {
    summary: 'Request a password reset',
    policy: { public: 'Always answers the same, whether or not the account exists.' },
    rate: 5,
    body: z.object({ email, captcha: z.string().optional() }),
    handler: async ({ body, req }) => {
      await checkCaptcha(body.captcha, req.ip)
      const u = await db
        .selectFrom('users')
        .select(['id', 'email', 'username', 'locale'])
        .where('email', '=', body.email)
        .where('suspended_at', 'is', null)
        .executeTakeFirst()
      if (u)
        await sendMail({
          to: u.email,
          locale: u.locale,
          template: 'reset',
          params: { username: u.username },
          link: `/reset?token=${await issueToken('password.reset', u.id, 60)}`,
        })
    },
  })
  route('POST /link', {
    summary: 'Sign in with a link from a billing system or customer portal',
    policy: { public: 'Needs a token that works once, for two minutes.' },
    rate: 20,
    body: z.object({ token: z.string().max(200) }),
    response: result,
    handler: async ({ body, req, reply }) => {
      const id = (await redeemToken('login.link', body.token)).subject_id!
      if ((await actorFor(id, 'user'))?.grants.length) throw new ApiError(403, 'admin_account')
      return completeLogin(req, reply, id, 'link')
    },
  })
  route('POST /password/reset', {
    summary: 'Choose a new password with a reset token',
    policy: { public: 'Needs the token from the email.' },
    rate: 10,
    body: z.object({ token: z.string(), password }),
    handler: async ({ body, req }) => {
      const t = await redeemToken('password.reset', body.token)
      await db
        .updateTable('users')
        .set({ password_hash: await hashPassword(body.password), must_change_password: false })
        .where('id', '=', t.subject_id!)
        .execute()
      await db.deleteFrom('sessions').where('user_id', '=', t.subject_id!).execute()
      await securityNotice(t.subject_id!, 'password_changed', {}, req.ip)
    },
  })
  route('GET /oidc/:slug/start', {
    summary: 'Start a login with an external provider',
    policy: { public: 'Redirects to the provider.' },
    raw: true,
    rate: 30,
    query: z.object({
      link: z.stringbool().default(false),
      elevate: z
        .stringbool()
        .default(false)
        .describe(
          'Confirms the identity of the signed-in person for sensitive actions, like a password does',
        ),
    }),
    handler: async ({ params, query, actor, reply }) => {
      const p = await db
        .selectFrom('identity_providers')
        .selectAll()
        .where('slug', '=', (params as any).slug)
        .where('enabled', '=', true)
        .executeTakeFirst()
      if (!p) throw new ApiError(404, 'not_found')
      if (query.link && !actor?.elevated) throw new ApiError(403, 'elevation_required')
      if (
        query.elevate &&
        (!actor?.sessionId ||
          actor.impersonatorId ||
          !(await confirmProviders(actor.userId)).some((x) => x.slug === p.slug))
      )
        return void reply.redirect('/confirmed?error=confirm_failed')
      const known = query.link || query.elevate
      const conf = await oidcClient(p)
      const verifier = oidc.randomPKCECodeVerifier()
      const nonce = oidc.randomNonce()
      const state = await issueToken('oidc', known ? actor!.userId : null, 10, {
        verifier,
        nonce,
        provider: p.id,
        ...(query.elevate ? { elevate: actor!.sessionId } : {}),
      })
      const url = oidc.buildAuthorizationUrl(conf, {
        redirect_uri: new URL(`/api/v1/auth/oidc/${p.slug}/callback`, config.url).href,
        // Linking an account or confirming who it is is no login, so it does not ask for the right to join.
        scope: joins(p) && !known ? `${p.scopes} guilds.join` : p.scopes,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state,
        ...(query.elevate ? { prompt: oidcPresets[p.kind]?.ask ?? 'login' } : {}),
        ...(oidcPresets[p.kind]?.oauth2 ? {} : { nonce }),
      })
      // Binds the flow to this browser, so nobody can complete a login they did not start.
      reply.header(
        'set-cookie',
        `airlink-oidc=${hashToken(state).toString('base64url')}; Path=/api/v1/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=600${config.secure ? '; Secure' : ''}`,
      )
      reply.redirect(url.href)
    },
  })
  route('GET /oidc/:slug/callback', {
    summary: 'Return from an external provider',
    policy: { public: 'Validated by state, PKCE and nonce.' },
    raw: true,
    rate: 30,
    handler: async ({ params, req, reply, actor }) => {
      const fail = (code: string) => reply.redirect(`/login?error=${code}`)
      const p = await db
        .selectFrom('identity_providers')
        .selectAll()
        .where('slug', '=', (params as any).slug)
        .where('enabled', '=', true)
        .executeTakeFirst()
      const current = new URL(req.url, config.url)
      const state = current.searchParams.get('state') ?? ''
      if (
        !p ||
        !(req.headers.cookie ?? '').includes(`airlink-oidc=${hashToken(state).toString('base64url')}`)
      )
        return void fail('oidc_state')
      const t = await redeemToken('oidc', state).catch(() => null)
      if (!t || t.payload.provider !== p.id) return void fail('oidc_state')
      const elevate: string | undefined = t.payload.elevate
      let who: Awaited<ReturnType<typeof profile>>
      let accessToken: string
      try {
        const conf = await oidcClient(p)
        const oauth2 = !!oidcPresets[p.kind]?.oauth2
        const tokens = await oidc.authorizationCodeGrant(conf, current, {
          pkceCodeVerifier: t.payload.verifier,
          expectedState: state,
          ...(oauth2 ? {} : { expectedNonce: t.payload.nonce }),
          idTokenExpected: !oauth2,
        })
        accessToken = tokens.access_token
        who = await profile(p.kind, conf, tokens)
      } catch (err) {
        req.log.warn({ err }, 'external login failed')
        return void (elevate ? reply.redirect('/confirmed?error=confirm_failed') : fail('oidc_failed'))
      }
      const known = await db
        .selectFrom('identities')
        .select('user_id')
        .where('provider_id', '=', p.id)
        .where('subject', '=', who.sub)
        .executeTakeFirst()
      if (elevate) {
        // Checked again: the session or the authenticator may have changed while the person was away.
        const code =
          actor?.sessionId !== elevate || actor.impersonatorId || (await hasTotp(actor.userId))
            ? 'confirm_failed'
            : known?.user_id !== actor.userId
              ? 'identity_mismatch'
              : null
        if (!code)
          await db
            .updateTable('sessions')
            .set({ elevated_until: new Date(Date.now() + 15 * 60_000) })
            .where('id', '=', elevate)
            .execute()
        return void reply.redirect(code ? `/confirmed?error=${code}` : '/confirmed')
      }
      if (t.subject_id) {
        if (actor?.userId !== t.subject_id) return void fail('oidc_state')
        if (known && known.user_id !== t.subject_id)
          return void reply.redirect('/account/security?error=identity_in_use')
        if (!known) {
          await db
            .insertInto('identities')
            .values({
              id: uuidv7(),
              user_id: t.subject_id,
              provider_id: p.id,
              subject: who.sub,
              label: who.name,
            })
            .execute()
          await securityNotice(t.subject_id, 'identity_linked', { name: p.name }, req.ip)
        }
        void takePicture(t.subject_id, who.picture)
        return void reply.redirect('/account/security')
      }
      let userId = known?.user_id
      if (!userId) {
        // Never linked by matching email: that would let a provider account take over a local one.
        if (!p.allow_signup || !who.email || !who.verified) return void fail('oidc_not_linked')
        const base =
          who.name
            .normalize('NFKC')
            .replace(/[^\p{L}\p{N}._-]/gu, '')
            .slice(0, 24) || 'user'
        try {
          userId = await createUser({
            email: who.email,
            username:
              username.safeParse(base).success &&
              !(await db.selectFrom('users').select('id').where('username', '=', base).executeTakeFirst())
                ? base
                : `${base}-${uuidv7().slice(-6)}`,
            verified: true,
            quota: (await getSetting('registration')).defaultQuota,
          })
        } catch {
          return void fail('oidc_email_exists')
        }
        await db
          .insertInto('identities')
          .values({ id: uuidv7(), user_id: userId, provider_id: p.id, subject: who.sub, label: who.name })
          .execute()
      }
      void takePicture(userId, who.picture)
      try {
        const r = await completeLogin(req, reply, userId, `oidc:${p.slug}`)
        if (joins(p)) void joinGuild(p, who.sub, accessToken)
        reply.redirect(r.status === 'ok' ? '/' : `/login?challenge=${r.challenge ?? ''}`)
      } catch (e) {
        fail(e instanceof ApiError ? e.code : 'oidc_failed')
      }
    },
  })
}

export async function acceptInvite(inviteId: string, userId: string) {
  await db.transaction().execute(async (trx) => {
    const i = await trx
      .updateTable('invites')
      .set({ accepted_at: new Date() })
      .where('id', '=', inviteId)
      .where('accepted_at', 'is', null)
      .returningAll()
      .executeTakeFirst()
    if (!i) throw invalid('invalid_or_expired_token')
    const p = i.payload as { permissions?: string[]; expiresAt?: string | null; roleId?: string }
    if (i.kind === 'server' && i.server_id)
      await trx
        .insertInto('subusers')
        .values({
          id: uuidv7(),
          server_id: i.server_id,
          user_id: userId,
          permissions: p.permissions ?? [],
          expires_at: p.expiresAt ?? null,
        })
        .onConflict((c) =>
          c
            .columns(['server_id', 'user_id'])
            .doUpdateSet({ permissions: p.permissions ?? [], expires_at: p.expiresAt ?? null }),
        )
        .execute()
    if (p.roleId)
      await trx
        .insertInto('user_roles')
        .values({ id: uuidv7(), user_id: userId, role_id: p.roleId })
        .onConflict((c) => c.doNothing())
        .execute()
  })
}

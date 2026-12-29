import { createHash, randomBytes } from 'node:crypto'
import { allPermissions, expandPermissions } from '@airlink/schemas'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { Secret, TOTP } from 'otpauth'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { deviceName, issueToken, redeemToken, securityNotice } from '../core/auth.ts'
import { config } from '../core/config.ts'
import {
  decrypt,
  encrypt,
  hashPassword,
  hashToken,
  randomToken,
  sha256,
  uuidv7,
  verifyPassword,
} from '../core/crypto.ts'
import { ApiError, conflict, invalid, isUnique, notFound } from '../core/errors.ts'
import { iso, page, pageQuery, paginate, router } from '../core/http.ts'
import { locales } from '../core/i18n.ts'
import { sendMail } from '../core/mail.ts'
import { canAdmin } from '../core/policy.ts'
import { getSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'
import { auditView, listAudit } from './audit.ts'
import {
  checkSecondFactor,
  completeLogin,
  confirmProviders,
  email,
  imageType,
  password,
  username,
} from './auth.ts'

const newCodes = () =>
  Array.from({ length: 10 }, () => {
    const h = randomBytes(5).toString('hex')
    return `${h.slice(0, 5)}-${h.slice(5)}`
  })
async function storeCodes(userId: string) {
  const codes = newCodes()
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom('recovery_codes').where('user_id', '=', userId).execute()
    await trx
      .insertInto('recovery_codes')
      .values(codes.map((c) => ({ user_id: userId, code_hash: hashToken(c.replace('-', '')) })))
      .execute()
  })
  return codes
}
export function sshKey(input: string) {
  const [type, blob, ...rest] = input.trim().split(/\s+/)
  const buf = Buffer.from(blob ?? '', 'base64')
  if (
    !type ||
    !/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com)$/.test(type) ||
    buf.length < 32 ||
    buf.toString('utf8', 4, 4 + buf.readUInt32BE(0)) !== type
  )
    throw invalid('invalid_ssh_key')
  if (type === 'ssh-rsa' && buf.length < 270) throw invalid('ssh_key_too_weak')
  return {
    key: `${type} ${buf.toString('base64')}`,
    fingerprint: `SHA256:${sha256(buf).toString('base64').replace(/=+$/, '')}`,
    comment: rest.join(' '),
  }
}
const rp = () => ({ rpID: config.url.hostname, origin: config.url.origin })
const prefs = z.object({
  colorMode: z.enum(['system', 'dark', 'light']).optional(),
  density: z.enum(['comfortable', 'compact']).optional(),
  taskTray: z.boolean().optional(),
  privacyBlur: z.boolean().optional(),
  dashboardView: z.enum(['grid', 'list']).optional(),
  dashboardSort: z.string().max(40).optional(),
  dashboardScope: z.enum(['mine', 'others']).optional(),
  units: z.enum(['binary', 'decimal']).optional(),
  console: z.record(z.string(), z.any()).optional(),
})

export default function account(app: FastifyInstance) {
  const route = router(app, '/account', 'Account')
  route('GET /', {
    summary: 'The signed-in account',
    policy: { user: true, allowPending2fa: true, allowFirstPassword: true },
    response: z.object({
      id: z.string(),
      email: z.string(),
      username: z.string(),
      locale: z.string(),
      timezone: z.string(),
      preferences: prefs,
      quota: z.record(z.string(), z.number()),
      hasPassword: z.boolean(),
      totp: z.boolean(),
      passkeys: z.number(),
      recoveryCodesLeft: z.number(),
      confirmWith: z
        .array(z.object({ slug: z.string(), name: z.string(), kind: z.string() }))
        .describe('Linked login services that can confirm a sensitive action. Empty with an authenticator.'),
      twoFactorRequired: z.boolean(),
      passwordChangeRequired: z
        .boolean()
        .describe('The password is from the installer. Nothing else works until it is changed.'),
      elevated: z.boolean(),
      impersonator: z.string().nullable(),
      adminPermissions: z.array(z.string()),
      grantable: z.array(z.string()).describe('Permissions this user may put into a role'),
      createdAt: iso,
    }),
    handler: async ({ actor, req }) => {
      const u = await db
        .selectFrom('users')
        .selectAll()
        .where('id', '=', actor.userId)
        .executeTakeFirstOrThrow()
      const n = (t: 'webauthn_credentials' | 'recovery_codes') =>
        db
          .selectFrom(t)
          .select((e) => e.fn.countAll<number>().as('n'))
          .where('user_id', '=', u.id)
          .$if(t === 'recovery_codes', (q) => (q as any).where('used_at', 'is', null))
          .executeTakeFirstOrThrow()
      return {
        id: u.id,
        email: u.email,
        username: u.username,
        locale: u.locale,
        timezone: u.timezone,
        preferences: u.preferences as any,
        quota: u.quota as any,
        hasPassword: !!u.password_hash,
        totp: !!(await db
          .selectFrom('totp_secrets')
          .select('user_id')
          .where('user_id', '=', u.id)
          .where('confirmed_at', 'is not', null)
          .executeTakeFirst()),
        passkeys: Number((await n('webauthn_credentials')).n),
        recoveryCodesLeft: Number((await n('recovery_codes')).n),
        confirmWith: await confirmProviders(u.id),
        twoFactorRequired: req.pending2fa,
        passwordChangeRequired: req.firstPassword,
        elevated: actor.elevated,
        impersonator: actor.impersonatorId
          ? ((
              await db
                .selectFrom('users')
                .select('username')
                .where('id', '=', actor.impersonatorId)
                .executeTakeFirst()
            )?.username ?? '?')
          : null,
        grantable: allPermissions.filter((p) => canAdmin(actor, p)),
        adminPermissions: allPermissions.filter((p) => p.startsWith('admin.') && canAdmin(actor, p)),
        createdAt: u.created_at,
      }
    },
  })
  route('PATCH /', {
    summary: 'Change profile and preferences',
    policy: { user: true },
    body: z.object({
      username: username.optional(),
      locale: z.enum(locales as [string, ...string[]]).optional(),
      timezone: z
        .string()
        .refine((v) => {
          try {
            new Intl.DateTimeFormat('en', { timeZone: v })
            return true
          } catch {
            return false
          }
        })
        .optional(),
      preferences: prefs.optional(),
    }),
    handler: async ({ actor, body }) => {
      const u = await db
        .selectFrom('users')
        .select('preferences')
        .where('id', '=', actor.userId)
        .executeTakeFirstOrThrow()
      await db
        .updateTable('users')
        .set({
          username: body.username,
          locale: body.locale,
          timezone: body.timezone,
          preferences: body.preferences
            ? JSON.stringify({ ...(u.preferences as object), ...body.preferences })
            : undefined,
        })
        .where('id', '=', actor.userId)
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('username_taken') : e
        })
      if (body.username)
        await audit(actor, { action: 'account.update', changes: { username: body.username } })
    },
  })
  route('POST /password', {
    summary: 'Change the password and sign out other devices',
    policy: { user: true, allowFirstPassword: true, noApiKey: true },
    rate: 10,
    body: z.object({ currentPassword: z.string().max(256).optional(), newPassword: password }),
    handler: async ({ actor, body }) => {
      if (actor.impersonatorId) throw new ApiError(403, 'not_while_impersonating')
      const u = await db
        .selectFrom('users')
        .select('password_hash')
        .where('id', '=', actor.userId)
        .executeTakeFirstOrThrow()
      if (!u.password_hash && !actor.elevated) throw new ApiError(403, 'elevation_required')
      if (u.password_hash && !(await verifyPassword(body.currentPassword ?? '', u.password_hash)))
        throw new ApiError(401, 'invalid_credentials')
      if (body.newPassword === body.currentPassword) throw invalid('password_unchanged')
      await db
        .updateTable('users')
        .set({ password_hash: await hashPassword(body.newPassword), must_change_password: false })
        .where('id', '=', actor.userId)
        .execute()
      await db
        .deleteFrom('sessions')
        .where('user_id', '=', actor.userId)
        .where('id', '!=', actor.sessionId!)
        .execute()
      await audit(actor, { action: 'account.password' })
      await securityNotice(actor.userId, 'password_changed', {}, actor.ip)
    },
  })
  route('POST /email', {
    summary: 'Change the email address',
    policy: { user: true, elevated: true, noApiKey: true },
    rate: 5,
    body: z.object({ email }),
    handler: async ({ actor, body }) => {
      const u = await db
        .selectFrom('users')
        .select(['username', 'locale'])
        .where('id', '=', actor.userId)
        .executeTakeFirstOrThrow()
      if ((await getSetting('mail')).enabled)
        await sendMail({
          to: body.email,
          locale: u.locale,
          template: 'verify',
          params: { username: u.username },
          link: `/verify?token=${await issueToken('email.verify', actor.userId, 1440, { email: body.email })}`,
        })
      else
        await db
          .updateTable('users')
          .set({ email: body.email })
          .where('id', '=', actor.userId)
          .execute()
          .catch((e) => {
            throw isUnique(e) ? conflict('email_taken') : e
          })
      await audit(actor, { action: 'account.email' })
    },
  })

  route('GET /sessions', {
    summary: 'Signed-in devices',
    policy: { user: true },
    response: z.array(
      z.object({
        id: z.string(),
        device: z.string(),
        ip: z.string().nullable(),
        location: z.string().nullable(),
        current: z.boolean(),
        impersonation: z.boolean(),
        lastUsedAt: iso,
        createdAt: iso,
      }),
    ),
    handler: async ({ actor }) =>
      (
        await db
          .selectFrom('sessions')
          .selectAll()
          .where('user_id', '=', actor.userId)
          .where('expires_at', '>', new Date())
          .orderBy('last_used_at', 'desc')
          .execute()
      ).map((s) => ({
        id: s.id,
        device: deviceName(s.user_agent),
        ip: s.ip,
        location: s.location,
        current: s.id === actor.sessionId,
        impersonation: !!s.impersonator_id,
        lastUsedAt: s.last_used_at,
        createdAt: s.created_at,
      })),
  })
  route('DELETE /sessions/:id', {
    summary: 'Sign out one device',
    policy: { user: true },
    handler: async ({ actor, params }) => {
      if (
        !(
          await db
            .deleteFrom('sessions')
            .where('id', '=', (params as any).id)
            .where('user_id', '=', actor.userId)
            .executeTakeFirst()
        ).numDeletedRows
      )
        throw notFound('session')
      await audit(actor, { action: 'account.session.revoke' })
    },
  })
  route('DELETE /sessions', {
    summary: 'Sign out all other devices',
    policy: { user: true },
    handler: async ({ actor }) => {
      await db
        .deleteFrom('sessions')
        .where('user_id', '=', actor.userId)
        .$if(!!actor.sessionId, (q) => q.where('id', '!=', actor.sessionId!))
        .execute()
      await audit(actor, { action: 'account.session.revoke_all' })
    },
  })

  route('POST /totp', {
    summary: 'Begin TOTP setup',
    policy: { user: true, elevated: true, allowPending2fa: true, noApiKey: true },
    secret: true,
    response: z.object({ secret: z.string(), uri: z.string() }),
    handler: async ({ actor }) => {
      const secret = new Secret({ size: 20 }).base32
      const r = await db
        .insertInto('totp_secrets')
        .values({
          user_id: actor.userId,
          secret_enc: encrypt(secret, `totp_secrets:secret_enc:${actor.userId}`),
        })
        .onConflict((c) =>
          c
            .column('user_id')
            .doUpdateSet({
              secret_enc: encrypt(secret, `totp_secrets:secret_enc:${actor.userId}`),
              last_step: 0,
            })
            .where('totp_secrets.confirmed_at', 'is', null),
        )
        .executeTakeFirst()
      if (!r.numInsertedOrUpdatedRows) throw conflict('totp_already_enabled')
      return {
        secret,
        uri: new TOTP({
          issuer: (await getSetting('general')).name,
          label: actor.username,
          secret,
        }).toString(),
      }
    },
  })
  route('POST /totp/confirm', {
    summary: 'Turn on TOTP and get recovery codes',
    policy: { user: true, elevated: true, allowPending2fa: true, noApiKey: true },
    secret: true,
    body: z.object({ code: z.string().max(10) }),
    response: z.object({ recoveryCodes: z.array(z.string()) }),
    handler: async ({ actor, body }) => {
      const row = await db
        .selectFrom('totp_secrets')
        .selectAll()
        .where('user_id', '=', actor.userId)
        .where('confirmed_at', 'is', null)
        .executeTakeFirst()
      if (
        !row ||
        new TOTP({ secret: decrypt(row.secret_enc, `totp_secrets:secret_enc:${actor.userId}`) }).validate({
          token: body.code.replace(/\s/g, ''),
          window: 1,
        }) === null
      )
        throw new ApiError(400, 'invalid_code')
      await db
        .updateTable('totp_secrets')
        .set({ confirmed_at: new Date() })
        .where('user_id', '=', actor.userId)
        .execute()
      await audit(actor, { action: 'account.totp.enable' })
      await securityNotice(actor.userId, 'totp_enabled', {}, actor.ip)
      return { recoveryCodes: await storeCodes(actor.userId) }
    },
  })
  route('DELETE /totp', {
    summary: 'Turn off TOTP',
    policy: { user: true, elevated: true, noApiKey: true },
    handler: async ({ actor }) => {
      await db.deleteFrom('totp_secrets').where('user_id', '=', actor.userId).execute()
      await db.deleteFrom('recovery_codes').where('user_id', '=', actor.userId).execute()
      await audit(actor, { action: 'account.totp.disable' })
      await securityNotice(actor.userId, 'totp_disabled', {}, actor.ip)
    },
  })
  route('POST /recovery-codes', {
    summary: 'Replace all recovery codes',
    policy: { user: true, elevated: true, noApiKey: true },
    secret: true,
    response: z.object({ recoveryCodes: z.array(z.string()) }),
    handler: async ({ actor }) => {
      await audit(actor, { action: 'account.recovery_codes' })
      return { recoveryCodes: await storeCodes(actor.userId) }
    },
  })

  route('GET /passkeys', {
    summary: 'List passkeys',
    policy: { user: true },
    response: z.array(
      z.object({ id: z.string(), name: z.string(), lastUsedAt: iso.nullable(), createdAt: iso }),
    ),
    handler: async ({ actor }) =>
      (
        await db
          .selectFrom('webauthn_credentials')
          .selectAll()
          .where('user_id', '=', actor.userId)
          .orderBy('id')
          .execute()
      ).map((c) => ({ id: c.id, name: c.name, lastUsedAt: c.last_used_at, createdAt: c.created_at })),
  })
  route('POST /passkeys/options', {
    summary: 'Begin adding a passkey',
    policy: { user: true, elevated: true, allowPending2fa: true, noApiKey: true },
    response: z.object({ options: z.any(), flow: z.string() }),
    handler: async ({ actor }) => {
      const have = await db
        .selectFrom('webauthn_credentials')
        .select('credential_id')
        .where('user_id', '=', actor.userId)
        .execute()
      const options = await generateRegistrationOptions({
        rpName: (await getSetting('general')).name,
        rpID: rp().rpID,
        userName: actor.username,
        userID: new Uint8Array(Buffer.from(actor.userId)),
        excludeCredentials: have.map((c) => ({ id: c.credential_id })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      })
      return {
        options,
        flow: await issueToken('passkey.add', actor.userId, 5, { challenge: options.challenge }),
      }
    },
  })
  route('POST /passkeys', {
    summary: 'Finish adding a passkey',
    policy: { user: true, elevated: true, allowPending2fa: true, noApiKey: true },
    body: z.object({ flow: z.string(), name: z.string().min(1).max(60), response: z.any() }),
    handler: async ({ actor, body }) => {
      const t = await redeemToken('passkey.add', body.flow)
      if (t.subject_id !== actor.userId) throw new ApiError(400, 'invalid_or_expired_token')
      const v = await verifyRegistrationResponse({
        response: body.response,
        expectedChallenge: t.payload.challenge,
        expectedOrigin: rp().origin,
        expectedRPID: rp().rpID,
      }).catch(() => null)
      if (!v?.verified) throw new ApiError(400, 'passkey_failed')
      const c = v.registrationInfo!.credential
      await db
        .insertInto('webauthn_credentials')
        .values({
          id: uuidv7(),
          user_id: actor.userId,
          credential_id: c.id,
          public_key: Buffer.from(c.publicKey),
          sign_count: c.counter,
          transports: c.transports ?? [],
          name: body.name,
        })
        .execute()
      await audit(actor, { action: 'account.passkey.add', changes: { name: body.name } })
      await securityNotice(actor.userId, 'passkey_added', {}, actor.ip)
    },
  })
  route('DELETE /passkeys/:id', {
    summary: 'Remove a passkey',
    policy: { user: true, elevated: true, noApiKey: true },
    handler: async ({ actor, params }) => {
      if (
        !(
          await db
            .deleteFrom('webauthn_credentials')
            .where('id', '=', (params as any).id)
            .where('user_id', '=', actor.userId)
            .executeTakeFirst()
        ).numDeletedRows
      )
        throw notFound('passkey')
      await audit(actor, { action: 'account.passkey.remove' })
      await securityNotice(actor.userId, 'passkey_removed', {}, actor.ip)
    },
  })
  const pk = router(app, '/auth', 'Authentication')
  pk('POST /passkey/options', {
    summary: 'Begin a passkey login',
    policy: { public: 'Login.' },
    rate: 30,
    response: z.object({ options: z.any(), flow: z.string() }),
    handler: async () => {
      const options = await generateAuthenticationOptions({ rpID: rp().rpID, userVerification: 'required' })
      return { options, flow: await issueToken('passkey.login', null, 5, { challenge: options.challenge }) }
    },
  })
  pk('POST /passkey', {
    summary: 'Log in with a passkey',
    policy: { public: 'Login.' },
    rate: 30,
    body: z.object({ flow: z.string(), response: z.any(), elevate: z.boolean().default(false) }),
    response: z.object({ status: z.string() }),
    handler: async ({ body, req, reply, actor }) => {
      const t = await redeemToken('passkey.login', body.flow)
      const c = await db
        .selectFrom('webauthn_credentials')
        .selectAll()
        .where('credential_id', '=', String(body.response?.id ?? ''))
        .executeTakeFirst()
      const v =
        c &&
        (await verifyAuthenticationResponse({
          response: body.response,
          expectedChallenge: t.payload.challenge,
          expectedOrigin: rp().origin,
          expectedRPID: rp().rpID,
          credential: {
            id: c.credential_id,
            publicKey: new Uint8Array(c.public_key),
            counter: Number(c.sign_count),
          },
        }).catch(() => null))
      if (!c || !v?.verified) throw new ApiError(401, 'passkey_failed')
      await db
        .updateTable('webauthn_credentials')
        .set({ sign_count: v.authenticationInfo.newCounter, last_used_at: new Date() })
        .where('id', '=', c.id)
        .execute()
      if (body.elevate) {
        if (actor?.userId !== c.user_id || !actor.sessionId || actor.impersonatorId)
          throw new ApiError(403, 'forbidden')
        await db
          .updateTable('sessions')
          .set({ elevated_until: new Date(Date.now() + 15 * 60_000) })
          .where('id', '=', actor.sessionId)
          .execute()
        return { status: 'ok' }
      }
      return completeLogin(req, reply, c.user_id, 'passkey')
    },
  })

  const keyView = z.object({
    id: z.string(),
    name: z.string(),
    prefix: z.string(),
    scopes: z.array(z.string()),
    ipAllow: z.array(z.string()),
    mcp: z.boolean(),
    expiresAt: iso.nullable(),
    lastUsedAt: iso.nullable(),
    lastUsedIp: z.string().nullable(),
    createdAt: iso,
  })
  route('GET /api-keys', {
    summary: 'List API keys',
    policy: { user: true },
    response: z.array(keyView),
    handler: async ({ actor }) =>
      (
        await db
          .selectFrom('api_keys')
          .selectAll()
          .where('user_id', '=', actor.userId)
          .orderBy('id', 'desc')
          .execute()
      ).map((k) => ({
        id: k.id,
        name: k.name,
        prefix: k.prefix,
        scopes: k.scopes,
        ipAllow: k.ip_allow,
        mcp: k.mcp,
        expiresAt: k.expires_at,
        lastUsedAt: k.last_used_at,
        lastUsedIp: k.last_used_ip,
        createdAt: k.created_at,
      })),
  })
  route('POST /api-keys', {
    summary: 'Create an API key. The key is shown once.',
    policy: { user: true, elevated: true, noApiKey: true },
    secret: true,
    status: 201,
    body: z.object({
      name: z.string().min(1).max(80),
      scopes: z.array(z.string()).min(1),
      ipAllow: z
        .array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]))
        .max(50)
        .default([]),
      expiresAt: iso.nullable().default(null),
      mcp: z.boolean().default(false),
    }),
    response: z.object({ id: z.string(), key: z.string() }),
    handler: async ({ actor, body }) => {
      const scopes = expandPermissions(body.scopes)
      if (!scopes.length) throw invalid('no_valid_scopes')
      // Server scopes are always allowed: they only narrow what the user may do on each server.
      const denied = scopes.filter((s) => s.startsWith('admin.') && !canAdmin(actor, s))
      if (denied.length) throw new ApiError(403, 'cannot_grant', { permissions: denied })
      const key = `alk_${randomToken()}`
      const id = uuidv7()
      await db
        .insertInto('api_keys')
        .values({
          id,
          user_id: actor.userId,
          name: body.name,
          prefix: key.slice(0, 10),
          key_hash: hashToken(key),
          scopes,
          ip_allow: body.ipAllow,
          expires_at: body.expiresAt,
          mcp: body.mcp,
        })
        .execute()
      await audit(actor, {
        action: 'account.api_key.create',
        targetType: 'api_key',
        targetId: id,
        changes: { name: body.name, scopes },
      })
      await securityNotice(actor.userId, 'api_key_created', { name: body.name }, actor.ip)
      return { id, key }
    },
  })
  route('DELETE /api-keys/:id', {
    summary: 'Delete an API key',
    policy: { user: true },
    handler: async ({ actor, params }) => {
      if (
        !(
          await db
            .deleteFrom('api_keys')
            .where('id', '=', (params as any).id)
            .where('user_id', '=', actor.userId)
            .executeTakeFirst()
        ).numDeletedRows
      )
        throw notFound('api_key')
      await audit(actor, {
        action: 'account.api_key.delete',
        targetType: 'api_key',
        targetId: (params as any).id,
      })
    },
  })

  route('GET /ssh-keys', {
    summary: 'List SSH keys',
    policy: { user: true },
    response: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        fingerprint: z.string(),
        lastUsedAt: iso.nullable(),
        createdAt: iso,
      }),
    ),
    handler: async ({ actor }) =>
      (
        await db
          .selectFrom('ssh_keys')
          .selectAll()
          .where('user_id', '=', actor.userId)
          .orderBy('id')
          .execute()
      ).map((k) => ({
        id: k.id,
        name: k.name,
        fingerprint: k.fingerprint,
        lastUsedAt: k.last_used_at,
        createdAt: k.created_at,
      })),
  })
  route('POST /ssh-keys', {
    summary: 'Add an SSH key for SFTP',
    policy: { user: true, elevated: true },
    status: 201,
    body: z.object({ name: z.string().max(80).default(''), publicKey: z.string().max(4096) }),
    response: z.object({ id: z.string(), fingerprint: z.string() }),
    handler: async ({ actor, body }) => {
      const k = sshKey(body.publicKey)
      const id = uuidv7()
      const name = body.name || k.comment || 'SSH key'
      await db
        .insertInto('ssh_keys')
        .values({ id, user_id: actor.userId, name, public_key: k.key, fingerprint: k.fingerprint })
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('ssh_key_in_use') : e
        })
      await audit(actor, { action: 'account.ssh_key.add', changes: { fingerprint: k.fingerprint } })
      await securityNotice(actor.userId, 'ssh_key_added', { name }, actor.ip)
      return { id, fingerprint: k.fingerprint }
    },
  })
  route('DELETE /ssh-keys/:id', {
    summary: 'Remove an SSH key',
    policy: { user: true },
    handler: async ({ actor, params }) => {
      if (
        !(
          await db
            .deleteFrom('ssh_keys')
            .where('id', '=', (params as any).id)
            .where('user_id', '=', actor.userId)
            .executeTakeFirst()
        ).numDeletedRows
      )
        throw notFound('ssh_key')
      await audit(actor, { action: 'account.ssh_key.remove' })
    },
  })

  route('GET /identities', {
    summary: 'Linked external logins',
    policy: { user: true },
    response: z.array(
      z.object({ id: z.string(), provider: z.string(), slug: z.string(), label: z.string(), createdAt: iso }),
    ),
    handler: async ({ actor }) =>
      (
        await db
          .selectFrom('identities')
          .innerJoin('identity_providers as p', 'p.id', 'identities.provider_id')
          .select(['identities.id', 'p.name', 'p.slug', 'label', 'identities.created_at'])
          .where('user_id', '=', actor.userId)
          .execute()
      ).map((i) => ({ id: i.id, provider: i.name, slug: i.slug, label: i.label, createdAt: i.created_at })),
  })
  route('DELETE /identities/:id', {
    summary: 'Unlink an external login',
    policy: { user: true, elevated: true },
    handler: async ({ actor, params }) => {
      const u = await db
        .selectFrom('users')
        .select((e) => [
          'password_hash',
          e
            .selectFrom('identities')
            .select((x) => x.fn.countAll<number>().as('n'))
            .where('user_id', '=', actor.userId)
            .as('ids'),
          e
            .selectFrom('webauthn_credentials')
            .select((x) => x.fn.countAll<number>().as('n'))
            .where('user_id', '=', actor.userId)
            .as('keys'),
        ])
        .where('id', '=', actor.userId)
        .executeTakeFirstOrThrow()
      if (!u.password_hash && Number(u.ids) <= 1 && !Number(u.keys)) throw conflict('last_login_method')
      if (
        !(
          await db
            .deleteFrom('identities')
            .where('id', '=', (params as any).id)
            .where('user_id', '=', actor.userId)
            .executeTakeFirst()
        ).numDeletedRows
      )
        throw notFound('identity')
    },
  })
  route('GET /activity', {
    summary: 'Activity of this account',
    policy: { user: true },
    query: pageQuery,
    response: page(auditView),
    handler: async ({ actor, query }) =>
      paginate(
        await listAudit(query, (q) => q.where('actor_id', '=', actor.userId)),
        query.limit,
        (r) => r.id,
      ),
  })

  route('PUT /avatar', {
    summary: 'Set the profile picture',
    policy: { user: true },
    rate: 10,
    bodyLimit: 400_000,
    body: z.object({
      image: z
        .string()
        .max(350_000)
        .regex(/^data:image\/webp;base64,|^data:image\/png;base64,/),
    }),
    handler: async ({ actor, body }) => {
      const data = Buffer.from(body.image.slice(body.image.indexOf(',') + 1), 'base64')
      if (!imageType(data)) throw invalid('invalid_image')
      const row = {
        data,
        sha1: createHash('sha1').update(data).digest('hex'),
        own: true,
        updated_at: new Date(),
      }
      await db
        .insertInto('avatars')
        .values({ user_id: actor.userId, ...row })
        .onConflict((c) => c.column('user_id').doUpdateSet(row))
        .execute()
    },
  })
  route('DELETE /avatar', {
    summary: 'Remove the profile picture',
    policy: { user: true },
    handler: async ({ actor }) => {
      await db.deleteFrom('avatars').where('user_id', '=', actor.userId).execute()
    },
  })
  route('POST /pictures', {
    summary: 'Upload a picture for a server card or the look of the panel',
    policy: { user: true },
    rate: 20,
    bodyLimit: 1_600_000,
    status: 201,
    body: z.object({
      image: z
        .string()
        .max(1_500_000)
        .regex(/^data:image\/webp;base64,|^data:image\/png;base64,/),
    }),
    response: z.object({ url: z.string() }),
    handler: async ({ actor, body }) => {
      const data = Buffer.from(body.image.slice(body.image.indexOf(',') + 1), 'base64')
      if (!imageType(data)) throw invalid('invalid_image')
      // Pictures that nothing shows anymore make room for new ones.
      await sql`delete from pictures p where user_id = ${actor.userId} and created_at < now() - interval '1 day'
        and not exists (select 1 from servers s where s.background like '%' || p.id)
        and not exists (select 1 from images i where i.background like '%' || p.id)
        and not exists (select 1 from settings s where s.value::text like '%' || p.id || '%')`.execute(db)
      const { n } = await db
        .selectFrom('pictures')
        .select((e) => e.fn.countAll<string>().as('n'))
        .where('user_id', '=', actor.userId!)
        .executeTakeFirstOrThrow()
      if (Number(n) >= 300) throw conflict('too_many_pictures')
      const { id } = await db
        .insertInto('pictures')
        .values({ user_id: actor.userId!, data })
        .returning('id')
        .executeTakeFirstOrThrow()
      return { url: `/api/v1/pictures/${id}` }
    },
  })
  router(
    app,
    '/pictures',
    'Account',
  )('GET /:pictureId', {
    summary: 'An uploaded picture',
    policy: { public: 'The login page shows pictures too. The random id is the secret.' },
    raw: true,
    params: z.object({ pictureId: z.uuid() }),
    handler: async ({ params, reply }) => {
      const p = await db
        .selectFrom('pictures')
        .select('data')
        .where('id', '=', params.pictureId)
        .executeTakeFirst()
      if (!p) throw notFound()
      reply
        .headers({
          'cache-control': 'public, max-age=31536000, immutable',
          'content-security-policy': "default-src 'none'; sandbox",
        })
        .type(imageType(p.data) ?? 'application/octet-stream')
        .send(p.data)
    },
  })
  router(
    app,
    '/avatars',
    'Account',
  )('GET /:userId', {
    summary: 'Profile picture of an account, or its first letters',
    policy: { user: true },
    raw: true,
    params: z.object({ userId: z.uuid() }),
    handler: async ({ req, params, reply }) => {
      const a = await db
        .selectFrom('users')
        .leftJoin('avatars', 'avatars.user_id', 'users.id')
        .select(['username', 'data', 'sha1'])
        .where('users.id', '=', params.userId)
        .executeTakeFirst()
      const letters = (a?.username ?? '?')
        .slice(0, 2)
        .toUpperCase()
        .replaceAll(/[^\p{L}\p{N}_.-]/gu, '')
      const body =
        a?.data ??
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#3a3a3a"/><text x="32" y="41" font-family="system-ui,sans-serif" font-size="25" font-weight="600" fill="#eee" text-anchor="middle">${letters}</text></svg>`
      const tag = `"${a?.sha1 ?? letters}"`
      reply.headers({
        'cache-control': 'private, no-cache',
        etag: tag,
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      })
      if (req.headers['if-none-match'] === tag) return void reply.code(304).send()
      reply.type((a?.data && imageType(a.data)) || 'image/svg+xml').send(body)
    },
  })
  route('GET /export', {
    summary: 'Download all data stored about this account',
    policy: { user: true, elevated: true },
    raw: true,
    rate: 5,
    handler: async ({ actor, reply }) => {
      const id = actor.userId
      const u = await db
        .selectFrom('users')
        .select([
          'id',
          'email',
          'username',
          'locale',
          'timezone',
          'preferences',
          'quota',
          'created_at',
          'email_verified_at',
        ])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      const data = {
        account: u,
        sessions: await db
          .selectFrom('sessions')
          .select(['ip', 'user_agent', 'location', 'created_at', 'last_used_at'])
          .where('user_id', '=', id)
          .execute(),
        servers: await db
          .selectFrom('servers')
          .select(['id', 'name', 'description', 'created_at', 'limits'])
          .where('owner_id', '=', id)
          .execute(),
        sharedServers: await db
          .selectFrom('subusers')
          .innerJoin('servers', 'servers.id', 'subusers.server_id')
          .select(['servers.id', 'servers.name', 'subusers.permissions'])
          .where('user_id', '=', id)
          .execute(),
        apiKeys: await db
          .selectFrom('api_keys')
          .select(['name', 'prefix', 'scopes', 'created_at', 'last_used_at'])
          .where('user_id', '=', id)
          .execute(),
        sshKeys: await db
          .selectFrom('ssh_keys')
          .select(['name', 'public_key', 'created_at'])
          .where('user_id', '=', id)
          .execute(),
        identities: await db
          .selectFrom('identities')
          .innerJoin('identity_providers as p', 'p.id', 'provider_id')
          .select(['p.name', 'subject', 'label'])
          .where('user_id', '=', id)
          .execute(),
        activity: await db
          .selectFrom('audit_log')
          .select(['at', 'action', 'target_type', 'target_id', 'ip', 'changes'])
          .where('actor_id', '=', id)
          .orderBy('at', 'desc')
          .limit(10_000)
          .execute(),
      }
      await audit(actor, { action: 'account.export' })
      reply
        .header('content-disposition', 'attachment; filename="airlink-account.json"')
        .type('application/json')
        .send(JSON.stringify(data, null, 2))
    },
  })
  route('DELETE /', {
    summary: 'Delete this account',
    policy: { user: true, elevated: true, noApiKey: true },
    body: z.object({ confirm: z.string() }),
    handler: async ({ actor, body }) => {
      if (body.confirm !== actor.username) throw invalid('confirmation_mismatch')
      await deleteUser(actor.userId)
    },
  })
}
void checkSecondFactor

export async function deleteUser(userId: string) {
  if (
    await db
      .selectFrom('servers')
      .select('id')
      .where('owner_id', '=', userId)
      .where('deleted_at', 'is', null)
      .limit(1)
      .executeTakeFirst()
  )
    throw conflict('owns_servers')
  await assertNotLastAdmin(userId)
  await db.transaction().execute(async (trx) => {
    // The log keeps what happened, but no longer who the person was.
    await trx
      .updateTable('audit_log')
      .set({ actor_name: null, ip: null })
      .where('actor_id', '=', userId)
      .execute()
    await trx.deleteFrom('servers').where('owner_id', '=', userId).execute()
    await trx.deleteFrom('users').where('id', '=', userId).execute()
  })
}
export async function assertNotLastAdmin(userId: string) {
  const admins = await db
    .selectFrom('user_roles')
    .innerJoin('roles', 'roles.id', 'role_id')
    .innerJoin('users', 'users.id', 'user_id')
    .select('user_id')
    .where('is_system', '=', true)
    .where('scope_type', '=', 'all')
    .where('suspended_at', 'is', null)
    .execute()
  if (admins.some((a) => a.user_id === userId) && admins.length === 1) throw conflict('last_administrator')
}

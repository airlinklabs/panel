import {
  allPermissions,
  allServerPermissions,
  changeOf,
  expandPermissions,
  type Permission,
  subuserPresets,
  userQuota,
} from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit, diff } from '../core/audit.ts'
import { actorFor, createSession, deviceName, issueToken } from '../core/auth.ts'
import { config } from '../core/config.ts'
import { hashPassword, hashToken, randomToken, uuidv7, verifyPassword } from '../core/crypto.ts'
import { ApiError, conflict, invalid, isUnique, notFound } from '../core/errors.ts'
import { onNode } from '../core/gateway.ts'
import { iso, like, page, pageQuery, paginate, router } from '../core/http.ts'
import { sendMail } from '../core/mail.ts'
import {
  type Actor,
  assertGrantable,
  canAdmin,
  isFullAdmin,
  loadServer,
  serverAccess,
} from '../core/policy.ts'
import { getSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'
import { assertNotLastAdmin, deleteUser } from './account.ts'
import { createUser, email, password, username } from './auth.ts'
import { revoke } from './servers.ts'

const DAY = 86_400_000
/** Someone who may manage an account must already hold every right that account has. Otherwise editing it would be a way up. */
async function assertOutranks(a: Actor, userId: string) {
  if (isFullAdmin(a)) return
  const target = await actorFor(userId, 'user')
  if (
    target?.grants.some((g) =>
      [...g.permissions].some(
        (p) =>
          !canAdmin(
            a,
            p,
            g.scopeType === 'all'
              ? {}
              : {
                  nodeId: g.scopeType === 'node' ? g.scopeId : null,
                  locationId: g.scopeType === 'location' ? g.scopeId : null,
                  serverId: g.scopeType === 'server' ? g.scopeId : null,
                },
          ),
      ),
    )
  )
    throw new ApiError(403, 'outranked')
}
async function invite(
  actor: Actor,
  kind: 'user' | 'server',
  to: string,
  what: string,
  extra: { serverId?: string; payload: object },
) {
  const token = randomToken()
  const id = uuidv7()
  await db
    .deleteFrom('invites')
    .where('email', '=', to)
    .where('kind', '=', kind)
    .where('accepted_at', 'is', null)
    .$if(!!extra.serverId, (q) => q.where('server_id', '=', extra.serverId!))
    .execute()
  await db
    .insertInto('invites')
    .values({
      id,
      kind,
      email: to,
      server_id: extra.serverId ?? null,
      payload: JSON.stringify(extra.payload),
      token_hash: hashToken(token),
      invited_by: actor.userId,
      expires_at: new Date(Date.now() + 7 * DAY),
    })
    .execute()
  const link = `/invite?token=${token}`
  const known = await db.selectFrom('users').select('locale').where('email', '=', to).executeTakeFirst()
  await sendMail({
    to,
    locale: known?.locale ?? actor.locale,
    template: 'invite',
    params: { inviter: actor.username, what },
    link,
  })
  return { id, link: new URL(link, config.url).href }
}
const inviteView = z.object({
  id: z.string(),
  email: z.string(),
  expiresAt: iso,
  permissions: z.array(z.string()),
  createdAt: iso,
})
const invited = z.object({ id: z.string(), link: z.string(), mailed: z.boolean() })

export default function people(app: FastifyInstance) {
  // ── Subusers ────────────────────────────────────────────────────────────
  const srv = router(app, '/servers/:serverId/users', 'Subusers')
  const subView = z.object({
    id: z.string(),
    userId: z.string(),
    username: z.string(),
    email: z.string(),
    permissions: z.array(z.string()),
    expiresAt: iso.nullable(),
    twoFactor: z.boolean(),
    createdAt: iso,
  })
  const wanted = z.object({
    permissions: z.array(z.string()).max(100),
    expiresAt: iso.nullable().default(null),
  })
  const clean = (list: string[], held: ReadonlySet<string>) => {
    const p = expandPermissions(list).filter((x) => allServerPermissions.includes(x as any))
    if (!p.length) throw invalid('permissions_required')
    assertGrantable((x) => held.has(x), p)
    return p
  }
  srv('GET /', {
    summary: 'People with access to the server',
    policy: { server: 'server.users.read' },
    response: z.object({
      users: z.array(subView),
      invites: z.array(inviteView),
      presets: z.record(z.string(), z.array(z.string())),
    }),
    handler: async ({ access }) => {
      const users = await db
        .selectFrom('subusers')
        .innerJoin('users', 'users.id', 'subusers.user_id')
        .leftJoin('totp_secrets as t', (j) =>
          j.onRef('t.user_id', '=', 'users.id').on('t.confirmed_at', 'is not', null),
        )
        .select([
          'subusers.id',
          'users.id as uid',
          'username',
          'email',
          'permissions',
          'expires_at',
          'subusers.created_at',
          't.user_id as totp',
        ])
        .where('server_id', '=', access.server.id)
        .orderBy('username')
        .execute()
      const invites = await db
        .selectFrom('invites')
        .selectAll()
        .where('server_id', '=', access.server.id)
        .where('accepted_at', 'is', null)
        .where('expires_at', '>', new Date())
        .orderBy('created_at')
        .execute()
      return {
        users: users.map((u) => ({
          id: u.id,
          userId: u.uid,
          username: u.username,
          email: u.email,
          permissions: u.permissions,
          expiresAt: u.expires_at,
          twoFactor: !!u.totp,
          createdAt: u.created_at,
        })),
        invites: invites.map((i) => ({
          id: i.id,
          email: i.email,
          expiresAt: i.expires_at,
          permissions: (i.payload as any).permissions ?? [],
          createdAt: i.created_at,
        })),
        presets: Object.fromEntries(
          Object.entries(subuserPresets).map(([k, v]) => [k, expandPermissions(v)]),
        ),
      }
    },
  })
  srv('POST /', {
    summary: 'Invite someone to the server',
    policy: { server: 'server.users.manage' },
    rate: 30,
    status: 201,
    secret: true,
    body: wanted.extend({ email }),
    response: invited,
    handler: async ({ actor, access, body }) => {
      const permissions = clean(body.permissions, access.permissions)
      const s = access.server
      const u = await db.selectFrom('users').select('id').where('email', '=', body.email).executeTakeFirst()
      if (u?.id === s.owner_id) throw conflict('user_is_owner')
      if (
        u &&
        (await db
          .selectFrom('subusers')
          .select('id')
          .where('server_id', '=', s.id)
          .where('user_id', '=', u.id)
          .executeTakeFirst())
      )
        throw conflict('already_has_access')
      // The answer is the same whether or not an account exists, so this cannot be used to look people up.
      const r = await invite(actor, 'server', body.email, s.name, {
        serverId: s.id,
        payload: { permissions, expiresAt: body.expiresAt?.toISOString() ?? null },
      })
      await audit(actor, {
        action: 'server.user.invite',
        targetType: 'invite',
        targetId: r.id,
        serverId: s.id,
        changes: { email: body.email, permissions },
      })
      return { ...r, mailed: (await getSetting('mail')).enabled }
    },
  })
  const sub = async (serverId: string, id: string) =>
    (await db
      .selectFrom('subusers')
      .selectAll()
      .where('server_id', '=', serverId)
      .where('id', '=', id)
      .executeTakeFirst()) ??
    (() => {
      throw notFound('user')
    })()
  srv('PATCH /:subuserId', {
    summary: 'Change what someone may do',
    policy: { server: 'server.users.manage' },
    body: wanted,
    handler: async ({ actor, access, params, body }) => {
      const s = await sub(access.server.id, (params as any).subuserId)
      if (s.user_id === actor.userId) throw new ApiError(403, 'cannot_edit_self')
      const permissions = clean(body.permissions, access.permissions)
      // Rights the editor does not hold can be kept, but neither added nor taken away.
      assertGrantable(
        (x) => access.permissions.has(x as any),
        s.permissions.filter((p) => !permissions.includes(p as Permission)),
      )
      await db
        .updateTable('subusers')
        .set({ permissions, expires_at: body.expiresAt })
        .where('id', '=', s.id)
        .execute()
      revoke(access.server.node_id, access.server.id, s.user_id)
      await audit(actor, {
        action: 'server.user.update',
        targetType: 'user',
        targetId: s.user_id,
        serverId: access.server.id,
        changes: diff(
          { permissions: s.permissions, expiresAt: s.expires_at },
          { permissions, expiresAt: body.expiresAt },
        ),
      })
    },
  })
  srv('DELETE /:subuserId', {
    summary: 'Remove someone from the server, or leave it',
    policy: { server: true },
    handler: async ({ actor, access, params }) => {
      const s = await sub(access.server.id, (params as any).subuserId)
      if (s.user_id !== actor.userId) {
        if (!access.permissions.has('server.users.manage'))
          throw new ApiError(403, 'forbidden', { permission: 'server.users.manage' })
        assertGrantable((x) => access.permissions.has(x as any), s.permissions)
      }
      await db.deleteFrom('subusers').where('id', '=', s.id).execute()
      await db
        .deleteFrom('sftp_passwords')
        .where('server_id', '=', access.server.id)
        .where('user_id', '=', s.user_id)
        .execute()
      revoke(access.server.node_id, access.server.id, s.user_id)
      await audit(actor, {
        action: 'server.user.remove',
        targetType: 'user',
        targetId: s.user_id,
        serverId: access.server.id,
      })
    },
  })
  srv('DELETE /invites/:inviteId', {
    summary: 'Withdraw an invitation',
    policy: { server: 'server.users.manage' },
    handler: async ({ actor, access, params }) => {
      if (
        !(
          await db
            .deleteFrom('invites')
            .where('id', '=', (params as any).inviteId)
            .where('server_id', '=', access.server.id)
            .where('accepted_at', 'is', null)
            .executeTakeFirst()
        ).numDeletedRows
      )
        throw notFound('invite')
      await audit(actor, {
        action: 'server.user.uninvite',
        targetType: 'invite',
        targetId: (params as any).inviteId,
        serverId: access.server.id,
      })
    },
  })

  // ── SFTP passwords ──────────────────────────────────────────────────────
  const sftp = router(app, '/servers/:serverId/sftp', 'SFTP')
  sftp('POST /password', {
    summary: 'Create a new SFTP password for this server. It is shown once.',
    policy: { server: 'server.files.sftp' },
    secret: true,
    response: z.object({ password: z.string() }),
    handler: async ({ actor, access }) => {
      const password = randomToken(18)
      const password_hash = await hashPassword(password)
      await db
        .insertInto('sftp_passwords')
        .values({ user_id: actor.userId, server_id: access.server.id, password_hash })
        .onConflict((c) =>
          c.columns(['user_id', 'server_id']).doUpdateSet({ password_hash, created_at: new Date() }),
        )
        .execute()
      await audit(actor, {
        action: 'server.sftp.password',
        targetType: 'server',
        targetId: access.server.id,
        serverId: access.server.id,
      })
      return { password }
    },
  })
  sftp('DELETE /password', {
    summary: 'Delete the SFTP password',
    policy: { server: true },
    handler: async ({ actor, access }) => {
      await db
        .deleteFrom('sftp_passwords')
        .where('user_id', '=', actor.userId)
        .where('server_id', '=', access.server.id)
        .execute()
      revoke(access.server.node_id, access.server.id, actor.userId)
    },
  })

  // ── Users ───────────────────────────────────────────────────────────────
  const adm = router(app, '/admin/users', 'Users')
  const userView = z.object({
    id: z.string(),
    username: z.string(),
    email: z.string(),
    emailVerified: z.boolean(),
    locale: z.string(),
    suspended: z.object({ reason: z.string().nullable(), at: iso }).nullable(),
    twoFactor: z.boolean(),
    servers: z.number(),
    quota: userQuota,
    roles: z.array(
      z.object({ id: z.string(), name: z.string(), scopeType: z.string(), scopeId: z.string().nullable() }),
    ),
    lastSeenAt: iso.nullable(),
    createdAt: iso,
  })
  const users = () =>
    db
      .selectFrom('users')
      .selectAll('users')
      .select((e) => [
        e
          .selectFrom('servers')
          .select((x) => x.fn.countAll<number>().as('n'))
          .whereRef('owner_id', '=', 'users.id')
          .where('deleted_at', 'is', null)
          .as('servers'),
        e
          .selectFrom('sessions')
          .select((x) => x.fn.max('last_used_at').as('n'))
          .whereRef('user_id', '=', 'users.id')
          .where('impersonator_id', 'is', null)
          .as('seen'),
        sql<boolean>`exists (select 1 from totp_secrets t where t.user_id = users.id and t.confirmed_at is not null) or exists (select 1 from webauthn_credentials w where w.user_id = users.id)`.as(
          'mfa',
        ),
        sql<
          any[]
        >`coalesce((select json_agg(json_build_object('id', r.id, 'name', r.name, 'scopeType', ur.scope_type, 'scopeId', ur.scope_id) order by r.name) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = users.id), '[]')`.as(
          'roles',
        ),
      ])
  type U = Awaited<ReturnType<ReturnType<typeof users>['execute']>>[number]
  const toUser = (u: U) => ({
    id: u.id,
    username: u.username,
    email: u.email,
    emailVerified: !!u.email_verified_at,
    locale: u.locale,
    suspended: u.suspended_at ? { reason: u.suspend_reason, at: u.suspended_at } : null,
    twoFactor: !!u.mfa,
    servers: Number(u.servers),
    quota: userQuota.parse(u.quota),
    roles: u.roles,
    lastSeenAt: u.seen as Date | null,
    createdAt: u.created_at,
  })
  const load = async (id: string) =>
    (await users().where('users.id', '=', id).executeTakeFirst()) ??
    (() => {
      throw notFound('user')
    })()
  adm('GET /', {
    summary: 'List users',
    policy: { admin: 'admin.users.read' },
    query: pageQuery.extend({ suspended: z.stringbool().optional(), roleId: z.uuid().optional() }),
    response: page(userView),
    handler: async ({ query: q }) => {
      let b = users()
      if (q.search)
        b = b.where((e) =>
          e.or([
            e('username', 'ilike', like(q.search!)),
            e('email', 'ilike', like(q.search!)),
            sql<boolean>`users.id::text = ${q.search}`,
          ]),
        )
      if (q.suspended !== undefined) b = b.where('suspended_at', q.suspended ? 'is not' : 'is', null)
      if (q.roleId)
        b = b.where((e) =>
          e.exists(
            e
              .selectFrom('user_roles')
              .select('user_roles.id')
              .whereRef('user_id', '=', 'users.id')
              .where('role_id', '=', q.roleId!),
          ),
        )
      if (q.cursor) b = b.where('users.id', '<', q.cursor)
      return paginate(
        (
          await b
            .orderBy('users.id', 'desc')
            .limit(q.limit + 1)
            .execute()
        ).map(toUser),
        q.limit,
        (u) => u.id,
      )
    },
  })
  adm('POST /', {
    summary: 'Create a user',
    policy: { admin: 'admin.users.manage' },
    status: 201,
    body: z.object({
      email,
      username,
      password: password.optional(),
      quota: userQuota.partial().default({}),
      sendInvite: z.boolean().default(true),
    }),
    response: z.object({ id: z.string(), setPasswordLink: z.string().nullable() }),
    secret: true,
    handler: async ({ actor, body }) => {
      const id = await createUser({
        email: body.email,
        username: body.username,
        password: body.password ?? null,
        verified: true,
        quota: body.quota,
      })
      await audit(actor, {
        action: 'user.create',
        targetType: 'user',
        targetId: id,
        changes: { username: body.username, email: body.email },
      })
      if (body.password) return { id, setPasswordLink: null }
      const link = `/reset?token=${await issueToken('password.reset', id, 7 * 1440)}`
      if (body.sendInvite)
        await sendMail({
          to: body.email,
          locale: actor.locale,
          template: 'invite',
          params: { inviter: actor.username, what: (await getSetting('general')).name },
          link,
        })
      return { id, setPasswordLink: new URL(link, config.url).href }
    },
  })
  adm('POST /invite', {
    summary: 'Invite someone to create an account',
    policy: { admin: 'admin.users.manage' },
    status: 201,
    secret: true,
    body: z.object({ email, roleId: z.uuid().optional() }),
    response: invited,
    handler: async ({ actor, body }) => {
      if (await db.selectFrom('users').select('id').where('email', '=', body.email).executeTakeFirst())
        throw conflict('email_taken')
      if (body.roleId) await grantCheck(actor, body.roleId, { scopeType: 'all', scopeId: null })
      const r = await invite(actor, 'user', body.email, (await getSetting('general')).name, {
        payload: { roleId: body.roleId },
      })
      await audit(actor, {
        action: 'user.invite',
        targetType: 'invite',
        targetId: r.id,
        changes: { email: body.email },
      })
      return { ...r, mailed: (await getSetting('mail')).enabled }
    },
  })
  adm('GET /:userId', {
    summary: 'User details',
    policy: { admin: 'admin.users.read' },
    response: userView.extend({
      sessions: z.array(
        z.object({ id: z.string(), device: z.string(), ip: z.string().nullable(), lastUsedAt: iso }),
      ),
    }),
    handler: async ({ params }) => {
      const u = await load((params as any).userId)
      return {
        ...toUser(u),
        sessions: (
          await db
            .selectFrom('sessions')
            .select(['id', 'user_agent', 'ip', 'last_used_at'])
            .where('user_id', '=', u.id)
            .where('impersonator_id', 'is', null)
            .orderBy('last_used_at', 'desc')
            .execute()
        ).map((s) => ({ id: s.id, device: deviceName(s.user_agent), ip: s.ip, lastUsedAt: s.last_used_at })),
      }
    },
  })
  adm('PATCH /:userId', {
    summary: 'Change a user',
    policy: { admin: 'admin.users.manage' },
    body: z.object({
      email: email.optional(),
      username: username.optional(),
      password: password.optional(),
      quota: changeOf(userQuota).optional(),
      disableTwoFactor: z.boolean().optional(),
    }),
    handler: async ({ actor, params, body: b }) => {
      const u = await load((params as any).userId)
      await assertOutranks(actor, u.id)
      if ((b.password || b.email || b.disableTwoFactor) && !actor.elevated)
        throw new ApiError(403, 'elevation_required')
      const quota = b.quota && {
        ...(u.quota as object),
        ...Object.fromEntries(Object.entries(b.quota).filter(([, v]) => v !== undefined)),
      }
      const set = {
        ...(b.email ? { email: b.email } : {}),
        ...(b.username ? { username: b.username } : {}),
        ...(b.password ? { password_hash: await hashPassword(b.password) } : {}),
        ...(quota ? { quota: JSON.stringify(quota) } : {}),
      }
      if (Object.keys(set).length)
        await db
          .updateTable('users')
          .set(set)
          .where('id', '=', u.id)
          .execute()
          .catch((e) => {
            throw isUnique(e) ? conflict('email_or_username_taken') : e
          })
      if (b.password) await db.deleteFrom('sessions').where('user_id', '=', u.id).execute()
      if (b.disableTwoFactor)
        for (const t of ['totp_secrets', 'recovery_codes', 'webauthn_credentials'] as const)
          await db.deleteFrom(t).where('user_id', '=', u.id).execute()
      await audit(actor, {
        action: 'user.update',
        targetType: 'user',
        targetId: u.id,
        changes: {
          ...diff(
            { email: u.email, username: u.username, quota: u.quota },
            { email: b.email, username: b.username, quota },
          ),
          ...(b.password ? { passwordChanged: true } : {}),
          ...(b.disableTwoFactor ? { twoFactorDisabled: true } : {}),
        },
      })
    },
  })
  adm('POST /:userId/suspend', {
    summary: 'Suspend an account and sign it out',
    policy: { admin: 'admin.users.manage' },
    body: z.object({ reason: z.string().max(500).default('') }),
    handler: async ({ actor, params, body }) => {
      const u = await load((params as any).userId)
      if (u.id === actor.userId) throw new ApiError(403, 'cannot_edit_self')
      await assertOutranks(actor, u.id)
      await assertNotLastAdmin(u.id)
      await db
        .updateTable('users')
        .set({ suspended_at: new Date(), suspend_reason: body.reason })
        .where('id', '=', u.id)
        .execute()
      await db.deleteFrom('sessions').where('user_id', '=', u.id).execute()
      await endNodeSessions(u.id)
      await audit(actor, {
        action: 'user.suspend',
        targetType: 'user',
        targetId: u.id,
        changes: { reason: body.reason },
      })
    },
  })
  adm('POST /:userId/unsuspend', {
    summary: 'Lift a suspension',
    policy: { admin: 'admin.users.manage' },
    handler: async ({ actor, params }) => {
      await db
        .updateTable('users')
        .set({ suspended_at: null, suspend_reason: null })
        .where('id', '=', (params as any).userId)
        .execute()
      await audit(actor, { action: 'user.unsuspend', targetType: 'user', targetId: (params as any).userId })
    },
  })
  adm('DELETE /:userId/sessions', {
    summary: 'Sign a user out everywhere',
    policy: { admin: 'admin.users.manage' },
    handler: async ({ actor, params }) => {
      const u = await load((params as any).userId)
      await assertOutranks(actor, u.id)
      await db.deleteFrom('sessions').where('user_id', '=', u.id).execute()
      await endNodeSessions(u.id)
      await audit(actor, { action: 'user.sign_out', targetType: 'user', targetId: u.id })
    },
  })
  adm('DELETE /:userId', {
    summary: 'Delete an account that owns no servers',
    policy: { admin: 'admin.users.manage', elevated: true },
    handler: async ({ actor, params }) => {
      const u = await load((params as any).userId)
      if (u.id === actor.userId) throw new ApiError(403, 'cannot_edit_self')
      await assertOutranks(actor, u.id)
      await deleteUser(u.id)
      await audit(actor, { action: 'user.delete', targetType: 'user', targetId: u.id })
    },
  })
  adm('POST /:userId/impersonate', {
    summary: 'View the panel as this user. Always recorded.',
    policy: { admin: 'admin.users.impersonate', elevated: true },
    handler: async ({ actor, params, req, reply }) => {
      if (actor.type !== 'user' || actor.impersonatorId) throw new ApiError(403, 'session_required')
      const u = await load((params as any).userId)
      if (u.suspended_at) throw conflict('account_suspended')
      await assertOutranks(actor, u.id)
      await audit(actor, { action: 'user.impersonate', targetType: 'user', targetId: u.id })
      await createSession(req, reply, u.id, actor.userId)
    },
  })
  adm('POST /:userId/login-link', {
    summary: 'Create a link that signs this user in once, for billing systems and customer portals',
    policy: { admin: 'admin.users.impersonate', elevated: true },
    secret: true,
    rate: 60,
    body: z.object({
      /** Where the user lands, for example `/servers/1a2b3c4d`. */
      path: z
        .string()
        .max(500)
        .regex(/^\/(?![/\\])[^\s\\]*$/)
        .default('/'),
    }),
    response: z.object({ url: z.string(), expiresAt: iso }),
    handler: async ({ actor, params, body }) => {
      if (actor.impersonatorId) throw new ApiError(403, 'session_required')
      const u = await load((params as any).userId)
      if (u.suspended_at) throw conflict('account_suspended')
      // A stolen key of a shop must not open the account of an administrator.
      if ((await actorFor(u.id, 'user'))?.grants.length) throw new ApiError(403, 'admin_account')
      const url = new URL('/sso', config.url)
      url.searchParams.set('token', await issueToken('login.link', u.id, 2))
      if (body.path !== '/') url.searchParams.set('next', body.path)
      await audit(actor, { action: 'user.login_link', targetType: 'user', targetId: u.id })
      return { url: url.href, expiresAt: new Date(Date.now() + 120_000) }
    },
  })
  const acc = router(app, '/account', 'Account')
  acc('POST /stop-impersonating', {
    summary: 'Return to your own account',
    policy: { user: true, noApiKey: true },
    handler: async ({ actor, req, reply }) => {
      if (!actor.impersonatorId) throw conflict('not_impersonating')
      const back = actor.impersonatorId
      await db.deleteFrom('sessions').where('id', '=', actor.sessionId!).execute()
      req.actor = null
      await createSession(req, reply, back)
      await db
        .updateTable('sessions')
        .set({ elevated_until: null })
        .where('user_id', '=', back)
        .where('created_at', '>', new Date(Date.now() - 5000))
        .execute()
      await audit(
        { ...(await actorFor(back, 'user'))!, ip: req.ip },
        { action: 'user.impersonate_end', targetType: 'user', targetId: actor.userId },
      )
    },
  })

  // ── Roles ───────────────────────────────────────────────────────────────
  const rol = router(app, '/admin/roles', 'Roles')
  const roleBody = z.object({
    name: z.string().trim().min(1).max(60),
    description: z.string().max(300).default(''),
    permissions: z.array(z.string()).max(200),
  })
  rol('GET /', {
    summary: 'List roles',
    policy: { admin: 'admin.roles.read' },
    response: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string(),
        system: z.boolean(),
        permissions: z.array(z.string()),
        users: z.number(),
      }),
    ),
    handler: async () =>
      (
        await db
          .selectFrom('roles')
          .selectAll('roles')
          .select((e) =>
            e
              .selectFrom('user_roles')
              .select((x) => sql<number>`count(distinct ${x.ref('user_id')})`.as('n'))
              .whereRef('role_id', '=', 'roles.id')
              .as('n'),
          )
          .orderBy('is_system', 'desc')
          .orderBy('name')
          .execute()
      ).map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        system: r.is_system,
        permissions: r.is_system ? allPermissions : r.permissions,
        users: Number(r.n),
      })),
  })
  rol('POST /', {
    summary: 'Create a role',
    policy: { admin: 'admin.roles.manage' },
    status: 201,
    body: roleBody,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body }) => {
      const permissions = expandPermissions(body.permissions)
      assertGrantable((p) => canAdmin(actor, p, {}), permissions)
      const id = uuidv7()
      await db
        .insertInto('roles')
        .values({ id, name: body.name, description: body.description, permissions })
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, {
        action: 'role.create',
        targetType: 'role',
        targetId: id,
        changes: { name: body.name, permissions },
      })
      return { id }
    },
  })
  const role = async (id: string) => {
    const r = await db.selectFrom('roles').selectAll().where('id', '=', id).executeTakeFirst()
    if (!r) throw notFound('role')
    if (r.is_system) throw new ApiError(403, 'system_role')
    return r
  }
  rol('PATCH /:roleId', {
    summary: 'Change a role',
    policy: { admin: 'admin.roles.manage', elevated: true },
    body: changeOf(roleBody),
    handler: async ({ actor, params, body: b }) => {
      const r = await role((params as any).roleId)
      const permissions = b.permissions && expandPermissions(b.permissions)
      assertGrantable((p) => canAdmin(actor, p, {}), [...r.permissions, ...(permissions ?? [])])
      await db
        .updateTable('roles')
        .set({ name: b.name, description: b.description, permissions, updated_at: new Date() })
        .where('id', '=', r.id)
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, {
        action: 'role.update',
        targetType: 'role',
        targetId: r.id,
        changes: diff(r, { name: b.name, description: b.description, permissions }),
      })
    },
  })
  rol('DELETE /:roleId', {
    summary: 'Delete a role',
    policy: { admin: 'admin.roles.manage', elevated: true },
    handler: async ({ actor, params }) => {
      const r = await role((params as any).roleId)
      assertGrantable((p) => canAdmin(actor, p, {}), r.permissions)
      await db.deleteFrom('roles').where('id', '=', r.id).execute()
      await audit(actor, {
        action: 'role.delete',
        targetType: 'role',
        targetId: r.id,
        changes: { name: r.name },
      })
    },
  })
  const assignment = z
    .object({
      roleId: z.uuid(),
      scopeType: z.enum(['all', 'node', 'location', 'server']).default('all'),
      scopeId: z.uuid().nullable().default(null),
    })
    .refine((a) => (a.scopeType === 'all') === (a.scopeId === null), {
      path: ['scopeId'],
      message: 'invalid_scope',
    })
  async function grantCheck(actor: Actor, roleId: string, a: { scopeType: string; scopeId: string | null }) {
    const r = await db.selectFrom('roles').selectAll().where('id', '=', roleId).executeTakeFirst()
    if (!r) throw notFound('role')
    const where = a.scopeType === 'all' ? {} : { [`${a.scopeType}Id`]: a.scopeId }
    assertGrantable((p) => canAdmin(actor, p, where), r.is_system ? allPermissions : r.permissions)
    return r
  }
  adm('PUT /:userId/roles', {
    summary: 'Set the roles of a user',
    policy: { admin: 'admin.roles.manage', elevated: true },
    body: z.object({ roles: z.array(assignment).max(50) }),
    handler: async ({ actor, params, body }) => {
      const u = await load((params as any).userId)
      if (u.id === actor.userId && !isFullAdmin(actor)) throw new ApiError(403, 'cannot_edit_self')
      const key = (r: { id: string; scopeType: string; scopeId: string | null }) =>
        `${r.id}:${r.scopeType}:${r.scopeId}`
      const want = body.roles.map((r) => ({ id: r.roleId, scopeType: r.scopeType, scopeId: r.scopeId }))
      for (const r of [
        ...want.filter((w) => !u.roles.some((h) => key(h) === key(w))),
        ...u.roles.filter((h) => !want.some((w) => key(w) === key(h))),
      ])
        await grantCheck(actor, r.id, r)
      const system = await db
        .selectFrom('roles')
        .select('id')
        .where('is_system', '=', true)
        .executeTakeFirst()
      if (
        u.roles.some((r) => r.id === system?.id) &&
        !want.some((r) => r.id === system?.id && r.scopeType === 'all')
      )
        await assertNotLastAdmin(u.id)
      await db.transaction().execute(async (trx) => {
        await trx.deleteFrom('user_roles').where('user_id', '=', u.id).execute()
        if (want.length)
          await trx
            .insertInto('user_roles')
            .values(
              want.map((r) => ({
                id: uuidv7(),
                user_id: u.id,
                role_id: r.id,
                scope_type: r.scopeType,
                scope_id: r.scopeId,
              })),
            )
            .onConflict((c) => c.doNothing())
            .execute()
      })
      await endNodeSessions(u.id)
      await audit(actor, {
        action: 'user.roles',
        targetType: 'user',
        targetId: u.id,
        changes: { from: u.roles, to: want },
      })
    },
  })
}

/** Direct connections to nodes carry their own token, so they are ended there as well. */
export async function endNodeSessions(userId: string) {
  for (const n of await db.selectFrom('nodes').select('id').where('status', '=', 'online').execute())
    revoke(n.id, '', userId)
}

const failures = new Map<string, { n: number; until: number }>()
/** SFTP logins use `username.shortid`. A node only learns about servers that run on it. */
export const sftpLogin = async (
  nodeId: string,
  a: { ip: string; username: string; password: string; publicKey: string },
) => {
  const deny = { case: 'sftpAuthResult' as const, value: { ok: false } }
  const m = /^(.+)\.([0-9a-f]{8})$/i.exec(a.username)
  if (!m) return deny
  const key = `${a.ip}:${a.username.toLowerCase()}`
  const f = failures.get(key)
  if (f && f.n >= 10 && f.until > Date.now()) return deny
  const u = await db
    .selectFrom('users')
    .select('id')
    .where('username', '=', m[1]!)
    .where('suspended_at', 'is', null)
    .executeTakeFirst()
  const s = await loadServer(m[2]!.toLowerCase())
  let ok = false
  if (u && s && s.node_id === nodeId) {
    if (a.publicKey)
      ok = !!(await db
        .updateTable('ssh_keys')
        .set({ last_used_at: new Date() })
        .where('user_id', '=', u.id)
        .where('public_key', '=', a.publicKey)
        .returning('id')
        .executeTakeFirst())
    else if (a.password) {
      const p = await db
        .selectFrom('sftp_passwords')
        .select('password_hash')
        .where('user_id', '=', u.id)
        .where('server_id', '=', s.id)
        .executeTakeFirst()
      // Never the password of the account: a hijacked node could collect it, and it would be a way around the second factor.
      ok = !!p && (await verifyPassword(a.password, p.password_hash))
    }
  }
  if (!ok) {
    // An offered key that does not match is normal; clients try several.
    if (!a.publicKey)
      failures.set(key, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + 15 * 60_000 })
    if (failures.size > 10_000) failures.clear()
    return deny
  }
  failures.delete(key)
  const actor = await actorFor(u!.id, 'user')
  const access = actor && (await serverAccess(actor, s!.id))
  if (!access?.permissions.has('server.files.sftp')) return deny
  return {
    case: 'sftpAuthResult' as const,
    value: { ok: true, userId: u!.id, serverId: s!.id, permissions: [...access.permissions] },
  }
}
onNode('sftpAuth', sftpLogin)

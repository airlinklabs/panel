import { allServerPermissions, expandPermissions } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { bus } from '../core/bus.ts'
import { cached } from '../core/cached.ts'
import { uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, invalid, isUnique, notFound } from '../core/errors.ts'
import { iso, like, page, pageQuery, paginate, router } from '../core/http.ts'
import { defineCron } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import { notifyAdmins, notifyUsers } from '../core/notify.ts'
import { type Actor, canAdmin, requireServer, serverAccess, setSupportGrantLookup } from '../core/policy.ts'
import { getSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'
import { attachmentScan, scanAttachment } from './ticket-scan.ts'
import { emitWebhook } from './webhooks.ts'

const changed = (id: string, ...users: (string | null)[]) => {
  for (const topic of ['admin', ...new Set(users.filter((u) => u).map((u) => `user:${u}`))])
    bus.live({ topic, type: 'ticket', data: { id } })
}

// Access that a customer gave to support staff, limited in time and rights.
const seen = new Map<string, number>()
setSupportGrantLookup(async (userId, serverId) => {
  const g = await db
    .selectFrom('support_grants')
    .select(['id', 'permissions', 'ticket_id'])
    .where('server_id', '=', serverId)
    .where('expires_at', '>', new Date())
    .execute()
  if (!g.length) return []
  const staff = await db
    .selectFrom('user_roles')
    .innerJoin('roles', 'roles.id', 'role_id')
    .select('user_id')
    .where('user_id', '=', userId)
    .where((e) => e(e.val('admin.tickets.read'), '=', e.fn.any('roles.permissions')))
    .executeTakeFirst()
  if (!staff) return []
  const key = `${userId}:${serverId}`
  if ((seen.get(key) ?? 0) < Date.now() - 3_600_000) {
    seen.set(key, Date.now())
    await audit(
      {
        type: 'user',
        userId,
        username:
          (await db.selectFrom('users').select('username').where('id', '=', userId).executeTakeFirst())
            ?.username ?? '',
        impersonatorId: null,
        ip: null,
      } as unknown as Actor,
      {
        action: 'server.support.access',
        targetType: 'server',
        targetId: serverId,
        serverId,
        changes: { ticket: g[0]!.ticket_id },
      },
    )
  }
  return g.map((x) => x.permissions)
})

export default function support(app: FastifyInstance) {
  // ── Announcements ───────────────────────────────────────────────────────
  const audience = z.discriminatedUnion('type', [
    z.object({ type: z.literal('all') }),
    z.object({ type: z.literal('admins') }),
    z.object({ type: z.enum(['users', 'nodes', 'servers']), ids: z.array(z.uuid()).min(1).max(1000) }),
  ])
  const ann = z.object({
    title: z.string().trim().min(1).max(150),
    body: z.string().max(10_000).default(''),
    severity: z.enum(['info', 'success', 'warning', 'critical']).default('info'),
    audience: audience.default({ type: 'all' }),
    public: z.boolean().default(false),
    dismissible: z.boolean().default(true),
    startsAt: iso.optional(),
    endsAt: iso.nullable().default(null),
  })
  const show = (a: any) => ({
    id: a.id,
    title: a.title,
    body: a.body,
    severity: a.severity,
    audience: a.audience,
    public: a.public,
    dismissible: a.dismissible,
    startsAt: a.starts_at,
    endsAt: a.ends_at,
  })
  const annOut = z.object({
    id: z.string(),
    title: z.string(),
    body: z.string(),
    severity: z.string(),
    audience: z.any(),
    public: z.boolean(),
    dismissible: z.boolean(),
    startsAt: iso,
    endsAt: iso.nullable(),
  })
  const active = () =>
    db
      .selectFrom('announcements as a')
      .selectAll('a')
      .where('starts_at', '<=', new Date())
      .where((e) => e.or([e('ends_at', 'is', null), e('ends_at', '>', new Date())]))
      .orderBy('starts_at', 'desc')
  const mine = router(app, '/announcements', 'Announcements')
  mine('GET /', {
    summary: 'Announcements for you',
    policy: { user: true },
    response: z.array(annOut),
    handler: async ({ actor }) => {
      const rows = await active()
        .where((e) =>
          e.not(
            e.exists(
              e
                .selectFrom('announcement_dismissals')
                .select('user_id')
                .whereRef('announcement_id', '=', 'a.id')
                .where('user_id', '=', actor.userId),
            ),
          ),
        )
        .execute()
      if (!rows.length) return []
      const s = await db
        .selectFrom('servers')
        .select(['id', 'node_id'])
        .where('deleted_at', 'is', null)
        .where((e) =>
          e.or([
            e('owner_id', '=', actor.userId),
            e('id', 'in', e.selectFrom('subusers').select('server_id').where('user_id', '=', actor.userId)),
          ]),
        )
        .execute()
      return rows
        .filter((r) => {
          const a = r.audience as any
          return (
            a.type === 'all' ||
            (a.type === 'admins' && actor.grants.length > 0) ||
            (a.type === 'users' && a.ids.includes(actor.userId)) ||
            (a.type === 'nodes' && s.some((x) => a.ids.includes(x.node_id))) ||
            (a.type === 'servers' && s.some((x) => a.ids.includes(x.id)))
          )
        })
        .map(show)
    },
  })
  mine('POST /:announcementId/dismiss', {
    summary: 'Hide an announcement',
    policy: { user: true },
    handler: async ({ actor, params }) => {
      const a = await db
        .selectFrom('announcements')
        .select('dismissible')
        .where('id', '=', (params as any).announcementId)
        .executeTakeFirst()
      if (!a) throw notFound('announcement')
      if (!a.dismissible) throw conflict('not_dismissible')
      await db
        .insertInto('announcement_dismissals')
        .values({ announcement_id: (params as any).announcementId, user_id: actor.userId })
        .onConflict((c) => c.doNothing())
        .execute()
    },
  })
  const adm = router(app, '/admin/announcements', 'Announcements')
  const cols = (b: z.output<typeof ann>) => ({
    title: b.title,
    body: b.body,
    severity: b.severity,
    audience: JSON.stringify(b.audience),
    public: b.public,
    dismissible: b.dismissible,
    starts_at: b.startsAt ?? new Date(),
    ends_at: b.endsAt,
  })
  adm('GET /', {
    summary: 'All announcements',
    policy: { admin: 'admin.announcements.manage' },
    response: z.array(annOut),
    handler: async () =>
      (
        await db.selectFrom('announcements').selectAll().orderBy('starts_at', 'desc').limit(200).execute()
      ).map(show),
  })
  adm('POST /', {
    summary: 'Publish an announcement',
    policy: { admin: 'admin.announcements.manage' },
    status: 201,
    body: ann,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body }) => {
      const id = uuidv7()
      await db
        .insertInto('announcements')
        .values({ id, author_id: actor.userId, ...cols(body) })
        .execute()
      await audit(actor, {
        action: 'announcement.create',
        targetType: 'announcement',
        targetId: id,
        changes: { title: body.title },
      })
      return { id }
    },
  })
  adm('PUT /:announcementId', {
    summary: 'Change an announcement',
    policy: { admin: 'admin.announcements.manage' },
    body: ann,
    handler: async ({ actor, params, body }) => {
      const id = (params as any).announcementId
      const r = await db
        .updateTable('announcements')
        .set(cols(body))
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst()
      if (!r) throw notFound('announcement')
      await db.deleteFrom('announcement_dismissals').where('announcement_id', '=', id).execute()
      await audit(actor, {
        action: 'announcement.update',
        targetType: 'announcement',
        targetId: id,
        changes: { title: body.title },
      })
    },
  })
  adm('DELETE /:announcementId', {
    summary: 'Delete an announcement',
    policy: { admin: 'admin.announcements.manage' },
    handler: async ({ actor, params }) => {
      await db
        .deleteFrom('announcements')
        .where('id', '=', (params as any).announcementId)
        .execute()
      await audit(actor, {
        action: 'announcement.delete',
        targetType: 'announcement',
        targetId: (params as any).announcementId,
      })
    },
  })

  // ── Public status page ──────────────────────────────────────────────────
  const st = router(app, '/status', 'Status')
  st('GET /', {
    summary: 'Public status page',
    policy: { public: 'Only answers when the administrator switched it on.' },
    rate: 60,
    response: z.any(),
    handler: async () => {
      const s = await getSetting('statuspage')
      if (!s.enabled) throw notFound('status')
      const nodes = !s.showNodes
        ? []
        : await db
            .selectFrom('nodes')
            .select(['id', 'name', 'status', 'maintenance'])
            .orderBy('name')
            .execute()
      const days = nodes.length ? await uptime(null) : new Map()
      return {
        name: (await getSetting('general')).name,
        ok: nodes.every((n) => n.status === 'online' || n.maintenance),
        nodes: nodes.map((n) => ({
          name: n.name,
          online: n.status === 'online',
          maintenance: n.maintenance,
          days: days.get(n.id) ?? [],
        })),
        announcements: (await active().where('public', '=', true).execute()).map((a) => ({
          title: a.title,
          body: a.body,
          severity: a.severity,
          startsAt: a.starts_at.toISOString(),
        })),
      }
    },
  })

  // ── Tickets ─────────────────────────────────────────────────────────────
  const staff = (a: Actor) => canAdmin(a, 'admin.tickets.read')
  const manages = (a: Actor) => canAdmin(a, 'admin.tickets.manage')
  const t = router(app, '/tickets', 'Tickets')
  const sum = z.object({
    id: z.string(),
    number: z.number(),
    subject: z.string(),
    status: z.string(),
    priority: z.string(),
    category: z.object({ id: z.string(), name: z.string() }).nullable(),
    server: z.object({ id: z.string(), name: z.string() }).nullable(),
    user: z.object({ id: z.string(), username: z.string() }),
    assignee: z.object({ id: z.string(), username: z.string() }).nullable(),
    createdAt: iso,
    updatedAt: iso,
  })
  const base = () =>
    db
      .selectFrom('tickets as t')
      .innerJoin('users as u', 'u.id', 't.user_id')
      .leftJoin('users as a', 'a.id', 't.assignee_id')
      .leftJoin('ticket_categories as c', 'c.id', 't.category_id')
      .leftJoin('servers as s', 's.id', 't.server_id')
      .selectAll('t')
      .select(['u.username', 'a.username as assignee', 'c.name as category', 's.name as server'])
  const sumOf = (x: Awaited<ReturnType<ReturnType<typeof base>['execute']>>[number]) => ({
    id: x.id,
    number: Number(x.number),
    subject: x.subject,
    status: x.status,
    priority: x.priority,
    category: x.category_id ? { id: x.category_id, name: x.category! } : null,
    server: x.server_id ? { id: x.server_id, name: x.server! } : null,
    user: { id: x.user_id, username: x.username },
    assignee: x.assignee_id ? { id: x.assignee_id, username: x.assignee! } : null,
    createdAt: x.created_at,
    updatedAt: x.updated_at,
  })
  const find = async (a: Actor, id: string) => {
    const x = await base().where('t.id', '=', id).executeTakeFirst()
    if (!x || (x.user_id !== a.userId && !staff(a))) throw notFound('ticket')
    return x
  }
  const files = z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        mime: z.string().max(100),
        data: z.base64().max(7_000_000),
      }),
    )
    .max(5)
    .default([])
  async function post(
    trx: typeof db,
    ticketId: string,
    a: Actor,
    body: string,
    internal: boolean,
    isStaff: boolean,
    att: z.output<typeof files>,
  ) {
    const id = uuidv7()
    await trx
      .insertInto('ticket_messages')
      .values({ id, ticket_id: ticketId, author_id: a.userId, body, internal, staff: isStaff })
      .execute()
    const ids: string[] = []
    for (const f of att) {
      const data = Buffer.from(f.data, 'base64')
      await trx
        .insertInto('ticket_attachments')
        .values({
          id: ids[ids.push(uuidv7()) - 1]!,
          message_id: id,
          name: f.name,
          mime: f.mime,
          size: data.length,
          data,
        })
        .execute()
    }
    return { id, ids }
  }
  /** Runs after the answer, so that sending does not wait for it. */
  const checkFiles = (ticketId: string, ids: string[]) =>
    void (async () => {
      for (const f of ids) await scanAttachment(f)
      if (ids.length) changed(ticketId)
    })().catch((err) => log.warn({ err, ticketId }, 'could not check the files of a ticket'))
  const enabled = async () => {
    if ((await getSetting('features')).tickets === false) throw new ApiError(403, 'feature_disabled')
  }
  t('GET /', {
    summary: 'Tickets',
    policy: { user: true },
    query: pageQuery.extend({
      scope: z.enum(['mine', 'all']).default('mine'),
      status: z.enum(['open', 'answered', 'waiting', 'closed']).optional(),
      assignee: z.string().optional(),
    }),
    response: page(sum),
    handler: async ({ actor, query: q }) => {
      const all = q.scope === 'all' && staff(actor)
      const rows = await base()
        .$if(!all, (x) => x.where('t.user_id', '=', actor.userId))
        .$if(!!q.status, (x) => x.where('t.status', '=', q.status!))
        .$if(all && q.assignee === 'me', (x) => x.where('t.assignee_id', '=', actor.userId))
        .$if(all && q.assignee === 'none', (x) => x.where('t.assignee_id', 'is', null))
        .$if(!!q.search, (x) =>
          x.where((e) =>
            e.or([
              e('t.subject', 'ilike', like(q.search!)),
              e('u.username', 'ilike', like(q.search!)),
              ...(/^#?\d{1,12}$/.test(q.search!)
                ? [e('t.number', '=', Number(q.search!.replace('#', '')) as any)]
                : []),
            ]),
          ),
        )
        .$if(!!q.cursor, (x) => x.where('t.updated_at', '<', new Date(q.cursor!)))
        .orderBy('t.updated_at', 'desc')
        .limit(q.limit + 1)
        .execute()
      const p = paginate(rows, q.limit, (r) => r.updated_at.toISOString())
      return { items: p.items.map(sumOf), nextCursor: p.nextCursor }
    },
  })
  t('POST /', {
    summary: 'Open a ticket',
    policy: { user: true },
    rate: 10,
    bodyLimit: 40_000_000,
    status: 201,
    body: z.object({
      subject: z.string().trim().min(3).max(150),
      body: z.string().trim().min(1).max(20_000),
      categoryId: z.uuid().nullable().default(null),
      serverId: z.uuid().nullable().default(null),
      priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
      attachments: files,
    }),
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body: b }) => {
      await enabled()
      if (b.serverId) await requireServer(actor, b.serverId)
      const id = uuidv7()
      const r = await db.transaction().execute(async (trx) => {
        const x = await trx
          .insertInto('tickets')
          .values({
            id,
            user_id: actor.userId,
            subject: b.subject,
            category_id: b.categoryId,
            server_id: b.serverId,
            priority: b.priority,
          })
          .returning('number')
          .executeTakeFirstOrThrow()
        const m = await post(trx as any, id, actor, b.body, false, false, b.attachments)
        return { ...x, files: m.ids }
      })
      checkFiles(id, r.files)
      await audit(actor, {
        action: 'ticket.create',
        targetType: 'ticket',
        targetId: id,
        serverId: b.serverId,
        changes: { subject: b.subject },
      })
      await notifyAdmins('admin.tickets.read', {
        kind: 'ticket.new',
        params: { subject: b.subject, author: actor.username, number: String(r.number) },
        link: `/tickets/${id}`,
      })
      await emitWebhook('ticket.created', {
        ticket: { id, number: String(r.number), subject: b.subject, userId: actor.userId },
      })
      return { id }
    },
  })
  const msg = z.object({
    id: z.string(),
    author: z.object({ id: z.string(), username: z.string() }).nullable(),
    body: z.string(),
    internal: z.boolean(),
    staff: z.boolean(),
    createdAt: iso,
    attachments: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        mime: z.string(),
        size: z.number(),
        /** Only for support. Null: not checked yet. */
        scan: attachmentScan.nullable().optional(),
      }),
    ),
  })
  const grant = z.object({
    id: z.string(),
    serverId: z.string(),
    server: z.string(),
    permissions: z.array(z.string()),
    expiresAt: iso,
  })
  t('GET /:ticketId', {
    summary: 'A ticket with its messages',
    policy: { user: true },
    response: sum.extend({ messages: z.array(msg), grants: z.array(grant) }),
    handler: async ({ actor, params }) => {
      const x = await find(actor, (params as any).ticketId)
      const m = await db
        .selectFrom('ticket_messages as m')
        .leftJoin('users as u', 'u.id', 'm.author_id')
        .selectAll('m')
        .select([
          'u.username',
          sql<
            any[]
          >`coalesce((select json_agg(json_build_object('id', id, 'name', name, 'mime', mime, 'size', size, 'scan', scan)) from ticket_attachments where message_id = m.id), '[]')`.as(
            'files',
          ),
        ])
        .where('ticket_id', '=', x.id)
        .$if(!staff(actor), (q) => q.where('internal', '=', false))
        .orderBy('m.id')
        .execute()
      const g = await db
        .selectFrom('support_grants')
        .innerJoin('servers', 'servers.id', 'support_grants.server_id')
        .selectAll('support_grants')
        .select('servers.name')
        .where('servers.deleted_at', 'is', null)
        .where('ticket_id', '=', x.id)
        .where('expires_at', '>', new Date())
        .execute()
      return {
        ...sumOf(x),
        messages: m.map((r) => ({
          id: r.id,
          author: r.author_id ? { id: r.author_id, username: r.username! } : null,
          body: r.body,
          internal: r.internal,
          staff: r.staff,
          createdAt: r.created_at,
          attachments: staff(actor) ? r.files : r.files.map(({ scan: _, ...f }) => f),
        })),
        grants: g.map((r) => ({
          id: r.id,
          serverId: r.server_id,
          server: r.name,
          permissions: r.permissions,
          expiresAt: r.expires_at,
        })),
      }
    },
  })
  t('POST /:ticketId/messages', {
    summary: 'Reply, or leave an internal note',
    policy: { user: true },
    rate: 30,
    bodyLimit: 40_000_000,
    status: 201,
    body: z.object({
      body: z.string().trim().min(1).max(20_000),
      internal: z.boolean().default(false),
      attachments: files,
    }),
    response: z.object({ id: z.string() }),
    handler: async ({ actor, params, body: b }) => {
      const x = await find(actor, (params as any).ticketId)
      const isStaff = x.user_id !== actor.userId
      if (isStaff && !manages(actor))
        throw new ApiError(403, 'forbidden', { permission: 'admin.tickets.manage' })
      if (b.internal && !manages(actor))
        throw new ApiError(403, 'forbidden', { permission: 'admin.tickets.manage' })
      const { id, ids } = await db.transaction().execute(async (trx) => {
        const r = await post(trx as any, x.id, actor, b.body, b.internal, isStaff, b.attachments)
        if (!b.internal)
          await trx
            .updateTable('tickets')
            .set({ status: isStaff ? 'answered' : 'waiting', closed_at: null })
            .where('id', '=', x.id)
            .execute()
        return r
      })
      checkFiles(x.id, ids)
      const note = {
        kind: 'ticket.reply' as const,
        params: { subject: x.subject, author: actor.username, number: String(x.number) },
        link: `/tickets/${x.id}`,
      }
      if (b.internal) {
        if (x.assignee_id && x.assignee_id !== actor.userId) await notifyUsers([x.assignee_id], note)
      } else if (isStaff) await notifyUsers([x.user_id], note)
      else if (x.assignee_id) await notifyUsers([x.assignee_id], note)
      else await notifyAdmins('admin.tickets.manage', note)
      if (!b.internal)
        await emitWebhook('ticket.reply', {
          ticket: { id: x.id, number: String(x.number), subject: x.subject },
          staff: isStaff,
        })
      changed(x.id, b.internal ? x.assignee_id : x.user_id, x.assignee_id)
      return { id }
    },
  })
  t('PATCH /:ticketId', {
    summary: 'Close, reopen, assign or prioritize',
    policy: { user: true },
    body: z.object({
      status: z.enum(['open', 'closed']).optional(),
      priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
      categoryId: z.uuid().nullable().optional(),
      assigneeId: z.uuid().nullable().optional(),
    }),
    handler: async ({ actor, params, body: b }) => {
      const x = await find(actor, (params as any).ticketId)
      if (
        !manages(actor) &&
        (x.user_id !== actor.userId || b.priority || b.categoryId !== undefined || b.assigneeId !== undefined)
      )
        throw new ApiError(403, 'forbidden', { permission: 'admin.tickets.manage' })
      await db
        .updateTable('tickets')
        .set({
          id: x.id,
          status: b.status,
          closed_at: b.status === 'closed' ? new Date() : b.status ? null : undefined,
          priority: b.priority,
          category_id: b.categoryId,
          assignee_id: b.assigneeId,
        })
        .where('id', '=', x.id)
        .execute()
      if (b.status === 'closed') await db.deleteFrom('support_grants').where('ticket_id', '=', x.id).execute()
      await audit(actor, {
        action: 'ticket.update',
        targetType: 'ticket',
        targetId: x.id,
        serverId: x.server_id,
        changes: b,
      })
      changed(x.id, x.user_id, x.assignee_id)
    },
  })
  t('POST /:ticketId/access', {
    summary: 'Give support staff access to one of your servers for a while',
    policy: { user: true },
    status: 201,
    body: z.object({
      serverId: z.uuid(),
      permissions: z.array(z.string()).min(1).max(100),
      hours: z.number().int().min(1).max(168).default(24),
    }),
    response: z.object({ id: z.string() }),
    handler: async ({ actor, params, body: b }) => {
      const x = await find(actor, (params as any).ticketId)
      if (x.user_id !== actor.userId) throw new ApiError(403, 'forbidden')
      const a = await requireServer(actor, b.serverId, 'server.users.manage')
      const permissions = expandPermissions(b.permissions).filter(
        (p) => allServerPermissions.includes(p as any) && a.permissions.has(p as any),
      )
      if (!permissions.length) throw invalid('permissions_required')
      const id = uuidv7()
      await db
        .insertInto('support_grants')
        .values({
          id,
          ticket_id: x.id,
          server_id: a.server.id,
          permissions,
          granted_by: actor.userId,
          expires_at: new Date(Date.now() + b.hours * 3_600_000),
        })
        .execute()
      await audit(actor, {
        action: 'server.support.grant',
        targetType: 'ticket',
        targetId: x.id,
        serverId: a.server.id,
        changes: { permissions, hours: b.hours },
      })
      return { id }
    },
  })
  t('DELETE /:ticketId/access/:grantId', {
    summary: 'End support access',
    policy: { user: true },
    handler: async ({ actor, params }) => {
      const x = await find(actor, (params as any).ticketId)
      const g = await db
        .deleteFrom('support_grants')
        .where('id', '=', (params as any).grantId)
        .where('ticket_id', '=', x.id)
        .returning('server_id')
        .executeTakeFirst()
      if (g)
        await audit(actor, {
          action: 'server.support.revoke',
          targetType: 'ticket',
          targetId: x.id,
          serverId: g.server_id,
        })
    },
  })
  t('GET /:ticketId/attachments/:attachmentId', {
    summary: 'Download an attachment',
    policy: { user: true },
    raw: true,
    handler: async ({ actor, params, reply }) => {
      const x = await find(actor, (params as any).ticketId)
      const f = await db
        .selectFrom('ticket_attachments as f')
        .innerJoin('ticket_messages as m', 'm.id', 'f.message_id')
        .selectAll('f')
        .select('m.internal')
        .where('f.id', '=', (params as any).attachmentId)
        .where('m.ticket_id', '=', x.id)
        .executeTakeFirst()
      if (!f || (f.internal && !staff(actor))) throw notFound('attachment')
      const image = /^image\/(png|jpeg|gif|webp)$/.test(f.mime)
      return reply
        .headers({
          'content-type': image ? f.mime : 'application/octet-stream',
          'content-disposition': `${image ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
          'content-security-policy': "sandbox; default-src 'none'",
        })
        .send(f.data)
    },
  })
  t('POST /:ticketId/attachments/:attachmentId/scan', {
    summary: 'Check an attachment for malware',
    policy: { admin: 'admin.tickets.read' },
    rate: 30,
    response: attachmentScan,
    handler: async ({ actor, params }) => {
      const x = await find(actor, (params as any).ticketId)
      const f = await db
        .selectFrom('ticket_attachments as f')
        .innerJoin('ticket_messages as m', 'm.id', 'f.message_id')
        .select('f.id')
        .where('f.id', '=', (params as any).attachmentId)
        .where('m.ticket_id', '=', x.id)
        .executeTakeFirst()
      if (!f) throw notFound('attachment')
      return scanAttachment(f.id)
    },
  })
  const cat = z.object({
    name: z.string().trim().min(1).max(60),
    description: z.string().max(300).default(''),
    position: z.number().int().default(0),
  })
  const canned = z.object({ name: z.string().trim().min(1).max(60), body: z.string().min(1).max(20_000) })
  t('GET /categories', {
    summary: 'Ticket categories',
    policy: { user: true },
    response: z.array(cat.extend({ id: z.string() })),
    handler: async () =>
      db.selectFrom('ticket_categories').selectAll().orderBy('position').orderBy('name').execute(),
  })
  const ta = router(app, '/admin/tickets', 'Tickets')
  ta('PUT /categories', {
    summary: 'Replace ticket categories',
    policy: { admin: 'admin.tickets.manage' },
    body: z.object({ categories: z.array(cat.extend({ id: z.uuid().optional() })).max(100) }),
    handler: async ({ actor, body }) => {
      await db
        .transaction()
        .execute(async (trx) => {
          const keep = body.categories.flatMap((c) => (c.id ? [c.id] : []))
          await trx
            .deleteFrom('ticket_categories')
            .$if(keep.length > 0, (q) => q.where('id', 'not in', keep))
            .execute()
          for (const [position, c] of body.categories.entries()) {
            const v = { name: c.name, description: c.description, position }
            await trx
              .insertInto('ticket_categories')
              .values({ id: c.id ?? uuidv7(), ...v })
              .onConflict((o) => o.column('id').doUpdateSet(v))
              .execute()
          }
        })
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, {
        action: 'ticket.categories',
        changes: { names: body.categories.map((c) => c.name) },
      })
    },
  })
  ta('GET /replies', {
    summary: 'Canned replies',
    policy: { admin: 'admin.tickets.read' },
    response: z.array(canned.extend({ id: z.string() })),
    handler: async () => db.selectFrom('canned_replies').selectAll().orderBy('name').execute(),
  })
  ta('PUT /replies', {
    summary: 'Replace canned replies',
    policy: { admin: 'admin.tickets.manage' },
    body: z.object({ replies: z.array(canned).max(200) }),
    handler: async ({ body }) => {
      await db
        .transaction()
        .execute(async (trx) => {
          await trx.deleteFrom('canned_replies').execute()
          if (body.replies.length)
            await trx
              .insertInto('canned_replies')
              .values(body.replies.map((r) => ({ id: uuidv7(), ...r })))
              .execute()
        })
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
    },
  })
  ta('GET /staff', {
    summary: 'People who can be assigned',
    policy: { admin: 'admin.tickets.read' },
    response: z.array(z.object({ id: z.string(), username: z.string() })),
    handler: async () =>
      db
        .selectFrom('users')
        .innerJoin('user_roles', 'user_id', 'users.id')
        .innerJoin('roles', 'roles.id', 'role_id')
        .select(['users.id', 'users.username'])
        .distinct()
        .where((e) => e(e.val('admin.tickets.manage'), '=', e.fn.any('roles.permissions')))
        .execute(),
  })
  void serverAccess
}
defineCron('support-cleanup', '55 3 * * *', async () => {
  await db.deleteFrom('support_grants').where('expires_at', '<', new Date()).execute()
  await db.deleteFrom('console_shares').where('expires_at', '<', new Date()).execute()
})

/** Anyone may open the status page, so the long calculation behind it runs once a minute at most. */
const uptime = cached(60_000, (_: null) =>
  sql<any>`with e as (select node_id, status, at, lead(at, 1, now()) over (partition by node_id order by at) as til from node_events),
        d as (select generate_series(current_date - 89, current_date, '1 day')::timestamptz as day)
        select n.id, (select json_agg(json_build_object('day', d.day::date, 'uptime', (select (100 * sum(extract(epoch from least(til, d.day + interval '1 day') - greatest(at, d.day))) filter (where status = 'online') / nullif(sum(extract(epoch from least(til, d.day + interval '1 day') - greatest(at, d.day))), 0))::float8 from e where e.node_id = n.id and til > d.day and at < d.day + interval '1 day')) order by d.day) from d) as days from nodes n`
    .execute(db)
    .then(
      (r) => new Map<string, { day: string; uptime: number | null }[]>(r.rows.map((n) => [n.id, n.days])),
    ),
)

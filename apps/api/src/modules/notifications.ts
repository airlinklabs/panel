import { changeOf } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { bus } from '../core/bus.ts'
import { cached } from '../core/cached.ts'
import { encrypt, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, isUnique, notFound } from '../core/errors.ts'
import { isOnline } from '../core/gateway.ts'
import { iso, page, pageQuery, paginate, router } from '../core/http.ts'
import { defineCron } from '../core/jobs.ts'
import {
  channelContext,
  type Note,
  notificationKinds,
  notifyAdmins,
  notifyUsers,
  sendChannel,
  serverAudience,
  vapid,
} from '../core/notify.ts'
import { nodeScope } from '../core/policy.ts'
import { getSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'

// ── What people hear about ────────────────────────────────────────────────
bus.on('server.crash', async (e) => {
  const a = await serverAudience(e.serverId, 'server.console.read')
  await notifyUsers(a.users, {
    kind: 'server.crash',
    severity: 'warning',
    params: { server: a.name, reason: String(e.detail?.reason ?? e.detail?.code ?? '') },
    link: `/servers/${e.serverId}/console`,
  })
})
bus.on('job.finished', async (e) => {
  if (!e.serverId || e.status === 'cancelled') return
  if (e.type === 'server.install') {
    const a = await serverAudience(e.serverId, 'server.settings.reinstall')
    if (e.status === 'succeeded')
      await notifyUsers(a.users, {
        kind: 'server.installed',
        severity: 'success',
        params: { server: a.name },
        link: `/servers/${e.serverId}`,
      })
  }
  if (e.type === 'backup.create') {
    const a = await serverAudience(e.serverId, 'server.backups.read')
    const j = await db.selectFrom('jobs').select('error_message').where('id', '=', e.jobId).executeTakeFirst()
    const ok = e.status === 'succeeded'
    if (!ok)
      await notifyUsers(a.users, {
        kind: 'backup.failed',
        severity: 'warning',
        params: { server: a.name, reason: j?.error_message ?? '' },
        link: `/servers/${e.serverId}/backups`,
      })
  }
})
bus.on('audit', async (e) => {
  if (e.action === 'server.suspend' && e.serverId) {
    const a = await serverAudience(e.serverId, 'server.settings.update')
    await notifyUsers(a.users, {
      kind: 'server.suspended',
      severity: 'warning',
      params: { server: a.name, reason: String((e.changes as any)?.reason ?? '') },
      link: `/servers/${e.serverId}`,
    })
  }
})

// ── Alerts ────────────────────────────────────────────────────────────────
export const alertMetrics = [
  'node_offline',
  'node_disk',
  'node_memory',
  'node_cpu',
  'node_latency',
  'server_disk',
  'server_cpu',
  'server_network',
  'server_crashes',
  'backup_failed',
] as const
type Metric = (typeof alertMetrics)[number]
/** Sensible rules from the first start. They can be changed or switched off, but come back only if deleted from the database. */
const builtin: {
  builtin: string
  name: string
  metric: Metric
  value: number
  for_minutes: number
  severity: string
}[] = [
  {
    builtin: 'node_offline',
    name: 'Node offline',
    metric: 'node_offline',
    value: 0,
    for_minutes: 2,
    severity: 'critical',
  },
  {
    builtin: 'node_disk',
    name: 'Node disk almost full',
    metric: 'node_disk',
    value: 90,
    for_minutes: 5,
    severity: 'critical',
  },
  {
    builtin: 'node_memory',
    name: 'Node memory almost full',
    metric: 'node_memory',
    value: 95,
    for_minutes: 10,
    severity: 'warning',
  },
  {
    builtin: 'node_latency',
    name: 'High latency to node',
    metric: 'node_latency',
    value: 500,
    for_minutes: 5,
    severity: 'warning',
  },
  {
    builtin: 'backup_failed',
    name: 'Backup failed',
    metric: 'backup_failed',
    value: 0,
    for_minutes: 1440,
    severity: 'warning',
  },
  {
    builtin: 'server_disk',
    name: 'Server disk almost full',
    metric: 'server_disk',
    value: 95,
    for_minutes: 10,
    severity: 'info',
  },
  {
    builtin: 'server_crashes',
    name: 'Server crashes repeatedly',
    metric: 'server_crashes',
    value: 4,
    for_minutes: 60,
    severity: 'warning',
  },
  {
    builtin: 'abuse_cpu',
    name: 'Possible mining: full CPU use for hours without players',
    metric: 'server_cpu',
    value: 90,
    for_minutes: 180,
    severity: 'warning',
  },
  {
    builtin: 'abuse_network',
    name: 'Possible network abuse: high outgoing traffic',
    metric: 'server_network',
    value: 200,
    for_minutes: 15,
    severity: 'warning',
  },
]
interface Hit {
  id: string
  name: string
  type: 'node' | 'server'
  value: number
  detail?: string
}
type Rule = {
  metric: string
  op: string
  value: number
  for_minutes: number
  scope_type: string
  scope_id: string | null
  builtin: string | null
}
async function measure(r: Rule): Promise<Hit[]> {
  const over = r.op === '<' ? sql`<` : sql`>`
  const mins = Math.max(1, r.for_minutes)
  const nodeWhere =
    r.scope_type === 'node'
      ? sql`n.id = ${r.scope_id}`
      : r.scope_type === 'location'
        ? sql`n.location_id = ${r.scope_id}`
        : sql`true`
  const serverWhere =
    r.scope_type === 'server'
      ? sql`s.id = ${r.scope_id}`
      : sql`s.deleted_at is null and exists (select 1 from nodes n where n.id = s.node_id and ${nodeWhere})`
  const nodes = (value: ReturnType<typeof sql>, where: ReturnType<typeof sql>) =>
    sql<Hit>`select n.id, n.name, 'node' as type, (${value})::float8 as value from nodes n where ${nodeWhere} and ${where}`
      .execute(db)
      .then((x) => x.rows)
  const total = (k: string) => sql`nullif((n.info->>${k})::float8, 0)`
  // Every sample in the window has to be over the limit, and the window has to be covered.
  const window = (kind: 'node' | 'server', value: ReturnType<typeof sql>, extra = sql`true`) =>
    kind === 'node'
      ? sql<Hit>`select n.id, n.name, 'node' as type, min(x.v)::float8 as value from nodes n join lateral (select ${value} as v, at from metrics_raw m where m.subject_id = n.id and at > now() - ${mins} * interval '1 minute') x on true where ${nodeWhere} and n.status = 'online' group by n.id having bool_and(x.v ${over} ${r.value}) and count(*) >= ${Math.max(1, Math.floor(mins * 1.2))}`
          .execute(db)
          .then((q) => q.rows)
      : sql<Hit>`select s.id, s.name, 'server' as type, min(x.v)::float8 as value from servers s join lateral (select ${value} as v, players from metrics_raw m where m.subject_id = s.id and at > now() - ${mins} * interval '1 minute') x on true where ${serverWhere} group by s.id having bool_and(x.v ${over} ${r.value}) and count(*) >= ${Math.max(1, Math.floor(mins * 1.2))} and ${extra}`
          .execute(db)
          .then((q) => q.rows)
  switch (r.metric as Metric) {
    case 'node_offline':
      return nodes(
        sql`extract(epoch from now() - n.last_seen_at) / 60`,
        sql`n.status <> 'online' and n.last_seen_at < now() - ${mins} * interval '1 minute' and not n.maintenance`,
      )
    case 'node_latency':
      return nodes(sql`n.latency_ms`, sql`n.status = 'online' and n.latency_ms ${over} ${r.value}`)
    case 'node_disk':
      return window('node', sql`m.disk * 100 / ${total('diskTotal')}`)
    case 'node_memory':
      return window('node', sql`m.mem * 100 / ${total('memoryTotal')}`)
    case 'node_cpu':
      return window('node', sql`m.cpu`)
    case 'server_disk':
      return window('server', sql`m.disk * 100 / nullif((s.limits->>'disk')::float8, 0)`)
    // Compared with the limit of the server, or with one core when it has none.
    case 'server_cpu':
      return window(
        'server',
        sql`m.cpu * 100 / greatest(coalesce(nullif((s.limits->>'cpu')::float8, 0), 100), 1)`,
        r.builtin === 'abuse_cpu' ? sql`coalesce(max(x.players), 0) = 0` : undefined,
      )
    case 'server_network':
      return window('server', sql`m.net_tx * 8 / 1000000.0`)
    case 'server_crashes':
      return sql<Hit>`select s.id, s.name, 'server' as type, count(*)::float8 as value from servers s join audit_log a on a.server_id = s.id and a.action = 'server.crash' and a.at > now() - ${mins} * interval '1 minute' where ${serverWhere} group by s.id having count(*) ${over} ${r.value}`
        .execute(db)
        .then((q) => q.rows)
    case 'backup_failed':
      return sql<Hit>`select s.id, s.name, 'server' as type, 1::float8 as value, coalesce(j.error_message, '') as detail from servers s join lateral (select * from jobs j where j.server_id = s.id and j.type = 'backup.create' and j.status in ('succeeded', 'failed') order by j.id desc limit 1) j on j.status = 'failed' where ${serverWhere}`
        .execute(db)
        .then((q) => q.rows)
  }
}
/** Opens alerts that apply now and closes those that no longer do. */
export async function evaluateAlerts() {
  for (const r of await db.selectFrom('alert_rules').selectAll().where('enabled', '=', true).execute()) {
    const hits = new Map((await measure(r)).map((h) => [h.id, h]))
    const open = await db
      .selectFrom('alerts')
      .selectAll()
      .where('rule_id', '=', r.id)
      .where('resolved_at', 'is', null)
      .execute()
    for (const a of open) {
      const h = hits.get(a.subject_id)
      if (h) {
        hits.delete(a.subject_id)
        await db
          .updateTable('alerts')
          .set({ value: h.value, detail: h.detail ?? '' })
          .where('id', '=', a.id)
          .execute()
        continue
      }
      await db.updateTable('alerts').set({ resolved_at: new Date() }).where('id', '=', a.id).execute()
      if (a.severity !== 'info')
        await notifyAdmins('admin.alerts.manage', {
          kind: 'alert.resolved',
          severity: 'success',
          params: { rule: r.name, subject: a.subject_name },
          link: '/admin/alerts',
        })
      bus.live({ topic: 'admin', type: 'alert', data: { id: a.id } })
    }
    for (const h of hits.values()) {
      const id = uuidv7()
      const made = await db
        .insertInto('alerts')
        .values({
          id,
          rule_id: r.id,
          subject_type: h.type,
          subject_id: h.id,
          subject_name: h.name,
          severity: r.severity,
          value: h.value,
          detail: h.detail ?? '',
        })
        .onConflict((c) => c.doNothing())
        .returning('id')
        .executeTakeFirst()
      if (!made) continue
      if (r.severity !== 'info')
        await notifyAdmins('admin.alerts.manage', {
          kind: 'alert.opened',
          severity: r.severity as 'warning',
          params: { rule: r.name, subject: h.name, value: Math.round(h.value * 10) / 10 },
          link: '/admin/alerts',
        })
      bus.live({ topic: 'admin', type: 'alert', data: { id } })
    }
  }
}
defineCron('alerts', '* * * * *', evaluateAlerts)
defineCron('notification-cleanup', '40 3 * * *', async () => {
  await sql`delete from notifications where created_at < now() - interval '90 days'`.execute(db)
  await sql`delete from alerts where resolved_at < now() - interval '90 days'`.execute(db)
  await sql`delete from webhook_deliveries where created_at < now() - interval '30 days'`.execute(db)
})
bus.on('node.status', async (e) => {
  await db
    .insertInto('node_events')
    .values({ node_id: e.nodeId, status: e.status })
    .onConflict((c) => c.doNothing())
    .execute()
})

export default function notifications(app: FastifyInstance) {
  const me = router(app, '/notifications', 'Notifications')
  const item = z.object({
    id: z.string(),
    kind: z.string(),
    severity: z.string(),
    params: z.record(z.string(), z.any()),
    link: z.string().nullable(),
    readAt: iso.nullable(),
    createdAt: iso,
  })
  me('GET /', {
    summary: 'Your notifications',
    policy: { user: true },
    query: pageQuery.extend({ unread: z.stringbool().default(false) }),
    response: page(item).extend({ unread: z.number() }),
    handler: async ({ actor, query: q }) => {
      const rows = await db
        .selectFrom('notifications')
        .selectAll()
        .where('user_id', '=', actor.userId)
        .$if(q.unread, (x) => x.where('read_at', 'is', null))
        .$if(!!q.cursor, (x) => x.where('id', '<', q.cursor!))
        .orderBy('id', 'desc')
        .limit(q.limit + 1)
        .execute()
      const n = await db
        .selectFrom('notifications')
        .select((e) => e.fn.countAll<number>().as('n'))
        .where('user_id', '=', actor.userId)
        .where('read_at', 'is', null)
        .executeTakeFirstOrThrow()
      const p = paginate(rows, q.limit, (r) => r.id)
      return {
        items: p.items.map((r) => ({
          id: r.id,
          kind: r.kind,
          severity: r.severity,
          params: r.params as any,
          link: r.link,
          readAt: r.read_at,
          createdAt: r.created_at,
        })),
        nextCursor: p.nextCursor,
        unread: Number(n.n),
      }
    },
  })
  me('POST /read', {
    summary: 'Mark as read. Without ids, all of them.',
    policy: { user: true },
    body: z.object({ ids: z.array(z.uuid()).max(500).optional() }),
    handler: async ({ actor, body }) => {
      await db
        .updateTable('notifications')
        .set({ read_at: new Date() })
        .where('user_id', '=', actor.userId)
        .where('read_at', 'is', null)
        .$if(!!body.ids?.length, (q) => q.where('id', 'in', body.ids!))
        .execute()
    },
  })
  me('DELETE /', {
    summary: 'Remove your notifications, up to and including one of them',
    policy: { user: true },
    // Something that arrived in the meantime was not seen yet, so it stays.
    query: z.object({ upTo: z.uuid() }),
    handler: async ({ actor, query }) => {
      await db
        .deleteFrom('notifications')
        .where('user_id', '=', actor.userId)
        .where('id', '<=', query.upTo)
        .execute()
    },
  })
  me('GET /push-key', {
    summary: 'Public key for browser push',
    policy: { user: true },
    response: z.object({ key: z.string() }),
    handler: async () => ({ key: (await vapid()).publicKey }),
  })

  // ── Channels, for one person or for the whole installation ──────────────
  const kindList = z.array(z.enum(notificationKinds)).max(50).default([])
  const conf = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('email'), config: z.object({ address: z.email().optional() }).prefault({}) }),
    z.object({
      kind: z.literal('discord'),
      config: z.object({
        url: z.url({ protocol: /^https$/, hostname: /^((ptb|canary)\.)?discord(app)?\.com$/ }),
      }),
    }),
    z.object({ kind: z.literal('webhook'), config: z.object({ url: z.url({ protocol: /^https?$/ }) }) }),
    z.object({
      kind: z.literal('push'),
      config: z.object({
        subscription: z.object({
          endpoint: z.url({ protocol: /^https$/ }),
          keys: z.object({ p256dh: z.string(), auth: z.string() }),
        }),
      }),
    }),
  ])
  const chan = z.object({
    id: z.string(),
    kind: z.string(),
    name: z.string(),
    kinds: z.array(z.string()),
    enabled: z.boolean(),
    lastError: z.string().nullable(),
  })
  for (const [prefix, global] of [
    ['/notifications/channels', false],
    ['/admin/notification-channels', true],
  ] as const) {
    const r = router(app, prefix, 'Notifications')
    const policy = global ? ({ admin: 'admin.alerts.manage' } as const) : ({ user: true } as const)
    const own = (userId: string) => (global ? null : userId)
    const find = async (userId: string, id: string) =>
      (await db
        .selectFrom('notification_channels')
        .selectAll()
        .where('id', '=', id)
        .where('user_id', global ? 'is' : '=', own(userId) as any)
        .executeTakeFirst()) ??
      (() => {
        throw notFound('channel')
      })()
    r('GET /', {
      summary: 'List notification channels',
      policy,
      response: z.array(chan),
      handler: async ({ actor }: any) =>
        (
          await db
            .selectFrom('notification_channels')
            .selectAll()
            .where('user_id', global ? 'is' : '=', own(actor.userId) as any)
            .orderBy('created_at')
            .execute()
        ).map((c) => ({
          id: c.id,
          kind: c.kind,
          name: c.name,
          kinds: c.kinds,
          enabled: c.enabled,
          lastError: c.last_error,
        })),
    })
    r('POST /', {
      summary: 'Add a notification channel',
      policy,
      status: 201,
      body: z.object({ name: z.string().trim().min(1).max(60), kinds: kindList, channel: conf }),
      response: z.object({ id: z.string() }),
      handler: async ({ actor, body: b }: any) => {
        const id = uuidv7()
        if (b.channel.kind === 'email' && global && !b.channel.config.address)
          throw new ApiError(422, 'address_required')
        // People may only send mail to their own address.
        if (b.channel.kind === 'email' && !global) b.channel.config = {}
        const n = await db
          .selectFrom('notification_channels')
          .select((e) => e.fn.countAll<number>().as('n'))
          .where('user_id', global ? 'is' : '=', own(actor.userId) as any)
          .executeTakeFirstOrThrow()
        if (Number(n.n) >= 20) throw conflict('channel_limit')
        await db
          .insertInto('notification_channels')
          .values({
            id,
            user_id: own(actor.userId),
            kind: b.channel.kind,
            name: b.name,
            kinds: b.kinds,
            config_enc: encrypt(JSON.stringify(b.channel.config), channelContext(id)),
          })
          .execute()
        await audit(actor, {
          action: 'notification_channel.create',
          targetType: 'notification_channel',
          targetId: id,
          changes: { name: b.name, kind: b.channel.kind },
        })
        return { id }
      },
    })
    r('PATCH /:channelId', {
      summary: 'Change a notification channel',
      policy,
      body: z.object({
        name: z.string().trim().min(1).max(60).optional(),
        kinds: kindList.optional(),
        enabled: z.boolean().optional(),
      }),
      handler: async ({ actor, params, body: b }: any) => {
        const c = await find(actor.userId, params.channelId)
        await db
          .updateTable('notification_channels')
          .set({ id: c.id, name: b.name, kinds: b.kinds, enabled: b.enabled })
          .where('id', '=', c.id)
          .execute()
      },
    })
    r('DELETE /:channelId', {
      summary: 'Delete a notification channel',
      policy,
      handler: async ({ actor, params }: any) => {
        const c = await find(actor.userId, params.channelId)
        await db.deleteFrom('notification_channels').where('id', '=', c.id).execute()
        await audit(actor, {
          action: 'notification_channel.delete',
          targetType: 'notification_channel',
          targetId: c.id,
          changes: { name: c.name },
        })
      },
    })
    r('POST /:channelId/test', {
      summary: 'Send a test notification',
      policy,
      rate: 10,
      handler: async ({ actor, params }: any) => {
        const c = await find(actor.userId, params.channelId)
        if (c.kind === 'email' && !(await getSetting('mail')).enabled) throw conflict('mail_disabled')
        try {
          await sendChannel(c.id, {
            kind: 'automation.message',
            params: { server: (await getSetting('general')).name, message: '✓' },
          })
        } catch (e) {
          throw new ApiError(502, 'delivery_failed', { message: (e as Error).message })
        }
      },
    })
  }

  // ── Alerts ──────────────────────────────────────────────────────────────
  const al = router(app, '/admin/alerts', 'Alerts')
  const alert = z.object({
    id: z.string(),
    ruleId: z.string(),
    rule: z.string(),
    metric: z.string(),
    subject: z.object({ type: z.string(), id: z.string(), name: z.string() }),
    severity: z.string(),
    value: z.number().nullable(),
    detail: z.string(),
    pinned: z.boolean(),
    acknowledgedBy: z.string().nullable(),
    acknowledgedAt: iso.nullable(),
    snoozedUntil: iso.nullable(),
    openedAt: iso,
    resolvedAt: iso.nullable(),
  })
  al('GET /', {
    summary: 'Alerts, open ones first',
    policy: { admin: 'admin.overview.read' },
    query: z.object({ open: z.stringbool().default(true) }),
    response: z.array(alert),
    handler: async ({ query }) =>
      (
        await db
          .selectFrom('alerts as a')
          .innerJoin('alert_rules as r', 'r.id', 'a.rule_id')
          .leftJoin('users as u', 'u.id', 'a.acknowledged_by')
          .selectAll('a')
          .select(['r.name as rule', 'r.metric', 'u.username'])
          .$if(query.open, (q) => q.where('resolved_at', 'is', null))
          .orderBy('pinned', 'desc')
          .orderBy(sql`resolved_at is not null`)
          .orderBy(sql`array_position(array['critical','warning','info'], a.severity)`)
          .orderBy('opened_at', 'desc')
          .limit(300)
          .execute()
      ).map((a) => ({
        id: a.id,
        ruleId: a.rule_id,
        rule: a.rule,
        metric: a.metric,
        subject: { type: a.subject_type, id: a.subject_id, name: a.subject_name },
        severity: a.severity,
        value: a.value,
        detail: a.detail,
        pinned: a.pinned,
        acknowledgedBy: a.username,
        acknowledgedAt: a.acknowledged_at,
        snoozedUntil: a.snoozed_until,
        openedAt: a.opened_at,
        resolvedAt: a.resolved_at,
      })),
  })
  al('PATCH /:alertId', {
    summary: 'Acknowledge, snooze or pin an alert',
    policy: { admin: 'admin.alerts.manage' },
    body: z.object({
      acknowledged: z.boolean().optional(),
      snoozedUntil: iso.nullable().optional(),
      pinned: z.boolean().optional(),
    }),
    handler: async ({ actor, params, body: b }) => {
      const id = (params as any).alertId
      const r = await db
        .updateTable('alerts')
        .set({
          id,
          pinned: b.pinned,
          snoozed_until: b.snoozedUntil,
          ...(b.acknowledged === undefined
            ? {}
            : {
                acknowledged_by: b.acknowledged ? actor.userId : null,
                acknowledged_at: b.acknowledged ? new Date() : null,
              }),
        })
        .where('id', '=', id)
        .returning('subject_name')
        .executeTakeFirst()
      if (!r) throw notFound('alert')
      await audit(actor, {
        action: 'alert.update',
        targetType: 'alert',
        targetId: id,
        changes: { subject: r.subject_name, ...b },
      })
      bus.live({ topic: 'admin', type: 'alert', data: { id } })
    },
  })
  const ru = router(app, '/admin/alert-rules', 'Alerts')
  const rule = z.object({
    name: z.string().trim().min(1).max(120),
    metric: z.enum(alertMetrics),
    op: z.enum(['>', '<']).default('>'),
    value: z.number().default(0),
    forMinutes: z.number().int().min(0).max(2880).default(5),
    severity: z.enum(['info', 'warning', 'critical']),
    scopeType: z.enum(['all', 'node', 'location', 'server']).default('all'),
    scopeId: z.uuid().nullable().default(null),
    enabled: z.boolean().default(true),
  })
  const cols = (b: Partial<z.output<typeof rule>>) => ({
    name: b.name,
    metric: b.metric,
    op: b.op,
    value: b.value,
    for_minutes: b.forMinutes,
    severity: b.severity,
    scope_type: b.scopeType,
    scope_id: b.scopeId,
    enabled: b.enabled,
  })
  ru('GET /', {
    summary: 'Alert rules',
    policy: { admin: 'admin.overview.read' },
    response: z.array(rule.extend({ id: z.string(), builtin: z.boolean() })),
    handler: async () =>
      (await db.selectFrom('alert_rules').selectAll().orderBy('created_at').execute()).map((r) => ({
        id: r.id,
        builtin: !!r.builtin,
        name: r.name,
        metric: r.metric as Metric,
        op: r.op as '>',
        value: r.value,
        forMinutes: r.for_minutes,
        severity: r.severity as 'info',
        scopeType: r.scope_type as 'all',
        scopeId: r.scope_id,
        enabled: r.enabled,
      })),
  })
  ru('POST /', {
    summary: 'Create an alert rule',
    policy: { admin: 'admin.alerts.manage' },
    status: 201,
    body: rule,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body }) => {
      const id = uuidv7()
      await db
        .insertInto('alert_rules')
        .values({ id, ...(cols(body) as any) })
        .execute()
      await audit(actor, {
        action: 'alert_rule.create',
        targetType: 'alert_rule',
        targetId: id,
        changes: body,
      })
      return { id }
    },
  })
  ru('PATCH /:ruleId', {
    summary: 'Change an alert rule',
    policy: { admin: 'admin.alerts.manage' },
    body: changeOf(rule),
    handler: async ({ actor, params, body, req }) => {
      const id = (params as any).ruleId
      const given = Object.fromEntries(Object.entries(body).filter(([k]) => k in (req.body as object)))
      const r = await db
        .updateTable('alert_rules')
        .set({ id, ...cols(given) })
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst()
      if (!r) throw notFound('alert_rule')
      if (body.enabled === false)
        await db
          .updateTable('alerts')
          .set({ resolved_at: new Date() })
          .where('rule_id', '=', id)
          .where('resolved_at', 'is', null)
          .execute()
      await audit(actor, {
        action: 'alert_rule.update',
        targetType: 'alert_rule',
        targetId: id,
        changes: given,
      })
    },
  })
  ru('DELETE /:ruleId', {
    summary: 'Delete an alert rule',
    policy: { admin: 'admin.alerts.manage' },
    handler: async ({ actor, params }) => {
      const id = (params as any).ruleId
      const r = await db.selectFrom('alert_rules').select('builtin').where('id', '=', id).executeTakeFirst()
      if (r?.builtin) throw conflict('builtin_rule')
      await db.deleteFrom('alert_rules').where('id', '=', id).execute()
      await audit(actor, { action: 'alert_rule.delete', targetType: 'alert_rule', targetId: id })
    },
  })
  app.addHook('onReady', async () => {
    for (const b of builtin)
      await db
        .insertInto('alert_rules')
        .values({ id: uuidv7(), ...b })
        .onConflict((c) => c.column('builtin').doNothing())
        .execute()
  })

  // ── Overview and analytics ──────────────────────────────────────────────
  const ov = router(app, '/admin', 'Overview')
  ov('GET /overview', {
    summary: 'State of the installation at a glance',
    policy: { admin: 'admin.overview.read' },
    response: z.object({
      users: z.number(),
      servers: z.record(z.string(), z.number()),
      nodes: z.object({ total: z.number(), online: z.number() }),
      players: z.number(),
      jobs: z.object({ active: z.number(), failed24h: z.number() }),
      alerts: z.object({ critical: z.number(), warning: z.number(), info: z.number() }),
      openTickets: z.number(),
      capacity: z.object({
        memory: z.object({ total: z.number(), used: z.number(), allocated: z.number() }),
        disk: z.object({ total: z.number(), used: z.number(), allocated: z.number() }),
      }),
    }),
    handler: async () => {
      const r =
        await sql<any>`select (select count(*) from users)::int as users, (select coalesce(json_object_agg(state, n), '{}') from (select state, count(*)::int n from servers where deleted_at is null group by state) x) as servers,
        (select count(*) from nodes)::int as nodes, (select count(*) from jobs where status in ('queued','waiting','running','cancelling'))::int as active, (select count(*) from jobs where status = 'failed' and finished_at > now() - interval '1 day')::int as failed,
        (select coalesce(json_object_agg(severity, n), '{}') from (select severity, count(*)::int n from alerts where resolved_at is null and (snoozed_until is null or snoozed_until < now()) group by severity) x) as alerts, (select count(*) from tickets where status in ('open', 'waiting'))::int as tickets,
        (select coalesce(sum((limits->>'memory')::float8), 0) from servers where deleted_at is null) as mem, (select coalesce(sum((limits->>'disk')::float8), 0) from servers where deleted_at is null) as disk,
        (select json_build_object('mt', coalesce(sum((info->>'memoryTotal')::float8), 0), 'mu', coalesce(sum((info->>'memoryUsed')::float8), 0), 'dt', coalesce(sum((info->>'diskTotal')::float8), 0), 'du', coalesce(sum((info->>'diskUsed')::float8), 0)) from nodes) as cap`.execute(
          db,
        )
      const x = r.rows[0]
      const { usage } = await import('./servers.ts')
      const ids = await db.selectFrom('nodes').select('id').execute()
      return {
        users: x.users,
        servers: x.servers,
        nodes: { total: x.nodes, online: ids.filter((n) => isOnline(n.id)).length },
        players: [...usage.values()].reduce((a, u) => a + (u.players ?? 0), 0),
        jobs: { active: x.active, failed24h: x.failed },
        alerts: { critical: 0, warning: 0, info: 0, ...x.alerts },
        openTickets: x.tickets,
        capacity: {
          memory: { total: x.cap.mt, used: x.cap.mu, allocated: x.mem },
          disk: { total: x.cap.dt, used: x.cap.du, allocated: x.disk },
        },
      }
    },
  })
  ov('GET /analytics', {
    summary: 'Usage, growth, uptime and forecasts from local data',
    policy: { admin: 'admin.overview.read' },
    query: z.object({ days: z.coerce.number().int().min(1).max(730).default(30) }),
    response: z.any(),
    handler: ({ query: { days } }) => analytics(days),
  })
  void nodeScope
  void isUnique
  const _n: Note | null = null
  void _n
}

/** A report reads a lot and changes slowly. */
const analytics = cached(60_000, async (days: number) => {
  const table = days <= 2 ? 'metrics_raw' : days <= 30 ? 'metrics_1h' : 'metrics_1d'
  const bucket = days <= 2 ? 900 : days <= 30 ? 14_400 : 86_400
  const q = <T>(s: ReturnType<typeof sql<T>>) => s.execute(db).then((r) => r.rows)
  const series = await q(
    sql<any>`select at, sum(cpu)::float8 as cpu, sum(mem)::float8 as mem, sum(disk)::float8 as disk, sum(players)::int as players from (select to_timestamp(floor(extract(epoch from at) / ${bucket}) * ${bucket}) as at, subject_id, avg(cpu) as cpu, avg(mem) as mem, max(disk) as disk, max(players) as players from ${sql.table(table)} where kind = 'node' and at > now() - ${days} * interval '1 day' group by 1, 2) x group by at order by at`,
  )
  const growth = await q(
    sql<any>`with c as (select greatest(created_at, now() - ${days} * interval '1 day')::date as day, 1 as u, 0 as s from users
          union all select greatest(created_at, now() - ${days} * interval '1 day')::date, 0, 1 from servers
          union all select greatest(deleted_at, now() - ${days} * interval '1 day')::date, 0, -1 from servers where deleted_at is not null)
          select * from (select d::date::text as day, (sum(coalesce(sum(u), 0)) over (order by d))::int as users, (sum(coalesce(sum(s), 0)) over (order by d))::int as servers
            from generate_series(current_date - ${days}::int, current_date, '1 day') d left join c on c.day = d::date group by d) x where day > (current_date - ${days}::int)::text order by day`,
  )
  const forecast = await q(
    sql<any>`select n.id, n.name, (n.info->>'diskTotal')::float8 as total, (n.info->>'diskUsed')::float8 as used, regr_slope(m.disk, extract(epoch from m.at) / 86400) as "perDay", count(m.*)::int as samples, extract(epoch from max(m.at) - min(m.at))::float8 as span from nodes n left join metrics_1h m on m.subject_id = n.id and m.kind = 'node' and m.at > now() - interval '30 days' group by n.id order by n.name`,
  )
  const uptime = await q(
    sql<any>`with e as (select node_id, status, at, lead(at, 1, now()) over (partition by node_id order by at) as til from node_events), w as (select node_id, status, greatest(at, now() - ${days} * interval '1 day') as a, til from e where til > now() - ${days} * interval '1 day') select n.id, n.name, (100 * sum(extract(epoch from til - a)) filter (where w.status = 'online') / nullif(sum(extract(epoch from til - a)), 0))::float8 as uptime from nodes n left join w on w.node_id = n.id group by n.id order by n.name`,
  )
  const top = await q(
    sql<any>`select s.id, s.name, m.cpu, m.mem, m.disk, m.players from servers s join (select subject_id, avg(cpu)::float8 as cpu, avg(mem)::float8 as mem, max(disk)::float8 as disk, max(players)::int as players from ${sql.table(days <= 2 ? 'metrics_1h' : 'metrics_1d')} where kind = 'server' and at > now() - ${days} * interval '1 day' group by subject_id) m on m.subject_id = s.id where s.deleted_at is null order by m.cpu desc limit 20`,
  )
  // A forecast needs at least three days of history to mean anything.
  return {
    series,
    growth,
    uptime,
    top,
    forecast: forecast.map((f) => ({
      id: f.id,
      name: f.name,
      total: f.total,
      used: f.used,
      perDay: f.perDay,
      daysLeft: f.span >= 3 * 86_400 && f.perDay > 1e6 ? Math.round((f.total - f.used) / f.perDay) : null,
    })),
  }
})

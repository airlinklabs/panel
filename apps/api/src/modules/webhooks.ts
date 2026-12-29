import { createHmac } from 'node:crypto'
import { changeOf } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { bus } from '../core/bus.ts'
import { decrypt, encrypt, randomToken, uuidv7 } from '../core/crypto.ts'
import { conflict, notFound } from '../core/errors.ts'
import { iso, page, pageQuery, paginate, router } from '../core/http.ts'
import { background, defineTask } from '../core/jobs.ts'
import { safeFetch } from '../core/net.ts'
import { db } from '../db/index.ts'

export const webhookEvents = [
  'server.created',
  'server.deleted',
  'server.installed',
  'server.state',
  'server.crash',
  'server.suspended',
  'server.unsuspended',
  'server.player',
  'backup.succeeded',
  'backup.failed',
  'user.created',
  'user.updated',
  'user.deleted',
  'node.online',
  'node.offline',
  'job.succeeded',
  'job.failed',
  'ticket.created',
  'ticket.reply',
] as const
type Event = (typeof webhookEvents)[number]
const context = (id: string) => `webhooks:secret_enc:${id}`

/** Records one delivery per interested webhook. Sending happens in the background with retries. */
export async function emitWebhook(
  event: Event,
  data: Record<string, unknown>,
  serverId: string | null = null,
) {
  const hooks = await db
    .selectFrom('webhooks')
    .select('id')
    .where('enabled', '=', true)
    .where((e) => e(e.val(event as string), '=', e.fn.any('events')))
    .where((e) => e.or([e('server_id', 'is', null), ...(serverId ? [e('server_id', '=', serverId)] : [])]))
    .execute()
  for (const h of hooks) {
    const id = uuidv7()
    await db
      .insertInto('webhook_deliveries')
      .values({
        id,
        webhook_id: h.id,
        event,
        payload: JSON.stringify({ id, event, createdAt: new Date().toISOString(), data }),
      })
      .execute()
    await background('webhook', { id }, db, { maxAttempts: 8 })
  }
}
export const signature = (secret: string, body: string, at = Math.floor(Date.now() / 1000)) =>
  `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`
defineTask('webhook', async ({ id, max = 8 }: { id: string; max?: number }) => {
  const d = await db
    .selectFrom('webhook_deliveries as d')
    .innerJoin('webhooks as w', 'w.id', 'd.webhook_id')
    .selectAll('d')
    .select(['w.url', 'w.secret_enc', 'w.enabled', 'w.server_id', 'w.failures'])
    .where('d.id', '=', id)
    .executeTakeFirst()
  if (!d || d.status === 'succeeded' || !d.enabled) return
  const body = JSON.stringify(d.payload)
  let error: string | null = null
  let status: number | null = null
  let text = ''
  try {
    // Webhooks for the whole installation are set up by administrators and may reach internal systems. Others may not.
    const r = await safeFetch(d.url, {
      method: 'POST',
      body,
      timeout: 10_000,
      maxBytes: 100_000,
      redirects: 0,
      allowPrivate: d.server_id === null,
      headers: {
        'content-type': 'application/json',
        'airlink-event': d.event,
        'airlink-delivery': d.id,
        'airlink-signature': signature(decrypt(d.secret_enc, context(d.webhook_id)), body),
      },
    })
    status = r.status
    text = r.text().slice(0, 2000)
    if (status >= 300) error = `HTTP ${status}`
  } catch (e) {
    error = (e as Error).message
  }
  const attempts = d.attempts + 1
  await db
    .updateTable('webhook_deliveries')
    .set({
      attempts,
      response_status: status,
      response_body: text.replaceAll('\0', ''),
      error,
      status: error ? (attempts >= max ? 'failed' : 'pending') : 'succeeded',
      finished_at: error && attempts < max ? null : new Date(),
    })
    .where('id', '=', id)
    .execute()
  if (!error) {
    if (d.failures)
      await db.updateTable('webhooks').set({ failures: 0 }).where('id', '=', d.webhook_id).execute()
    return
  }
  if (attempts >= 8)
    await db
      .updateTable('webhooks')
      .set({
        failures: sql`failures + 1`,
        enabled: sql`failures < 9`,
        disabled_reason: sql`case when failures >= 9 then ${error} else null end`,
      })
      .where('id', '=', d.webhook_id)
      .execute()
  if (attempts < max) throw new Error(error)
})

const server = async (id: string) => {
  const s = await db
    .selectFrom('servers')
    .select(['id', 'name', 'owner_id', 'node_id', 'state', 'external_id'])
    .where('id', '=', id)
    .executeTakeFirst()
  return s
    ? {
        id: s.id,
        name: s.name,
        ownerId: s.owner_id,
        nodeId: s.node_id,
        state: s.state,
        externalId: s.external_id,
      }
    : { id }
}
bus.on('server.created', async (e) =>
  emitWebhook('server.created', { server: await server(e.serverId) }, e.serverId),
)
bus.on('server.deleted', (e) => emitWebhook('server.deleted', { server: { id: e.serverId } }, null))
bus.on('server.state', async (e) =>
  emitWebhook(
    'server.state',
    { server: await server(e.serverId), state: e.state, previous: e.previous },
    e.serverId,
  ),
)
bus.on('server.crash', async (e) =>
  emitWebhook('server.crash', { server: await server(e.serverId), detail: e.detail }, e.serverId),
)
bus.on('server.player', async (e) =>
  emitWebhook(
    'server.player',
    { server: await server(e.serverId), kind: e.kind, player: e.player },
    e.serverId,
  ),
)
bus.on('node.status', async (e) => {
  const n = await db.selectFrom('nodes').select(['id', 'name']).where('id', '=', e.nodeId).executeTakeFirst()
  await emitWebhook(`node.${e.status}`, { node: n ?? { id: e.nodeId } })
})
bus.on('job.finished', async (e) => {
  if (e.status === 'cancelled') return
  const s = e.serverId ? await server(e.serverId) : null
  const ok = e.status === 'succeeded'
  await emitWebhook(
    ok ? 'job.succeeded' : 'job.failed',
    { job: { id: e.jobId, type: e.type }, server: s },
    e.serverId,
  )
  if (e.type === 'backup.create')
    await emitWebhook(ok ? 'backup.succeeded' : 'backup.failed', { server: s, jobId: e.jobId }, e.serverId)
  if (e.type === 'server.install' && ok) await emitWebhook('server.installed', { server: s }, e.serverId)
})
const fromAudit: Record<string, Event> = {
  'server.suspend': 'server.suspended',
  'server.unsuspend': 'server.unsuspended',
  'user.create': 'user.created',
  'user.update': 'user.updated',
  'user.delete': 'user.deleted',
}
bus.on('audit', async (e) => {
  const name = fromAudit[e.action]
  if (name)
    await emitWebhook(
      name,
      name.startsWith('server')
        ? { server: await server(e.serverId!), changes: e.changes }
        : { user: { id: e.targetId }, changes: e.changes },
      e.serverId,
    )
})

export default function webhooks(app: FastifyInstance) {
  const view = z.object({
    id: z.string(),
    name: z.string(),
    url: z.string(),
    events: z.array(z.string()),
    enabled: z.boolean(),
    failures: z.number(),
    disabledReason: z.string().nullable(),
    createdAt: iso,
  })
  const body = z.object({
    name: z.string().trim().min(1).max(60),
    url: z.url({ protocol: /^https?$/ }).max(2000),
    events: z.array(z.enum(webhookEvents)).min(1),
    enabled: z.boolean().default(true),
  })
  const delivery = z.object({
    id: z.string(),
    event: z.string(),
    status: z.string(),
    attempts: z.number(),
    responseStatus: z.number().nullable(),
    responseBody: z.string().nullable(),
    error: z.string().nullable(),
    payload: z.any(),
    createdAt: iso,
    finishedAt: iso.nullable(),
  })
  const serverEvents = new Set(
    webhookEvents.filter(
      (e) => /^(server|backup|job)\./.test(e) && e !== 'server.created' && e !== 'server.deleted',
    ),
  )
  for (const [prefix, onServer] of [
    ['/admin/webhooks', false],
    ['/servers/:serverId/webhooks', true],
  ] as const) {
    const r = router(app, prefix, 'Webhooks')
    const policy: any = onServer ? { server: 'server.settings.update' } : { admin: 'admin.settings.manage' }
    const scope = (c: any): string | null => (onServer ? c.access.server.id : null)
    const find = async (c: any) =>
      (await db
        .selectFrom('webhooks')
        .selectAll()
        .where('id', '=', c.params.webhookId)
        .where('server_id', onServer ? '=' : 'is', scope(c) as any)
        .executeTakeFirst()) ??
      (() => {
        throw notFound('webhook')
      })()
    const allowedEvents = (e: string[]) => {
      if (onServer && e.some((x) => !serverEvents.has(x as Event))) throw conflict('event_not_available')
    }
    r('GET /', {
      summary: 'List webhooks',
      policy,
      response: z.object({ items: z.array(view), events: z.array(z.string()) }),
      handler: async (c: any) => ({
        items: (
          await db
            .selectFrom('webhooks')
            .selectAll()
            .where('server_id', onServer ? '=' : 'is', scope(c) as any)
            .orderBy('created_at')
            .execute()
        ).map((w) => ({
          id: w.id,
          name: w.name,
          url: w.url,
          events: w.events,
          enabled: w.enabled,
          failures: w.failures,
          disabledReason: w.disabled_reason,
          createdAt: w.created_at,
        })),
        events: onServer ? [...serverEvents] : [...webhookEvents],
      }),
    })
    r('POST /', {
      summary: 'Create a webhook. The signing secret is shown once.',
      policy,
      secret: true,
      status: 201,
      body,
      response: z.object({ id: z.string(), secret: z.string() }),
      handler: async (c: any) => {
        allowedEvents(c.body.events)
        const id = uuidv7()
        const secret = `whsec_${randomToken(24)}`
        await db
          .insertInto('webhooks')
          .values({
            id,
            user_id: c.actor.userId,
            server_id: scope(c),
            name: c.body.name,
            url: c.body.url,
            events: c.body.events,
            enabled: c.body.enabled,
            secret_enc: encrypt(secret, context(id)),
          })
          .execute()
        await audit(c.actor, {
          action: 'webhook.create',
          targetType: 'webhook',
          targetId: id,
          serverId: scope(c),
          changes: { name: c.body.name, events: c.body.events },
        })
        return { id, secret }
      },
    })
    r('PATCH /:webhookId', {
      summary: 'Change a webhook',
      policy,
      body: changeOf(body),
      handler: async (c: any) => {
        const w = await find(c)
        if (c.body.events) allowedEvents(c.body.events)
        const given = Object.fromEntries(Object.entries(c.body).filter(([k]) => k in c.req.body))
        await db
          .updateTable('webhooks')
          .set({ id: w.id, ...given, ...(given.enabled ? { failures: 0, disabled_reason: null } : {}) })
          .where('id', '=', w.id)
          .execute()
        await audit(c.actor, {
          action: 'webhook.update',
          targetType: 'webhook',
          targetId: w.id,
          serverId: scope(c),
          changes: given,
        })
      },
    })
    r('DELETE /:webhookId', {
      summary: 'Delete a webhook',
      policy,
      handler: async (c: any) => {
        const w = await find(c)
        await db.deleteFrom('webhooks').where('id', '=', w.id).execute()
        await audit(c.actor, {
          action: 'webhook.delete',
          targetType: 'webhook',
          targetId: w.id,
          serverId: scope(c),
          changes: { name: w.name },
        })
      },
    })
    r('GET /:webhookId/deliveries', {
      summary: 'Delivery log',
      policy,
      query: pageQuery,
      response: page(delivery),
      handler: async (c: any) => {
        const w = await find(c)
        const rows = await db
          .selectFrom('webhook_deliveries')
          .selectAll()
          .where('webhook_id', '=', w.id)
          .$if(!!c.query.cursor, (q) => q.where('id', '<', c.query.cursor))
          .orderBy('id', 'desc')
          .limit(c.query.limit + 1)
          .execute()
        const p = paginate(rows, c.query.limit, (x) => x.id)
        return {
          nextCursor: p.nextCursor,
          items: p.items.map((d) => ({
            id: d.id,
            event: d.event,
            status: d.status,
            attempts: d.attempts,
            responseStatus: d.response_status,
            responseBody: d.response_body,
            error: d.error,
            payload: d.payload,
            createdAt: d.created_at,
            finishedAt: d.finished_at,
          })),
        }
      },
    })
    r('POST /:webhookId/test', {
      summary: 'Send a test event',
      policy,
      rate: 20,
      response: z.object({ deliveryId: z.string() }),
      handler: async (c: any) => {
        const w = await find(c)
        const id = uuidv7()
        await db
          .insertInto('webhook_deliveries')
          .values({
            id,
            webhook_id: w.id,
            event: w.events[0] ?? 'server.state',
            payload: JSON.stringify({
              id,
              event: 'test',
              createdAt: new Date().toISOString(),
              data: { test: true },
            }),
          })
          .execute()
        await background('webhook', { id, max: 1 }, db, { maxAttempts: 1 })
        return { deliveryId: id }
      },
    })
    r('POST /:webhookId/deliveries/:deliveryId/retry', {
      summary: 'Send a delivery again',
      policy,
      rate: 20,
      handler: async (c: any) => {
        const w = await find(c)
        const d = await db
          .updateTable('webhook_deliveries')
          .set({ status: 'pending', attempts: 0, finished_at: null })
          .where('id', '=', c.params.deliveryId)
          .where('webhook_id', '=', w.id)
          .returning('id')
          .executeTakeFirst()
        if (!d) throw notFound('delivery')
        await background('webhook', { id: d.id }, db, { maxAttempts: 8 })
      },
    })
  }
}

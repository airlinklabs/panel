import * as webpush from 'web-push'
import { db } from '../db/index.ts'
import { bus } from './bus.ts'
import { config } from './config.ts'
import { decrypt, uuidv7 } from './crypto.ts'
import { t } from './i18n.ts'
import { background, defineTask } from './jobs.ts'
import { deliver } from './mail.ts'
import { safeFetch } from './net.ts'
import { getSecret, getSetting, setSecret } from './settings.ts'

export const notificationKinds = [
  'server.crash',
  'server.installed',
  'server.suspended',
  'server.shared',
  'traffic.limit',
  'backup.succeeded',
  'backup.failed',
  'automation.message',
  'automation.failed',
  'update.available',
  'ticket.reply',
  'ticket.new',
  'alert.opened',
  'alert.resolved',
  'scan.finding',
  'mcp.approval',
  'assistant.repair',
  'assistant.approval',
  'panel.update',
  'node.update.failed',
  'panel.backup.failed',
  'security',
  'announcement',
] as const
export type NotificationKind = (typeof notificationKinds)[number]
export type Severity = 'info' | 'success' | 'warning' | 'critical'
export interface Note {
  kind: NotificationKind
  severity?: Severity
  params?: Record<string, string | number>
  link?: string
}
export const channelContext = (id: string) => `notification_channels:config_enc:${id}`

/** Tells people about something: always in the app, and through every channel they set up for this kind. */
export async function notifyUsers(userIds: Iterable<string>, n: Note) {
  const ids = [...new Set(userIds)]
  if (!ids.length) return
  for (const user_id of ids) {
    const row = {
      id: uuidv7(),
      user_id,
      kind: n.kind,
      severity: n.severity ?? 'info',
      params: JSON.stringify(n.params ?? {}),
      link: n.link ?? null,
    }
    await db.insertInto('notifications').values(row).execute()
    bus.live({
      topic: `user:${user_id}`,
      type: 'notification',
      data: {
        id: row.id,
        kind: n.kind,
        severity: row.severity,
        params: n.params ?? {},
        link: row.link,
        readAt: null,
        createdAt: new Date().toISOString(),
      },
    })
  }
  for (const c of await db
    .selectFrom('notification_channels')
    .select(['id', 'kinds', 'user_id'])
    .where('enabled', '=', true)
    .where('user_id', 'in', ids)
    .execute())
    if (!c.kinds.length || c.kinds.includes(n.kind))
      await background('notify-channel', { channel: c.id, note: n }, db, { maxAttempts: 4 })
}
/** Goes to everyone with the right, and to channels set up for the whole installation. */
export async function notifyAdmins(permission: string, n: Note) {
  const users = await db
    .selectFrom('user_roles')
    .innerJoin('roles', 'roles.id', 'role_id')
    .innerJoin('users', 'users.id', 'user_id')
    .select('user_id')
    .distinct()
    // The role of the administrators may do everything and has no list.
    .where((e) =>
      e.or([e('roles.is_system', '=', true), e(e.val(permission), '=', e.fn.any('roles.permissions'))]),
    )
    .where('users.suspended_at', 'is', null)
    .execute()
  await notifyUsers(
    users.map((u) => u.user_id),
    n,
  )
  for (const c of await db
    .selectFrom('notification_channels')
    .select(['id', 'kinds'])
    .where('enabled', '=', true)
    .where('user_id', 'is', null)
    .execute())
    if (!c.kinds.length || c.kinds.includes(n.kind))
      await background('notify-channel', { channel: c.id, note: n }, db, { maxAttempts: 4 })
}
/** Owner and subusers who may see the given part of a server. */
export async function serverAudience(serverId: string, permission: string) {
  const s = await db
    .selectFrom('servers')
    .select(['owner_id', 'name'])
    .where('id', '=', serverId)
    .executeTakeFirst()
  const subs = await db
    .selectFrom('subusers')
    .select('user_id')
    .where('server_id', '=', serverId)
    .where((e) => e(e.val(permission), '=', e.fn.any('permissions')))
    .where((e) => e.or([e('expires_at', 'is', null), e('expires_at', '>', new Date())]))
    .execute()
  return { name: s?.name ?? '', users: s ? [s.owner_id, ...subs.map((x) => x.user_id)] : [] }
}

export async function vapid() {
  const stored = await getSecret('webpush.privateKey')
  if (stored) return JSON.parse(stored) as { publicKey: string; privateKey: string }
  const k = webpush.generateVAPIDKeys()
  await setSecret('webpush.privateKey', JSON.stringify(k))
  return k
}
const colors = { info: 0x7ab4ff, success: 0x5fca85, warning: 0xe5ad4a, critical: 0xff7f73 }
export const noteText = (locale: string, n: Note) => ({
  title: t(locale, `notify.${n.kind}.title`, n.params),
  body: t(locale, `notify.${n.kind}.body`, n.params),
})
export async function sendChannel(id: string, n: Note) {
  const c = await db
    .selectFrom('notification_channels')
    .leftJoin('users', 'users.id', 'user_id')
    .select(['notification_channels.id', 'kind', 'config_enc', 'user_id', 'users.locale', 'users.email'])
    .where('notification_channels.id', '=', id)
    .executeTakeFirst()
  if (!c) return
  const general = await getSetting('general')
  const { title, body } = noteText(c.locale ?? general.locale, n)
  const conf = c.config_enc ? JSON.parse(decrypt(c.config_enc, channelContext(c.id))) : {}
  const url = n.link ? new URL(n.link, config.url).href : undefined
  const post = async (to: string, payload: unknown) => {
    const r = await safeFetch(to, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 10_000,
      maxBytes: 100_000,
    })
    if (r.status >= 300) throw new Error(`HTTP ${r.status}`)
  }
  try {
    if (c.kind === 'email')
      await deliver({
        to: conf.address || c.email!,
        locale: c.locale ?? general.locale,
        template: 'notification',
        params: { title, body },
        link: n.link ?? '/',
      })
    else if (c.kind === 'discord')
      await post(conf.url, {
        username: general.name,
        allowed_mentions: { parse: [] },
        embeds: [
          {
            title: title.slice(0, 250),
            description: body.slice(0, 4000),
            url,
            color: colors[n.severity ?? 'info'],
            timestamp: new Date().toISOString(),
          },
        ],
      })
    else if (c.kind === 'webhook')
      await post(conf.url, {
        kind: n.kind,
        severity: n.severity ?? 'info',
        title,
        body,
        params: n.params ?? {},
        url,
      })
    else if (c.kind === 'push') {
      // The browser of a user names this address, so it goes through the same check as a webhook.
      const m = webpush.generateRequestDetails(
        conf.subscription,
        JSON.stringify({ title, body, link: n.link ?? '/' }),
        {
          vapidDetails: {
            subject: config.url.protocol === 'https:' ? config.url.origin : 'mailto:airlink@localhost',
            ...(await vapid()),
          },
          TTL: 86_400,
        },
      )
      const r = await safeFetch(m.endpoint, {
        method: 'POST',
        headers: Object.fromEntries(Object.entries(m.headers).map(([k, v]) => [k, String(v)])),
        body: m.body as Buffer,
        timeout: 10_000,
        maxBytes: 100_000,
        redirects: 0,
      })
      // The browser withdrew its permission.
      if (r.status === 404 || r.status === 410)
        return void (await db.deleteFrom('notification_channels').where('id', '=', id).execute())
      if (r.status >= 300) throw new Error(`HTTP ${r.status}`)
    }
    await db
      .updateTable('notification_channels')
      .set({ last_error: null })
      .where('id', '=', id)
      .where('last_error', 'is not', null)
      .execute()
  } catch (e) {
    await db
      .updateTable('notification_channels')
      .set({ last_error: String((e as Error).message).slice(0, 300) })
      .where('id', '=', id)
      .execute()
    throw e
  }
}
defineTask('notify-channel', (p: { channel: string; note: Note }) => sendChannel(p.channel, p.note))

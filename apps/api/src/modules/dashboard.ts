import { changeOf } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { config } from '../core/config.ts'
import { hashToken, randomToken, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, isUnique, notFound } from '../core/errors.ts'
import { nodeJson, nodeToken } from '../core/gateway.ts'
import { iso, router } from '../core/http.ts'
import { getSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'
import { createBody, setPrefsLoader } from './servers.ts'

const prefs = z.object({
  favorite: z.boolean(),
  folderId: z.uuid().nullable(),
  tags: z.array(z.string().trim().min(1).max(30)).max(10),
  position: z.number().int(),
  /** When you last opened this server. */
  viewedAt: iso.nullable(),
})
const none: z.output<typeof prefs> = {
  favorite: false,
  folderId: null,
  tags: [],
  position: 0,
  viewedAt: null,
}
const toPrefs = (r: any) => ({
  favorite: r.favorite,
  folderId: r.folder_id,
  tags: r.tags,
  position: r.position,
  viewedAt: r.viewed_at,
})
setPrefsLoader(async (userId, ids) =>
  ids.length
    ? new Map(
        (
          await db
            .selectFrom('server_prefs')
            .selectAll()
            .where('user_id', '=', userId)
            .where('server_id', 'in', ids)
            .execute()
        ).map((r) => [r.server_id, toPrefs(r)]),
      )
    : new Map(),
)
/** Secrets that commonly show up in console output. */
export function redact(text: string) {
  return text
    .replace(/\b(\d{1,3}\.){3}\d{1,3}\b(:\d+)?/g, (m) => (/^(127\.|0\.0\.0\.0)/.test(m) ? m : '[ip]'))
    .replace(/\b([0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi, '[ip]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]{2,}/g, '[email]')
    .replace(
      /((?:password|passwd|pwd|secret|token|api[_-]?key|rcon\.password|authorization)["']?\s*[=:]\s*["']?)(bearer\s+)?[^\s"',;]+/gi,
      '$1[secret]',
    )
    .replace(
      /\b(eyJ[\w-]+\.[\w-]+\.[\w-]*|gh[pousr]_\w{20,}|glpat-[\w-]{20,}|xox[abp]-[\w-]+|[MN][\w-]{23,}\.[\w-]{6}\.[\w-]{27,})\b/g,
      '[secret]',
    )
    .replace(/(\w+:\/\/[^\s:/@]+:)[^\s@]+@/g, '$1[secret]@')
}

export default function dashboard(app: FastifyInstance) {
  const me = router(app, '/account', 'Dashboard')
  const folder = z.object({
    name: z.string().trim().min(1).max(40),
    color: z.string().max(20).default(''),
    position: z.number().int().default(0),
  })
  me('GET /folders', {
    summary: 'Your server folders',
    policy: { user: true },
    response: z.array(folder.extend({ id: z.string() })),
    handler: async ({ actor }) =>
      db
        .selectFrom('server_folders')
        .select(['id', 'name', 'color', 'position'])
        .where('user_id', '=', actor.userId)
        .orderBy('position')
        .orderBy('name')
        .execute(),
  })
  me('POST /folders', {
    summary: 'Create a folder',
    policy: { user: true },
    status: 201,
    body: folder,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body }) => {
      const id = uuidv7()
      const n = await db
        .selectFrom('server_folders')
        .select((e) => e.fn.countAll<number>().as('n'))
        .where('user_id', '=', actor.userId)
        .executeTakeFirstOrThrow()
      if (Number(n.n) >= 100) throw conflict('folder_limit')
      await db
        .insertInto('server_folders')
        .values({ id, user_id: actor.userId, ...body })
        .execute()
      return { id }
    },
  })
  me('PATCH /folders/:folderId', {
    summary: 'Change a folder',
    policy: { user: true },
    body: changeOf(folder),
    handler: async ({ actor, params, body, req }) => {
      const id = (params as any).folderId
      const given = Object.fromEntries(Object.entries(body).filter(([k]) => k in (req.body as object)))
      const r = await db
        .updateTable('server_folders')
        .set({ id, ...given })
        .where('id', '=', id)
        .where('user_id', '=', actor.userId)
        .returning('id')
        .executeTakeFirst()
      if (!r) throw notFound('folder')
    },
  })
  me('DELETE /folders/:folderId', {
    summary: 'Delete a folder. Its servers stay.',
    policy: { user: true },
    handler: async ({ actor, params }) => {
      await db
        .deleteFrom('server_folders')
        .where('id', '=', (params as any).folderId)
        .where('user_id', '=', actor.userId)
        .execute()
    },
  })

  const srv = router(app, '/servers/:serverId', 'Servers')
  srv('PATCH /prefs', {
    summary: 'Your own view of a server: favourite, folder, tags',
    policy: { server: true },
    body: changeOf(prefs.omit({ viewedAt: true })),
    response: prefs,
    handler: async ({ actor, access, body }) => {
      if (
        body.folderId &&
        !(await db
          .selectFrom('server_folders')
          .select('id')
          .where('id', '=', body.folderId)
          .where('user_id', '=', actor.userId)
          .executeTakeFirst())
      )
        throw notFound('folder')
      const old = await db
        .selectFrom('server_prefs')
        .selectAll()
        .where('user_id', '=', actor.userId)
        .where('server_id', '=', access.server.id)
        .executeTakeFirst()
      const p = { ...(old ? toPrefs(old) : none), ...body }
      const v = {
        favorite: p.favorite,
        folder_id: p.folderId,
        tags: p.tags,
        position: p.position,
      }
      await db
        .insertInto('server_prefs')
        .values({ user_id: actor.userId, server_id: access.server.id, ...v })
        .onConflict((c) => c.columns(['user_id', 'server_id']).doUpdateSet(v))
        .execute()
      return p
    },
  })
  srv('POST /viewed', {
    summary: 'Remember that you opened this server',
    policy: { server: true },
    handler: async ({ actor, access }) => {
      const v = { viewed_at: new Date() }
      await db
        .insertInto('server_prefs')
        .values({ user_id: actor.userId, server_id: access.server.id, ...v })
        .onConflict((c) => c.columns(['user_id', 'server_id']).doUpdateSet(v))
        .execute()
    },
  })
  // ── Saved commands and shared logs ──────────────────────────────────────
  const cmd = z.object({ name: z.string().trim().min(1).max(60), command: z.string().min(1).max(2000) })
  srv('GET /commands', {
    summary: 'Saved commands',
    policy: { server: 'server.console.read' },
    response: z.array(cmd.extend({ id: z.string() })),
    handler: async ({ access }) =>
      db
        .selectFrom('saved_commands')
        .select(['id', 'name', 'command'])
        .where('server_id', '=', access.server.id)
        .orderBy('position')
        .orderBy('created_at')
        .execute(),
  })
  srv('PUT /commands', {
    summary: 'Replace saved commands',
    policy: { server: 'server.console.send' },
    body: z.object({ commands: z.array(cmd).max(100) }),
    handler: async ({ access, body }) => {
      await db.transaction().execute(async (trx) => {
        await trx.deleteFrom('saved_commands').where('server_id', '=', access.server.id).execute()
        if (body.commands.length)
          await trx
            .insertInto('saved_commands')
            .values(
              body.commands.map((c, position) => ({
                id: uuidv7(),
                server_id: access.server.id,
                position,
                ...c,
              })),
            )
            .execute()
      })
    },
  })
  srv('POST /console/share', {
    summary: 'Share recent console output with secrets removed',
    policy: { server: 'server.console.read' },
    rate: 10,
    status: 201,
    secret: true,
    body: z.object({ hours: z.number().int().min(1).max(720).default(168) }),
    response: z.object({ url: z.string(), expiresAt: iso }),
    handler: async ({ actor, access, body }) => {
      if (!(await getSetting('servers')).logSharing) throw new ApiError(403, 'log_sharing_disabled')
      const s = access.server
      const text = String(
        await nodeJson(
          s.node_id,
          'GET',
          `/v1/servers/${s.id}/console/log`,
          nodeToken(s.node_id, {
            userId: actor.userId,
            serverId: s.id,
            permissions: ['server.console.read'],
          }),
        ),
      )
      const token = randomToken(18)
      const expires_at = new Date(Date.now() + body.hours * 3_600_000)
      const id = uuidv7()
      await db
        .insertInto('console_shares')
        .values({
          id,
          token_hash: hashToken(token),
          server_id: s.id,
          creator_id: actor.userId,
          content: redact(text).slice(-2_000_000).replaceAll('\0', ''),
          expires_at,
        })
        .execute()
      await audit(actor, {
        action: 'server.console.share',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: { hours: body.hours },
      })
      return { url: new URL(`/shared/${token}`, config.url).href, expiresAt: expires_at }
    },
  })
  const pub = router(app, '/shared', 'Servers')
  pub('GET /:token', {
    summary: 'Read a shared console log',
    policy: { public: 'The address contains a random token created by someone with access.' },
    rate: 30,
    response: z.object({ content: z.string(), createdAt: iso, expiresAt: iso }),
    handler: async ({ params }) => {
      const r = await db
        .selectFrom('console_shares')
        .selectAll()
        .where('token_hash', '=', hashToken((params as any).token))
        .where('expires_at', '>', new Date())
        .executeTakeFirst()
      if (!r) throw notFound('share')
      return { content: r.content, createdAt: r.created_at, expiresAt: r.expires_at }
    },
  })

  // ── Templates ───────────────────────────────────────────────────────────
  const spec = createBody
    .omit({ name: true, ownerId: true, nodeId: true, locationId: true, allocationId: true } as any)
    .partial()
    .extend({ imageId: z.uuid() })
  const tpl = z.object({
    name: z.string().trim().min(1).max(60),
    description: z.string().max(500).default(''),
    selfService: z.boolean().default(false),
    spec: spec as z.ZodType<any>,
  })
  const list = router(app, '/server-templates', 'Servers')
  list('GET /', {
    summary: 'Templates for new servers',
    policy: { user: true },
    response: z.array(tpl.extend({ id: z.string() })),
    handler: async ({ actor }) => {
      const admin = actor.grants.some((g) => g.permissions.has('admin.servers.create'))
      return (
        await db
          .selectFrom('server_templates')
          .selectAll()
          .$if(!admin, (q) => q.where('self_service', '=', true))
          .orderBy('name')
          .execute()
      ).map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        selfService: t.self_service,
        spec: t.spec,
      }))
    },
  })
  const adm = router(app, '/admin/server-templates', 'Servers')
  const val = (b: any) => ({
    name: b.name,
    description: b.description,
    self_service: b.selfService,
    spec: JSON.stringify(b.spec),
  })
  adm('POST /', {
    summary: 'Create a template',
    policy: { admin: 'admin.servers.manage' },
    status: 201,
    body: tpl,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body }) => {
      const id = uuidv7()
      await db
        .insertInto('server_templates')
        .values({ id, ...val(body) })
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, {
        action: 'template.create',
        targetType: 'template',
        targetId: id,
        changes: { name: body.name },
      })
      return { id }
    },
  })
  adm('PUT /:templateId', {
    summary: 'Change a template',
    policy: { admin: 'admin.servers.manage' },
    body: tpl,
    handler: async ({ actor, params, body }) => {
      const id = (params as any).templateId
      const r = await db
        .updateTable('server_templates')
        .set(val(body))
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      if (!r) throw notFound('template')
      await audit(actor, {
        action: 'template.update',
        targetType: 'template',
        targetId: id,
        changes: { name: body.name },
      })
    },
  })
  adm('DELETE /:templateId', {
    summary: 'Delete a template',
    policy: { admin: 'admin.servers.manage' },
    handler: async ({ actor, params }) => {
      await db
        .deleteFrom('server_templates')
        .where('id', '=', (params as any).templateId)
        .execute()
      await audit(actor, {
        action: 'template.delete',
        targetType: 'template',
        targetId: (params as any).templateId,
      })
    },
  })
  void sql
}

import { changeOf } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit, diff } from '../core/audit.ts'
import { config, version } from '../core/config.ts'
import { encrypt, safeEqual, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, invalid, isUnique, notFound } from '../core/errors.ts'
import { nodeInfo } from '../core/gateway.ts'
import { iso, router, routes } from '../core/http.ts'
import { deliver } from '../core/mail.ts'
import {
  getSetting,
  type SettingGroup,
  secretKeys,
  setSecret,
  setSetting,
  settingGroups,
} from '../core/settings.ts'
import { db } from '../db/index.ts'

const editableSecrets = secretKeys.filter((k) => k !== 'panel.signingKey' && k !== 'webpush.privateKey')
export default function settings(app: FastifyInstance) {
  const route = router(app, '/admin/settings', 'Settings')
  route('GET /', {
    summary: 'All panel settings. Secrets are only shown as set or not set.',
    policy: { admin: 'admin.settings.read' },
    response: z.object({
      groups: z.record(z.string(), z.any()),
      secrets: z.record(z.string(), z.boolean()),
      version: z.string(),
      url: z.string(),
    }),
    handler: async () => {
      const set = new Set(
        (await db.selectFrom('settings').select('key').where('secret_enc', 'is not', null).execute()).map(
          (r) => r.key,
        ),
      )
      return {
        groups: Object.fromEntries(
          await Promise.all(
            (Object.keys(settingGroups) as SettingGroup[]).map(
              async (g) => [g, await getSetting(g)] as const,
            ),
          ),
        ),
        secrets: Object.fromEntries(editableSecrets.map((k) => [k, set.has(k)])),
        version,
        url: config.url.origin,
      }
    },
  })
  for (const g of Object.keys(settingGroups) as SettingGroup[])
    route(`PATCH /${g}` as 'PATCH /x', {
      summary: `Change ${g} settings`,
      policy: { admin: 'admin.settings.manage' },
      body: z.record(z.string(), z.any()),
      response: z.any(),
      handler: async ({ actor, body }) => {
        const before = await getSetting(g)
        let after: unknown
        try {
          after = await setSetting(g, g === 'features' ? { ...before, ...body } : { ...before, ...body })
        } catch (e) {
          if (e instanceof z.ZodError)
            throw invalid('validation_failed', {
              issues: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
            })
          throw e
        }
        await audit(actor, {
          action: 'settings.update',
          targetType: 'settings',
          targetId: g,
          changes: diff(before as any, after as any),
        })
        return after
      },
    })
  route('PUT /secrets/:name', {
    summary: 'Set or clear a secret',
    policy: { admin: 'admin.settings.manage', elevated: true },
    body: z.object({ value: z.string().max(10_000).nullable() }),
    handler: async ({ actor, params, body }) => {
      const k = (params as any).name
      if (!editableSecrets.includes(k)) throw notFound('setting')
      await setSecret(k, body.value || null)
      await audit(actor, {
        action: 'settings.secret',
        targetType: 'settings',
        targetId: k,
        changes: { set: !!body.value },
      })
    },
  })
  route('POST /mail/test', {
    summary: 'Send a test message to yourself',
    policy: { admin: 'admin.settings.manage' },
    rate: 5,
    handler: async ({ actor }) => {
      if (!(await getSetting('mail')).enabled) throw conflict('mail_disabled')
      const u = await db
        .selectFrom('users')
        .select(['email', 'locale'])
        .where('id', '=', actor.userId)
        .executeTakeFirstOrThrow()
      try {
        await deliver({ to: u.email, locale: u.locale, template: 'test' })
      } catch (e) {
        throw new ApiError(502, 'mail_failed', { message: (e as Error).message })
      }
    },
  })

  const idp = router(app, '/admin/identity-providers', 'Settings')
  const idpBody = z.object({
    slug: z.string().regex(/^[a-z0-9-]{1,40}$/),
    kind: z.enum(['discord', 'github', 'google', 'oidc']),
    name: z.string().min(1).max(60),
    issuer: z.url().nullable().default(null),
    clientId: z.string().min(1).max(500),
    clientSecret: z.string().max(2000),
    scopes: z.string().max(500).default(''),
    enabled: z.boolean().default(true),
    allowSignup: z.boolean().default(false),
    /** Discord only: adds people to this Discord server when they sign in. */
    joinGuild: z.boolean().default(false),
    guildId: z
      .string()
      .regex(/^(\d{17,20})?$/)
      .default(''),
    botToken: z.string().max(500).default(''),
  })
  const checkJoin = (p: { kind: string; joinGuild: boolean; guildId: string; hasBotToken: boolean }) => {
    if (p.joinGuild && (p.kind !== 'discord' || !p.guildId || !p.hasBotToken))
      throw invalid('discord_join_incomplete')
  }
  const defaults = {
    discord: 'identify email',
    github: 'read:user user:email',
    google: 'openid email profile',
    oidc: 'openid email profile',
  }
  idp('GET /', {
    summary: 'External login providers',
    policy: { admin: 'admin.settings.read' },
    response: z.array(
      idpBody
        .omit({ clientSecret: true, botToken: true })
        .extend({ id: z.string(), users: z.number(), callbackUrl: z.string(), hasBotToken: z.boolean() }),
    ),
    handler: async () =>
      (
        await db
          .selectFrom('identity_providers as p')
          .selectAll('p')
          .select((e) =>
            e
              .selectFrom('identities')
              .select((x) => x.fn.countAll<number>().as('n'))
              .whereRef('provider_id', '=', 'p.id')
              .as('n'),
          )
          .orderBy('name')
          .execute()
      ).map((p) => ({
        id: p.id,
        slug: p.slug,
        kind: p.kind as 'oidc',
        name: p.name,
        issuer: p.issuer,
        clientId: p.client_id,
        scopes: p.scopes,
        enabled: p.enabled,
        allowSignup: p.allow_signup,
        joinGuild: p.join_guild,
        guildId: p.guild_id,
        hasBotToken: !!p.bot_token_enc,
        users: Number(p.n),
        callbackUrl: new URL(`/api/v1/auth/oidc/${p.slug}/callback`, config.url).href,
      })),
  })
  idp('POST /', {
    summary: 'Add a login provider',
    policy: { admin: 'admin.settings.manage', elevated: true },
    status: 201,
    body: idpBody,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body: b }) => {
      if (b.kind === 'oidc' && !b.issuer) throw invalid('issuer_required')
      checkJoin({ ...b, hasBotToken: !!b.botToken })
      const id = uuidv7()
      await db
        .insertInto('identity_providers')
        .values({
          id,
          slug: b.slug,
          kind: b.kind,
          name: b.name,
          issuer: b.issuer,
          client_id: b.clientId,
          client_secret_enc: encrypt(b.clientSecret, `identity_providers:client_secret_enc:${id}`),
          scopes: b.scopes || defaults[b.kind],
          enabled: b.enabled,
          allow_signup: b.allowSignup,
          join_guild: b.joinGuild,
          guild_id: b.guildId,
          bot_token_enc: b.botToken ? encrypt(b.botToken, `identity_providers:bot_token_enc:${id}`) : null,
        })
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, {
        action: 'identity_provider.create',
        targetType: 'identity_provider',
        targetId: id,
        changes: { name: b.name, kind: b.kind },
      })
      return { id }
    },
  })
  idp('PATCH /:providerId', {
    summary: 'Change a login provider',
    policy: { admin: 'admin.settings.manage', elevated: true },
    body: changeOf(idpBody.omit({ kind: true })),
    handler: async ({ actor, params, body: b }) => {
      const id = (params as any).providerId
      const old = await db
        .selectFrom('identity_providers')
        .select(['kind', 'join_guild', 'guild_id', 'bot_token_enc'])
        .where('id', '=', id)
        .executeTakeFirst()
      if (!old) throw notFound('identity_provider')
      checkJoin({
        kind: old.kind,
        joinGuild: b.joinGuild ?? old.join_guild,
        guildId: b.guildId ?? old.guild_id,
        hasBotToken: !!(b.botToken || old.bot_token_enc),
      })
      const r = await db
        .updateTable('identity_providers')
        .set({
          id,
          slug: b.slug,
          name: b.name,
          issuer: b.issuer,
          client_id: b.clientId,
          scopes: b.scopes,
          enabled: b.enabled,
          allow_signup: b.allowSignup,
          join_guild: b.joinGuild,
          guild_id: b.guildId,
          ...(b.botToken
            ? { bot_token_enc: encrypt(b.botToken, `identity_providers:bot_token_enc:${id}`) }
            : {}),
          ...(b.clientSecret
            ? { client_secret_enc: encrypt(b.clientSecret, `identity_providers:client_secret_enc:${id}`) }
            : {}),
        })
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      if (!r) throw notFound('identity_provider')
      await audit(actor, {
        action: 'identity_provider.update',
        targetType: 'identity_provider',
        targetId: id,
        changes: { ...b, clientSecret: undefined, botToken: undefined },
      })
    },
  })
  idp('DELETE /:providerId', {
    summary: 'Remove a login provider and all its links',
    policy: { admin: 'admin.settings.manage', elevated: true },
    handler: async ({ actor, params }) => {
      await db
        .deleteFrom('identity_providers')
        .where('id', '=', (params as any).providerId)
        .execute()
      await audit(actor, {
        action: 'identity_provider.delete',
        targetType: 'identity_provider',
        targetId: (params as any).providerId,
      })
    },
  })

  // ── Metrics for Prometheus ──────────────────────────────────────────────
  routes.push({
    method: 'GET',
    url: '/metrics',
    policy: { public: 'Needs AIRLINK_METRICS_TOKEN as bearer token and is off without it.' },
  })
  app.get('/metrics', { schema: { hide: true } as any }, async (req, reply) => {
    const token = config.metricsToken
    if (!token) throw notFound()
    if (!safeEqual(req.headers.authorization ?? '', `Bearer ${token}`))
      throw new ApiError(401, 'unauthenticated')
    const { usage } = await import('./servers.ts')
    const out: string[] = []
    const esc = (s: string) => s.replace(/[\\"\n]/g, (c) => ({ '\\': '\\\\', '"': '\\"', '\n': '\\n' })[c]!)
    const metric = (name: string, help: string, rows: [Record<string, string>, number][], type = 'gauge') =>
      out.push(
        `# HELP ${name} ${help}`,
        `# TYPE ${name} ${type}`,
        ...rows.map(
          ([l, v]) =>
            `${name}${
              Object.keys(l).length
                ? `{${Object.entries(l)
                    .map(([k, x]) => `${k}="${esc(x)}"`)
                    .join(',')}}`
                : ''
            } ${v}`,
        ),
      )
    const servers = await db
      .selectFrom('servers')
      .innerJoin('nodes', 'nodes.id', 'node_id')
      .select(['servers.id', 'servers.name', 'servers.state', 'nodes.name as node'])
      .where('deleted_at', 'is', null)
      .execute()
    const nodes = await db.selectFrom('nodes').selectAll().execute()
    const jobs = await db
      .selectFrom('jobs')
      .select(['status', sql<number>`count(*)`.as('n')])
      .groupBy('status')
      .execute()
    metric('airlink_info', 'Version of the panel', [[{ version }, 1]])
    metric(
      'airlink_node_up',
      'Whether the node is connected',
      nodes.map((n) => [{ node: n.name }, n.status === 'online' ? 1 : 0]),
    )
    metric(
      'airlink_node_latency_seconds',
      'Round trip to the node',
      nodes.filter((n) => n.latency_ms !== null).map((n) => [{ node: n.name }, n.latency_ms! / 1000]),
    )
    for (const [k, f] of [
      ['memory_total_bytes', 'memoryTotal'],
      ['memory_used_bytes', 'memoryUsed'],
      ['disk_total_bytes', 'diskTotal'],
      ['disk_used_bytes', 'diskUsed'],
    ] as const)
      metric(
        `airlink_node_${k}`,
        `${k.replaceAll('_', ' ')} of the node`,
        nodes.flatMap((n) => {
          const v = (nodeInfo(n.id) as any)?.[f] ?? (n.info as any)?.[f]
          return v === undefined ? [] : [[{ node: n.name }, Number(v)] as [Record<string, string>, number]]
        }),
      )
    metric(
      'airlink_server_state',
      'State of the server',
      servers.map((s) => [{ server: s.id, name: s.name, node: s.node, state: s.state }, 1]),
    )
    for (const [k, f, h] of [
      ['cpu_percent', 'cpu', 'CPU use, 100 is one core'],
      ['memory_bytes', 'memory', 'Memory use'],
      ['disk_bytes', 'disk', 'Disk use'],
      ['players', 'players', 'Players online'],
    ] as const)
      metric(
        `airlink_server_${k}`,
        h,
        servers.flatMap((s) => {
          const v = usage.get(s.id)?.[f]
          return v === null || v === undefined
            ? []
            : [[{ server: s.id, name: s.name, node: s.node }, v] as [Record<string, string>, number]]
        }),
      )
    metric(
      'airlink_jobs',
      'Jobs by status',
      jobs.map((j) => [{ status: j.status }, Number(j.n)]),
    )
    metric('airlink_process_resident_memory_bytes', 'Memory of the panel process', [
      [{}, process.memoryUsage.rss()],
    ])
    return reply.type('text/plain; version=0.0.4').send(`${out.join('\n')}\n`)
  })
  void iso
}

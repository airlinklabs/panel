import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, normalize } from 'node:path'
import { gunzipSync } from 'node:zlib'
import {
  type ExtensionManifest,
  extensionManifest,
  isPermission,
  type RegistryIndex,
  registryIndex,
} from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import semver from 'semver'
import tar from 'tar-stream'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { bus } from '../core/bus.ts'
import { version as airlink, config } from '../core/config.ts'
import { decrypt, sha256, uuidv7, verifyEd25519 } from '../core/crypto.ts'
import { importEgg } from '../core/egg.ts'
import { ApiError, conflict, invalid, isUnique, notFound } from '../core/errors.ts'
import { iso, rateLimit, router, routes } from '../core/http.ts'
import { log } from '../core/log.ts'
import { safeFetch } from '../core/net.ts'
import { type Actor, canAdmin, requireServer } from '../core/policy.ts'
import { getSetting, setSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'
import * as plugins from '../plugins/manager.ts'
import { saveVersion } from './images.ts'

const MAX = 20_000_000
/** Reads a package completely in memory and checks every entry before anything is written. */
export async function readPackage(
  data: Buffer,
): Promise<{ manifest: ExtensionManifest; files: Map<string, Buffer> }> {
  let raw: Buffer
  try {
    raw = gunzipSync(data, { maxOutputLength: MAX * 4 })
  } catch {
    throw invalid('invalid_package')
  }
  const files = new Map<string, Buffer>()
  const x = tar.extract()
  await new Promise<void>((ok, no) => {
    x.on('entry', (h, s, next) => {
      const name = normalize(h.name).replace(/^\.\//, '')
      if (h.type === 'directory') {
        s.resume()
        return next()
      }
      // Links, devices and paths that leave the folder have no place in a package.
      if (
        h.type !== 'file' ||
        name.startsWith('/') ||
        name.startsWith('..') ||
        name.includes('\0') ||
        files.size >= 1000
      )
        return no(invalid('invalid_package', { entry: h.name.slice(0, 200) }))
      const parts: Buffer[] = []
      s.on('data', (c) => parts.push(c as Buffer))
        .on('end', () => {
          files.set(name, Buffer.concat(parts))
          next()
        })
        .on('error', no)
    })
    x.on('finish', ok).on('error', () => no(invalid('invalid_package')))
    x.end(raw)
  })
  const doc = files.get('airlink.json')
  if (!doc) throw invalid('manifest_missing')
  let json: unknown
  try {
    json = JSON.parse(doc.toString('utf8'))
  } catch {
    throw invalid('invalid_manifest', { issues: [{ path: '', message: 'not valid JSON' }] })
  }
  const m = extensionManifest.safeParse(json)
  if (!m.success)
    throw invalid('invalid_manifest', {
      issues: m.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    })
  for (const f of [m.data.server, m.data.ui, m.data.daemon, m.data.theme?.components])
    if (f && !files.has(normalize(f))) throw invalid('file_missing', { file: f })
  for (const p of m.data.permissions)
    if (
      !isPermission(p) &&
      !/^(database|http:(\*|[a-z0-9.-]+)|guard:(server\.(start|create|delete)|vm\.start|user\.register)|daemon:(files:read|files:write|console:write|stats:read|processes:read|http:[a-z0-9.-]+))$/.test(
        p,
      )
    )
      throw invalid('unknown_permission', { permission: p })
  if (m.data.kind === 'theme' && !m.data.theme)
    throw invalid('invalid_manifest', { issues: [{ path: 'theme', message: 'required' }] })
  return { manifest: m.data, files }
}
const compatible = (range: string) => semver.satisfies(airlink, range, { includePrerelease: true })
const view = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  version: z.string(),
  description: z.string(),
  author: z.string(),
  manifest: z.any(),
  enabled: z.boolean(),
  running: z.boolean(),
  granted: z.array(z.string()),
  missing: z.array(z.string()),
  settings: z.any(),
  source: z.string(),
  failures: z.number(),
  disabledReason: z.string().nullable(),
  installedAt: iso,
})

export default function extensions(app: FastifyInstance) {
  const route = router(app, '/admin/extensions', 'Extensions')
  const policy = { admin: 'admin.extensions.manage', elevated: true } as const
  const read = { admin: 'admin.extensions.manage' } as const
  route('GET /', {
    summary: 'Installed plugins and themes',
    policy: read,
    response: z.object({ items: z.array(view), activeTheme: z.string(), safeMode: z.boolean() }),
    handler: async () => {
      const theme = (await getSetting('appearance')).theme
      const p = (await db.selectFrom('plugins').selectAll().orderBy('id').execute()).map((x) => {
        const m = x.manifest as unknown as ExtensionManifest
        const secrets = m.settings.filter((s) => s.type === 'secret').map((s) => s.key)
        const set = x.secrets_enc
          ? Object.keys(JSON.parse(decrypt(x.secrets_enc, plugins.secretsContext(x.id))))
          : []
        return {
          id: x.id,
          kind: 'plugin',
          name: m.name,
          version: x.version,
          description: m.description,
          author: m.author,
          manifest: m,
          enabled: x.enabled,
          running: plugins.isRunning(x.id),
          granted: x.granted,
          missing: m.permissions.filter((q) => !x.granted.includes(q)),
          settings: {
            ...(x.settings as object),
            ...Object.fromEntries(secrets.map((k) => [k, set.includes(k) ? true : null])),
          },
          source: x.source,
          failures: x.failures,
          disabledReason: x.disabled_reason,
          installedAt: x.installed_at,
        }
      })
      const t = (await db.selectFrom('themes').selectAll().orderBy('id').execute()).map((x) => {
        const m = x.manifest as unknown as ExtensionManifest
        return {
          id: x.id,
          kind: 'theme',
          name: m.name,
          version: x.version,
          description: m.description,
          author: m.author,
          manifest: m,
          enabled: theme === x.id,
          running: theme === x.id,
          granted: [],
          missing: [],
          settings: {},
          source: x.source,
          failures: 0,
          disabledReason: null,
          installedAt: x.installed_at,
        }
      })
      return { items: [...p, ...t], activeTheme: theme, safeMode: config.safeMode }
    },
  })
  async function install(
    actor: Actor,
    data: Buffer,
    source: string,
    expected?: { id: string; version: string },
  ) {
    const { manifest: m, files } = await readPackage(data)
    if (expected && (expected.id !== m.id || expected.version !== m.version))
      throw invalid('package_mismatch', { id: m.id, version: m.version })
    if (!compatible(m.airlink))
      throw conflict('incompatible_version', { requires: m.airlink, installed: airlink })
    for (const [id, range] of Object.entries(m.dependencies)) {
      const d = await db.selectFrom('plugins').select('version').where('id', '=', id).executeTakeFirst()
      if (!d || !semver.satisfies(d.version, range)) throw conflict('dependency_missing', { id, range })
    }
    const dir = plugins.extensionDir(m.kind, m.id, m.version)
    const wasRunning = m.kind === 'plugin' && plugins.isRunning(m.id)
    if (m.kind === 'plugin') await plugins.stop(m.id)
    rmSync(dir, { recursive: true, force: true })
    for (const [name, body] of files) {
      const f = join(dir, name)
      mkdirSync(dirname(f), { recursive: true })
      writeFileSync(f, body, { mode: 0o644 })
    }
    const checksum = sha256(data).toString('hex')
    const table = m.kind === 'plugin' ? 'plugins' : 'themes'
    const old = await db.selectFrom(table).select('version').where('id', '=', m.id).executeTakeFirst()
    await db
      .insertInto(table)
      .values({ id: m.id, version: m.version, manifest: JSON.stringify(m), source, checksum })
      .onConflict((c) =>
        c.column('id').doUpdateSet({ version: m.version, manifest: JSON.stringify(m), source, checksum }),
      )
      .execute()
    await audit(actor, {
      action: `extension.${old ? 'update' : 'install'}`,
      targetType: m.kind,
      changes: { id: m.id, version: m.version, from: old?.version, source, checksum },
    })
    if (wasRunning) {
      const p = await db
        .selectFrom('plugins')
        .select('granted')
        .where('id', '=', m.id)
        .executeTakeFirstOrThrow()
      // New rights always need a new decision.
      if (m.permissions.some((x) => !p.granted.includes(x))) await plugins.disable(m.id, null)
      else await plugins.start(m.id).catch((e) => plugins.disable(m.id, (e as Error).message))
    }
    bus.live({ topic: 'admin', type: 'extension', data: { id: m.id, version: m.version } })
    return { id: m.id, kind: m.kind, version: m.version, permissions: m.permissions }
  }
  const installed = z.object({
    id: z.string(),
    kind: z.string(),
    version: z.string(),
    permissions: z.array(z.string()),
  })
  // Packages arrive as a raw body.
  routes.push({ method: 'POST', url: '/api/v1/admin/extensions/upload', policy })
  app.register(async (raw) => {
    raw.removeAllContentTypeParsers()
    raw.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX }, (_q, body, done) => done(null, body))
    raw.post(
      '/api/v1/admin/extensions/upload',
      {
        bodyLimit: MAX,
        schema: {
          tags: ['Extensions'],
          summary: 'Install a package file (.tgz)',
          consumes: ['application/octet-stream'],
          response: { 201: installed },
        } as any,
      },
      async (req, reply) => {
        const { authorize } = await import('../core/http.ts')
        const { actor } = await authorize(req, policy)
        return reply.code(201).send(await install(actor!, req.body as Buffer, 'upload'))
      },
    )
  })
  const plugin = async (id: string) =>
    (await db.selectFrom('plugins').selectAll().where('id', '=', id).executeTakeFirst()) ??
    (() => {
      throw notFound('plugin')
    })()
  route('POST /plugins/:plugin/enable', {
    summary: 'Grant the requested rights and start a plugin',
    policy,
    body: z.object({ permissions: z.array(z.string()) }),
    handler: async ({ actor, params, body }) => {
      const p = await plugin((params as any).plugin)
      const m = p.manifest as unknown as ExtensionManifest
      if (config.safeMode) throw conflict('safe_mode')
      const missing = m.permissions.filter((x) => !body.permissions.includes(x))
      if (missing.length) throw conflict('permissions_not_accepted', { missing })
      // Nobody can hand a plugin more rights than they have themselves.
      for (const x of m.permissions)
        if (isPermission(x) && !canAdmin(actor, x)) throw new ApiError(403, 'forbidden', { permission: x })
      await db
        .updateTable('plugins')
        .set({ enabled: true, granted: m.permissions, disabled_reason: null })
        .where('id', '=', p.id)
        .execute()
      await audit(actor, {
        action: 'extension.enable',
        targetType: 'plugin',
        changes: { id: p.id, permissions: m.permissions },
      })
      await plugins.stop(p.id)
      try {
        await plugins.start(p.id)
      } catch (e) {
        await plugins.disable(p.id, (e as Error).message)
        throw new ApiError(502, 'plugin_start_failed', { message: (e as Error).message.slice(0, 1000) })
      }
      bus.live({ topic: 'admin', type: 'extension', data: { id: p.id } })
    },
  })
  route('POST /plugins/:plugin/disable', {
    summary: 'Stop a plugin',
    policy,
    handler: async ({ actor, params }) => {
      const p = await plugin((params as any).plugin)
      await plugins.disable(p.id, null)
      await audit(actor, { action: 'extension.disable', targetType: 'plugin', changes: { id: p.id } })
    },
  })
  route('PATCH /plugins/:plugin/settings', {
    summary: 'Change the settings of a plugin',
    policy,
    body: z.record(z.string(), z.union([z.string().max(100_000), z.number(), z.boolean(), z.null()])),
    handler: async ({ actor, params, body }) => {
      const p = await plugin((params as any).plugin)
      const m = p.manifest as unknown as ExtensionManifest
      const plain: Record<string, unknown> = { ...(p.settings as object) }
      const secret: Record<string, unknown> = p.secrets_enc
        ? JSON.parse(decrypt(p.secrets_enc, plugins.secretsContext(p.id)))
        : {}
      for (const [k, v] of Object.entries(body)) {
        const f = m.settings.find((s) => s.key === k)
        if (!f) throw invalid('unknown_setting', { key: k })
        if (
          v !== null &&
          ((f.type === 'number' && typeof v !== 'number') ||
            (f.type === 'boolean' && typeof v !== 'boolean') ||
            (f.type === 'select' && !f.options?.some((o) => o.value === v)))
        )
          throw invalid('invalid_setting', { key: k })
        const to = f.type === 'secret' ? secret : plain
        if (v === null) delete to[k]
        else to[k] = v
      }
      await db
        .updateTable('plugins')
        .set({ settings: JSON.stringify(plain), secrets_enc: plugins.saveSecrets(p.id, secret) })
        .where('id', '=', p.id)
        .execute()
      await audit(actor, {
        action: 'extension.settings',
        targetType: 'plugin',
        changes: { id: p.id, keys: Object.keys(body) },
      })
      if (plugins.isRunning(p.id)) {
        await plugins.stop(p.id)
        await plugins.start(p.id).catch((e) => plugins.disable(p.id, (e as Error).message))
      }
    },
  })
  route('DELETE /plugins/:plugin', {
    summary: 'Remove a plugin with all its data',
    policy,
    handler: async ({ actor, params }) => {
      const p = await plugin((params as any).plugin)
      for (const o of await db.selectFrom('plugins').select(['id', 'manifest']).execute())
        if (p.id in ((o.manifest as any).dependencies ?? {})) throw conflict('plugin_in_use', { by: o.id })
      if (plugins.isRunning(p.id))
        await plugins
          .run(p.id, 'uninstall', '', [])
          .catch((err) => log.warn({ err, plugin: p.id }, 'uninstall hook failed'))
      await plugins.stop(p.id)
      await plugins.dropDatabase(p.id)
      await db.deleteFrom('plugins').where('id', '=', p.id).execute()
      rmSync(plugins.extensionDir('plugin', p.id), { recursive: true, force: true })
      await audit(actor, { action: 'extension.remove', targetType: 'plugin', changes: { id: p.id } })
      bus.live({ topic: 'admin', type: 'extension', data: { id: p.id } })
    },
  })
  route('PUT /theme', {
    summary: 'Choose the theme for everyone. Empty selects the built-in one.',
    policy: read,
    body: z.object({ id: z.string() }),
    handler: async ({ actor, body }) => {
      if (
        body.id &&
        !(await db.selectFrom('themes').select('id').where('id', '=', body.id).executeTakeFirst())
      )
        throw notFound('theme')
      await setSetting('appearance', { theme: body.id })
      await audit(actor, { action: 'extension.theme', targetType: 'theme', changes: { id: body.id } })
    },
  })
  route('DELETE /themes/:theme', {
    summary: 'Remove a theme',
    policy,
    handler: async ({ actor, params }) => {
      const id = (params as any).theme
      if (!(await db.deleteFrom('themes').where('id', '=', id).returning('id').executeTakeFirst()))
        throw notFound('theme')
      if ((await getSetting('appearance')).theme === id) await setSetting('appearance', { theme: '' })
      rmSync(plugins.extensionDir('theme', id), { recursive: true, force: true })
      await audit(actor, { action: 'extension.remove', targetType: 'theme', changes: { id } })
    },
  })

  // ── What the browser loads ──────────────────────────────────────────────
  const pub = router(app, '/appearance', 'Extensions')
  const url = (m: ExtensionManifest, f: string) =>
    `/extensions/${m.kind}/${m.id}/${m.version}/${normalize(f)}`
  pub('GET /', {
    summary: 'Name, branding, theme and interface parts of plugins',
    policy: { public: 'Needed before login. Contains no private data.' },
    query: z.object({ preview: z.string().optional() }),
    response: z.any(),
    handler: async ({ actor, query }) => {
      const g = await getSetting('general')
      const reg = await getSetting('registration')
      const sec = await getSetting('security')
      const active = config.safeMode
        ? ''
        : query.preview && actor && canAdmin(actor, 'admin.extensions.manage')
          ? query.preview
          : (await getSetting('appearance')).theme
      const t = active
        ? await db.selectFrom('themes').selectAll().where('id', '=', active).executeTakeFirst()
        : undefined
      const tm = t?.manifest as unknown as ExtensionManifest | undefined
      const ui = !config.safeMode
        ? (await db.selectFrom('plugins').select('manifest').where('enabled', '=', true).execute())
            .map((p) => p.manifest as unknown as ExtensionManifest)
            .map((m) => ({
              id: m.id,
              name: m.name,
              version: m.version,
              slots: actor ? m.slots : [],
              pages: actor ? m.pages : m.pages.filter((p) => p.scope === 'public'),
              actions: actor ? m.actions : [],
              module: m.ui ? url(m, m.ui) : null,
            }))
            // Visitors only get to know plugins that have something for them.
            .filter((m) => actor || m.pages.length)
        : []
      return {
        name: g.name,
        locale: g.locale,
        timezone: g.timezone,
        legal: g.legal,
        branding: await getSetting('branding'),
        registration: reg.enabled,
        captcha: sec.captcha === 'none' ? null : { kind: sec.captcha, siteKey: sec.captchaSiteKey },
        features: await getSetting('features'),
        statuspage: (await getSetting('statuspage')).enabled,
        selfService: (await getSetting('servers')).selfService,
        logSharing: (await getSetting('servers')).logSharing,
        safeMode: config.safeMode,
        theme: tm
          ? {
              id: tm.id,
              version: tm.version,
              ...tm.theme,
              components: tm.theme?.components ? url(tm, tm.theme.components) : null,
            }
          : null,
        plugins: ui,
      }
    },
  })
  const types: Record<string, string> = {
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.jpg': 'image/jpeg',
    '.woff2': 'font/woff2',
  }
  routes.push({
    method: 'GET',
    url: '/extensions/:kind/:id/:version/*',
    policy: { public: 'Interface files of enabled extensions.' },
  })
  app.get('/extensions/:kind/:id/:version/*', { schema: { hide: true } as any }, async (req, reply) => {
    const p = req.params as { kind: string; id: string; version: string; '*': string }
    const row =
      p.kind === 'theme'
        ? await db
            .selectFrom('themes')
            .select(['version', 'manifest'])
            .where('id', '=', p.id)
            .executeTakeFirst()
        : await db
            .selectFrom('plugins')
            .select(['version', 'manifest'])
            .where('id', '=', p.id)
            .where('enabled', '=', true)
            .executeTakeFirst()
    const f = normalize(p['*'])
    const m = row?.manifest as unknown as ExtensionManifest | undefined
    const type = types[extname(f)]
    // Server code, migrations and other private parts of a package are not public.
    const entry = p.kind === 'theme' ? m?.theme?.components : m?.ui
    const open =
      f === entry ||
      f.startsWith('assets/') ||
      (!!entry && dirname(entry) !== '.' && f.startsWith(`${dirname(entry)}/`) && f !== m?.server)
    if (!row || row.version !== p.version || !type || f.startsWith('..') || !open) throw notFound('file')
    let data: Buffer
    try {
      data = readFileSync(join(plugins.extensionDir(p.kind, p.id, row.version), f))
    } catch {
      throw notFound('file')
    }
    return reply
      .headers({
        'content-type': type,
        'cache-control': 'public, max-age=31536000, immutable',
        ...(extname(f) === '.svg'
          ? { 'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" }
          : {}),
      })
      .send(data)
  })
  const rep = router(app, '/extensions', 'Extensions')
  const errors = new Map<string, number>()
  rep('POST /report', {
    summary: 'Report that an interface part failed',
    policy: { user: true },
    rate: 10,
    body: z.object({
      kind: z.enum(['theme', 'plugin']),
      id: z.string().max(100),
      message: z.string().max(1000),
    }),
    handler: async ({ actor, body }) => {
      const n = (errors.get(`${body.id}:${actor.userId}`) ?? 0) + 1
      errors.set(`${body.id}:${actor.userId}`, n)
      log.warn({ extension: body.id, message: body.message }, 'extension failed in the browser')
      const users = [...errors.keys()].filter((k) => k.startsWith(`${body.id}:`)).length
      if (
        body.kind === 'theme' &&
        (users >= 3 || (n >= 3 && canAdmin(actor, 'admin.extensions.manage'))) &&
        (await getSetting('appearance')).theme === body.id
      ) {
        await setSetting('appearance', { theme: '' })
        errors.clear()
        await audit(null, {
          action: 'extension.theme',
          targetType: 'theme',
          changes: { id: '', reason: 'failed in the browser' },
        })
      }
    },
  })

  // ── Routes of plugins ───────────────────────────────────────────────────
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const) {
    routes.push({
      method,
      url: '/api/v1/plugins/:plugin/*',
      policy: {
        public:
          'Checked below: every plugin route declares who may call it, and the panel enforces that before the plugin runs.',
      },
    })
    app.route({
      method,
      url: '/api/v1/plugins/:plugin/*',
      schema: { hide: true } as any,
      handler: async (req, reply) => {
        const p = req.params as { plugin: string; '*': string }
        const r = plugins.matchRoute(p.plugin, method, p['*'])
        if (!r) throw notFound('route')
        const a = req.actor
        rateLimit(`plugin:${a?.userId ?? req.ip}`, (await getSetting('limits')).plugins, reply)
        if (a?.assistant?.only && method !== 'GET') throw new ApiError(403, 'assistant_not_here')
        if (r.access !== 'public') {
          if (!a) throw new ApiError(401, 'unauthenticated')
          if (req.firstPassword) throw new ApiError(403, 'password_change_required')
          if (req.pending2fa) throw new ApiError(403, 'two_factor_setup_required')
          if (r.access === 'admin' && !canAdmin(a, 'admin.extensions.manage'))
            throw new ApiError(403, 'forbidden')
          if (typeof r.access === 'object') {
            const need = r.access.server
            if (!r.params.serverId || (need !== true && !isPermission(need)))
              throw new ApiError(500, 'invalid_plugin_route')
            r.params.serverId = (
              await requireServer(a, r.params.serverId, need === true ? undefined : (need as any))
            ).server.id
          }
        }
        const out = await plugins.run(p.plugin, 'route', `${r.method} ${r.path}`, [
          {
            params: r.params,
            query: req.query,
            body: req.body ?? null,
            user: a ? { id: a.userId, username: a.username, locale: a.locale } : null,
          },
        ])
        // `{ status: 201, body }` sets the code. An answer may also have a field `status` of its own.
        const custom = typeof out?.status === 'number'
        return reply
          .code(custom ? out.status : 200)
          .type('application/json')
          .send(JSON.stringify((custom ? out.body : out) ?? null))
      },
    })
  }

  // ── Store ───────────────────────────────────────────────────────────────
  const bundled = new URL(
    process.env.AIRLINK_BUNDLED ? './registry/' : '../../../../registry/',
    import.meta.url,
  )
  const get = async (base: string, path: string, max: number): Promise<Buffer> => {
    const u = new URL(path, base)
    if (u.protocol === 'bundled:') {
      const f = normalize(u.pathname).replace(/^\/+/, '')
      if (f.startsWith('..')) throw notFound('file')
      return readFileSync(new URL(f, bundled))
    }
    const r = await safeFetch(u.href, { maxBytes: max, timeout: 30_000 }).catch((e) => {
      throw new ApiError(502, 'download_failed', { message: (e as Error).message })
    })
    if (r.status !== 200) throw new ApiError(502, 'download_failed', { message: `HTTP ${r.status}` })
    return r.body
  }
  async function refresh(r: { id: string; url: string; public_key: string | null }) {
    try {
      const raw = await get(r.url, r.url, 10_000_000)
      // With a key set, an index without a valid signature is refused, however it got here.
      if (r.public_key) {
        const sig = Buffer.from((await get(r.url, `${r.url}.sig`, 10_000)).toString('utf8').trim(), 'base64')
        if (!verifyEd25519(r.public_key, raw, sig)) throw new Error('The signature of the registry is wrong.')
      }
      const idx = registryIndex.parse(JSON.parse(raw.toString('utf8')))
      await db
        .updateTable('registries')
        .set({ index_cache: JSON.stringify(idx), fetched_at: new Date(), error: null })
        .where('id', '=', r.id)
        .execute()
    } catch (e) {
      await db
        .updateTable('registries')
        .set({ error: (e as Error).message.slice(0, 500), fetched_at: new Date() })
        .where('id', '=', r.id)
        .execute()
    }
  }
  const store = router(app, '/admin/store', 'Store')
  const pkg = z.object({
    registry: z.object({
      id: z.string(),
      name: z.string(),
      official: z.boolean(),
      signed: z.boolean(),
      reportUrl: z.string().nullable(),
    }),
    kind: z.string(),
    id: z.string(),
    name: z.string(),
    description: z.string(),
    author: z.string(),
    homepage: z.string().nullable(),
    tags: z.array(z.string()),
    screenshots: z.array(z.string()),
    versions: z.array(z.any()),
    latest: z.string().nullable(),
    installed: z.string().nullable(),
    updateAvailable: z.boolean(),
  })
  store('GET /', {
    summary: 'Browse plugins, themes and images',
    policy: read,
    query: z.object({
      search: z.string().max(100).default(''),
      kind: z.enum(['plugin', 'theme', 'image']).optional(),
      refresh: z.stringbool().default(false),
    }),
    response: z.object({
      items: z.array(pkg),
      errors: z.array(z.object({ registry: z.string(), message: z.string() })),
    }),
    handler: async ({ query: q }) => {
      let regs = await db
        .selectFrom('registries')
        .selectAll()
        .where('enabled', '=', true)
        .orderBy('official', 'desc')
        .orderBy('name')
        .execute()
      await Promise.all(
        regs
          .filter((r) => q.refresh || !r.fetched_at || Date.now() - r.fetched_at.getTime() > 6 * 3_600_000)
          .map(refresh),
      )
      regs = await db
        .selectFrom('registries')
        .selectAll()
        .where('enabled', '=', true)
        .orderBy('official', 'desc')
        .orderBy('name')
        .execute()
      const have = new Map(
        [
          ...(await db.selectFrom('plugins').select(['id', 'version']).execute()),
          ...(await db.selectFrom('themes').select(['id', 'version']).execute()),
        ].map((x) => [x.id, x.version]),
      )
      const s = q.search.toLowerCase()
      const items = regs.flatMap((r) =>
        ((r.index_cache as unknown as RegistryIndex | null)?.packages ?? [])
          .filter(
            (p) =>
              (!q.kind || p.kind === q.kind) &&
              (!s ||
                `${p.name} ${p.description} ${p.id} ${p.tags.join(' ')} ${p.author}`
                  .toLowerCase()
                  .includes(s)),
          )
          .map((p) => {
            const versions = p.versions
              .toSorted((a, b) =>
                semver.compare(semver.coerce(b.version) ?? '0.0.0', semver.coerce(a.version) ?? '0.0.0'),
              )
              .map((v) => ({ ...v, compatible: compatible(v.airlink) }))
            const latest = versions.find((v) => v.compatible)?.version ?? null
            const installed = have.get(p.id) ?? null
            return {
              registry: {
                id: r.id,
                name: r.name,
                official: r.official,
                signed: !!r.public_key,
                reportUrl: (r.index_cache as any).reportUrl ?? null,
              },
              kind: p.kind,
              id: p.id,
              name: p.name,
              description: p.description,
              author: p.author,
              homepage: p.homepage ?? null,
              tags: p.tags,
              screenshots: p.screenshots.map((x) =>
                r.url.startsWith('bundled:')
                  ? `/api/v1/admin/store/${r.id}/file?path=${encodeURIComponent(x)}`
                  : new URL(x, r.url).href,
              ),
              versions,
              latest,
              installed,
              updateAvailable:
                !!installed && !!latest && semver.valid(latest) !== null && semver.gt(latest, installed),
            }
          }),
      )
      return { items, errors: regs.flatMap((r) => (r.error ? [{ registry: r.name, message: r.error }] : [])) }
    },
  })
  store('GET /:registryId/file', {
    summary: 'Screenshot from the bundled registry',
    policy: read,
    query: z.object({ path: z.string().max(300) }),
    raw: true,
    handler: async ({ params, query, reply }) => {
      const r = await db
        .selectFrom('registries')
        .select('url')
        .where('id', '=', (params as any).registryId)
        .executeTakeFirst()
      const type = types[extname(query.path)]
      if (!r?.url.startsWith('bundled:') || !type?.startsWith('image/')) throw notFound('file')
      return reply.type(type).send(await get(r.url, query.path, MAX))
    },
  })
  store('POST /install', {
    summary: 'Install or update a package from a registry',
    policy,
    body: z.object({ registryId: z.uuid(), id: z.string(), version: z.string() }),
    response: installed,
    handler: async ({ actor, body }) => {
      const r = await db
        .selectFrom('registries')
        .selectAll()
        .where('id', '=', body.registryId)
        .executeTakeFirst()
      const p = (r?.index_cache as unknown as RegistryIndex | null)?.packages.find((x) => x.id === body.id)
      const v = p?.versions.find((x) => x.version === body.version)
      if (!r || !p || !v) throw notFound('package')
      const data = await get(r.url, v.url, MAX)
      if (sha256(data).toString('hex') !== v.sha256) throw new ApiError(502, 'checksum_mismatch')
      if (p.kind === 'image') {
        const egg = importEgg(data.toString('utf8'))
        const x = await saveVersion(actor, egg, data.toString('utf8'))
        return { id: x.id, kind: 'image', version: String(x.version), permissions: [] }
      }
      return install(actor, data, `registry:${r.name}`, { id: p.id, version: v.version })
    },
  })
  const regs = router(app, '/admin/registries', 'Store')
  const reg = z.object({
    name: z.string().trim().min(1).max(60),
    url: z.url({ protocol: /^https$/ }).max(500),
    publicKey: z
      .string()
      .regex(/^[\w-]{43}$/)
      .nullable()
      .default(null),
    enabled: z.boolean().default(true),
  })
  regs('GET /', {
    summary: 'Registries',
    policy: read,
    response: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        url: z.string(),
        publicKey: z.string().nullable(),
        official: z.boolean(),
        enabled: z.boolean(),
        fetchedAt: iso.nullable(),
        error: z.string().nullable(),
        packages: z.number(),
      }),
    ),
    handler: async () =>
      (
        await db.selectFrom('registries').selectAll().orderBy('official', 'desc').orderBy('name').execute()
      ).map((r) => ({
        id: r.id,
        name: r.name,
        url: r.url,
        publicKey: r.public_key,
        official: r.official,
        enabled: r.enabled,
        fetchedAt: r.fetched_at,
        error: r.error,
        packages: (r.index_cache as any)?.packages.length ?? 0,
      })),
  })
  regs('POST /', {
    summary: 'Add a registry',
    policy,
    status: 201,
    body: reg,
    response: z.object({ id: z.string(), error: z.string().nullable() }),
    handler: async ({ actor, body: b }) => {
      const id = uuidv7()
      await db
        .insertInto('registries')
        .values({ id, name: b.name, url: b.url, public_key: b.publicKey, enabled: b.enabled })
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await refresh({ id, url: b.url, public_key: b.publicKey })
      await audit(actor, { action: 'registry.create', targetType: 'registry', targetId: id, changes: b })
      return {
        id,
        error: (
          await db.selectFrom('registries').select('error').where('id', '=', id).executeTakeFirstOrThrow()
        ).error,
      }
    },
  })
  regs('PATCH /:registryId', {
    summary: 'Switch a registry on or off',
    policy,
    body: z.object({ enabled: z.boolean() }),
    handler: async ({ actor, params, body }) => {
      const r = await db
        .updateTable('registries')
        .set(body)
        .where('id', '=', (params as any).registryId)
        .returning('id')
        .executeTakeFirst()
      if (!r) throw notFound('registry')
      await audit(actor, { action: 'registry.update', targetType: 'registry', targetId: r.id, changes: body })
    },
  })
  regs('DELETE /:registryId', {
    summary: 'Remove a registry',
    policy,
    handler: async ({ actor, params }) => {
      const r = await db
        .deleteFrom('registries')
        .where('id', '=', (params as any).registryId)
        .where('official', '=', false)
        .returning('id')
        .executeTakeFirst()
      if (!r) throw notFound('registry')
      await audit(actor, { action: 'registry.delete', targetType: 'registry', targetId: r.id })
    },
  })

  app.addHook('onReady', async () => {
    await db
      .insertInto('registries')
      .values({ id: uuidv7(), name: 'Airlink', url: 'bundled:/index.json', official: true })
      .onConflict((c) => c.column('name').doNothing())
      .execute()
    // An update of the panel can bring new packages.
    await db.updateTable('registries').set({ fetched_at: null }).where('url', 'like', 'bundled:%').execute()
    // Started after the server is up, so a slow plugin never delays it.
    setTimeout(() => plugins.startAll().catch((err) => log.error({ err }, 'plugins could not be started')), 0)
  })
  app.addHook('onClose', () => plugins.stopAll().then(() => {}))
}

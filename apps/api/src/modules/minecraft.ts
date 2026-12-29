import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { config } from '../core/config.ts'
import { randomToken, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, invalid, notFound } from '../core/errors.ts'
import { serverFiles } from '../core/files.ts'
import { router, routes } from '../core/http.ts'
import { defineCron } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import { notifyUsers } from '../core/notify.ts'
import type { ServerAccess } from '../core/policy.ts'
import { getSecret, getSetting, setSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'
import { editConfig, known, parseConfig, type Value } from '../mc/configs.ts'
import {
  best,
  type ContentKind,
  describe,
  descriptors,
  identify,
  logos,
  plan,
  pluginCommands,
  sources,
} from '../mc/content.ts'
import {
  folderFor,
  offerPack,
  presets,
  setupKinds,
  setupNote,
  setupSettings,
  setupState,
  start,
} from '../mc/jobs.ts'
import { at, plain, readNbt, type Tag, writeNbt } from '../mc/nbt.ts'
import { mergeInWorker } from '../mc/packs.ts'
import { assets, isBedrock } from '../mc/pictures.ts'
import { editFile, editLive } from '../mc/player-edit.ts'
import { ask, forget, type Info, info, inspect, running, type Srv, say } from '../mc/server.ts'
import { compare, getJson, javaOf, software } from '../mc/software.ts'
import { live, liveData, onlinePlayers, pictures } from './minecraft-live.ts'
import { assertIdle, onPurge, touchServer } from './servers.ts'

export const tools = [
  'eula',
  'software',
  'content',
  'players',
  'configs',
  'worlds',
  'motd',
  'datapacks',
  'resourcepacks',
  'performance',
  'setups',
] as const
type Tool = (typeof tools)[number]
/** The closest setting wins: server, then image, then the whole installation. */
export async function toolsOf(s: { features: unknown; image_version_id: string }) {
  const g = (await getSetting('minecraft')) as {
    tools: Record<string, boolean>
    images: Record<string, Record<string, boolean>>
  }
  const image = (
    await db
      .selectFrom('image_versions')
      .select('image_id')
      .where('id', '=', s.image_version_id)
      .executeTakeFirstOrThrow()
  ).image_id
  const own = (s.features as { tools?: Record<string, boolean> }).tools ?? {}
  return Object.fromEntries(
    tools.map((t) => [t, own[t] ?? g.images?.[image]?.[t] ?? g.tools[t] ?? true]),
  ) as Record<Tool, boolean>
}
const json = z.record(z.string(), z.any())
const relative = z
  .string()
  .min(1)
  .max(500)
  .refine((p) => !p.startsWith('/') && !p.split('/').includes('..') && !/[\0\r\n]/.test(p))
const worldName = z.string().regex(/^(?!\.)[\w. -]{1,64}$/)
const flags = {
  aikar: {
    minMemory: 0,
    args: '-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+AlwaysPreTouch -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=20 -XX:G1HeapWastePercent=5 -XX:G1MixedGCCountTarget=4 -XX:InitiatingHeapOccupancyPercent=15 -XX:G1MixedGCLiveThresholdPercent=90 -XX:G1RSetUpdatingPauseTimePercent=5 -XX:SurvivorRatio=32 -XX:+PerfDisableSharedMem -XX:MaxTenuringThreshold=1',
  },
  zgc: {
    minMemory: 10_000_000_000,
    args: '-XX:+UseZGC -XX:+AlwaysPreTouch -XX:+DisableExplicitGC -XX:+PerfDisableSharedMem',
  },
  velocity: {
    minMemory: 0,
    args: '-XX:+UseG1GC -XX:G1HeapRegionSize=4M -XX:+UnlockExperimentalVMOptions -XX:+ParallelRefProcEnabled -XX:+AlwaysPreTouch -XX:MaxInlineLevel=15',
  },
  default: { minMemory: 0, args: '' },
} as const

const offlineUuid = async (name: string) => {
  const { createHash } = await import('node:crypto')
  const h = createHash('md5').update(`OfflinePlayer:${name}`).digest()
  h[6] = (h[6]! & 0x0f) | 0x30
  h[8] = (h[8]! & 0x3f) | 0x80
  return dash(h.toString('hex'))
}
const dash = (u: string) =>
  u.replaceAll('-', '').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
const world = async (s: Srv) => {
  const t = (await serverFiles(s).text('server.properties')) ?? ''
  const p = Object.fromEntries(parseConfig(t, 'properties').map((f) => [f.path[0], f.value]))
  return { props: p, level: String(p['level-name'] || 'world') }
}
/** Newer versions keep player files in another folder. */
const playerDirs = async (s: Srv, level: string) => {
  const f = serverFiles(s)
  const v = (await f.list(level)).some((e) => e.name === 'players')
  return v
    ? { data: `${level}/players/data`, stats: `${level}/players/stats` }
    : { data: `${level}/playerdata`, stats: `${level}/stats` }
}

export default function minecraft(app: FastifyInstance) {
  const route = router(app, '/servers/:serverId/minecraft', 'Minecraft')
  /** Checks that the tool is switched on and that the server runs Minecraft. */
  async function use(
    a: ServerAccess,
    tool: Tool,
    needInfo = true,
  ): Promise<{ s: Srv; i: Info; f: ReturnType<typeof serverFiles>; up: boolean }> {
    const s = a.server as unknown as Srv
    if (!(await toolsOf(s))[tool]) throw new ApiError(403, 'tool_disabled', { tool })
    const i = needInfo ? await info(s) : null
    if (needInfo && !i) throw conflict('not_minecraft')
    return { s, i: i!, f: serverFiles(s), up: running(s.state) }
  }
  const did = (actor: { userId: string } & any, s: Srv, action: string, changes: Record<string, any> = {}) =>
    audit(actor, {
      action: `server.minecraft.${action}`,
      targetType: 'server',
      targetId: s.id,
      serverId: s.id,
      changes,
    })

  pictures(router(app, '/minecraft', 'Minecraft'))
  live(route, use, did)

  route('GET /', {
    summary: 'What runs here and which tools fit',
    policy: { server: 'server.files.read' },
    response: z.object({
      supported: z.boolean(),
      info: json.nullable(),
      tools: z.record(z.string(), z.boolean()),
      eula: z.boolean().nullable(),
      modpack: json.nullable(),
    }),
    handler: async ({ access }) => {
      const s = access.server as unknown as Srv
      const i = await info(s).catch((e) => {
        if (e instanceof ApiError && e.code === 'node_offline') return null
        throw e
      })
      const on = await toolsOf(s)
      const fits: Record<string, boolean> = i
        ? {
            eula: i.kind !== 'proxy',
            software: true,
            content: !!i.folder,
            players: i.kind !== 'proxy',
            configs: true,
            worlds: i.kind !== 'proxy',
            motd: true,
            datapacks: i.kind !== 'proxy' && compare(i.version, '1.13') >= 0,
            resourcepacks: i.kind !== 'proxy',
            performance: i.kind !== 'vanilla',
            setups: !!i.folder,
          }
        : {}
      const eula =
        i && i.kind !== 'proxy'
          ? /^\s*eula\s*=\s*true/im.test((await serverFiles(s).text('eula.txt')) ?? '')
          : null
      return {
        supported: !!i,
        info: i,
        tools: Object.fromEntries(tools.map((t) => [t, !!fits[t] && on[t]])),
        eula,
        modpack: (s.features as any).modpack ?? null,
      }
    },
  })
  route('GET /commands', {
    summary: 'Commands that installed plugins add, for suggestions',
    policy: { server: 'server.console.send' },
    response: z.array(z.object({ name: z.string(), description: z.string(), plugin: z.string() })),
    handler: async ({ access }) => {
      const s = access.server as unknown as Srv
      const i = await info(s)
      if (!i?.folder || i.kind === 'mods') return []
      const files = (await serverFiles(s).list(i.folder))
        .filter((e) => e.kind === 'file' && e.name.endsWith('.jar'))
        .slice(0, 300)
      return (
        await inspect(
          s,
          files.map((e) => `${i.folder}/${e.name}`),
          ['plugin.yml'],
        )
      )
        .flatMap((x) => pluginCommands(x.entries['plugin.yml'] ?? ''))
        .slice(0, 2000)
    },
  })
  route('POST /eula', {
    summary: 'Accept the Minecraft EULA. Only a person can do this.',
    policy: { server: 'server.files.write' },
    body: z.object({ accept: z.literal(true) }),
    handler: async ({ actor, access }) => {
      if (actor.type !== 'user' || actor.impersonatorId) throw new ApiError(403, 'session_required')
      const { s, f } = await use(access, 'eula')
      await f.write(
        'eula.txt',
        `# Accepted by ${actor.username} in the panel on ${new Date().toISOString()}\n# https://aka.ms/MinecraftEULA\neula=true\n`,
      )
      await did(actor, s, 'eula')
    },
  })

  // ── Software ────────────────────────────────────────────────────────────
  route('GET /software', {
    summary: 'Available software',
    policy: { server: 'server.content.read' },
    response: z.array(z.object({ id: z.string(), name: z.string(), kind: z.string() })),
    handler: async ({ access }) => {
      await use(access, 'software')
      return Object.entries(software).map(([id, p]) => ({ id, name: p.name, kind: p.kind }))
    },
  })
  const pick = z.object({
    software: z.enum(Object.keys(software) as [string]),
    version: z.string().regex(/^[\w.-]{1,40}$/),
    build: z
      .string()
      .regex(/^[\w.+-]{1,40}$/)
      .optional(),
  })
  route('GET /software/:software/versions', {
    summary: 'Versions of one software',
    policy: { server: 'server.content.read' },
    response: z.array(z.string()),
    handler: async ({ access, params }) => {
      await use(access, 'software')
      const p = Object.hasOwn(software, (params as any).software) ? software[(params as any).software] : null
      if (!p) throw notFound('software')
      return p.versions()
    },
  })
  route('POST /software/check', {
    summary: 'What a change would mean',
    policy: { server: 'server.content.read' },
    rate: 30,
    body: pick,
    response: z.object({
      build: json,
      java: z.number(),
      warnings: z.array(z.object({ code: z.string(), params: json })),
    }),
    handler: async ({ access, body }) => {
      const { s, i } = await use(access, 'software')
      const p = software[body.software]!
      const b = await p.build(body.version, body.build)
      const java = await javaOf(body.software, body.version)
      const w: { code: string; params: object }[] = []
      if (!b.stable) w.push({ code: 'unstable_build', params: { build: b.build } })
      if (i.kind !== 'proxy' && p.kind !== 'proxy' && compare(body.version, i.version) < 0)
        w.push({ code: 'world_downgrade', params: { from: i.version, to: body.version } })
      if (java !== i.java) w.push({ code: 'java_change', params: { from: i.java, to: java } })
      const own = await db
        .selectFrom('server_content')
        .selectAll()
        .where('server_id', '=', s.id)
        .where('kind', 'in', ['plugin', 'mod'])
        .execute()
      if (p.kind !== i.kind && i.kind !== 'vanilla')
        w.push({ code: 'content_type_change', params: { from: i.kind, to: p.kind, count: own.length } })
      if ((p.kind === 'vanilla') !== (i.kind === 'vanilla') && (p.kind === 'plugins' || i.kind === 'plugins'))
        w.push({ code: 'world_layout', params: {} })
      if (p.kind === i.kind && p.kind !== 'proxy') {
        const bad = (
          await Promise.all(
            own.slice(0, 40).map(async (c) => ({
              c,
              b: await best(
                c.source,
                c.project_id,
                { loaders: p.loaders, version: body.version },
                c.kind as ContentKind,
              ).catch(() => undefined),
            })),
          )
        ).filter((x) => x.b === null || x.b?.exact === false)
        if (bad.length) w.push({ code: 'content_incompatible', params: { names: bad.map((x) => x.c.name) } })
      }
      if (body.software === 'folia') w.push({ code: 'folia_plugins', params: {} })
      return { build: b, java, warnings: w }
    },
  })
  route('POST /software', {
    summary: 'Change software or version',
    policy: { server: 'server.content.manage' },
    rate: 10,
    status: 202,
    body: pick.extend({ backup: z.boolean().default(true) }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access, body }) => {
      const { s } = await use(access, 'software')
      await assertIdle(s.id)
      await software[body.software]!.build(body.version, body.build)
      return {
        jobId: await start('mc.software', s, actor.userId, {
          ...body,
          label: `${software[body.software]!.name} ${body.version}`,
        }),
      }
    },
  })

  // ── Content ─────────────────────────────────────────────────────────────
  const kinds = z.enum(['plugin', 'mod', 'modpack', 'datapack', 'resourcepack'])
  const target = (i: Info) => ({ loaders: i.loaders, version: i.kind === 'proxy' ? '' : i.version })
  const inspected = new Map<string, Awaited<ReturnType<typeof inspect>>[number]>()
  const nobody = new Map<string, number>()
  const scan = async (s: Srv, i: Info) => {
    if (!i.folder) return []
    const files = (await serverFiles(s).list(i.folder)).filter(
      (e) => e.kind === 'file' && /\.jar(\.disabled)?$/.test(e.name),
    )
    const rows = new Map(
      (await db.selectFrom('server_content').selectAll().where('server_id', '=', s.id).execute()).map((r) => [
        r.path,
        r,
      ]),
    )
    const unknown = files.filter((e) => !rows.has(`${i.folder}/${e.name.replace(/\.disabled$/, '')}`))
    // Reading and hashing big files takes seconds, so the result is kept until the file changes.
    const mark = (e: (typeof files)[number]) => `${s.id}:${i.folder}/${e.name}:${e.size}:${e.modified}`
    const fresh = unknown.filter((e) => !inspected.has(mark(e)))
    for (const x of await inspect(
      s,
      fresh.map((e) => `${i.folder}/${e.name}`),
      descriptors,
      true,
    )) {
      const e = fresh.find((y) => `${i.folder}/${y.name}` === x.path)
      if (e) inspected.set(mark(e), x)
    }
    const seen = new Map(
      unknown.flatMap((e) => {
        const x = inspected.get(mark(e))
        return x ? [[x.path, x] as const] : []
      }),
    )
    while (inspected.size > 5000) inspected.delete(inspected.keys().next().value!)
    // Files that were uploaded by hand are matched by checksum, so they can be updated as well.
    // Files that nobody knew are asked for again after some hours.
    const ask = [...seen.values()].flatMap((x) =>
      x.sha512 && (nobody.get(x.sha512) ?? 0) < Date.now() ? [x.sha512] : [],
    )
    const hits = await identify(ask).then(
      (l) => {
        for (const h of ask) if (!l.has(h)) nobody.set(h, Date.now() + 6 * 3_600_000)
        while (nobody.size > 5000) nobody.delete(nobody.keys().next().value!)
        return l
      },
      () => new Map(),
    )
    for (const [path, x] of seen) {
      const v = x.sha512 && hits.get(x.sha512)
      if (!v) continue
      const d = describe(x.entries)
      const row = {
        id: uuidv7(),
        server_id: s.id,
        kind: i.kind === 'mods' ? 'mod' : 'plugin',
        path: path.replace(/\.disabled$/, ''),
        source: v.source,
        project_id: v.projectId,
        version_id: v.id,
        name: d?.name || v.file?.name || path,
        version: v.version,
        icon_url: null,
        sha512: x.sha512!,
        pinned: false,
        dependencies: '[]',
      }
      await db
        .insertInto('server_content')
        .values(row)
        .onConflict((c) => c.doNothing())
        .execute()
      rows.set(row.path, { ...row, dependencies: [], installed_at: new Date() } as any)
    }
    // Logos of files that were recognised by their checksum.
    const bare = [...rows.values()].filter((r) => r.source === 'modrinth' && r.icon_url === null)
    if (bare.length) {
      const p = await getJson<any[]>(
        `https://api.modrinth.com/v2/projects?${new URLSearchParams({ ids: JSON.stringify([...new Set(bare.map((r) => r.project_id))].slice(0, 200)) })}`,
      ).catch(() => [])
      for (const x of p)
        for (const r of bare.filter((y) => y.project_id === x.id)) {
          r.icon_url = x.icon_url ?? ''
          await db
            .updateTable('server_content')
            .set({ icon_url: r.icon_url })
            .where('server_id', '=', s.id)
            .where('path', '=', r.path)
            .execute()
        }
    }
    const list = files.map((e) => {
      const base = `${i.folder}/${e.name.replace(/\.disabled$/, '')}`
      const r = rows.get(base)
      const d = seen.get(`${i.folder}/${e.name}`)
      const m = d && describe(d.entries)
      return {
        path: `${i.folder}/${e.name}`,
        file: e.name,
        enabled: !e.name.endsWith('.disabled'),
        size: e.size,
        name: r?.name || m?.name || e.name,
        version: r?.version || m?.version || '',
        source: r?.source ?? null,
        projectId: r?.project_id ?? null,
        versionId: r?.version_id ?? null,
        icon: r?.icon_url || null,
        pinned: r?.pinned ?? false,
        wrongLoader:
          !!m &&
          !i.loaders.some(
            (l) => l === m.loader || (m.loader === 'paper' && ['spigot', 'bukkit', 'folia'].includes(l)),
          ),
      }
    })
    // Test versions and files from elsewhere have no known checksum. A project with the same name lends its logo.
    const plain = (n: string) =>
      n
        .toLowerCase()
        .replace(/[-_ ](spigot|paper|bukkit|velocity|bungee(cord)?|fabric|neoforge|forge|plugin)$/, '')
        .replaceAll(/[^a-z0-9]+/g, '-')
        .replaceAll(/^-|-$/g, '')
    const without = [...new Set(list.filter((x) => !x.icon).map((x) => plain(x.name)))].filter(Boolean)
    if (without.length) {
      const l = await logos(without.sort().slice(0, 100)).catch(
        () => ({}) as Awaited<ReturnType<typeof logos>>,
      )
      for (const x of list) {
        const p = l[plain(x.name)]
        if (!x.icon && p && plain(p.name) === plain(x.name)) x.icon = p.icon
      }
    }
    return list
  }
  const autoMode = z
    .enum(['off', 'install', 'restart'])
    .describe('`install` updates every night, `restart` also restarts the server if nobody plays')
  route('PUT /content/auto', {
    summary: 'Install updates by itself',
    policy: { server: 'server.content.manage' },
    body: z.object({ mode: autoMode }),
    handler: async ({ actor, access, body }) => {
      const { s } = await use(access, 'content')
      await db
        .updateTable('servers')
        .set({ features: sql`features || ${JSON.stringify({ autoUpdate: body.mode })}::jsonb` })
        .where('id', '=', s.id)
        .execute()
      await did(actor, s, 'content.auto', { mode: body.mode })
    },
  })
  route('GET /content', {
    summary: 'Installed plugins or mods',
    policy: { server: 'server.content.read' },
    response: z.object({
      folder: z.string().nullable(),
      kind: z.string(),
      sources: z.array(z.object({ id: z.string(), name: z.string(), kinds: z.array(z.string()) })),
      items: z.array(json),
      auto: autoMode,
    }),
    handler: async ({ access }) => {
      const { s, i } = await use(access, 'content')
      const cf = !!(await getSecret('minecraft.curseforgeKey'))
      return {
        folder: i.folder,
        kind: i.kind === 'mods' ? 'mod' : 'plugin',
        sources: Object.entries(sources)
          .filter(([k, x]) => (k !== 'curseforge' || cf) && (i.kind !== 'mods' || x.kinds.includes('mod')))
          .map(([id, x]) => ({ id, name: x.name, kinds: x.kinds })),
        items: await scan(s, i),
        auto: ((s.features as any).autoUpdate ?? 'off') as 'off',
      }
    },
  })
  const q = z.object({
    source: z.enum(Object.keys(sources) as [string]),
    kind: kinds,
    query: z.string().max(100).default(''),
    offset: z.coerce.number().int().min(0).max(10_000).default(0),
    all: z.stringbool().default(false),
  })
  route('GET /content/search', {
    summary: 'Search a content source',
    policy: { server: 'server.content.read' },
    rate: 60,
    query: q,
    response: z.object({ total: z.number(), items: z.array(json) }),
    handler: async ({ access, query }) => {
      const { i } = await use(
        access,
        query.kind === 'datapack' ? 'datapacks' : query.kind === 'resourcepack' ? 'resourcepacks' : 'content',
      )
      return sources[query.source]!.search(
        query.kind,
        query.query,
        query.all
          ? null
          : query.kind === 'modpack'
            ? { loaders: ['fabric', 'quilt', 'forge', 'neoforge'], version: '' }
            : target(i),
        query.offset,
      )
    },
  })
  route('GET /content/project', {
    summary: 'Details and versions of a project',
    policy: { server: 'server.content.read' },
    rate: 60,
    query: z.object({
      source: z.enum(Object.keys(sources) as [string]),
      id: z.string().max(100),
      kind: kinds,
      all: z.stringbool().default(false),
    }),
    response: z.object({ project: json, versions: z.array(json) }),
    handler: async ({ access, query }) => {
      const { i } = await use(access, 'content')
      const x = sources[query.source]!
      const [project, versions] = await Promise.all([
        x.project(query.id),
        x.versions(query.id, query.all || query.kind === 'modpack' ? null : target(i), query.kind),
      ])
      return { project, versions: versions.slice(0, 100) }
    },
  })
  const want = z.object({
    kind: kinds.exclude(['modpack']),
    items: z
      .array(
        z.object({
          source: z.enum(Object.keys(sources) as [string]),
          projectId: z.string().max(100),
          versionId: z.string().max(100).optional(),
        }),
      )
      .min(1)
      .max(50),
  })
  const planFor = async (s: Srv, i: Info, b: z.output<typeof want>) => {
    const have = new Set(
      (
        await db
          .selectFrom('server_content')
          .select(['source', 'project_id'])
          .where('server_id', '=', s.id)
          .execute()
      ).map((r) => `${r.source}:${r.project_id}`),
    )
    for (const x of b.items) have.delete(`${x.source}:${x.projectId}`)
    return plan(b.items, target(i), b.kind, have)
  }
  route('POST /content/plan', {
    summary: 'What an installation would do',
    policy: { server: 'server.content.read' },
    rate: 60,
    body: want,
    response: json,
    handler: async ({ access, body }) => {
      const { s, i } = await use(access, 'content')
      return planFor(s, i, body)
    },
  })
  route('POST /content/install', {
    summary: 'Install or update with dependencies',
    policy: { server: 'server.content.manage' },
    rate: 30,
    status: 202,
    body: want.extend({ allowIncompatible: z.boolean().default(false), world: worldName.optional() }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access, body }) => {
      const { s, i } = await use(
        access,
        body.kind === 'datapack' ? 'datapacks' : body.kind === 'resourcepack' ? 'resourcepacks' : 'content',
      )
      await assertIdle(s.id)
      if (
        ['plugin', 'mod'].includes(body.kind) &&
        (!i.folder || (body.kind === 'mod') !== (i.kind === 'mods'))
      )
        throw conflict('unsupported_software')
      const p = await planFor(s, i, body)
      if (p.missing.length || p.conflicts.length || p.items.some((x) => !x.exact)) {
        if (!body.allowIncompatible)
          throw conflict('content_problems', {
            missing: p.missing,
            conflicts: p.conflicts,
            inexact: p.items.filter((x) => !x.exact).map((x) => x.name),
          })
      }
      if (!p.items.length) throw notFound('version')
      const folder = folderFor(body.kind, i, body.world ?? (await world(s)).level)
      const jobId = await start('mc.content', s, actor.userId, {
        kind: body.kind,
        folder,
        items: p.items.map((x) => ({ ...x, version: { ...x.version, changelog: '' } })),
        label: p.items[0]!.name,
      })
      await did(actor, s, 'content.install', { items: p.items.map((x) => `${x.name} ${x.version.version}`) })
      return { jobId }
    },
  })
  route('POST /content/modpack', {
    summary: 'Install a modpack',
    policy: { server: 'server.content.manage' },
    rate: 10,
    status: 202,
    body: z.object({
      projectId: z.string().max(100),
      versionId: z.string().max(100),
      backup: z.boolean().default(true),
    }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access, body }) => {
      const { s } = await use(access, 'content')
      await assertIdle(s.id)
      const m = sources.modrinth!
      const [p, v] = await Promise.all([
        m.project(body.projectId),
        m.versions(body.projectId, null, 'modpack'),
      ])
      const x = v.find((y) => y.id === body.versionId)
      if (!x?.file) throw notFound('version')
      await did(actor, s, 'modpack', { name: p.name, version: x.version })
      return {
        jobId: await start('mc.modpack', s, actor.userId, {
          url: x.file.url,
          checksum: x.file.checksum,
          name: p.name,
          version: x.version,
          backup: body.backup,
          label: `${p.name} ${x.version}`,
        }),
      }
    },
  })
  route('POST /content/action', {
    summary: 'Enable, disable, pin or remove',
    policy: { server: 'server.content.manage' },
    body: z.object({
      action: z.enum(['enable', 'disable', 'pin', 'unpin', 'remove']),
      paths: z.array(relative).min(1).max(200),
    }),
    response: z.object({ neededBy: z.array(z.object({ name: z.string(), by: z.string() })) }),
    handler: async ({ actor, access, body }) => {
      const { s, i, f } = await use(access, 'content')
      if (
        body.paths.some(
          (p) => !p.startsWith(`${i.folder}/`) || p.split('/').length !== 2 || !/\.jar(\.disabled)?$/.test(p),
        )
      )
        throw invalid('invalid_path')
      const base = body.paths.map((p) => p.replace(/\.disabled$/, ''))
      const all = await db.selectFrom('server_content').selectAll().where('server_id', '=', s.id).execute()
      const neededBy = ['disable', 'remove'].includes(body.action)
        ? all
            .filter((r) => base.includes(r.path))
            .flatMap((r) =>
              all
                .filter((o) => !base.includes(o.path) && (o.dependencies as string[]).includes(r.project_id))
                .map((o) => ({ name: r.name, by: o.name })),
            )
        : []
      if (body.action === 'pin' || body.action === 'unpin')
        await db
          .updateTable('server_content')
          .set({ pinned: body.action === 'pin' })
          .where('server_id', '=', s.id)
          .where('path', 'in', base)
          .execute()
      else if (body.action === 'remove') {
        await f.remove(body.paths)
        await db
          .deleteFrom('server_content')
          .where('server_id', '=', s.id)
          .where('path', 'in', base)
          .execute()
      } else
        for (const p of base) {
          const [from, to] = body.action === 'disable' ? [p, `${p}.disabled`] : [`${p}.disabled`, p]
          if (body.paths.includes(from)) await f.move(from, to)
        }
      await did(actor, s, `content.${body.action}`, { files: base })
      return { neededBy }
    },
  })
  async function updates(s: Srv, i: Info) {
    const rows = await db
      .selectFrom('server_content')
      .selectAll()
      .where('server_id', '=', s.id)
      .where('pinned', '=', false)
      .where('kind', 'in', ['plugin', 'mod', 'datapack'])
      .execute()
    const out: {
      path: string
      source: string
      projectId: string
      name: string
      from: string
      to: string
      versionId: string
      changelog: string
    }[] = []
    for (let n = 0; n < rows.length; n += 6)
      await Promise.all(
        rows.slice(n, n + 6).map(async (r) => {
          const b = await best(r.source, r.project_id, target(i), r.kind as ContentKind).catch(() => null)
          if (b?.exact && b.version.id !== r.version_id && b.version.file)
            out.push({
              path: r.path,
              source: r.source,
              projectId: r.project_id,
              name: r.name,
              from: r.version,
              to: b.version.version,
              versionId: b.version.id,
              changelog: b.version.changelog,
            })
        }),
      )
    const p = software[i.software]!
    const latest = (await p.versions().catch(() => []))[0]
    const build = await p.build(i.version).catch(() => null)
    return {
      items: out.sort((a, b) => a.name.localeCompare(b.name)),
      software: {
        latest: latest && compare(latest, i.version) > 0 ? latest : null,
        build:
          build && i.build && build.build !== i.build && compare(build.build, i.build) > 0
            ? build.build
            : null,
      },
    }
  }
  route('GET /updates', {
    summary: 'Available updates',
    policy: { server: 'server.content.read' },
    rate: 20,
    response: json,
    handler: async ({ access }) => {
      const { s, i } = await use(access, 'content')
      return updates(s, i)
    },
  })

  // ── Players ─────────────────────────────────────────────────────────────
  route('GET /players', {
    summary: 'Online and known players',
    policy: { server: 'server.players.read' },
    response: z.object({
      online: z.array(z.string()),
      max: z.number().nullable(),
      whitelistEnabled: z.boolean(),
      players: z.array(json),
      bannedIps: z.array(json),
    }),
    handler: async ({ access }) => {
      const { s, f } = await use(access, 'players')
      const [cache, white, ops, bans, ips, w, gate] = await Promise.all([
        f.json<any[]>('usercache.json'),
        f.json<any[]>('whitelist.json'),
        f.json<any[]>('ops.json'),
        f.json<any[]>('banned-players.json'),
        f.json<any[]>('banned-ips.json'),
        world(s),
        // Floodgate puts this in front of the names of Bedrock players.
        f.text('plugins/floodgate/config.yml').then((t) => t ?? f.text('config/floodgate/config.yml')),
      ])
      const { online, max } = s.state === 'running' ? await onlinePlayers(s) : { online: [], max: null }
      const all = new Map<string, any>()
      const add = (l: any[] | null, patch: (x: any) => object) => {
        for (const x of Array.isArray(l) ? l : [])
          if (x?.uuid) all.set(x.uuid, { uuid: x.uuid, name: x.name ?? '', ...all.get(x.uuid), ...patch(x) })
      }
      add(cache, () => ({}))
      add(white, () => ({ whitelisted: true }))
      add(ops, (x) => ({ op: x.level ?? 4 }))
      add(bans, (x) => ({
        banned: { reason: x.reason, source: x.source, created: x.created, expires: x.expires },
      }))
      const prefix = String(
        (gate && parseConfig(gate, 'yaml').find((x) => x.path[0] === 'username-prefix')?.value) ?? '.',
      )
      for (const p of all.values()) {
        p.online = online.includes(p.name)
        p.bedrock = isBedrock(p.uuid)
        p.displayName =
          p.bedrock && prefix && p.name.startsWith(prefix) ? p.name.slice(prefix.length) : p.name
      }
      return {
        online,
        max,
        whitelistEnabled: w.props['white-list'] === true,
        players: [...all.values()].sort(
          (a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name),
        ),
        bannedIps: Array.isArray(ips) ? ips : [],
      }
    },
  })
  route('GET /players/:uuid', {
    summary: 'Inventory, position and statistics of a player',
    policy: { server: 'server.players.read' },
    params: z.object({ serverId: z.string(), uuid: z.guid() }),
    response: json,
    handler: async ({ access, params }) => {
      const { s, f } = await use(access, 'players')
      const uuid = (params as any).uuid.toLowerCase()
      const d = await playerDirs(s, (await world(s)).level)
      // The file is only written when the world is saved. Somebody who plays right now is read from the server.
      const now = s.state === 'running' ? await liveData(s, uuid) : null
      const [raw, stats] = await Promise.all([
        now ? null : f.read(`${d.data}/${uuid}.dat`, 5_000_000),
        f.json<any>(`${d.stats}/${uuid}.json`),
      ])
      if (!raw && !now) throw notFound('player_data')
      const n = now ?? plain(readNbt(raw!))
      const item = (x: any) => ({
        slot: x.Slot ?? null,
        id: x.id,
        count: x.count ?? x.Count ?? 1,
        name: x.components?.['minecraft:custom_name'] ?? x.tag?.display?.Name ?? null,
        enchantments: x.components?.['minecraft:enchantments'] ?? x.tag?.Enchantments ?? null,
        damage: x.components?.['minecraft:damage'] ?? x.tag?.Damage ?? null,
      })
      const worn = Object.entries((n.equipment ?? {}) as Record<string, any>).map(([k, v]) => ({
        ...item(v),
        slot: k,
      }))
      const c = stats?.stats?.['minecraft:custom'] ?? {}
      return {
        live: !!now,
        health: n.Health ?? null,
        food: n.foodLevel ?? null,
        level: n.XpLevel ?? 0,
        selected: n.SelectedItemSlot ?? null,
        gamemode: ['survival', 'creative', 'adventure', 'spectator'][n.playerGameType ?? 0],
        position: n.Pos ?? null,
        dimension: n.Dimension ?? null,
        inventory: (n.Inventory ?? []).map(item),
        equipment: worn,
        enderChest: (n.EnderItems ?? []).map(item),
        stats: {
          playTicks: c['minecraft:play_time'] ?? c['minecraft:play_one_minute'] ?? null,
          deaths: c['minecraft:deaths'] ?? 0,
          mobKills: c['minecraft:mob_kills'] ?? 0,
          playerKills: c['minecraft:player_kills'] ?? 0,
          walkedCm: c['minecraft:walk_one_cm'] ?? 0,
          jumps: c['minecraft:jump'] ?? 0,
          mined: Object.values((stats?.stats?.['minecraft:mined'] ?? {}) as Record<string, number>).reduce(
            (a, b) => a + b,
            0,
          ),
        },
      }
    },
  })
  const spot = z.object({
    place: z.enum(['inventory', 'ender']),
    slot: z.number().int().min(-106).max(103),
  })
  const itemId = z.string().regex(/^([a-z0-9_.-]{1,40}:)?[a-z0-9_./-]{1,80}$/)
  const count = z.number().int().min(1).max(99)
  route('POST /players/:uuid/edit', {
    summary: 'Change inventory, health, level or place of a player',
    policy: { server: 'server.players.manage' },
    rate: 120,
    params: z.object({ serverId: z.string(), uuid: z.guid() }),
    body: z.discriminatedUnion('do', [
      z.object({ do: z.literal('set'), at: spot, id: itemId.nullable(), count }),
      z.object({ do: z.literal('count'), at: spot, count }),
      z.object({ do: z.literal('move'), at: spot, to: spot }),
      z.object({ do: z.literal('give'), id: itemId, count: z.number().int().min(1).max(2304) }),
      z.object({ do: z.literal('empty'), place: spot.shape.place }),
      z.object({
        do: z.literal('gamemode'),
        value: z.enum(['survival', 'creative', 'adventure', 'spectator']),
      }),
      z.object({ do: z.literal('heal') }),
      z.object({ do: z.literal('level'), value: z.number().int().min(0).max(100_000) }),
      z.object({ do: z.literal('teleport'), x: z.number(), y: z.number(), z: z.number() }),
      z.object({ do: z.literal('visit'), player: z.string().regex(/^[^\s"\\@]{1,32}$/) }),
    ]),
    handler: async ({ actor, access, params, body }) => {
      const { s, i, f, up } = await use(access, 'players')
      const uuid = params.uuid.toLowerCase()
      const online = s.state === 'running' && !!(await liveData(s, uuid, 'Pos'))
      if (online) await editLive(s, i, uuid, body)
      else {
        // The file belongs to the server while it starts or stops.
        if (up && s.state !== 'running') throw conflict('server_busy')
        // The game would throw away an item that it does not know.
        const id = 'id' in body && body.id?.replace(/^minecraft:/, '')
        if (id && !id.includes(':')) {
          const items = (await assets().catch(() => null))?.items
          if (items && !Object.hasOwn(items, id)) throw invalid('unknown_item', { item: id })
        }
        const path = `${(await playerDirs(s, (await world(s)).level)).data}/${uuid}.dat`
        const raw = await f.read(path, 5_000_000)
        if (!raw) throw notFound('player_data')
        await f.write(path, editFile(raw, i.version, body))
      }
      await did(actor, s, 'player.edit', { player: uuid, ...body })
    },
  })
  const player = z.string().regex(/^[^\s"\\@]{1,32}$/)
  route('POST /players/action', {
    summary: 'Whitelist, operator, ban or kick',
    policy: { server: 'server.players.manage' },
    rate: 60,
    body: z.object({
      action: z.enum([
        'whitelist.add',
        'whitelist.remove',
        'whitelist.on',
        'whitelist.off',
        'op',
        'deop',
        'ban',
        'pardon',
        'ban-ip',
        'pardon-ip',
        'kick',
        'message',
      ]),
      player: player.optional(),
      ip: z.union([z.ipv4(), z.ipv6()]).optional(),
      reason: z
        .string()
        .max(200)
        .regex(/^[^\r\n\0]*$/)
        .default(''),
    }),
    response: z.object({ message: z.string().nullable() }),
    handler: async ({ actor, access, body: b }) => {
      const { s, f, up } = await use(access, 'players')
      let message: string | null = null
      const needsPlayer = !['whitelist.on', 'whitelist.off', 'ban-ip', 'pardon-ip'].includes(b.action)
      if (needsPlayer && !b.player) throw invalid('player_required')
      if (b.action.endsWith('-ip') && !b.ip) throw invalid('ip_required')
      const reason = b.reason ? ` ${b.reason}` : ''
      if (up) {
        const c: Record<string, string> = {
          'whitelist.add': `whitelist add ${b.player}`,
          'whitelist.remove': `whitelist remove ${b.player}`,
          'whitelist.on': 'whitelist on',
          'whitelist.off': 'whitelist off',
          op: `op ${b.player}`,
          deop: `deop ${b.player}`,
          ban: `ban ${b.player}${reason}`,
          pardon: `pardon ${b.player}`,
          'ban-ip': `ban-ip ${b.ip}${reason}`,
          'pardon-ip': `pardon-ip ${b.ip}`,
          kick: `kick ${b.player}${reason}`,
          message: `tell ${b.player}${reason}`,
        }
        // The answer of the server is shown, because it may refuse, for example for an unknown name.
        const r = await ask(
          s,
          c[b.action]!,
          /[^\n]*(added|removed|made|opped|operator|banned|unbanned|kicked|exist|already|no player|nothing changed|not banned|whitelist is now|whisper|invalid|incorrect)[^\n]*/i,
          5000,
        ).catch(() => null)
        message = r?.match ? strip([r.match[0]])[0]!.replace(/^System chat: /, '') : null
      } else {
        // The server is off, so its files are changed directly.
        if (['kick', 'message'].includes(b.action)) throw conflict('server_offline')
        const { props } = await world(s)
        if (b.action.startsWith('whitelist.o'))
          await f.write(
            'server.properties',
            editConfig((await f.text('server.properties')) ?? '', 'properties', [
              { path: ['white-list'], value: b.action === 'whitelist.on' },
            ]),
          )
        else {
          const file = b.action.startsWith('whitelist')
            ? 'whitelist.json'
            : b.action.endsWith('-ip')
              ? 'banned-ips.json'
              : ['op', 'deop'].includes(b.action)
                ? 'ops.json'
                : 'banned-players.json'
          let list = (await f.json<any[]>(file)) ?? []
          const now = new Date().toISOString().slice(0, 19).replace('T', ' ')
          const ban = {
            created: `${now} +0000`,
            source: actor.username,
            expires: 'forever',
            reason: b.reason || 'Banned by an operator.',
          }
          if (b.action.endsWith('-ip')) {
            list = list.filter((x) => x.ip !== b.ip)
            if (b.action === 'ban-ip') list.push({ ip: b.ip, ...ban })
          } else {
            const name = b.player!
            const known = ((await f.json<any[]>('usercache.json')) ?? []).find(
              (x) => x.name?.toLowerCase() === name.toLowerCase(),
            )
            list = list.filter((x) => x.name?.toLowerCase() !== name.toLowerCase())
            if (['whitelist.add', 'op', 'ban'].includes(b.action)) {
              const id =
                known ??
                (props['online-mode'] === false
                  ? { uuid: await offlineUuid(name), name }
                  : await getJson(
                      `https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`,
                    )
                      .then((x) => ({ uuid: dash(x.id), name: x.name }))
                      .catch(() => {
                        throw notFound('player')
                      }))
              list.push({
                uuid: id.uuid,
                name: id.name,
                ...(b.action === 'op'
                  ? { level: Number(props['op-permission-level'] ?? 4), bypassesPlayerLimit: false }
                  : b.action === 'ban'
                    ? ban
                    : {}),
              })
            }
          }
          await f.write(file, `${JSON.stringify(list, null, 2)}\n`)
        }
      }
      await did(actor, s, `player.${b.action}`, { player: b.player, ip: b.ip, reason: b.reason || undefined })
      return { message }
    },
  })

  // ── Configs ─────────────────────────────────────────────────────────────
  route('GET /configs', {
    summary: 'Config files with a visual editor',
    policy: { server: 'server.files.read' },
    response: z.array(z.object({ path: z.string(), format: z.string(), name: z.string() })),
    handler: async ({ access }) => {
      const { f } = await use(access, 'configs')
      const dirs = [...new Set(known.map((k) => k.path.split('/').slice(0, -1).join('/')))]
      const have = new Set(
        (
          await Promise.all(
            dirs.map(async (d) => (await f.list(d)).map((e) => (d ? `${d}/${e.name}` : e.name))),
          )
        ).flat(),
      )
      return known.filter((k) => have.has(k.path))
    },
  })
  const conf = (p: string) =>
    known.find((k) => k.path === p) ??
    (() => {
      throw notFound('config')
    })()
  route('GET /config', {
    summary: 'Read a config as fields',
    policy: { server: 'server.files.read' },
    query: z.object({ path: relative }),
    response: z.object({
      path: z.string(),
      format: z.string(),
      etag: z.string(),
      fields: z.array(z.object({ path: z.array(z.string()), value: z.any(), comment: z.string() })),
    }),
    handler: async ({ access, query }) => {
      const { f } = await use(access, 'configs')
      const k = conf(query.path)
      const t = await f.text(k.path)
      if (t === null) throw notFound('file')
      return {
        path: k.path,
        format: k.format,
        etag: (await f.stat(k.path)).etag,
        fields: parseConfig(t, k.format).map((x) =>
          /secret|password|token|license-key/i.test(x.path.at(-1)!) &&
          x.value &&
          !access.permissions.has('server.files.write')
            ? { ...x, value: '••••••' }
            : x,
        ),
      }
    },
  })
  route('PATCH /config', {
    summary: 'Change single values. Comments and unknown keys stay.',
    policy: { server: 'server.files.write' },
    body: z.object({
      path: relative,
      etag: z.string().max(200).optional(),
      changes: z
        .array(
          z.object({
            path: z.array(z.string().max(200)).min(1).max(12),
            value: z.union([
              z.string().max(10_000),
              z.number(),
              z.boolean(),
              z.null(),
              z.array(z.union([z.string().max(1000), z.number(), z.boolean()])).max(500),
            ]),
          }),
        )
        .min(1)
        .max(500),
    }),
    response: z.object({ restart: z.boolean() }),
    handler: async ({ actor, access, body }) => {
      const { s, f, up } = await use(access, 'configs')
      const k = conf(body.path)
      const t = await f.text(k.path)
      if (t === null) throw notFound('file')
      if (body.etag && (await f.stat(k.path)).etag !== body.etag) throw new ApiError(412, 'file_changed')
      await f.write(k.path, editConfig(t, k.format, body.changes as { path: string[]; value: Value }[]))
      await did(actor, s, 'config', { path: k.path, keys: body.changes.map((c) => c.path.join('.')) })
      return { restart: up }
    },
  })
  route('GET /motd', {
    summary: 'Message and icon in the server list',
    policy: { server: 'server.files.read' },
    response: z.object({
      motd: z.string(),
      format: z.enum(['legacy', 'minimessage']),
      icon: z.string().nullable(),
    }),
    handler: async ({ access }) => {
      const { i, f } = await use(access, 'motd')
      const icon = await f.read('server-icon.png', 200_000).catch(() => null)
      const motd =
        i.kind === 'proxy'
          ? parseConfig((await f.text('velocity.toml')) ?? '', 'toml').find((x) => x.path.join() === 'motd')
              ?.value
          : (await world(access.server as any)).props.motd
      return {
        motd: String(motd ?? ''),
        format: (i.kind === 'proxy' ? 'minimessage' : 'legacy') as 'legacy',
        icon: icon ? `data:image/png;base64,${icon.toString('base64')}` : null,
      }
    },
  })
  route('GET /icon', {
    summary: 'The picture in the server list, or the one of the game',
    policy: { server: 'server.console.read' },
    raw: true,
    handler: async ({ access, reply }) => {
      const icon = await serverFiles(access.server as any)
        .read('server-icon.png', 200_000)
        .catch(() => null)
      const file = icon ?? Buffer.from((await assets().catch(() => null))?.server ?? '', 'base64')
      if (!file.length) throw notFound('icon')
      reply.headers({ 'content-type': 'image/png', 'cache-control': 'private, max-age=300' }).send(file)
    },
  })
  route('PUT /motd', {
    summary: 'Change message and icon',
    policy: { server: 'server.files.write' },
    bodyLimit: 400_000,
    body: z.object({
      motd: z.string().max(2000).optional(),
      icon: z
        .string()
        .max(300_000)
        .regex(/^data:image\/png;base64,/)
        .nullable()
        .optional(),
    }),
    response: z.object({ restart: z.boolean() }),
    handler: async ({ actor, access, body }) => {
      const { s, i, f, up } = await use(access, 'motd')
      if (body.motd !== undefined) {
        const [p, fmt] =
          i.kind === 'proxy'
            ? (['velocity.toml', 'toml'] as const)
            : (['server.properties', 'properties'] as const)
        await f.write(p, editConfig((await f.text(p)) ?? '', fmt, [{ path: ['motd'], value: body.motd }]))
      }
      if (body.icon === null) await f.remove(['server-icon.png']).catch(() => {})
      else if (body.icon) {
        const b = Buffer.from(body.icon.split(',')[1]!, 'base64')
        if (
          b.length < 33 ||
          b.readUInt32BE(0) !== 0x89504e47 ||
          b.readUInt32BE(16) !== 64 ||
          b.readUInt32BE(20) !== 64
        )
          throw invalid('icon_must_be_64x64_png')
        await f.write('server-icon.png', b)
      }
      await did(actor, s, 'motd')
      return { restart: up }
    },
  })

  // ── Worlds ──────────────────────────────────────────────────────────────
  route('GET /worlds', {
    summary: 'Worlds',
    policy: { server: 'server.files.read' },
    response: z.array(json),
    handler: async ({ access }) => {
      const { s, f } = await use(access, 'worlds')
      const { level } = await world(s)
      const dirs = (await f.list(''))
        .filter(
          (e) =>
            e.kind === 'dir' &&
            !['plugins', 'mods', 'libraries', 'logs', 'config', 'cache', 'versions'].includes(e.name),
        )
        .map((e) => e.name)
      const partOf = (name: string) => {
        const main = name.replace(/_(nether|the_end)$/, '')
        return main !== name && dirs.includes(main) ? main : null
      }
      const out = await Promise.all(
        dirs.map(async (name) => {
          const raw = await f.read(`${name}/level.dat`, 20_000_000).catch(() => null)
          // A new world has no description before its first save.
          if (!raw)
            return (await f.exists(`${name}/session.lock`)) || (await f.exists(`${name}/region`))
              ? {
                  name,
                  damaged: false,
                  active: name === level,
                  partOf: partOf(name),
                  seed: null,
                  version: null,
                  lastPlayed: null,
                  gamemode: null,
                  hardcore: false,
                  size: (await f.size(name).catch(() => null))?.bytes ?? null,
                }
              : null
          let d: Tag | undefined
          try {
            d = at(readNbt(raw), 'Data')
          } catch {
            return { name, damaged: true, active: name === level, size: null }
          }
          const gen = at(d, 'WorldGenSettings', 'seed')
            ? null
            : await f
                .read(
                  `${name}/dimensions/minecraft/overworld/data/minecraft/world_gen_settings.dat`,
                  5_000_000,
                )
                .catch(() => null)
          const seed =
            at(d, 'WorldGenSettings', 'seed') ??
            at(d, 'RandomSeed') ??
            (gen ? at(readNbt(gen), 'data', 'seed') : undefined)
          return {
            name,
            damaged: false,
            active: name === level,
            partOf: partOf(name),
            seed: seed ? String(seed.v) : null,
            version: plain(at(d, 'Version', 'Name')) ?? null,
            lastPlayed: at(d, 'LastPlayed') ? new Date(Number(at(d, 'LastPlayed')!.v)).toISOString() : null,
            gamemode: plain(at(d, 'GameType')) ?? null,
            hardcore: !!(plain(at(d, 'hardcore')) ?? plain(at(d, 'difficulty_settings', 'hardcore'))),
            size: (await f.size(name).catch(() => null))?.bytes ?? null,
          }
        }),
      )
      return out.filter((x) => x !== null)
    },
  })
  const parts = (n: string) => [n, `${n}_nether`, `${n}_the_end`]
  const mustStop = (up: boolean) => {
    if (up) throw conflict('server_running')
  }
  const prop = async (f: ReturnType<typeof serverFiles>, changes: Record<string, Value>) =>
    f.write(
      'server.properties',
      editConfig(
        (await f.text('server.properties')) ?? '',
        'properties',
        Object.entries(changes).map(([k, value]) => ({ path: [k], value })),
      ),
    )
  route('POST /worlds', {
    summary: 'Create a world. It is generated on the next start.',
    policy: { server: 'server.files.write' },
    status: 201,
    body: z.object({
      name: worldName,
      seed: z
        .string()
        .max(100)
        .regex(/^[^\r\n]*$/)
        .default(''),
      type: z.enum(['normal', 'flat', 'large_biomes', 'amplified', 'single_biome_surface']).default('normal'),
      structures: z.boolean().default(true),
      hardcore: z.boolean().default(false),
    }),
    response: z.object({ name: z.string() }),
    handler: async ({ actor, access, body: b }) => {
      const { s, i, f, up } = await use(access, 'worlds')
      mustStop(up)
      if (await f.exists(b.name)) throw conflict('name_taken')
      await prop(f, {
        'level-name': b.name,
        'level-seed': b.seed,
        'level-type': compare(i.version, '1.19') >= 0 ? `minecraft:${b.type}` : b.type,
        'generate-structures': b.structures,
        hardcore: b.hardcore,
      })
      await did(actor, s, 'world.create', { name: b.name })
      return { name: b.name }
    },
  })
  route('POST /worlds/switch', {
    summary: 'Use another world',
    policy: { server: 'server.files.write' },
    body: z.object({ name: worldName }),
    handler: async ({ actor, access, body }) => {
      const { s, f, up } = await use(access, 'worlds')
      mustStop(up)
      if (!(await f.exists(`${body.name}/level.dat`))) throw notFound('world')
      await prop(f, { 'level-name': body.name })
      await did(actor, s, 'world.switch', { name: body.name })
    },
  })
  route('POST /worlds/reset', {
    summary: 'Start a world from the beginning. The old one goes to the recycle bin.',
    policy: { server: 'server.files.delete' },
    body: z.object({
      name: worldName,
      keepSeed: z.boolean().default(false),
      dimensions: z.array(z.enum(['overworld', 'the_nether', 'the_end'])).optional(),
    }),
    handler: async ({ actor, access, body }) => {
      const { s, f, up } = await use(access, 'worlds')
      mustStop(up)
      const { level } = await world(s)
      if (!(await f.exists(`${body.name}/level.dat`))) throw notFound('world')
      const l = (await f.list('')).map((e) => e.name)
      if (body.dimensions?.length) {
        const modern = await f.exists(`${body.name}/dimensions/minecraft/overworld`)
        const p = body.dimensions.flatMap((d) =>
          modern
            ? [`${body.name}/dimensions/minecraft/${d}`]
            : d === 'overworld'
              ? [`${body.name}/region`, `${body.name}/entities`, `${body.name}/poi`]
              : d === 'the_nether'
                ? [l.includes(`${body.name}_nether`) ? `${body.name}_nether/DIM-1` : `${body.name}/DIM-1`]
                : [l.includes(`${body.name}_the_end`) ? `${body.name}_the_end/DIM1` : `${body.name}/DIM1`],
        )
        const there: string[] = []
        for (const x of p) if (await f.exists(x)) there.push(x)
        if (there.length) await f.remove(there)
      } else {
        if (body.keepSeed && body.name === level) {
          const seed = await seedOf(f, body.name)
          if (seed) await prop(f, { 'level-seed': seed })
        }
        const packs = await f.exists(`${body.name}/datapacks`)
        await f.remove(parts(body.name).filter((n) => l.includes(n)))
        void packs
      }
      await did(actor, s, 'world.reset', body)
    },
  })
  const seedOf = async (f: ReturnType<typeof serverFiles>, name: string) => {
    const raw = await f.read(`${name}/level.dat`, 20_000_000)
    const d = raw && at(readNbt(raw), 'Data')
    const old = d ? (at(d, 'WorldGenSettings', 'seed') ?? at(d, 'RandomSeed')) : undefined
    if (old) return String(old.v)
    const g = await f.read(
      `${name}/dimensions/minecraft/overworld/data/minecraft/world_gen_settings.dat`,
      5_000_000,
    )
    const x = g && at(readNbt(g), 'data', 'seed')
    return x ? String(x.v) : null
  }
  route('DELETE /worlds/:name', {
    summary: 'Move a world to the recycle bin',
    policy: { server: 'server.files.delete' },
    params: z.object({ serverId: z.string(), name: worldName }),
    handler: async ({ actor, access, params }) => {
      const { s, f, up } = await use(access, 'worlds')
      const name = (params as any).name as string
      const { level } = await world(s)
      if (name === level) {
        mustStop(up)
      }
      if (!(await f.exists(`${name}/level.dat`))) throw notFound('world')
      const l = (await f.list('')).map((e) => e.name)
      await f.remove(parts(name).filter((n) => l.includes(n)))
      await did(actor, s, 'world.delete', { name })
    },
  })
  route('POST /worlds/import', {
    summary: 'Use an uploaded folder as a world',
    policy: { server: 'server.files.write' },
    body: z.object({ from: relative, name: worldName, activate: z.boolean().default(false) }),
    response: z.object({ name: z.string() }),
    handler: async ({ actor, access, body }) => {
      const { s, f, up } = await use(access, 'worlds')
      if (body.activate) mustStop(up)
      if (await f.exists(body.name)) throw conflict('name_taken')
      // Archives often contain the world in one more folder, or its dimensions next to it.
      let from = ''
      for (const d of [
        body.from,
        ...(await f.list(body.from)).filter((e) => e.kind === 'dir').map((e) => `${body.from}/${e.name}`),
      ])
        if (await f.exists(`${d}/level.dat`)) {
          from = d
          break
        }
      if (!from) throw invalid('world_not_found')
      const base = from.split('/').at(-1)!
      const parent = from.split('/').slice(0, -1).join('/')
      const side = parent ? (await f.list(parent)).map((e) => e.name) : []
      await f.move(from, body.name)
      if (parent)
        for (const x of ['_nether', '_the_end'])
          if (side.includes(base + x)) await f.move(`${parent}/${base}${x}`, body.name + x)
      if (await f.exists(body.from)) await f.remove([body.from], true)
      await f.remove([`${body.name}/session.lock`], true).catch(() => {})
      if (body.activate) await prop(f, { 'level-name': body.name })
      await did(actor, s, 'world.import', { name: body.name })
      return { name: body.name }
    },
  })

  // ── Datapacks ───────────────────────────────────────────────────────────
  const packsOf = async (s: Srv, i: Info, level: string) => {
    const f = serverFiles(s)
    const files = (await f.list(`${level}/datapacks`)).filter(
      (e) => e.kind === 'dir' || e.name.endsWith('.zip'),
    )
    const raw = await f.read(`${level}/level.dat`, 20_000_000).catch(() => null)
    const n = raw ? readNbt(raw) : null
    let on: string[] = plain(at(n ?? undefined, 'Data', 'DataPacks', 'Enabled')) ?? []
    let off: string[] = plain(at(n ?? undefined, 'Data', 'DataPacks', 'Disabled')) ?? []
    // The file is only written when the world is saved, so a running server is asked directly.
    if (s.state === 'running' && level === (await world(s)).level) {
      const ids = (t: string) =>
        [...t.matchAll(/\[((?:file\/)?[^[\]]+?)(?: \([^)]*\))?\]/g)].map((m) => m[1]!)
      const hide = 'data pack\\(?s?\\)? (?:enabled|available): |no more data packs'
      const a = await ask(
        s,
        'datapack list enabled',
        /data pack\(?s?\)? enabled: ([^\n]*)/i,
        5000,
        hide,
      ).catch(() => null)
      const b = await ask(
        s,
        'datapack list available',
        /(?:data pack\(?s?\)? available: ([^\n]*)|no more data packs)/i,
        5000,
        hide,
      ).catch(() => null)
      if (a?.match) {
        on = ids(a.match[1]!)
        off = ids(b?.match?.[1] ?? '')
      }
    }
    const zips = new Map(
      (
        await inspect(
          s,
          files.filter((e) => e.kind === 'file').map((e) => `${level}/datapacks/${e.name}`),
          ['pack.mcmeta'],
        )
      ).map((x) => [x.path, x.entries['pack.mcmeta']]),
    )
    const items = await Promise.all(
      files.map(async (e) => {
        const meta =
          e.kind === 'dir'
            ? await f.text(`${level}/datapacks/${e.name}/pack.mcmeta`).catch(() => null)
            : (zips.get(`${level}/datapacks/${e.name}`) ?? null)
        let problem: string | null = null
        let p: any = null
        try {
          p = JSON.parse(meta ?? '').pack
        } catch {
          problem = meta ? 'invalid_mcmeta' : 'mcmeta_missing'
        }
        if (p && p.pack_format === undefined && p.min_format === undefined) problem = 'invalid_mcmeta'
        const text = (d: any): string =>
          typeof d === 'string'
            ? d
            : Array.isArray(d)
              ? d.map(text).join('')
              : d
                ? `${d.text ?? ''}${text(d.extra ?? '')}`
                : ''
        const id = `file/${e.name}`
        return {
          file: e.name,
          id,
          enabled: on.includes(id),
          known: on.includes(id) || off.includes(id),
          position: on.indexOf(id),
          description: text(p?.description).replaceAll(/§./g, '').slice(0, 300),
          format: p?.pack_format ?? p?.min_format ?? null,
          problem,
          size: e.size,
        }
      }),
    )
    void i
    return {
      items: items.sort(
        (a, b) =>
          Number(b.enabled) - Number(a.enabled) || b.position - a.position || a.file.localeCompare(b.file),
      ),
      on,
      off,
      n,
    }
  }
  route('GET /datapacks', {
    summary: 'Datapacks. The first one has the highest priority.',
    policy: { server: 'server.content.read' },
    query: z.object({ world: worldName.optional() }),
    response: z.object({ world: z.string(), items: z.array(json) }),
    handler: async ({ access, query }) => {
      const { s, i } = await use(access, 'datapacks')
      const w = query.world ?? (await world(s)).level
      return { world: w, items: (await packsOf(s, i, w)).items }
    },
  })
  route('PUT /datapacks', {
    summary: 'Set which datapacks are on, in order of priority',
    policy: { server: 'server.content.manage' },
    body: z.object({
      world: worldName.optional(),
      enabled: z
        .array(
          z
            .string()
            .max(200)
            .regex(/^[^\r\n"\\/]+$/),
        )
        .max(500),
    }),
    handler: async ({ actor, access, body }) => {
      const { s, i, f, up } = await use(access, 'datapacks')
      const w = body.world ?? (await world(s)).level
      const p = await packsOf(s, i, w)
      const bad = body.enabled.find((x) => !p.items.some((y) => y.file === x && !y.problem))
      if (bad) throw invalid('invalid_datapack', { file: bad })
      const want = body.enabled.map((x) => `file/${x}`)
      if (up && w === (await world(s)).level) {
        if (s.state !== 'running') throw conflict('server_busy')
        // Every change reloads the game data, so the next one waits for the answer.
        const pack = async (op: string, id: string) => {
          const r = await ask(
            s,
            `datapack ${op} "${id}"${op === 'enable' ? ' last' : ''}`,
            /(Enabling|Disabling) data pack|already enabled|not enabled|Unknown data pack|incompatible/i,
            20_000,
          )
          if (!r.match || /Unknown/.test(r.match[0])) throw invalid('datapack_refused', { id })
        }
        for (const x of p.items) if (x.enabled && !want.includes(x.id)) await pack('disable', x.id)
        // The last one enabled wins, so the list is applied from the bottom.
        for (const id of want.toReversed()) {
          if (p.on.includes(id)) await pack('disable', id)
          await pack('enable', id)
        }
      } else {
        const d = at(p.n ?? undefined, 'Data')
        if (!p.n || !d) throw conflict('world_not_generated')
        const list = (l: string[]): Tag => ({ t: 9, l: 8, v: l.map((v) => ({ t: 8, v })) })
        d.v.DataPacks = {
          t: 10,
          v: {
            Enabled: list([...p.on.filter((x) => !x.startsWith('file/')), ...want.toReversed()]),
            Disabled: list([
              ...p.off.filter((x) => !x.startsWith('file/')),
              ...p.items.map((x) => x.id).filter((x) => !want.includes(x)),
            ]),
          },
        }
        await f.write(`${w}/level.dat`, writeNbt(p.n))
      }
      await did(actor, s, 'datapacks', { world: w, enabled: body.enabled })
    },
  })
  route('DELETE /datapacks/:file', {
    summary: 'Remove a datapack',
    policy: { server: 'server.content.manage' },
    params: z.object({
      serverId: z.string(),
      file: z
        .string()
        .max(200)
        .regex(/^(?!\.)[^/\\\r\n"]+$/),
    }),
    query: z.object({ world: worldName.optional() }),
    handler: async ({ actor, access, params, query }) => {
      const { s, f } = await use(access, 'datapacks')
      const w = query.world ?? (await world(s)).level
      const file = (params as any).file as string
      const p = `${w}/datapacks/${file}`
      if (!(await f.exists(p))) throw notFound('datapack')
      if (s.state === 'running') await say(s, `datapack disable "file/${file}"`)
      await f.remove([p])
      await db.deleteFrom('server_content').where('server_id', '=', s.id).where('path', '=', p).execute()
      await did(actor, s, 'datapack.remove', { file })
    },
  })

  // ── Resource packs ──────────────────────────────────────────────────────
  const hosted = (
    f: { id: string; name: string; sha1: string; size: number; token: string; created_at: Date },
    active: string,
  ) => ({
    id: f.id,
    name: f.name,
    sha1: f.sha1,
    size: Number(f.size),
    url: new URL(`/packs/${f.token}.zip`, config.url).href,
    active: active.includes(f.token),
    createdAt: f.created_at,
  })
  route('GET /resourcepacks', {
    summary: 'Hosted resource packs and packs found on the server',
    policy: { server: 'server.content.read' },
    response: z.object({
      hosted: z.array(json),
      found: z.array(z.object({ path: z.string(), name: z.string(), size: z.number() })),
      current: json,
    }),
    handler: async ({ access }) => {
      const { s, f } = await use(access, 'resourcepacks')
      const { props } = await world(s)
      const url = String(props['resource-pack'] ?? '')
      const rows = await db
        .selectFrom('hosted_files')
        .select(['id', 'name', 'sha1', 'size', 'token', 'created_at'])
        .where('server_id', '=', s.id)
        .where('kind', '=', 'resourcepack')
        .orderBy('id', 'desc')
        .execute()
      const found: { path: string; name: string; size: number }[] = []
      for (const [path, name] of [
        ['plugins/Nexo/pack/pack.zip', 'Nexo'],
        ['plugins/Oraxen/pack/pack.zip', 'Oraxen'],
        ['plugins/ItemsAdder/output/generated.zip', 'ItemsAdder'],
      ] as const) {
        const e = await f.stat(path).catch(() => null)
        if (e) found.push({ path, name, size: e.size })
      }
      for (const e of await f.list('resourcepacks'))
        if (e.name.endsWith('.zip'))
          found.push({ path: `resourcepacks/${e.name}`, name: e.name, size: e.size })
      return {
        hosted: rows.map((r) => hosted(r, url)),
        found,
        current: {
          url,
          sha1: props['resource-pack-sha1'] ?? '',
          required: props['require-resource-pack'] === true,
          prompt: props['resource-pack-prompt'] ?? '',
        },
      }
    },
  })
  const source = z.union([z.object({ path: relative }), z.object({ id: z.uuid() })])
  route('POST /resourcepacks/merge', {
    summary: 'Merge packs into one and host it. The first pack has the highest priority.',
    policy: { server: 'server.content.manage' },
    rate: 10,
    body: z.object({
      name: z.string().trim().min(1).max(100),
      sources: z.array(source).min(1).max(10),
      choose: z.record(z.string().max(500), z.number().int().min(0).max(9)).default({}),
      preview: z.boolean().default(false),
    }),
    response: z.object({
      id: z.string().nullable(),
      sha1: z.string(),
      size: z.number(),
      files: z.number(),
      merged: z.array(z.string()),
      conflicts: z.array(z.object({ path: z.string(), sources: z.array(z.number()) })),
      warnings: z.array(z.object({ code: z.string(), path: z.string() })),
    }),
    handler: async ({ actor, access, body: b }) => {
      const { s, f } = await use(access, 'resourcepacks')
      const packs = await Promise.all(
        b.sources.map(async (x) => {
          const d =
            'path' in x
              ? await f.read(x.path, 260_000_000)
              : (
                  await db
                    .selectFrom('hosted_files')
                    .select('data')
                    .where('id', '=', x.id)
                    .where('server_id', '=', s.id)
                    .executeTakeFirst()
                )?.data
          if (!d) throw notFound('resource_pack')
          return d as Buffer
        }),
      )
      const m = await mergeInWorker(packs, b.choose).catch((e) => {
        throw invalid(/^[a-z_]+$/.test(e.message) ? e.message : 'invalid_archive', { message: e.message })
      })
      // Files with the same name that cannot be combined are shown first. Nothing is hosted until each has an answer.
      const open = m.conflicts.filter((c) => b.choose[c.path] === undefined)
      if (m.data.length > 250 * 1024 * 1024) throw invalid('pack_too_large')
      let id: string | null = null
      if (!b.preview && !open.length) {
        id = uuidv7()
        await db
          .insertInto('hosted_files')
          .values({
            id,
            server_id: s.id,
            kind: 'resourcepack',
            name: b.name,
            sha1: m.sha1,
            size: m.data.length,
            token: randomToken(24),
            data: m.data,
          })
          .execute()
        await did(actor, s, 'resourcepack.merge', { name: b.name, sha1: m.sha1 })
      }
      return {
        id,
        sha1: m.sha1,
        size: m.data.length,
        files: m.files,
        merged: m.merged,
        conflicts: open.map((c) => ({ path: c.path, sources: c.sources })),
        warnings: m.warnings.slice(0, 200),
      }
    },
  })
  route('POST /resourcepacks/store', {
    summary: 'Take a pack from a store and host it',
    policy: { server: 'server.content.manage' },
    rate: 10,
    status: 202,
    body: z.object({
      source: z.enum(Object.keys(sources) as [string]),
      projectId: z.string().max(100),
      versionId: z.string().max(100).optional(),
      apply: z.boolean().default(true),
    }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access, body: b }) => {
      const { s, i } = await use(access, 'resourcepacks')
      const x = sources[b.source]!
      const [p, l] = await Promise.all([
        x.project(b.projectId),
        x.versions(b.projectId, b.versionId ? null : target(i), 'resourcepack'),
      ])
      const v = b.versionId ? l.find((y) => y.id === b.versionId) : l.find((y) => y.file)
      if (!v?.file) throw notFound('version')
      if (v.file.size > 250 * 1024 * 1024) throw invalid('pack_too_large')
      await did(actor, s, 'resourcepack.store', { name: p.name, version: v.version })
      return {
        jobId: await start('mc.pack', s, actor.userId, {
          url: v.file.url,
          checksum: v.file.checksum,
          name: p.name,
          apply: b.apply,
          label: p.name,
        }),
      }
    },
  })
  route('POST /resourcepacks/apply', {
    summary: 'Offer a hosted pack to players, or none',
    policy: { server: 'server.content.manage' },
    body: z.object({
      id: z.uuid().nullable(),
      required: z.boolean().default(false),
      prompt: z
        .string()
        .max(300)
        .regex(/^[^\r\n]*$/)
        .default(''),
    }),
    response: z.object({ restart: z.boolean() }),
    handler: async ({ actor, access, body }) => {
      const { s, up } = await use(access, 'resourcepacks')
      const p = body.id
        ? await db
            .selectFrom('hosted_files')
            .select(['id', 'token', 'sha1'])
            .where('id', '=', body.id)
            .where('server_id', '=', s.id)
            .executeTakeFirst()
        : null
      if (body.id && !p) throw notFound('resource_pack')
      await offerPack(s, p ?? null, body.required, body.prompt)
      await did(actor, s, 'resourcepack.apply', { id: body.id, sha1: p?.sha1 })
      return { restart: up }
    },
  })
  route('DELETE /resourcepacks/:fileId', {
    summary: 'Delete a hosted pack',
    policy: { server: 'server.content.manage' },
    handler: async ({ actor, access, params }) => {
      const { s } = await use(access, 'resourcepacks')
      const { props } = await world(s)
      const r = await db
        .selectFrom('hosted_files')
        .select(['id', 'token', 'name'])
        .where('id', '=', (params as any).fileId)
        .where('server_id', '=', s.id)
        .executeTakeFirst()
      if (!r) throw notFound('resource_pack')
      if (String(props['resource-pack'] ?? '').includes(r.token)) throw conflict('resource_pack_in_use')
      await db.deleteFrom('hosted_files').where('id', '=', r.id).execute()
      await did(actor, s, 'resourcepack.delete', { name: r.name })
    },
  })
  routes.push({
    method: 'GET',
    url: '/packs/:file',
    policy: { public: 'Players download resource packs without an account. The address is random.' },
  })
  app.get('/packs/:file', { schema: { hide: true } as any }, async (req, reply) => {
    const m = /^([\w-]{20,64})\.zip$/.exec((req.params as any).file)
    const r =
      m &&
      (await db
        .selectFrom('hosted_files')
        .select(['data', 'sha1'])
        .where('token', '=', m[1]!)
        .executeTakeFirst())
    if (!r) throw notFound('file')
    return reply
      .headers({
        'content-type': 'application/zip',
        'cache-control': 'public, max-age=31536000, immutable',
        etag: `"${r.sha1}"`,
      })
      .send(r.data)
  })

  // ── Performance ─────────────────────────────────────────────────────────
  const strip = (l: string[]) =>
    l.map((x) => x.replace(/^\[[^\]]*\]:?\s*(\[[^\]]*\]:?\s*)*/, '').replaceAll(/§[0-9a-fk-or]/gi, ''))
  route('GET /performance', {
    summary: 'Ticks per second and tick time',
    policy: { server: 'server.console.read' },
    rate: 30,
    response: z.object({
      running: z.boolean(),
      tps: z.array(z.number()).nullable(),
      mspt: z.array(z.number()).nullable(),
      spark: z.boolean(),
      presets: z.array(json),
      startup: z.string(),
    }),
    handler: async ({ access }) => {
      const { s, i, f } = await use(access, 'performance')
      const up = s.state === 'running'
      const nums = (t: string) => [...t.matchAll(/\*?(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]))
      let tps: number[] | null = null
      let mspt: number[] | null = null
      if (up && i.kind === 'plugins') {
        const a = await ask(s, 'tps', /TPS from last 1m, 5m, 15m:[^\n]*/i, 3000, 'TPS from last').catch(
          () => null,
        )
        if (a?.match) tps = nums(strip([a.match[0]])[0]!.split(':').slice(1).join(':')).slice(0, 3)
        const b = await ask(
          s,
          'mspt',
          /Server tick times[^\n]*\n[^\n]*\d[^\n]*/i,
          3000,
          'Server tick times|\\d/\\d+\\.\\d+/\\d',
        ).catch(() => null)
        const line = b?.match && strip(b.match[0].split('\n').slice(1)).join(' ')
        if (line) mspt = nums(line).slice(0, 9)
      }
      const spark =
        i.software === 'paper' || i.software === 'purpur'
          ? compare(i.version, '1.21') >= 0 || (await scan(s, i)).some((x) => /spark/i.test(x.name))
          : (await scan(s, i)).some((x) => /^spark/i.test(x.name))
      const mem = Number((s as any).limits?.memory ?? 0)
      void f
      return {
        running: up,
        tps,
        mspt,
        spark,
        startup: s.startup,
        presets: Object.entries(flags)
          .filter(([k]) => (k === 'velocity') === (i.kind === 'proxy') || k === 'default')
          .map(([id, p]) => ({
            id,
            args: p.args,
            recommended:
              i.kind === 'proxy'
                ? id === 'velocity'
                : mem >= flags.zgc.minMemory && i.java >= 21
                  ? id === 'zgc'
                  : id === 'aikar',
            active: p.args
              ? s.startup.includes(p.args)
              : !Object.values(flags).some((x) => x.args && s.startup.includes(x.args)),
          })),
      }
    },
  })
  route('POST /performance/spark', {
    summary: 'Record a profile with spark. The result is uploaded to spark.lucko.me.',
    policy: { server: 'server.console.send' },
    rate: 5,
    body: z.object({ seconds: z.number().int().min(15).max(120).default(30) }),
    response: z.object({ url: z.string() }),
    handler: async ({ actor, access, body }) => {
      const { s } = await use(access, 'performance')
      if (s.state !== 'running') throw conflict('server_offline')
      await did(actor, s, 'spark', body)
      const r = await ask(
        s,
        `spark profiler start --timeout ${body.seconds}`,
        /https:\/\/spark\.lucko\.me\/\w+|(?:unable|failed) to upload[^\n]*|An error occurred[^\n]*/i,
        (body.seconds + 30) * 1000,
      )
      if (!r.match?.[0].startsWith('https:'))
        throw new ApiError(504, 'spark_no_answer', { lines: strip(r.lines).slice(-5) })
      return { url: r.match[0] }
    },
  })
  route('POST /performance/preset', {
    summary: 'Use a set of Java flags',
    policy: { server: 'server.startup.update' },
    body: z.object({ preset: z.enum(Object.keys(flags) as [keyof typeof flags]) }),
    response: z.object({ startup: z.string(), restart: z.boolean() }),
    handler: async ({ actor, access, body }) => {
      const { s, up } = await use(access, 'performance')
      let c = s.startup
      for (const p of Object.values(flags)) if (p.args) c = c.replace(`${p.args} `, '')
      const a = flags[body.preset].args
      if (a) {
        if (!/(-jar |@\S*unix_args)/.test(c)) throw conflict('startup_not_java')
        c = c.replace(/(-jar |@\S*unix_args)/, `${a} $1`)
      }
      await db.updateTable('servers').set({ startup: c }).where('id', '=', s.id).execute()
      await touchServer(s.id)
      await did(actor, s, 'flags', { preset: body.preset })
      return { startup: c, restart: up }
    },
  })

  const rankShape = z.object({
    name: z.string(),
    prefix: z.string(),
    weight: z.number(),
    permissions: z.array(z.string()),
  })
  // ── Guided setups ───────────────────────────────────────────────────────
  route('GET /setups', {
    summary: 'Guided setups that fit this server',
    policy: { server: 'server.content.read' },
    response: z.object({
      setups: z.array(
        z.object({ id: z.string(), available: z.boolean(), installed: z.boolean(), values: json }),
      ),
      ports: z.array(z.object({ port: z.number(), primary: z.boolean() })),
      presets: z.array(
        z.object({
          id: z.string(),
          properties: json,
          plugins: z.array(z.string()),
          ranks: z.array(rankShape),
          rules: z.array(z.object({ name: z.string(), value: z.union([z.boolean(), z.number()]) })),
          world: z.enum(['normal', 'flat', 'void']),
          active: z.boolean().describe('This server was set up with it'),
        }),
      ),
      name: z.string().nullable().describe('The name chosen in the last setup'),
      ranks: z.array(rankShape).nullable().describe('The ranks as they were set up last'),
      logos: z.record(z.string(), z.object({ name: z.string(), icon: z.string().nullable() })),
    }),
    handler: async ({ access }) => {
      const { s, i } = await use(access, 'setups')
      const ok: Record<string, boolean> = {
        via: i.kind === 'plugins' || i.kind === 'proxy',
        luckperms: !!i.folder,
        voicechat: !!i.folder,
        geyser: !!i.folder,
        velocity: i.software === 'velocity',
      }
      const [state, note, names, ports] = await Promise.all([
        setupState(s, i),
        setupNote(s),
        logos([...new Set(Object.values(presets).flatMap((p) => p.plugins))]).catch(() => ({})),
        db
          .selectFrom('allocations')
          .select(['port', 'is_primary'])
          .where('server_id', '=', s.id)
          .orderBy('is_primary', 'desc')
          .orderBy('port')
          .execute(),
      ])
      return {
        setups: ['via', 'luckperms', 'voicechat', 'geyser', 'velocity'].map((id) => ({
          id,
          available: !!ok[id],
          installed: state[id]?.installed ?? false,
          values: state[id]?.values ?? {},
        })),
        ports: ports.map((p) => ({ port: p.port, primary: p.is_primary })),
        presets:
          i.kind === 'proxy'
            ? []
            : Object.entries(presets).map(([id, p]) => ({
                id,
                properties: p.properties,
                plugins: i.kind === 'plugins' ? p.plugins : [],
                ranks: i.kind === 'plugins' ? p.ranks : [],
                rules: p.rules.map(([name, , value]) => ({ name, value })),
                world: p.world,
                active: note?.preset === id,
              })),
        name: note?.name ?? null,
        ranks: note?.ranks ?? null,
        logos: names,
      }
    },
  })
  route('POST /setups/:setup', {
    summary: 'Run a guided setup. It undoes its changes if the check at the end fails.',
    policy: { server: 'server.content.manage' },
    rate: 10,
    status: 202,
    params: z.object({ serverId: z.string(), setup: z.enum(setupKinds as [string]) }),
    body: z
      .object({
        backends: z
          .array(z.object({ id: z.uuid(), name: z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/) }))
          .max(30)
          .default([]),
        settings: z.record(z.string(), z.any()).default({}),
      })
      .prefault({}),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access, params, body }) => {
      const { s } = await use(access, 'setups')
      await assertIdle(s.id)
      const { requireServer } = await import('../core/policy.ts')
      for (const b of body.backends) {
        const x = await requireServer(actor, b.id, 'server.content.manage')
        if (!x.permissions.has('server.files.write') || !x.permissions.has('server.power.restart'))
          throw new ApiError(403, 'forbidden', { permission: 'server.files.write' })
      }
      if (!access.permissions.has('server.files.write'))
        throw new ApiError(403, 'forbidden', { permission: 'server.files.write' })
      const kind = (params as any).setup as string
      const settings = setupSettings[kind]!.safeParse(body.settings)
      if (!settings.success)
        throw invalid('invalid_settings', { field: settings.error.issues[0]?.path.join('.') ?? '' })
      await did(actor, s, 'setup', { kind })
      return {
        jobId: await start('mc.setup', s, actor.userId, {
          kind,
          backends: body.backends,
          settings: settings.data,
          label: kind,
        }),
      }
    },
  })

  // ── Administration ──────────────────────────────────────────────────────
  const adm = router(app, '/admin/minecraft', 'Minecraft')
  const sw = z.partialRecord(z.enum(tools), z.boolean())
  adm('GET /tools', {
    summary: 'Which tools are switched on',
    policy: { admin: 'admin.settings.read' },
    response: z.object({ tools: z.array(z.string()), global: sw, images: z.record(z.string(), sw) }),
    handler: async () => {
      const g = (await getSetting('minecraft')) as any
      return { tools: [...tools], global: g.tools, images: g.images ?? {} }
    },
  })
  adm('PUT /tools', {
    summary: 'Switch tools on or off, for everyone or for one image',
    policy: { admin: 'admin.settings.manage' },
    body: z.object({ imageId: z.uuid().optional(), tools: sw }),
    handler: async ({ actor, body }) => {
      const g = (await getSetting('minecraft')) as any
      await setSetting(
        'minecraft',
        body.imageId
          ? { ...g, images: { ...g.images, [body.imageId]: body.tools } }
          : { ...g, tools: body.tools },
      )
      await audit(actor, {
        action: 'settings.update',
        targetType: 'settings',
        changes: { group: 'minecraft', ...body },
      })
    },
  })
  adm('PUT /servers/:serverId/tools', {
    summary: 'Switch tools on or off for one server',
    policy: { admin: 'admin.servers.manage' },
    body: z.object({ tools: sw }),
    handler: async ({ actor, params, body }) => {
      const id = (params as any).serverId
      const s = await db.selectFrom('servers').select('features').where('id', '=', id).executeTakeFirst()
      if (!s) throw notFound('server')
      await db
        .updateTable('servers')
        .set({ features: JSON.stringify({ ...(s.features as object), tools: body.tools }) })
        .where('id', '=', id)
        .execute()
      await audit(actor, {
        action: 'server.minecraft.tools',
        targetType: 'server',
        targetId: id,
        serverId: id,
        changes: body.tools,
      })
    },
  })

  onPurge(async (id) => {
    forget(id)
  })
  async function autoUpdate(
    s: Srv & { owner_id: string },
    i: Info,
    items: Awaited<ReturnType<typeof updates>>['items'],
    restart: boolean,
  ) {
    const kind = i.kind === 'mods' ? 'mod' : 'plugin'
    const l = items.filter((x) => x.path.startsWith(`${i.folder}/`)).slice(0, 50)
    if (!l.length) return
    await assertIdle(s.id)
    const p = await planFor(s, i, {
      kind,
      items: l.map((x) => ({ source: x.source, projectId: x.projectId, versionId: x.versionId })),
    })
    // What does not fit is left for a person to decide.
    const good = p.missing.length || p.conflicts.length ? [] : p.items.filter((x) => x.exact)
    if (!good.length) return
    await start('mc.content', s, s.owner_id, {
      kind,
      folder: folderFor(kind, i, ''),
      items: good.map((x) => ({ ...x, version: { ...x.version, changelog: '' } })),
      label: good
        .map((x) => x.name)
        .join(', ')
        .slice(0, 100),
      ...(restart ? { restart: 'empty' } : {}),
    })
  }
  /** Looks once a day and tells people about updates only once per version. */
  defineCron('content-updates', '23 5 * * *', async () => {
    for (const s of await db
      .selectFrom('servers')
      .selectAll()
      .where('deleted_at', 'is', null)
      .where('install_state', '=', 'ready')
      .execute())
      try {
        if (!(await toolsOf(s)).content) continue
        const i = await info(s as any)
        if (!i) continue
        const u = await updates(s as any, i)
        const mode = (s.features as any).autoUpdate ?? 'off'
        if (mode !== 'off') {
          await autoUpdate(s as any, i, u.items, mode === 'restart')
          continue
        }
        const told = ((s.features as any).told ?? {}) as Record<string, string>
        const fresh = u.items.filter((x) => told[x.projectId] !== x.versionId)
        if (!fresh.length) continue
        await notifyUsers([s.owner_id], {
          kind: 'update.available',
          params: {
            server: s.name,
            name:
              fresh.length === 1
                ? fresh[0]!.name
                : `${fresh
                    .map((x) => x.name)
                    .slice(0, 3)
                    .join(', ')}${fresh.length > 3 ? ` +${fresh.length - 3}` : ''}`,
            version: fresh.length === 1 ? fresh[0]!.to : '',
          },
          link: `/servers/${s.short_id}/content`,
        })
        await db
          .updateTable('servers')
          .set({
            features: JSON.stringify({
              ...(s.features as object),
              told: Object.fromEntries(u.items.map((x) => [x.projectId, x.versionId])),
            }),
          })
          .where('id', '=', s.id)
          .execute()
      } catch (err) {
        log.warn({ server: s.id, err: (err as Error).message }, 'update check failed')
      }
  })
}

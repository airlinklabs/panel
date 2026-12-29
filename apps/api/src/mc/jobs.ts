import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { config } from '../core/config.ts'
import { randomToken, uuidv7 } from '../core/crypto.ts'
import { type ServerFiles, serverFiles } from '../core/files.ts'
import { command } from '../core/gateway.ts'
import { defineJob, enqueue, getJob, type JobContext, JobError } from '../core/jobs.ts'
import { safeFetch } from '../core/net.ts'
import { extendSpec } from '../core/spec.ts'
import { publicAddress } from '../core/tunnel.ts'
import { db } from '../db/index.ts'
import { createBackup } from '../modules/backups.ts'
import { child } from '../modules/infra.ts'
import { applyNow, takePorts, touchServer } from '../modules/servers.ts'
import { editConfig, type Format, parseConfig, type Value } from './configs.ts'
import { best, type ContentKind, logos, type Planned } from './content.ts'
import { ask, forget, info, javaImage, running, type Srv, say, tail } from './server.ts'
import { compare, getJson, javaOf, software } from './software.ts'

defineJob('files.fetchMany', {
  where: 'node',
  build: async (job) => ({ case: 'fetchMany', value: job.input }) as any,
})
export const load = async (id: string): Promise<Srv & { owner_id: string; suspended_at: Date | null }> => {
  const s = await db
    .selectFrom('servers')
    .selectAll()
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst()
  if (!s) throw new JobError('not_found')
  return s
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(id: string, ok: (state: string) => boolean, ms: number, signal: AbortSignal) {
  const end = Date.now() + ms
  for (;;) {
    const s = (await load(id)).state
    if (ok(s)) return s
    if (signal.aborted) throw new JobError('cancelled')
    if (Date.now() > end) return s
    await wait(500)
  }
}
export async function stop(s: Srv, signal: AbortSignal) {
  if (!running((await load(s.id)).state)) return false
  await command(s.node_id, { case: 'power', value: { serverId: s.id, action: 'stop' } })
  if (running(await until(s.id, (x) => !running(x), 120_000, signal)))
    throw new JobError('stop_failed', 'The server did not stop in time.')
  return true
}
/** Starts the server and waits until it is ready. Returns the console output of this start. */
export async function startAndCheck(s: Srv, signal: AbortSignal): Promise<string[]> {
  const from = (await tail(s, 1)).at(-1)?.s ?? 0
  await command(s.node_id, { case: 'power', value: { serverId: s.id, action: 'start' } })
  await wait(1000)
  const state = await until(
    s.id,
    (x) => x === 'running' || x === 'crashed' || x === 'offline',
    300_000,
    signal,
  )
  const lines = (await tail(s, 5000)).filter((l) => l.s > from).map((l) => l.x)
  if (state !== 'running')
    throw new JobError(
      'start_failed',
      lines.slice(-15).join('\n').slice(-1500) || 'The server did not start.',
    )
  return lines
}
async function backup(ctx: JobContext, s: Srv, name: string) {
  await ctx.progress({ phase: 'backup' })
  const b = await createBackup(null, s, { name, automatic: true })
  for (;;) {
    const j = await getJob(b.jobId)
    if (j?.status === 'succeeded') return b.id
    if (!j || j.finished_at) throw new JobError('backup_failed', j?.error_message ?? '')
    if (ctx.signal.aborted) throw new JobError('cancelled')
    await wait(400)
  }
}
/** Remembers how to undo each step, newest first. */
export class Journal {
  private undo: (() => Promise<unknown>)[] = []
  add(f: () => Promise<unknown>) {
    this.undo.push(f)
  }
  async rollback(log: (l: string) => Promise<void>) {
    for (const f of this.undo.reverse())
      await f().catch((e) => log(`Undo step failed: ${(e as Error).message}`))
  }
  async write(f: ServerFiles, path: string, data: string | Buffer) {
    const old = await f.read(path, 50_000_000).catch(() => null)
    this.add(() => (old ? f.write(path, old) : f.remove([path], true)))
    await f.write(path, data)
  }
}

// ── Change software ─────────────────────────────────────────────────────────
const ARGS = '@unix_args.txt'
const QUILT = 'quilt-server-launch.jar'
const PORT = ' --port {{SERVER_PORT}}'
const START = /-jar\s+(\{\{\w+\}\}|\S+)|@\S*unix_args\.txt/
defineJob('mc.script', { where: 'node', build: async (job) => ({ case: 'script', value: job.input }) as any })
defineJob('mc.software', {
  where: 'panel',
  async run(ctx) {
    const { job, signal, progress } = ctx
    const i = job.input as { software: string; version: string; build?: string; backup: boolean }
    const p = software[i.software]
    if (!p) throw new JobError('unknown_software')
    let s = await load(job.server_id!)
    const f = serverFiles(s)
    const b = await p.build(i.version, i.build)
    const backupId = i.backup ? await backup(ctx, s, `${p.name} ${i.version}`) : null
    await progress({ phase: 'stopping' })
    const was = await stop(s, signal)
    const j = new Journal()
    const vars = Object.fromEntries(
      (
        await db
          .selectFrom('server_variables')
          .select(['key', 'value'])
          .where('server_id', '=', s.id)
          .execute()
      ).map((v) => [v.key, v.value]),
    )
    const jar = vars.SERVER_JARFILE || 'server.jar'
    try {
      const java = await javaOf(i.software, i.version)
      const image = b.image ?? (await javaImage(s, java))
      const had = b.image ? false : await f.exists(jar)
      let startup = s.startup
      if (b.image) {
        if (b.startup) startup = b.startup
      } else if (b.installer) {
        await progress({ phase: 'downloading' })
        await child(
          job,
          'files.fetchMany',
          s.node_id,
          { items: [{ url: b.url, target: '.airlink-installer.jar', checksum: b.checksum }], remove: [] },
          signal,
        )
        j.add(() => f.remove(['.airlink-installer.jar'], true))
        await progress({ phase: 'installing' })
        const args =
          b.installer === 'quilt'
            ? `install server ${i.version} ${b.build} --download-server --install-dir=.`
            : '--installServer .'
        await child(
          job,
          'mc.script',
          s.node_id,
          {
            image,
            script: `set -e\njava -jar .airlink-installer.jar ${args}\nrm -f .airlink-installer.jar .airlink-installer.jar.log installer.log run.bat\n${b.installer === 'quilt' ? '' : `cp libraries/net/${b.installer === 'forge' ? `minecraftforge/forge/${i.version}-${b.build}` : `neoforged/neoforge/${b.build}`}/unix_args.txt unix_args.txt\n`}`,
            env: {},
            output: '',
            shell: 'bash',
          },
          signal,
        )
        // These start from their own launcher or argument file. A jar with the usual name stays as it is, because Quilt needs it.
        startup = startup.replace(START, b.installer === 'quilt' ? `-jar ${QUILT}` : ARGS)
        if (had && b.installer !== 'quilt') {
          await f.move(jar, `${jar}.old`, true)
          j.add(() => f.move(`${jar}.old`, jar, true))
        }
      } else {
        await progress({ phase: 'downloading' })
        await child(
          job,
          'files.fetchMany',
          s.node_id,
          { items: [{ url: b.url, target: `${jar}.new`, checksum: b.checksum }], remove: [] },
          signal,
        )
        if (had) {
          await f.move(jar, `${jar}.old`, true)
          j.add(() => f.move(`${jar}.old`, jar, true))
        }
        await f.move(`${jar}.new`, jar, true)
      }
      if (!b.installer && !b.image) {
        const run = vars.SERVER_JARFILE ? '-jar {{SERVER_JARFILE}}' : `-jar ${jar}`
        startup = START.test(startup)
          ? startup.replace(/-jar\s+quilt-server-launch\.jar|@\S*unix_args\.txt/, run)
          : `java -Xms128M -XX:MaxRAMPercentage=85.0 -Dterminal.jline=false -Dterminal.ansi=true ${run}`
      }
      startup = startup.replaceAll(PORT, '')
      // The proxy does not read server.properties, so it gets the port as an argument.
      if (i.software === 'velocity') startup = startup.replace(START, (x) => `${x}${PORT}`)
      const before = {
        docker_image: s.docker_image,
        startup: s.startup,
        features: JSON.stringify(s.features),
      }
      j.add(async () => {
        await db.updateTable('servers').set(before).where('id', '=', s.id).execute()
        await applyNow(s.id)
      })
      await db
        .updateTable('servers')
        .set({
          docker_image: image,
          startup,
          features: JSON.stringify({
            ...(s.features as object),
            mc: { software: i.software, version: i.version, build: b.build },
          }),
        })
        .where('id', '=', s.id)
        .execute()
      // Image variables that name a version would undo this change on the next reinstall.
      for (const k of ['MINECRAFT_VERSION', 'MC_VERSION', 'VANILLA_VERSION', 'VELOCITY_VERSION'])
        if (k in vars)
          await db
            .updateTable('server_variables')
            .set({ value: i.version })
            .where('server_id', '=', s.id)
            .where('key', '=', k)
            .execute()
      if ('BUILD_NUMBER' in vars)
        await db
          .updateTable('server_variables')
          .set({ value: b.build })
          .where('server_id', '=', s.id)
          .where('key', '=', 'BUILD_NUMBER')
          .execute()
      await applyNow(s.id)
      forget(s.id)
      s = await load(s.id)
      const now = await info(s)
      if (now?.software !== i.software || (p.kind !== 'proxy' && now.version !== i.version))
        throw new JobError(
          'verification_failed',
          `Found ${now?.software ?? 'nothing'} ${now?.version ?? ''} after the installation.`,
        )
      await audit(null, {
        action: 'server.minecraft.software',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: { software: i.software, version: i.version, build: b.build },
      })
      if (was) {
        await progress({ phase: 'starting' })
        await startAndCheck(s, signal)
      }
      return { software: i.software, version: i.version, build: b.build, java, backupId }
    } catch (e) {
      await progress({ phase: 'rolling_back' })
      // An upgraded world cannot be opened by the older version, so a start that failed late keeps the new software and points to the backup.
      if ((e as JobError).code === 'start_failed')
        throw new JobError(
          'start_failed',
          `${(e as Error).message}\n${backupId ? 'The new software is installed. Restore the backup to go back.' : ''}`,
        )
      await stop(s, new AbortController().signal).catch(() => {})
      await j.rollback(ctx.log)
      forget(s.id)
      if (was)
        await command(s.node_id, { case: 'power', value: { serverId: s.id, action: 'start' } }).catch(
          () => {},
        )
      throw e
    }
  },
})

// ── Plugins, mods, datapacks ────────────────────────────────────────────────
export const folderFor = (kind: ContentKind, i: { folder: string | null }, world: string) =>
  kind === 'datapack'
    ? `${world}/datapacks`
    : kind === 'resourcepack'
      ? 'resourcepacks'
      : (i.folder ?? 'plugins')
export async function install(
  job: { id: string; actor_id: string | null; server_id: string | null },
  s: Srv,
  kind: ContentKind,
  items: Planned[],
  folder: string,
  signal: AbortSignal,
  j?: Journal,
) {
  const f = serverFiles(s)
  const old = await db
    .selectFrom('server_content')
    .selectAll()
    .where('server_id', '=', s.id)
    .where(
      'source',
      'in',
      items.map((i) => i.source),
    )
    .where(
      'project_id',
      'in',
      items.map((i) => i.projectId),
    )
    .execute()
  const files = items.map((i) => ({ i, path: `${folder}/${i.version.file!.name}` }))
  // The previous file stays in the recycle bin, so an update can be undone.
  const gone = old.filter((o) => !files.some((x) => x.path === o.path)).map((o) => o.path)
  for (const p of gone)
    if (await f.exists(p)) {
      if (j) {
        const bak = await f.read(p, 200_000_000)
        j.add(() => f.write(p, bak!))
      }
    }
  for (const x of files) j?.add(() => f.remove([x.path], true))
  await child(
    job,
    'files.fetchMany',
    s.node_id,
    {
      items: files.map((x) => ({
        url: x.i.version.file!.url,
        target: x.path,
        checksum: x.i.version.file!.checksum,
      })),
      remove: [],
    },
    signal,
  )
  const there: string[] = []
  for (const p of gone) if (await f.exists(p)) there.push(p)
  if (there.length) await f.remove(there)
  await db.transaction().execute(async (trx) => {
    if (old.length)
      await trx
        .deleteFrom('server_content')
        .where(
          'id',
          'in',
          old.map((o) => o.id),
        )
        .execute()
    for (const { i, path } of files)
      await trx
        .insertInto('server_content')
        .values({
          id: uuidv7(),
          server_id: s.id,
          kind,
          path,
          source: i.source,
          project_id: i.projectId,
          version_id: i.version.id,
          name: i.name,
          version: i.version.version,
          icon_url: i.icon,
          sha512: i.version.file!.checksum.startsWith('sha512:') ? i.version.file!.checksum.slice(7) : null,
          pinned: old.find((o) => o.project_id === i.projectId)?.pinned ?? false,
          dependencies: JSON.stringify(
            i.version.deps.filter((d) => d.kind === 'required').map((d) => d.projectId),
          ),
        })
        .onConflict((c) =>
          c.columns(['server_id', 'path']).doUpdateSet({
            version_id: i.version.id,
            version: i.version.version,
            project_id: i.projectId,
            source: i.source,
            name: i.name,
            installed_at: new Date(),
          }),
        )
        .execute()
  })
  j?.add(async () => {
    await db
      .deleteFrom('server_content')
      .where('server_id', '=', s.id)
      .where(
        'path',
        'in',
        files.map((x) => x.path),
      )
      .execute()
    if (old.length)
      await db
        .insertInto('server_content')
        .values(old.map((o) => ({ ...o, dependencies: JSON.stringify(o.dependencies) })))
        .onConflict((c) => c.doNothing())
        .execute()
  })
  return files.map((x) => x.path)
}
defineJob('mc.content', {
  where: 'panel',
  async run({ job, signal, progress }) {
    const i = job.input as unknown as {
      kind: ContentKind
      items: Planned[]
      folder: string
      restart?: string
    }
    const s = await load(job.server_id!)
    await progress({ phase: 'downloading', done: 0, total: i.items.length, unit: 'files' })
    const paths = await install(job, s, i.kind, i.items, i.folder, signal)
    // Automatic updates may restart a server that nobody plays on.
    if (i.restart === 'empty' && (await load(s.id)).state === 'running') {
      const { onlinePlayers } = await import('../modules/minecraft-live.ts')
      const { online, max } = await onlinePlayers(s)
      if (max !== null && !online.length) {
        await progress({ phase: 'restarting' })
        await stop(s, signal)
        await startAndCheck(s, signal)
        return { paths, restart: false }
      }
    }
    return { paths, restart: running((await load(s.id)).state) && i.kind !== 'datapack' }
  },
})
defineJob('mc.modpack', {
  where: 'panel',
  async run(ctx) {
    const { job, signal, progress } = ctx
    const i = job.input as { url: string; checksum: string; name: string; backup: boolean; version: string }
    const s = await load(job.server_id!)
    const f = serverFiles(s)
    await progress({ phase: 'downloading' })
    const r = await safeFetch(i.url, { maxBytes: 300_000_000, timeout: 120_000 })
    if (r.status !== 200) throw new JobError('download_failed', `HTTP ${r.status}`)
    const [algo, want] = i.checksum.split(':') as [string, string]
    if (want && createHash(algo).update(r.body).digest('hex') !== want)
      throw new JobError('checksum_mismatch')
    const z = unzipSync(r.body, {
      filter: (x) => x.originalSize < 200_000_000 && !x.name.split('/').includes('..'),
    })
    const doc = z['modrinth.index.json']
    if (!doc)
      throw new JobError(
        'unsupported_modpack',
        'Only modpacks in the Modrinth format (.mrpack) can be installed automatically.',
      )
    const idx = JSON.parse(new TextDecoder().decode(doc))
    const deps = idx.dependencies as Record<string, string>
    const loader = deps['fabric-loader']
      ? 'fabric'
      : deps['quilt-loader']
        ? 'quilt'
        : deps.neoforge
          ? 'neoforge'
          : deps.forge
            ? 'forge'
            : 'vanilla'
    const build = deps['fabric-loader'] ?? deps['quilt-loader'] ?? deps.neoforge ?? deps.forge
    // The format allows only these hosts, and paths must stay inside the server.
    const hosts = ['cdn.modrinth.com', 'github.com', 'raw.githubusercontent.com', 'gitlab.com']
    const files = (idx.files as any[]).filter((x) => x.env?.server !== 'unsupported')
    for (const x of files)
      if (
        x.path.startsWith('/') ||
        x.path.split(/[\\/]/).includes('..') ||
        !hosts.includes(new URL(x.downloads[0]).hostname)
      )
        throw new JobError('invalid_modpack', x.path)
    const backupId = i.backup ? await backup(ctx, s, i.name) : null
    const now = await info(s).catch(() => null)
    if (
      now?.software !== loader ||
      now.version !== deps.minecraft ||
      (now.build !== build && loader !== 'vanilla')
    )
      await child(
        job,
        'mc.software',
        null as any,
        { software: loader, version: deps.minecraft, build, backup: false },
        signal,
      )
    const was = await stop(await load(s.id), signal)
    // Mods of an earlier pack would stop the new one from loading.
    if (await f.exists('mods')) await f.move('mods', `mods-before-${Date.now()}`)
    await progress({ phase: 'downloading_mods', done: 0, total: files.length, unit: 'files' })
    await child(
      job,
      'files.fetchMany',
      s.node_id,
      {
        items: files.map((x) => ({
          url: x.downloads[0],
          target: x.path,
          checksum: `sha512:${x.hashes.sha512}`,
        })),
        remove: [],
      },
      signal,
    )
    const over = Object.entries(z)
      .filter(([n]) => /^(server-)?overrides\//.test(n) && !n.endsWith('/'))
      .sort(([a], [b]) => Number(a.startsWith('server-')) - Number(b.startsWith('server-')))
    let n = 0
    for (const [name, data] of over) {
      await f.write(name.replace(/^(server-)?overrides\//, ''), Buffer.from(data))
      if (++n % 10 === 0)
        await progress({ phase: 'copying_settings', done: n, total: over.length, unit: 'files' })
    }
    await db
      .deleteFrom('server_content')
      .where('server_id', '=', s.id)
      .where('kind', 'in', ['mod', 'plugin', 'modpack'])
      .execute()
    await db
      .updateTable('servers')
      .set({
        features: sql`features || ${JSON.stringify({ modpack: { name: i.name, version: i.version } })}::jsonb`,
      })
      .where('id', '=', s.id)
      .execute()
    if (was) {
      await progress({ phase: 'starting' })
      await startAndCheck(await load(s.id), signal)
    }
    return { loader, minecraft: deps.minecraft, mods: files.length, backupId }
  },
})

// ── Resource packs from a store ─────────────────────────────────────────────
defineJob('mc.pack', {
  where: 'panel',
  async run({ job, progress }) {
    const i = job.input as { url: string; checksum: string; name: string; apply: boolean }
    const s = await load(job.server_id!)
    await progress({ phase: 'downloading' })
    const r = await safeFetch(i.url, { maxBytes: 250 * 1024 * 1024, timeout: 120_000 })
    if (r.status !== 200) throw new JobError('download_failed', `HTTP ${r.status}`)
    const [algo, want] = i.checksum.split(':') as [string, string]
    if (want && createHash(algo).update(r.body).digest('hex') !== want)
      throw new JobError('checksum_mismatch')
    const row = {
      id: uuidv7(),
      server_id: s.id,
      kind: 'resourcepack',
      name: i.name.slice(0, 100),
      sha1: createHash('sha1').update(r.body).digest('hex'),
      size: r.body.length,
      token: randomToken(24),
      data: r.body,
    }
    await db.insertInto('hosted_files').values(row).execute()
    if (i.apply) await offerPack(s, row, false, '')
    return { id: row.id, restart: i.apply && running(s.state) }
  },
})
/** Tells the server which pack its players should load, or none. */
export async function offerPack(
  s: Srv,
  p: { id: string; token: string; sha1: string } | null,
  required: boolean,
  prompt: string,
) {
  const f = serverFiles(s)
  const i = await info(s)
  const set: Record<string, Value> = {
    'resource-pack': p ? new URL(`/packs/${p.token}.zip`, config.url).href : '',
    'resource-pack-sha1': p?.sha1 ?? '',
    'require-resource-pack': !!p && required,
    'resource-pack-prompt': p && prompt ? JSON.stringify({ text: prompt }) : '',
    ...(i && compare(i.version, '1.20.3') >= 0 ? { 'resource-pack-id': p?.id ?? '' } : {}),
  }
  await f.write(
    'server.properties',
    editConfig(
      (await f.text('server.properties')) ?? '',
      'properties',
      Object.entries(set).map(([k, value]) => ({ path: [k], value })),
    ),
  )
}

// ── Guided setups ───────────────────────────────────────────────────────────
type SetupInput = {
  kind: string
  backends?: { id: string; name: string }[]
  settings: Record<string, any>
}
const oneLine = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\r\n\0]*$/)
/** `same` is the port players of the Java Edition use, `new` takes a free one, a number is a port the server already has. */
const portChoice = z.union([z.enum(['same', 'new', 'keep']), z.number().int().min(1).max(65535)])
const perm = z.string().regex(/^[\w.*:-]{1,100}$/)
/** What each guided setup lets people choose. */
export const setupSettings: Record<string, z.ZodType> = {
  via: z.object({ older: z.boolean().default(true), oldest: z.boolean().default(false) }),
  luckperms: z.object({
    ranks: z
      .array(
        z.object({
          name: z.string().regex(/^[a-z0-9_-]{1,30}$/),
          prefix: z
            .string()
            .max(60)
            .regex(/^[^\r\n"\0]*$/)
            .default(''),
          weight: z.number().int().min(0).max(10_000).default(0),
          permissions: z.array(perm).max(100).default([]),
        }),
      )
      .max(20)
      .default([]),
  }),
  voicechat: z.object({
    port: portChoice,
    distance: z.number().int().min(1).max(1000).default(48),
    groups: z.boolean().default(true),
  }),
  geyser: z.object({
    port: portChoice,
    prefix: z
      .string()
      .regex(/^[^\s"\\@]{0,8}$/)
      .default('.'),
    motd: oneLine(100).default(''),
    motd2: oneLine(100).default(''),
  }),
  velocity: z.object({}),
  server: z.object({
    preset: z.string().max(40),
    name: oneLine(60).default(''),
    /** A new main world. The old one stays next to it. */
    world: z
      .object({
        type: z.enum(['normal', 'flat', 'void']),
        seed: z
          .string()
          .max(100)
          .regex(/^[\w-]*$/),
      })
      .nullable()
      .default(null),
    ranks: z.boolean().default(true),
    plugins: z.array(z.string().max(60)).max(20),
    properties: z.record(z.string().max(60), z.union([z.string().max(200), z.number(), z.boolean()])),
  }),
  world: z.object({
    name: z.string().regex(/^[\w-]{1,40}$/),
    environment: z.enum(['normal', 'nether', 'the_end']),
    type: z.enum(['normal', 'flat', 'large_biomes', 'amplified', 'void']).default('normal'),
    seed: z
      .string()
      .max(100)
      .regex(/^[\w-]*$/)
      .default(''),
    structures: z.boolean().default(true),
  }),
}
type Rank = { name: string; prefix: string; weight: number; permissions: string[] }
const home = [
  'home',
  'sethome',
  'delhome',
  'spawn',
  'tpa',
  'tpaccept',
  'tpdeny',
  'tpacancel',
  'msg',
  'back',
  'help',
]
const ranks = (...extra: Rank[]): Rank[] => [
  { name: 'default', prefix: '&7', weight: 0, permissions: home.map((x) => `essentials.${x}`) },
  ...extra,
  {
    name: 'mod',
    prefix: '&9[Mod] ',
    weight: 50,
    permissions: [
      'minecraft.command.kick',
      'minecraft.command.ban',
      'minecraft.command.pardon',
      'essentials.kick',
      'essentials.mute',
      'essentials.ban',
      'essentials.unban',
      'coreprotect.inspect',
      'coreprotect.lookup',
    ],
  },
  { name: 'admin', prefix: '&c[Admin] ', weight: 100, permissions: ['*'] },
]
const vip: Rank = {
  name: 'vip',
  prefix: '&a[VIP] ',
  weight: 10,
  permissions: ['essentials.fly', 'essentials.hat'],
}
const builder: Rank = {
  name: 'builder',
  prefix: '&e[Builder] ',
  weight: 20,
  permissions: ['worldedit.*', 'essentials.speed'],
}
/** Rules have two names: before and since 1.21.11. */
type Rules = [old: string, now: string, value: boolean | number][]
export interface Preset {
  properties: Record<string, Value>
  plugins: string[]
  ranks: Rank[]
  rules: Rules
  world: 'normal' | 'flat' | 'void'
  tagline: string
  border?: number
}
const base = { 'force-gamemode': false, hardcore: false, pvp: true, 'white-list': false, 'max-players': 20 }
const chat = ['luckperms', 'lpc-chat']
/** Complete servers, ready to play. Everything can be changed before and after. */
export const presets: Record<string, Preset> = {
  survival: {
    properties: { ...base, gamemode: 'survival', difficulty: 'normal', 'spawn-protection': 16 },
    plugins: [...chat, 'essentialsx', 'coreprotect', 'chunky'],
    ranks: ranks(vip),
    rules: [['playersSleepingPercentage', 'players_sleeping_percentage', 50]],
    world: 'normal',
    tagline: 'Survival',
    border: 20_000,
  },
  friends: {
    properties: { ...base, gamemode: 'survival', difficulty: 'hard', 'spawn-protection': 0 },
    plugins: ['coreprotect', 'simple-voice-chat'],
    ranks: [],
    rules: [['playersSleepingPercentage', 'players_sleeping_percentage', 1]],
    world: 'normal',
    tagline: 'Survival with friends',
  },
  community: {
    properties: {
      ...base,
      gamemode: 'survival',
      difficulty: 'normal',
      'spawn-protection': 32,
      'allow-flight': true,
      'max-players': 50,
    },
    plugins: [...chat, 'essentialsx', 'coreprotect', 'worldguard', 'worldedit', 'chunky', 'decentholograms'],
    ranks: ranks(vip, builder),
    rules: [
      ['playersSleepingPercentage', 'players_sleeping_percentage', 30],
      ['keepInventory', 'keep_inventory', true],
      ['mobGriefing', 'mob_griefing', false],
    ],
    world: 'normal',
    tagline: 'Survival for everyone',
    border: 30_000,
  },
  creative: {
    properties: {
      ...base,
      gamemode: 'creative',
      'force-gamemode': true,
      difficulty: 'peaceful',
      pvp: false,
      'spawn-protection': 0,
      'allow-flight': true,
    },
    plugins: [...chat, 'essentialsx', 'worldedit', 'coreprotect'],
    ranks: ranks(builder),
    rules: [
      ['doDaylightCycle', 'advance_time', false],
      ['doWeatherCycle', 'advance_weather', false],
      ['doMobSpawning', 'spawn_mobs', false],
    ],
    world: 'flat',
    tagline: 'Creative building',
  },
  hardcore: {
    properties: { ...base, gamemode: 'survival', difficulty: 'hard', hardcore: true, 'spawn-protection': 0 },
    plugins: ['coreprotect'],
    ranks: [],
    rules: [['playersSleepingPercentage', 'players_sleeping_percentage', 100]],
    world: 'normal',
    tagline: 'One life',
  },
  lobby: {
    properties: {
      ...base,
      gamemode: 'adventure',
      'force-gamemode': true,
      difficulty: 'peaceful',
      pvp: false,
      'spawn-protection': 100,
      'view-distance': 6,
      'max-players': 100,
    },
    plugins: [...chat, 'worldedit', 'worldguard', 'decentholograms'],
    ranks: ranks(vip, builder).map((r) => (r.name === 'default' ? { ...r, permissions: [] } : r)),
    rules: [
      ['doDaylightCycle', 'advance_time', false],
      ['doWeatherCycle', 'advance_weather', false],
      ['doMobSpawning', 'spawn_mobs', false],
      ['fallDamage', 'fall_damage', false],
      ['announceAdvancements', 'show_advancement_messages', false],
    ],
    world: 'void',
    tagline: 'Welcome',
  },
}
/** A small round place to arrive on, for worlds that are empty. */
const platform = [
  'fill -9 63 -9 9 63 9 minecraft:smooth_quartz',
  'fill -9 63 -9 9 63 9 minecraft:deepslate_tiles outline',
  'fill -4 63 -4 4 63 4 minecraft:polished_deepslate',
  'fill -1 63 -1 1 63 1 minecraft:sea_lantern',
  'fill -9 64 -9 9 64 9 minecraft:air',
  ...[-9, 9].flatMap((n) => [
    `fill ${n} 64 -9 ${n} 64 9 minecraft:quartz_slab`,
    `fill -9 64 ${n} 9 64 ${n} minecraft:quartz_slab`,
  ]),
  ...[-8, 8].flatMap((x) =>
    [-8, 8].flatMap((z) => [
      `fill ${x} 64 ${z} ${x} 66 ${z} minecraft:quartz_pillar`,
      `setblock ${x} 67 ${z} minecraft:sea_lantern`,
    ]),
  ),
]
/** What Airlink remembers about a finished setup, so it can be changed later. */
const NOTE = '.airlink-setup.json'
export const setupNote = (s: Srv) =>
  serverFiles(s)
    .json<{ preset?: string; name?: string; ranks?: Rank[] }>(NOTE)
    .catch(() => null)
const marks: Record<string, RegExp> = {
  via: /^viaversion/i,
  luckperms: /^luckperms/i,
  voicechat: /^(voicechat|simple-?voice-?chat)/i,
  geyser: /^geyser/i,
}
const geyserDir = (i: { kind: string }) =>
  i.kind === 'mods'
    ? 'config/Geyser-Fabric'
    : i.kind === 'proxy'
      ? 'plugins/Geyser-Velocity'
      : 'plugins/Geyser-Spigot'
const voiceFile = (i: { kind: string }) =>
  `${i.kind === 'mods' ? 'config' : 'plugins'}/voicechat/voicechat-server.properties`
const gateFile = (i: { kind: string }) => `${i.kind === 'mods' ? 'config' : 'plugins'}/floodgate/config.yml`
/** What a setup left behind, so the form shows the settings of today. */
export async function setupState(s: Srv, i: NonNullable<Awaited<ReturnType<typeof info>>>) {
  const f = serverFiles(s)
  const names = i.folder ? (await f.list(i.folder)).map((e) => e.name) : []
  const has = (k: string) => names.some((n) => marks[k]?.test(n) && n.endsWith('.jar'))
  const read = async (path: string, format: Format) => {
    const t = await f.text(path).catch(() => null)
    const l = t ? parseConfig(t, format) : []
    return (...keys: string[]) =>
      keys.map((k) => l.find((x) => x.path.join('.') === k)?.value).find((x) => x !== undefined)
  }
  const out: Record<string, { installed: boolean; values: Record<string, unknown> }> = {
    via: {
      installed: has('via'),
      values: {
        older: names.some((n) => /^viabackwards/i.test(n)),
        oldest: names.some((n) => /^viarewind/i.test(n)),
      },
    },
    luckperms: { installed: has('luckperms'), values: {} },
    voicechat: { installed: has('voicechat'), values: {} },
    geyser: { installed: has('geyser'), values: {} },
  }
  if (out.voicechat!.installed) {
    const v = await read(voiceFile(i), 'properties')
    out.voicechat!.values = { port: v('port'), distance: v('max_voice_distance'), groups: v('enable_groups') }
  }
  if (out.geyser!.installed) {
    const v = await read(`${geyserDir(i)}/config.yml`, 'yaml')
    const g = await read(gateFile(i), 'yaml')
    out.geyser!.values = {
      port: v('bedrock.port'),
      prefix: g('username-prefix') ?? '.',
      motd: v('motd.primary-motd', 'bedrock.motd1'),
      motd2: v('motd.secondary-motd', 'bedrock.motd2'),
    }
  }
  return out
}
const setText = async (
  j: Journal,
  s: Srv,
  path: string,
  format: Format,
  changes: { path: string[]; value: Value }[],
) => {
  const f = serverFiles(s)
  const old = (await f.text(path)) ?? ''
  await j.write(f, path, editConfig(old, format, changes))
}
/** Takes a free port of the node. The firewall and the container open TCP and UDP for every port of a server. */
async function port(j: Journal, s: Srv): Promise<number> {
  const [a] = await db.transaction().execute((trx) => takePorts(trx, s.node_id, s.id, 1))
  j.add(async () => {
    await db
      .updateTable('allocations')
      .set({ server_id: null, is_primary: false })
      .where('id', '=', a!.id)
      .execute()
    await touchServer(s.id)
  })
  await applyNow(s.id)
  return a!.port
}
async function choosePort(j: Journal, s: Srv, want: 'same' | 'new' | 'keep' | number, now: unknown) {
  const own = await db
    .selectFrom('allocations')
    .select('port')
    .where('server_id', '=', s.id)
    .orderBy('is_primary', 'desc')
    .execute()
  if (want === 'keep' && own.some((a) => a.port === Number(now))) return Number(now)
  if (want === 'same') {
    if (!own[0]) throw new JobError('no_address', s.name)
    return own[0].port
  }
  if (typeof want === 'number') {
    if (!own.some((a) => a.port === want))
      throw new JobError('port_not_yours', `Port ${want} does not belong to this server.`)
    return want
  }
  return port(j, s)
}
const failed = (lines: string[], plugin: string) =>
  lines.find((l) =>
    new RegExp(
      `(Error occurred while enabling|Could not load|Failed to load|Unable to load).*${plugin}`,
      'i',
    ).test(l),
  )
const enabled = (lines: string[], plugin: string) =>
  lines.some((l) =>
    new RegExp(
      `(Enabling|Loading server plugin|Loaded plugin|Loading) ${plugin}\\b|\\[${plugin}\\]|- ${plugin}`,
      'i',
    ).test(l),
  )
/** Some plugins finish a moment after the server reports that it is ready. */
async function seenLine(s: Srv, lines: string[], re: RegExp, ms = 20_000) {
  const end = Date.now() + ms
  for (;;) {
    if (lines.some((l) => re.test(l)) || (await tail(s, 400)).some((l) => re.test(l.x))) return true
    if (Date.now() > end) return false
    await wait(500)
  }
}
async function add(ctx: JobContext, j: Journal, s: Srv, list: { source: string; id: string }[]) {
  const i = await info(s)
  if (!i?.folder) throw new JobError('unsupported_software', 'This server cannot load plugins or mods.')
  const kind = i.kind === 'mods' ? 'mod' : 'plugin'
  const items: Planned[] = []
  for (const x of list) {
    const b = await best(
      x.source,
      x.id,
      { loaders: i.loaders, version: i.kind === 'proxy' ? '' : i.version },
      kind,
    )
    if (!b?.version.file)
      throw new JobError('no_compatible_version', `${x.id} has no version for ${i.name} ${i.version}.`)
    const known = x.source === 'modrinth' ? (await logos([x.id]).catch(() => null))?.[x.id] : null
    items.push({
      source: x.source,
      projectId: b.version.projectId,
      name: known?.name ?? x.id,
      icon: known?.icon ?? null,
      version: b.version,
      exact: b.exact,
      requiredBy: null,
    })
  }
  await install(ctx.job, s, kind, items, i.folder, ctx.signal, j)
  return items
}
async function geyser(j: Journal, ctx: JobContext, s: Srv, project: 'geyser' | 'floodgate') {
  const i = (await info(s))!
  const platform =
    i.kind === 'proxy'
      ? 'velocity'
      : i.kind === 'plugins'
        ? 'spigot'
        : i.software === 'fabric' || i.software === 'quilt'
          ? 'fabric'
          : 'neoforge'
  const b = await getJson(
    `https://download.geysermc.org/v2/projects/${project}/versions/latest/builds/latest`,
  )
  const d = b.downloads[platform]
  if (!d) throw new JobError('no_compatible_version', `${project} is not available for ${i.name}.`)
  const path = `${i.folder}/${d.name}`
  const f = serverFiles(s)
  if (!(await f.exists(path))) j.add(() => f.remove([path], true))
  await child(
    ctx.job,
    'files.fetchMany',
    s.node_id,
    {
      items: [
        {
          url: `https://download.geysermc.org/v2/projects/${project}/versions/${b.version}/builds/${b.build}/downloads/${platform}`,
          target: path,
          checksum: `sha256:${d.sha256}`,
        },
      ],
      remove: [],
    },
    ctx.signal,
  )
  return b.version as string
}
async function giveRanks(ctx: JobContext, s: Srv, i: { kind: string }, ranks: Rank[]) {
  const cmd = i.kind === 'proxy' ? 'lpv' : 'lp'
  const r = await ask(s, `${cmd} info`, /Running LuckPerms|LuckPerms v[\d.]+/i, 10_000)
  if (!r.match) throw new JobError('verification_failed', 'LuckPerms did not answer to "lp info".')
  let n = 0
  for (const x of ranks) {
    await ctx.progress({ phase: 'configuring', done: n++, total: ranks.length, unit: 'ranks' })
    const g = `${cmd} group ${x.name}`
    const run = (line: string) => ask(s, line, /\[LP\][^\n]*|\[LuckPerms\][^\n]*/i, 4000)
    if (x.name !== 'default') await run(`${cmd} creategroup ${x.name}`)
    await run(`${g} setweight ${x.weight}`)
    if (x.prefix) await run(`${g} meta setprefix ${x.weight} "${x.prefix}"`)
    for (const p of x.permissions) await run(`${g} permission set ${p} true`)
    const check = await ask(
      s,
      `${g} info`,
      new RegExp(`Group Info: ?${x.name}|${x.name}.*does not exist`, 'i'),
      5000,
    )
    if (!check.match || /not exist/i.test(check.match[0]))
      throw new JobError('verification_failed', `The rank ${x.name} was not created.`)
    await ctx.log(`Rank ${x.name} is ready.`)
  }
}
/** Starts the server. It gets a newer Java if the game or a plugin needs that. */
async function startFit(ctx: JobContext, j: Journal, s: Srv): Promise<string[]> {
  const old = s.docker_image
  const has = Number(/java[_-]?(\d+)/i.exec(old)?.[1] ?? 0)
  const use = async (docker_image: string) => {
    await db.updateTable('servers').set({ docker_image }).where('id', '=', s.id).execute()
    await touchServer(s.id)
    await applyNow(s.id)
  }
  const change = async (java: number) => {
    const image = await javaImage(s, java)
    if (image === old) return false
    await ctx.log(`Java ${java} is needed. The server now uses ${image}.`)
    j.add(() => use(old))
    await use(image)
    return true
  }
  const i = await info(s)
  const min = i ? await javaOf(i.software, i.version).catch(() => 0) : 0
  if (has && min > has) await change(min)
  const lines = await startAndCheck(s, ctx.signal)
  const needs = lines.flatMap((l) => {
    const m = /UnsupportedClassVersionError.*class file version (\d+)/.exec(l)
    return m ? [Number(m[1]) - 44] : []
  })
  const java = Math.max(0, ...needs)
  if (java < 8 || java > 40) return lines
  await stop(s, ctx.signal)
  await change(java)
  return startAndCheck(s, ctx.signal)
}
const setups: Record<string, (ctx: JobContext, j: Journal, s: Srv, input: SetupInput) => Promise<object>> = {
  async via(ctx, j, s, { settings }) {
    const want = [
      'ViaVersion',
      ...(settings.older || settings.oldest ? ['ViaBackwards'] : []),
      ...(settings.oldest ? ['ViaRewind'] : []),
    ]
    const f = serverFiles(s)
    const i = (await info(s))!
    // Parts that are not wanted any more go to the recycle bin.
    for (const e of await f.list(i.folder!))
      if (
        /^via(backwards|rewind)/i.test(e.name) &&
        !want.some((w) => e.name.toLowerCase().startsWith(w.toLowerCase()))
      ) {
        const p = `${i.folder}/${e.name}`
        const old = await f.read(p, 50_000_000)
        j.add(() => f.write(p, old!))
        await f.remove([p])
      }
    await add(
      ctx,
      j,
      s,
      want.map((id) => ({ source: 'hangar', id })),
    )
    await ctx.progress({ phase: 'restarting' })
    await stop(s, ctx.signal)
    const lines = await startFit(ctx, j, s)
    await ctx.progress({ phase: 'verifying' })
    for (const p of want) {
      const bad = failed(lines, p)
      if (bad || !enabled(lines, p)) throw new JobError('verification_failed', bad ?? `${p} did not load.`)
    }
    return { plugins: want.length }
  },
  async luckperms(ctx, j, s, { settings }) {
    const i = (await info(s))!
    if (!(await setupState(s, i)).luckperms!.installed) {
      await add(ctx, j, s, [{ source: 'modrinth', id: 'luckperms' }])
      await ctx.progress({ phase: 'restarting' })
      await stop(s, ctx.signal)
    }
    if ((await load(s.id)).state !== 'running') {
      const lines = await startFit(ctx, j, s)
      const bad = failed(lines, 'LuckPerms')
      if (bad) throw new JobError('verification_failed', bad)
    }
    await ctx.progress({ phase: 'verifying' })
    await giveRanks(ctx, s, i, settings.ranks)
    const f = serverFiles(s)
    if (settings.ranks.length)
      await f.write(NOTE, JSON.stringify({ ...((await setupNote(s)) ?? {}), ranks: settings.ranks }, null, 2))
    return { ranks: settings.ranks.length }
  },
  async voicechat(ctx, j, s, { settings }) {
    const i = (await info(s))!
    const now = (await setupState(s, i)).voicechat!
    if (!now.installed) await add(ctx, j, s, [{ source: 'modrinth', id: 'simple-voice-chat' }])
    const p = await choosePort(j, s, settings.port, now.values.port)
    await setText(j, s, voiceFile(i), 'properties', [
      { path: ['port'], value: p },
      { path: ['max_voice_distance'], value: settings.distance },
      { path: ['enable_groups'], value: settings.groups },
    ])
    await ctx.progress({ phase: 'restarting' })
    await stop(s, ctx.signal)
    const lines = await startFit(ctx, j, s)
    await ctx.progress({ phase: 'verifying' })
    if (!(await seenLine(s, lines, new RegExp(`voice chat server started at (?:port |\\S*:)${p}\\b`, 'i'))))
      throw new JobError(
        'verification_failed',
        failed(lines, 'voicechat') ?? `The voice server did not open port ${p}.`,
      )
    return { port: p, protocol: 'udp' }
  },
  async geyser(ctx, j, s, { settings }) {
    const i = (await info(s))!
    const f = serverFiles(s)
    const now = (await setupState(s, i)).geyser!
    if (!now.installed) await geyser(j, ctx, s, 'geyser')
    if (!(await f.list(i.folder!)).some((e) => /^floodgate.*\.jar$/i.test(e.name)))
      await geyser(j, ctx, s, 'floodgate')
    // Bedrock players find the server over TCP, and the Java Edition already uses that on the main port.
    const main = await db
      .selectFrom('allocations')
      .select('port')
      .where('server_id', '=', s.id)
      .where('is_primary', '=', true)
      .executeTakeFirst()
    const old = now.values.port
    const want =
      settings.port === 'same' ||
      settings.port === main?.port ||
      (settings.port === 'keep' && old === main?.port)
        ? 'new'
        : settings.port
    const p = await choosePort(j, s, want, old)
    const dir = geyserDir(i)
    const path = `${dir}/config.yml`
    const gate = gateFile(i)
    // The first start writes the complete config with its explanations. Only then the values are changed.
    if (!(await f.exists(path)) || !(await f.exists(gate))) {
      await ctx.progress({ phase: 'starting' })
      await stop(s, ctx.signal)
      await startFit(ctx, j, s)
      if (!now.installed) j.add(() => f.remove([dir], true))
    }
    const text = await f.text(path)
    if (!text) throw new JobError('verification_failed', 'Geyser did not create its config.')
    const auth = /^java:/m.test(text) ? ['java', 'auth-type'] : ['remote', 'auth-type']
    const [m1, m2] = /^\s+primary-motd:/m.test(text)
      ? [
          ['motd', 'primary-motd'],
          ['motd', 'secondary-motd'],
        ]
      : [
          ['bedrock', 'motd1'],
          ['bedrock', 'motd2'],
        ]
    await setText(j, s, path, 'yaml', [
      { path: ['bedrock', 'port'], value: p },
      { path: auth, value: 'floodgate' },
      ...(settings.motd ? [{ path: m1!, value: settings.motd }] : []),
      ...(settings.motd2 ? [{ path: m2!, value: settings.motd2 }] : []),
      ...(/^\s+clone-remote-port:/m.test(text)
        ? [{ path: ['bedrock', 'clone-remote-port'], value: false }]
        : []),
    ])
    if (await f.exists(gate))
      await setText(j, s, gate, 'yaml', [{ path: ['username-prefix'], value: settings.prefix }])
    await ctx.progress({ phase: 'restarting' })
    await stop(s, ctx.signal)
    let lines = await startFit(ctx, j, s)
    if (i.kind === 'plugins' && (await seenLine(s, lines, /Geyser requires.*install ViaVersion/i, 3000))) {
      await ctx.log('Geyser needs ViaVersion on this version of Minecraft.')
      await add(ctx, j, s, [{ source: 'hangar', id: 'ViaVersion' }])
      await stop(s, ctx.signal)
      lines = await startFit(ctx, j, s)
    }
    await ctx.progress({ phase: 'verifying' })
    const up = new RegExp(`(geyser.*started.* on|signaling started on) .*:${p}\\b`, 'i')
    if (!(await seenLine(s, lines, up)))
      throw new JobError('verification_failed', failed(lines, 'Geyser') ?? `Geyser did not open port ${p}.`)
    return { port: p, protocol: 'both' }
  },
  async server(ctx, j, s, { settings }) {
    const p = presets[settings.preset]
    if (!p) throw new JobError('not_found')
    const i = (await info(s))!
    if (i.folder && settings.plugins.length) {
      const have = new Set(
        (await db.selectFrom('server_content').select('name').where('server_id', '=', s.id).execute()).map(
          (x) => x.name.toLowerCase(),
        ),
      )
      const names = await logos(settings.plugins).catch(() => ({}) as Awaited<ReturnType<typeof logos>>)
      let n = 0
      for (const id of settings.plugins as string[]) {
        await ctx.progress({ phase: 'downloading', done: n++, total: settings.plugins.length, unit: 'files' })
        if (have.has(id) || have.has(names[id]?.name.toLowerCase() ?? '')) continue
        try {
          await add(ctx, j, s, [{ source: 'modrinth', id }])
          await ctx.log(`${id} is installed.`)
        } catch (e) {
          if ((e as JobError).code !== 'no_compatible_version') throw e
          await ctx.log(`${id} was left out: it has no version for ${i.name} ${i.version}.`)
        }
      }
    }
    await ctx.progress({ phase: 'configuring' })
    await stop(s, ctx.signal)
    const f = serverFiles(s)
    const props = parseConfig((await f.text('server.properties')) ?? '', 'properties')
    const type = settings.world?.type as Preset['world'] | undefined
    let level = String(props.find((x) => x.path[0] === 'level-name')?.value || 'world')
    if (type) {
      let n = 1
      level = settings.preset
      while (await f.exists(level)) level = `${settings.preset}-${++n}`
      for (const x of [level, `${level}_nether`, `${level}_the_end`])
        j.add(async () => void ((await f.exists(x)) && (await f.remove([x]))))
      await ctx.log(`The new world is called ${level}.`)
    }
    const newer = compare(i.version, '1.19') >= 0
    const flat = type === 'flat' || type === 'void'
    const values: Record<string, Value> = {
      ...settings.properties,
      ...(settings.name ? { motd: `\u00a7f\u00a7l${settings.name}\u00a7r\n\u00a77${p.tagline}` } : {}),
      ...(type
        ? {
            'level-name': level,
            'level-seed': settings.world.seed,
            'level-type': newer ? `minecraft:${flat ? 'flat' : 'normal'}` : flat ? 'flat' : 'default',
            'generate-structures': type === 'normal',
            'generator-settings':
              type === 'void'
                ? '{"layers":[{"block":"minecraft:air","height":1}],"biome":"minecraft:the_void"}'
                : '{}',
          }
        : {}),
    }
    await setText(
      j,
      s,
      'server.properties',
      'properties',
      Object.entries(values).map(([k, value]) => ({ path: [k], value })),
    )
    await ctx.progress({ phase: 'restarting' })
    const lines = await startFit(ctx, j, s)
    for (const l of lines) {
      const m = /Could not load plugin '([^']+)'|Error occurred while enabling (\S+)/.exec(l)
      if (m) await ctx.log(`Warning: ${m[1] ?? m[2]} does not work on this server. The game log says why.`)
    }
    await ctx.progress({ phase: 'configuring' })
    const run = (line: string) => say(s, line, 'Successfully filled|No blocks were filled|Changed the block')
    if (type) {
      if (type === 'void') {
        // Without players the middle of the world is not in memory.
        await ask(s, 'forceload add -9 -9 9 9', /force ?loaded/i, 5000)
        await wait(1500)
        for (const line of platform) await run(line)
        const r = await ask(s, 'execute if block 0 63 0 minecraft:sea_lantern', /Test (passed|failed)/i, 5000)
        if (!/passed/i.test(r.match?.[0] ?? '')) await ctx.log('Warning: the platform could not be built.')
        await run('forceload remove all')
      }
      if (type !== 'normal') await run(type === 'void' ? 'setworldspawn 0 64 0' : 'setworldspawn 0 -60 0')
      if (p.border) await run(`worldborder set ${p.border}`)
    }
    for (const [was, now, value] of p.rules) {
      const rule = compare(i.version, '1.21.11') >= 0 ? now : was
      const r = await ask(s, `gamerule ${rule} ${value}`, /now set to|Incorrect|Unknown/i, 4000)
      if (!/now set/i.test(r.match?.[0] ?? '')) await ctx.log(`The rule ${rule} could not be set.`)
    }
    const list = settings.ranks && settings.plugins.includes('luckperms') ? p.ranks : []
    const note = await setupNote(s)
    // Ranks that somebody changed later are not overwritten.
    let given = false
    if (list.length && !note?.ranks)
      try {
        await giveRanks(ctx, s, i, list)
        given = true
      } catch (e) {
        // The rest of the server is fine, so it stays.
        if (!(e instanceof JobError) || ctx.signal.aborted) throw e
        await ctx.log('Warning: the ranks were not created. Try again under “Ranks and permissions”.')
      }
    await f.write(
      NOTE,
      JSON.stringify(
        {
          preset: settings.preset,
          name: settings.name || note?.name,
          ranks: note?.ranks ?? (given ? list : undefined),
        },
        null,
        2,
      ),
    )
    return { preset: settings.preset, world: level }
  },
  async world(ctx, j, s, { settings: w }) {
    const i = (await info(s))!
    if (i.kind !== 'plugins')
      throw new JobError('unsupported_software', 'More than one world at a time needs a plugin server.')
    const f = serverFiles(s)
    if (await f.exists(w.name)) throw new JobError('name_taken')
    if (!(await f.list(i.folder!)).some((e) => /^multiverse-core.*\.jar$/i.test(e.name))) {
      await ctx.progress({ phase: 'downloading' })
      await add(ctx, j, s, [{ source: 'modrinth', id: 'multiverse-core' }])
      await stop(s, ctx.signal)
    }
    if ((await load(s.id)).state !== 'running') {
      await ctx.progress({ phase: 'starting' })
      const bad = failed(await startFit(ctx, j, s), 'Multiverse-Core')
      if (bad) throw new JobError('verification_failed', bad)
    }
    await ctx.progress({ phase: 'creating_world' })
    const type = w.type === 'void' ? 'flat' : w.type
    const line = [
      `mv create ${w.name} ${w.environment}`,
      w.seed && `--seed ${w.seed}`,
      type !== 'normal' && w.environment === 'normal' && `--world-type ${type}`,
      w.type === 'void' &&
        '--generator-settings {"layers":[{"block":"minecraft:air","height":1}],"biome":"minecraft:the_void"}',
      !w.structures && '--no-structures',
    ]
      .filter(Boolean)
      .join(' ')
    const r = await ask(
      s,
      line,
      /world[^\n]*(created|complete)|created[^\n]*world|(?:fail|error|invalid|unknown|incorrect|cannot)[^\n]*/i,
      180_000,
    )
    for (let n = 0; n < 60 && !(await f.exists(w.name)); n++) await wait(500)
    if (!(await f.exists(w.name)))
      throw new JobError('verification_failed', r.lines.slice(-8).join('\n') || 'The world was not created.')
    return { world: w.name }
  },
  async velocity(ctx, j, proxy, input) {
    const pf = serverFiles(proxy)
    if ((await info(proxy))?.software !== 'velocity')
      throw new JobError('unsupported_software', 'Choose a server that runs Velocity.')
    const backends = input.backends ?? []
    if (!backends.length) throw new JobError('no_backends')
    if (!(await pf.exists('velocity.toml'))) {
      await ctx.progress({ phase: 'starting' })
      await stop(proxy, ctx.signal)
      await startAndCheck(proxy, ctx.signal)
    }
    let secret = (await pf.text('forwarding.secret'))?.trim()
    if (!secret) {
      secret = randomToken(24)
      await j.write(pf, 'forwarding.secret', secret)
    }
    const addr: { name: string; to: string }[] = []
    for (const b of backends) {
      const s = await load(b.id)
      const i = await info(s)
      if (
        !i ||
        i.kind === 'proxy' ||
        (i.kind === 'plugins'
          ? i.software !== 'folia' && !['paper', 'purpur'].includes(i.software)
          : i.software !== 'fabric')
      )
        throw new JobError(
          'unsupported_software',
          `${s.name} cannot be placed behind Velocity automatically.`,
        )
      const a = await db
        .selectFrom('allocations')
        .innerJoin('nodes', 'nodes.id', 'allocations.node_id')
        .select(['ip', 'port', publicAddress().as('address')])
        .where('server_id', '=', s.id)
        .orderBy('is_primary', 'desc')
        .executeTakeFirst()
      if (!a) throw new JobError('no_address', s.name)
      addr.push({ name: b.name, to: `${s.node_id === proxy.node_id ? '172.17.0.1' : a.address}:${a.port}` })
      await ctx.progress({ phase: 'configuring' })
      const wasUp = running(s.state)
      if (i.kind === 'plugins') {
        if (!(await serverFiles(s).exists('config/paper-global.yml'))) {
          await stop(s, ctx.signal)
          await startFit(ctx, j, s)
        }
        await stop(s, ctx.signal)
        await setText(j, s, 'config/paper-global.yml', 'yaml', [
          { path: ['proxies', 'velocity', 'enabled'], value: true },
          { path: ['proxies', 'velocity', 'online-mode'], value: true },
          { path: ['proxies', 'velocity', 'secret'], value: secret },
        ])
      } else {
        await stop(s, ctx.signal)
        await add(ctx, j, s, [{ source: 'modrinth', id: 'fabricproxy-lite' }])
        await setText(j, s, 'config/FabricProxy-Lite.toml', 'toml', [{ path: ['secret'], value: secret }])
      }
      // Only the proxy checks accounts now. Paper refuses players who do not come through it.
      await setText(j, s, 'server.properties', 'properties', [{ path: ['online-mode'], value: false }])
      j.add(async () => {
        await stop(await load(s.id), new AbortController().signal)
        if (wasUp) await command(s.node_id, { case: 'power', value: { serverId: s.id, action: 'start' } })
      })
      await startFit(ctx, j, s)
    }
    await stop(proxy, ctx.signal)
    const own = await db
      .selectFrom('allocations')
      .select('port')
      .where('server_id', '=', proxy.id)
      .orderBy('is_primary', 'desc')
      .executeTakeFirstOrThrow()
    // Servers that come with the example config do not exist, so they are replaced.
    const text = (await pf.text('velocity.toml')) ?? ''
    const cleaned = text
      .replace(/^(lobby|factions|minigames)\s*=\s*"127\.0\.0\.1:3\d{4}"\r?\n/gm, '')
      .replace(/^(\[forced-hosts\]\r?\n)[\s\S]*?(?=^\[|(?![\s\S]))/m, '$1\n')
    await j.write(
      pf,
      'velocity.toml',
      editConfig(cleaned, 'toml', [
        ...addr.map((a) => ({ path: ['servers', a.name], value: a.to })),
        { path: ['servers', 'try'], value: addr.map((a) => a.name) },
        { path: ['player-info-forwarding-mode'], value: 'modern' },
        { path: ['forwarding-secret-file'], value: 'forwarding.secret' },
        { path: ['bind'], value: `0.0.0.0:${own.port}` },
      ]),
    )
    await ctx.progress({ phase: 'restarting' })
    const lines = await startAndCheck(proxy, ctx.signal)
    await ctx.progress({ phase: 'verifying' })
    if (!(await seenLine(proxy, lines, new RegExp(`Listening on .*:${own.port}\\b`, 'i'))))
      throw new JobError('verification_failed', lines.slice(-8).join('\n'))
    return { servers: addr }
  },
}
export const setupKinds = Object.keys(setups)
defineJob('mc.setup', {
  where: 'panel',
  async run(ctx) {
    const i = ctx.job.input as unknown as SetupInput
    const s = await load(ctx.job.server_id!)
    const was = running(s.state)
    const j = new Journal()
    try {
      await ctx.progress({ phase: 'preparing' })
      const r = await setups[i.kind]!(ctx, j, s, i)
      if (!was) await stop(s, ctx.signal)
      return r
    } catch (e) {
      await ctx.progress({ phase: 'rolling_back' })
      await ctx.log(`Going back to the state before this setup: ${(e as Error).message}`)
      await stop(s, new AbortController().signal).catch(() => {})
      await j.rollback(ctx.log)
      forget(s.id)
      if (was)
        await command(s.node_id, { case: 'power', value: { serverId: s.id, action: 'start' } }).catch(
          () => {},
        )
      throw e
    }
  },
})
// Velocity reports "Done (1.2s)!", without the text that images for servers look for.
extendSpec(async (id, spec) => {
  const s = await db.selectFrom('servers').select('features').where('id', '=', id).executeTakeFirst()
  if ((s?.features as any)?.mc?.software === 'velocity')
    spec.donePatterns = [...(spec.donePatterns ?? []), 'Done (']
})
export const start = (type: string, s: Srv, actorId: string, input: object) =>
  enqueue({ type, serverId: s.id, actorId, input, concurrencyKey: `mc:${s.id}` })

import type { ImageSpec } from '@airlink/schemas'
import { invalid } from '../core/errors.ts'
import { serverFiles } from '../core/files.ts'
import { command, isOnline, nodeJson, nodeToken } from '../core/gateway.ts'
import { db } from '../db/index.ts'
import { compare, javaOf, type Kind, software } from './software.ts'

export interface Info {
  software: string
  name: string
  kind: Kind
  version: string
  build: string
  java: number
  loaders: string[]
  jar: string
  folder: string | null
}
export interface Srv {
  id: string
  node_id: string
  features: unknown
  state: string
  docker_image: string
  startup: string
  image_version_id: string
  feature_limits: unknown
  name: string
}
export interface Inspected {
  path: string
  size: number
  sha1?: string
  sha512?: string
  entries: Record<string, string>
  error?: boolean
}
export const inspect = async (
  s: { id: string; node_id: string },
  paths: string[],
  entries: string[],
  hash = false,
): Promise<Inspected[]> =>
  paths.length
    ? (
        await nodeJson(
          s.node_id,
          'POST',
          `/v1/servers/${s.id}/files/inspect`,
          nodeToken(s.node_id, { userId: '', serverId: s.id, permissions: ['server.files.read'] }),
          { paths, entries, hash },
        )
      ).files
    : []
export const vars = async (id: string) =>
  Object.fromEntries(
    (
      await db.selectFrom('server_variables').select(['key', 'value']).where('server_id', '=', id).execute()
    ).map((v) => [v.key, v.value]),
  )
export const running = (state: string) => ['running', 'starting', 'stopping'].includes(state)

const seen = new Map<string, { at: number; v: Promise<Info | null> }>()
export const forget = (id: string) => void seen.delete(id)
/** What runs on this server, read from its files, so it is right even when someone replaced the jar by hand. Null means it is not Minecraft: Java Edition. */
export function info(s: Srv): Promise<Info | null> {
  const c = seen.get(s.id)
  if (c && Date.now() - c.at < 20_000) return c.v
  const v = detect(s)
  if (seen.size > 5000) seen.clear()
  seen.set(s.id, { at: Date.now(), v })
  v.catch(() => forget(s.id))
  return v
}
async function detect(s: Srv): Promise<Info | null> {
  if (!isOnline(s.node_id)) throw invalid('node_offline')
  const f = serverFiles(s)
  const root = new Set((await f.list('')).map((e) => e.name))
  const v = await vars(s.id)
  const jar = /-jar\s+([\w./-]+\.jar)/.exec(s.startup)?.[1] ?? (v.SERVER_JARFILE || 'server.jar')
  const make = async (id: string, version: string, build: string): Promise<Info> => {
    const p = software[id]!
    return {
      software: id,
      name: p.name,
      kind: p.kind,
      version,
      build,
      java: await javaOf(id, version),
      loaders: p.loaders,
      jar,
      folder: p.kind === 'mods' ? 'mods' : p.kind === 'vanilla' ? null : 'plugins',
    }
  }
  const known = (s.features as { mc?: { version: string; build: string; software: string } }).mc
  const soulshale =
    known?.software === 'soulshale' ||
    /(^|\s)\/soulshale(\s|$)/.test(s.startup) ||
    (!known && root.has('.soulshale'))
  if (soulshale) {
    let version = known?.software === 'soulshale' ? known.version : ''
    let build = known?.software === 'soulshale' ? known.build : ''
    const log = (await f.text('logs/latest.log')) ?? ''
    const m = /Soulshale\s+(\S+)\s+\(Minecraft\s+([^,)]+)/.exec(log)
    if (m) {
      build = m[1]!.replace(/\+mc.*/, '')
      version = m[2]!.trim()
    }
    if (!version) {
      const tag = /soulshale:([^@]+)/.exec(s.docker_image)?.[1] ?? ''
      version = /-?mc([\d.]+)/.exec(tag)?.[1] ?? ''
    }
    return make('soulshale', version, build)
  }
  // Forge and NeoForge start from a file with arguments, not from a jar.
  const args = /@\S*unix_args\.txt/.test(s.startup) || !root.has(jar)
  if (args) {
    // Folders of loaders that ran here before may still exist, so the argument file decides.
    const m = /net\/(neoforged\/neoforge|minecraftforge\/forge)\/([\w.-]+)/.exec(
      (await f.text('unix_args.txt')) ?? '',
    )
    // Newer Forge versions start through a small jar in the server folder.
    const shim = /forge-([\w.]+)-([\w.]+)-shim\.jar/.exec((await f.text('unix_args.txt')) ?? '')
    if (shim) return make('forge', shim[1]!, shim[2]!)
    if (m)
      return m[1]!.startsWith('neo')
        ? make('neoforge', neoVersion(m[2]!), m[2]!)
        : make('forge', m[2]!.split('-')[0]!, m[2]!.split('-').slice(1).join('-'))
  }
  if (!root.has(jar)) return null
  const [j] = await inspect(
    s,
    [jar],
    [
      'version.json',
      'META-INF/versions.list',
      'META-INF/patches.list',
      'META-INF/MANIFEST.MF',
      'install.properties',
      'quilt-server-launcher.properties',
    ],
  )
  const e = j?.entries ?? {}
  const prop = (t: string | undefined, k: string) =>
    new RegExp(`^${k}\\s*[:=]\\s*(.+?)\\r?$`, 'm').exec(t ?? '')?.[1]?.trim() ?? ''
  const mf = e['META-INF/MANIFEST.MF']
  if (/Velocity/i.test(prop(mf, 'Implementation-Title'))) {
    const x = prop(mf, 'Implementation-Version')
    return make('velocity', x.split(' ')[0]!, /-b(\d+)/.exec(x)?.[1] ?? '')
  }
  if (e['install.properties'])
    return make(
      'fabric',
      prop(e['install.properties'], 'game-version'),
      prop(e['install.properties'], 'fabric-loader-version'),
    )
  if (jar.startsWith('quilt-server-launch')) {
    const q =
      (await f.list('libraries/org/quiltmc/quilt-loader'))
        .map((x) => x.name)
        .sort(compare)
        .at(-1) ?? ''
    const g =
      (await f.list('versions'))
        .filter((x) => x.kind === 'dir')
        .map((x) => x.name)
        .sort(compare)
        .at(-1) ??
      (s.features as any).mc?.version ??
      ''
    return make('quilt', g, q)
  }
  let version = ''
  try {
    version = JSON.parse(e['version.json']!).id.split(/[ /]/)[0]
  } catch {
    /* not a Minecraft jar */
  }
  if (!version) return null
  const names = `${e['META-INF/patches.list'] ?? ''}\n${e['META-INF/versions.list'] ?? ''}`
  const id = ['folia', 'purpur', 'paper'].find((x) => new RegExp(`${x}-`, 'i').test(names)) ?? 'vanilla'
  const history =
    id === 'vanilla'
      ? ''
      : (/-(\d+)-[0-9a-f]{7}/.exec((await f.json<any>('version_history.json'))?.currentVersion ?? '')?.[1] ??
        '')
  return make(id, version, known?.software === id && known.version === version ? known.build : history)
}
const neoVersion = (b: string) => {
  const p = b.split('-')[0]!.split('.')
  return Number(p[0]) >= 26
    ? p.slice(0, -1).join('.').replace(/\.0$/, '')
    : `1.${p[0]}${p[1] === '0' ? '' : `.${p[1]}`}`
}

/** Container image with the wanted Java version. The image's own list comes first. */
export async function javaImage(s: Srv, java: number) {
  const spec = (
    await db
      .selectFrom('image_versions')
      .select('normalized')
      .where('id', '=', s.image_version_id)
      .executeTakeFirstOrThrow()
  ).normalized as unknown as ImageSpec
  const of = (r: string) => Number(/java[_-]?(\d+)/i.exec(r)?.[1] ?? 0)
  if (of(s.docker_image) === java) return s.docker_image
  return spec.images.find((i) => of(i.ref) === java)?.ref ?? `ghcr.io/pelican-eggs/yolks:java_${java}`
}
interface Line {
  s: number
  t: number
  x: string
}
export const tail = async (s: { id: string; node_id: string }, lines = 400): Promise<Line[]> =>
  (
    await nodeJson(
      s.node_id,
      'GET',
      `/v1/servers/${s.id}/console/log?all=1&lines=${lines}`,
      nodeToken(s.node_id, { userId: '', serverId: s.id, permissions: ['server.console.read'] }),
    )
  ).lines.map((l: any) => ({ ...l, x: String(l.x ?? '').replaceAll(/\u001b\[[0-9;?]*[A-Za-z]/g, '') }))
/** `hide` keeps matching lines of the answer out of the console, for questions that nobody typed. */
export const say = (s: { id: string; node_id: string }, line: string, hide = '') =>
  command(s.node_id, { case: 'sendCommand', value: { serverId: s.id, command: line, hide } })
/** Sends a command and waits until the output matches. */
export async function ask(
  s: { id: string; node_id: string },
  line: string,
  until: RegExp,
  ms = 5000,
  hide = '',
): Promise<{ match: RegExpExecArray | null; lines: string[] }> {
  const from = (await tail(s, 1)).at(-1)?.s ?? 0
  await say(s, line, hide)
  const end = Date.now() + ms
  let lines: string[] = []
  do {
    await new Promise((r) => setTimeout(r, 200))
    lines = (await tail(s, 1000)).filter((l) => l.s > from).map((l) => l.x)
    const match = until.exec(lines.join('\n'))
    if (match) return { match, lines }
  } while (Date.now() < end)
  return { match: null, lines }
}

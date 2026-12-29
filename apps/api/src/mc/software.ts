import { conflict, notFound } from '../core/errors.ts'
import { safeFetch } from '../core/net.ts'

export type Kind = 'vanilla' | 'plugins' | 'mods' | 'proxy'
export interface Build {
  version: string
  build: string
  url: string
  checksum: string
  stable: boolean
  installer?: 'forge' | 'neoforge' | 'quilt'
  /** Software that runs from its own Docker image, not from a jar in the server folder. */
  image?: string
  startup?: string
}
interface Provider {
  name: string
  kind: Kind
  loaders: string[]
  versions(): Promise<string[]>
  build(version: string, build?: string): Promise<Build>
}

const cache = new Map<string, { at: number; v: Promise<any> }>()
/** Version lists change rarely, so they are kept for ten minutes. */
export function cached<T>(key: string, f: () => Promise<T>, ms = 600_000): Promise<T> {
  const c = cache.get(key)
  if (c && Date.now() - c.at < ms) return c.v
  const v = f()
  cache.set(key, { at: Date.now(), v })
  v.catch(() => cache.delete(key))
  if (cache.size > 2000) cache.delete(cache.keys().next().value!)
  return v
}
const agent = { 'user-agent': 'Airlink/2 (server panel)' }
export const getJson = <T = any>(url: string, headers: Record<string, string> = {}): Promise<T> =>
  cached(url, async () => {
    const r = await safeFetch(url, {
      headers: { ...agent, accept: 'application/json', ...headers },
      maxBytes: 30_000_000,
      timeout: 20_000,
    })
    if (r.status === 404) throw notFound('download')
    if (r.status !== 200)
      throw conflict('source_unavailable', { host: new URL(url).hostname, status: r.status })
    return r.json()
  })
const num = (v: string) => v.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : -1))
export const compare = (a: string, b: string) => {
  const [x, y] = [num(a), num(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d
  }
  return 0
}
const newest = (l: string[]) => [...new Set(l)].sort((a, b) => compare(b, a))
const manifest = () => getJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')
const mojang = async (v: string) => {
  const e = (await manifest()).versions.find((x: any) => x.id === v)
  if (!e) throw notFound('version')
  return getJson(e.url)
}
/** The Java version Mojang ships with this release. */
export async function javaFor(v: string): Promise<number> {
  try {
    return (await mojang(v)).javaVersion?.majorVersion ?? 8
  } catch {
    return compare(v, '26') >= 0
      ? 25
      : compare(v, '1.20.5') >= 0
        ? 21
        : compare(v, '1.18') >= 0
          ? 17
          : compare(v, '1.17') >= 0
            ? 16
            : 8
  }
}

/** Java version for a software and version. The proxy has its own needs. */
export const javaOf = async (id: string, v: string): Promise<number> =>
  id === 'velocity'
    ? getJson(`https://fill.papermc.io/v3/projects/velocity/versions/${encodeURIComponent(v)}`)
        .then((x) => x.version.java.version.minimum as number)
        .catch(() => (compare(v, '4') >= 0 ? 25 : 21))
    : javaFor(v)

const paper = (id: string, name: string, kind: Kind, loaders: string[]): Provider => ({
  name,
  kind,
  loaders,
  async versions() {
    return newest(
      (
        Object.values(
          (await getJson(`https://fill.papermc.io/v3/projects/${id}`)).versions,
        ).flat() as string[]
      ).filter((v) => kind === 'proxy' || !/-(rc|pre)/.test(v)),
    )
  },
  async build(version, build) {
    const all: any[] = await getJson(
      `https://fill.papermc.io/v3/projects/${id}/versions/${encodeURIComponent(version)}/builds`,
    )
    const b = build
      ? all.find((x) => String(x.id) === build)
      : (all.find((x) => ['STABLE', 'RECOMMENDED'].includes(x.channel)) ?? all[0])
    const d = b?.downloads['server:default']
    if (!d) throw notFound('build')
    return {
      version,
      build: String(b.id),
      url: d.url,
      checksum: `sha256:${d.checksums.sha256}`,
      stable: ['STABLE', 'RECOMMENDED'].includes(b.channel),
    }
  },
})
const maven = async (url: string) =>
  cached(url, async () => {
    const r = await safeFetch(url, { headers: agent, maxBytes: 5_000_000 })
    if (r.status !== 200)
      throw conflict('source_unavailable', { host: new URL(url).hostname, status: r.status })
    return [...r.text().matchAll(/<version>([^<]+)</g)].map((m) => m[1]!)
  })
const sha1Of = async (url: string) => {
  const r = await safeFetch(`${url}.sha1`, { headers: agent })
  return r.status === 200 && /^[0-9a-f]{40}/.test(r.text()) ? `sha1:${r.text().slice(0, 40)}` : ''
}
/** NeoForge numbers its releases after the Minecraft version: 21.1.90 belongs to 1.21.1 and 26.1.2.5 to 26.1.2. */
const neoMc = (v: string) => {
  const p = v.split('-')[0]!.split('.')
  if (Number(p[0]) >= 26) return p.slice(0, -1).join('.').replace(/\.0$/, '')
  return `1.${p[0]}${p[1] === '0' ? '' : `.${p[1]}`}`
}

const soulshaleStartup =
  'env SOULSHALE_SERVER_PORT={{SERVER_PORT}} SOULSHALE_BEDROCK__PORT=${SOULSHALE_BEDROCK__PORT:-{{SERVER_PORT}}} ' +
  'SOULSHALE_EULA="$(v=false; [ "${SOULSHALE_EULA:-}" = true ] && v=true; ' +
  'if [ "$v" = false ] && [ -f eula.txt ]; then while IFS=\'=\' read -r k val; do ' +
  '[ "$k" = eula ] && [ "$val" = true ] && { v=true; break; }; done < eula.txt; fi; echo "$v")" ' +
  '/soulshale run --dir /home/container'
const soulshaleReleases = () =>
  getJson<any[]>(
    'https://api.github.com/repos/hthoene/soulshale/releases?per_page=100',
    { accept: 'application/vnd.github+json' },
  ).then((list) =>
    list.flatMap((r) => {
      const m = /^v([^+]+)\+mc([\d.]+)$/.exec(r.tag_name ?? '')
      return m && !r.draft ? [{ version: m[1]!, mc: m[2]!, stable: !r.prerelease }] : []
    }),
  )

export const software: Record<string, Provider> = {
  soulshale: {
    name: 'Soulshale',
    kind: 'plugins',
    loaders: ['soulshale', 'paper', 'spigot', 'bukkit'],
    async versions() {
      return newest((await soulshaleReleases()).map((x) => x.mc))
    },
    async build(version, build) {
      const all = (await soulshaleReleases())
        .filter((x) => x.mc === version)
        .sort((a, b) => compare(b.version, a.version))
      const r = build ? all.find((x) => x.version === build) : all[0]
      if (!r) throw notFound('build')
      return {
        version,
        build: r.version,
        url: '',
        checksum: '',
        stable: r.stable,
        image: `thoenehannes/soulshale:${r.version}-mc${r.mc}`,
        startup: soulshaleStartup,
      }
    },
  },
  vanilla: {
    name: 'Vanilla',
    kind: 'vanilla',
    loaders: ['datapack'],
    async versions() {
      return (await manifest()).versions
        .filter((v: any) => v.type === 'release')
        .map((v: any) => v.id)
        .filter((v: string) => compare(v, '1.7') >= 0)
    },
    async build(version) {
      const s = (await mojang(version)).downloads.server
      if (!s) throw notFound('build')
      return { version, build: '', url: s.url, checksum: `sha1:${s.sha1}`, stable: true }
    },
  },
  paper: paper('paper', 'Paper', 'plugins', ['paper', 'spigot', 'bukkit']),
  folia: paper('folia', 'Folia', 'plugins', ['folia']),
  velocity: paper('velocity', 'Velocity', 'proxy', ['velocity']),
  purpur: {
    name: 'Purpur',
    kind: 'plugins',
    loaders: ['purpur', 'paper', 'spigot', 'bukkit'],
    async versions() {
      return newest((await getJson('https://api.purpurmc.org/v2/purpur')).versions)
    },
    async build(version, build) {
      const b = await getJson(
        `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(version)}/${build ?? 'latest'}`,
      )
      return {
        version,
        build: String(b.build),
        url: `https://api.purpurmc.org/v2/purpur/${version}/${b.build}/download`,
        checksum: '',
        stable: b.result === 'SUCCESS',
      }
    },
  },
  fabric: {
    name: 'Fabric',
    kind: 'mods',
    loaders: ['fabric'],
    async versions() {
      return (await getJson('https://meta.fabricmc.net/v2/versions/game'))
        .filter((v: any) => v.stable)
        .map((v: any) => v.version)
    },
    async build(version, build) {
      const [l, i] = await Promise.all([
        getJson('https://meta.fabricmc.net/v2/versions/loader'),
        getJson('https://meta.fabricmc.net/v2/versions/installer'),
      ])
      const loader = build ?? l.find((x: any) => x.stable)?.version ?? l[0].version
      const inst = i.find((x: any) => x.stable)?.version ?? i[0].version
      return {
        version,
        build: loader,
        url: `https://meta.fabricmc.net/v2/versions/loader/${version}/${loader}/${inst}/server/jar`,
        checksum: '',
        stable: true,
      }
    },
  },
  quilt: {
    name: 'Quilt',
    kind: 'mods',
    loaders: ['quilt', 'fabric'],
    async versions() {
      return (await getJson('https://meta.quiltmc.org/v3/versions/game'))
        .filter((v: any) => v.stable)
        .map((v: any) => v.version)
    },
    async build(version, build) {
      const [l, i] = await Promise.all([
        getJson('https://meta.quiltmc.org/v3/versions/loader'),
        getJson('https://meta.quiltmc.org/v3/versions/installer'),
      ])
      return {
        version,
        build: build ?? l.find((x: any) => !/beta|pre/.test(x.version))?.version,
        url: i[0].url,
        checksum: await sha1Of(i[0].url),
        stable: true,
        installer: 'quilt',
      }
    },
  },
  forge: {
    name: 'Forge',
    kind: 'mods',
    loaders: ['forge'],
    async versions() {
      return newest(
        (await maven('https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml'))
          .map((v) => v.split('-')[0]!)
          .filter((v) => compare(v, '1.17') >= 0),
      )
    },
    async build(version, build) {
      const l = (await maven('https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml'))
        .filter((v) => v.startsWith(`${version}-`))
        .sort((a, b) => compare(b, a))
      const promo = (
        await getJson('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json')
      ).promos[`${version}-recommended`]
      const v = build ? `${version}-${build}` : (l.find((x) => x === `${version}-${promo}`) ?? l[0])
      if (!v || !l.includes(v)) throw notFound('build')
      const url = `https://maven.minecraftforge.net/net/minecraftforge/forge/${v}/forge-${v}-installer.jar`
      return {
        version,
        build: v.slice(version.length + 1),
        url,
        checksum: await sha1Of(url),
        stable: !!promo,
        installer: 'forge',
      }
    },
  },
  neoforge: {
    name: 'NeoForge',
    kind: 'mods',
    loaders: ['neoforge'],
    async versions() {
      return newest(
        (
          await getJson('https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge')
        ).versions
          .filter((v: string) => /^\d/.test(v) && !v.startsWith('0.'))
          .map(neoMc),
      )
    },
    async build(version, build) {
      const l = (
        await getJson('https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge')
      ).versions
        .filter((v: string) => /^\d/.test(v) && !v.startsWith('0.') && neoMc(v) === version)
        .sort((a: string, b: string) => compare(b, a))
      const v = build ?? l.find((x: string) => !/beta|alpha/.test(x)) ?? l[0]
      if (!v || !l.includes(v)) throw notFound('build')
      const url = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${v}/neoforge-${v}-installer.jar`
      return {
        version,
        build: v,
        url,
        checksum: await sha1Of(url),
        stable: !/beta|alpha/.test(v),
        installer: 'neoforge',
      }
    },
  },
}

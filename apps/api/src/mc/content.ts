import { parse } from 'yaml'
import { invalid, notFound } from '../core/errors.ts'
import { safeFetch } from '../core/net.ts'
import { getSecret } from '../core/settings.ts'
import { cached, compare, getJson, software } from './software.ts'

export type ContentKind = 'plugin' | 'mod' | 'modpack' | 'datapack' | 'resourcepack'
export interface Target {
  loaders: string[]
  version: string
}
export interface Hit {
  source: string
  id: string
  slug: string
  name: string
  description: string
  author: string
  icon: string | null
  downloads: number
  updatedAt: string
  url: string
}
export interface Dep {
  projectId: string
  versionId: string | null
  name: string | null
  kind: 'required' | 'optional' | 'incompatible' | 'embedded'
  external?: string | null
}
export interface Version {
  source: string
  projectId: string
  id: string
  version: string
  channel: string
  gameVersions: string[]
  loaders: string[]
  publishedAt: string
  changelog: string
  file: { name: string; url: string; size: number; checksum: string } | null
  external: string | null
  deps: Dep[]
}
interface Source {
  name: string
  kinds: ContentKind[]
  search(
    kind: ContentKind,
    query: string,
    t: Target | null,
    offset: number,
  ): Promise<{ total: number; items: Hit[] }>
  project(id: string): Promise<Hit & { body: string }>
  versions(id: string, t: Target | null, kind: ContentKind): Promise<Version[]>
}
const clean = (n: string) =>
  n
    .replaceAll(/[^\w.+()[\] -]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 180) || 'file.jar'

const M = 'https://api.modrinth.com/v2'
const mv = (v: any): Version => {
  const f = v.files.find((x: any) => x.primary) ?? v.files[0]
  return {
    source: 'modrinth',
    projectId: v.project_id,
    id: v.id,
    version: v.version_number,
    channel: v.version_type,
    gameVersions: v.game_versions,
    loaders: v.loaders,
    publishedAt: v.date_published,
    changelog: (v.changelog ?? '').slice(0, 4000),
    external: null,
    file: f
      ? { name: clean(f.filename), url: f.url, size: f.size, checksum: `sha512:${f.hashes.sha512}` }
      : null,
    deps: v.dependencies
      .filter((d: any) => d.project_id || d.version_id)
      .map((d: any) => ({
        projectId: d.project_id,
        versionId: d.version_id,
        name: null,
        kind: d.dependency_type,
      })),
  }
}
const modrinth: Source = {
  name: 'Modrinth',
  kinds: ['plugin', 'mod', 'modpack', 'datapack', 'resourcepack'],
  async search(kind, query, t, offset) {
    const facets = [
      [`project_type:${kind}`],
      ...(kind !== 'resourcepack'
        ? [['server_side:required', 'server_side:optional', 'server_side:unknown']]
        : []),
      ...(t && ['plugin', 'mod', 'modpack'].includes(kind) ? [t.loaders.map((l) => `categories:${l}`)] : []),
      ...(t?.version ? [[`versions:${t.version}`]] : []),
    ]
    const r = await getJson(
      `${M}/search?${new URLSearchParams({ query, limit: '20', offset: String(offset), index: query ? 'relevance' : 'downloads', facets: JSON.stringify(facets) })}`,
    )
    return {
      total: r.total_hits,
      items: r.hits.map((h: any) => ({
        source: 'modrinth',
        id: h.project_id,
        slug: h.slug,
        name: h.title,
        description: h.description,
        author: h.author,
        icon: h.icon_url || null,
        downloads: h.downloads,
        updatedAt: h.date_modified,
        url: `https://modrinth.com/project/${h.slug}`,
      })),
    }
  },
  async project(id) {
    const p = await getJson(`${M}/project/${encodeURIComponent(id)}`)
    return {
      source: 'modrinth',
      id: p.id,
      slug: p.slug,
      name: p.title,
      description: p.description,
      author: '',
      icon: p.icon_url,
      downloads: p.downloads,
      updatedAt: p.updated,
      url: `https://modrinth.com/project/${p.slug}`,
      body: p.body,
    }
  },
  async versions(id, t, kind) {
    const q = new URLSearchParams()
    if (t && ['plugin', 'mod', 'modpack'].includes(kind)) q.set('loaders', JSON.stringify(t.loaders))
    if (kind === 'datapack') q.set('loaders', '["datapack"]')
    if (t?.version) q.set('game_versions', JSON.stringify([t.version]))
    return (await getJson<any[]>(`${M}/project/${encodeURIComponent(id)}/version?${q}`)).map(mv)
  },
}
const H = 'https://hangar.papermc.io/api/v1'
const hv =
  (platform: string, id: string) =>
  (v: any): Version => {
    const d = v.downloads[platform]
    return {
      source: 'hangar',
      projectId: id,
      id: v.name,
      version: v.name,
      channel: v.channel.name.toLowerCase(),
      gameVersions: v.platformDependencies?.[platform] ?? [],
      loaders: [platform.toLowerCase()],
      publishedAt: v.createdAt,
      changelog: (v.description ?? '').slice(0, 4000),
      external: d?.externalUrl ?? null,
      file: d?.downloadUrl
        ? {
            name: clean(d.fileInfo.name),
            url: d.downloadUrl,
            size: d.fileInfo.sizeBytes,
            checksum: `sha256:${d.fileInfo.sha256Hash}`,
          }
        : null,
      deps: (v.pluginDependencies?.[platform] ?? []).map((x: any) => ({
        projectId: x.externalUrl ? '' : x.name,
        versionId: null,
        name: x.name,
        kind: x.required ? 'required' : 'optional',
        external: x.externalUrl,
      })),
    }
  }
const hangar: Source = {
  name: 'Hangar',
  kinds: ['plugin'],
  async search(_k, query, t, offset) {
    const platform = t?.loaders.includes('velocity') ? 'VELOCITY' : 'PAPER'
    const r = await getJson(
      `${H}/projects?${new URLSearchParams({ limit: '20', offset: String(offset), platform, sort: query ? '-stars' : '-downloads', ...(query ? { query } : {}), ...(t?.version && platform === 'PAPER' ? { version: t.version } : {}) })}`,
    )
    return {
      total: r.pagination.count,
      items: r.result.map((p: any) => ({
        source: 'hangar',
        id: p.namespace.slug,
        slug: p.namespace.slug,
        name: p.name,
        description: p.description,
        author: p.namespace.owner,
        icon: p.avatarUrl ?? null,
        downloads: p.stats.downloads,
        updatedAt: p.lastUpdated,
        url: `https://hangar.papermc.io/${p.namespace.owner}/${p.namespace.slug}`,
      })),
    }
  },
  async project(id) {
    const p = await getJson(`${H}/projects/${encodeURIComponent(id)}`)
    return {
      source: 'hangar',
      id: p.namespace.slug,
      slug: p.namespace.slug,
      name: p.name,
      description: p.description,
      author: p.namespace.owner,
      icon: p.avatarUrl ?? null,
      downloads: p.stats.downloads,
      updatedAt: p.lastUpdated,
      url: `https://hangar.papermc.io/${p.namespace.owner}/${p.namespace.slug}`,
      body: p.mainPageContent ?? '',
    }
  },
  async versions(id, t) {
    const platform = t?.loaders.includes('velocity') ? 'VELOCITY' : 'PAPER'
    const r = await getJson(
      `${H}/projects/${encodeURIComponent(id)}/versions?${new URLSearchParams({ limit: '25', platform, ...(t?.version && platform === 'PAPER' ? { platformVersion: t.version } : {}) })}`,
    )
    return r.result.map(hv(platform, id))
  },
}
const C = 'https://api.curseforge.com/v1'
const cfClass: Record<ContentKind, number> = {
  plugin: 5,
  mod: 6,
  modpack: 4471,
  datapack: 6945,
  resourcepack: 12,
}
const cfLoader: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 }
async function cf(path: string) {
  const key = await getSecret('minecraft.curseforgeKey')
  if (!key) throw invalid('curseforge_key_missing')
  return cached(C + path, async () => {
    const r = await safeFetch(C + path, {
      headers: { 'x-api-key': key, accept: 'application/json' },
      maxBytes: 20_000_000,
      timeout: 20_000,
      redirects: 0,
    })
    if (r.status === 404) throw notFound('project')
    if (r.status !== 200) throw invalid('curseforge_error', { status: r.status })
    return r.json()
  })
}
const ch = (p: any): Hit => ({
  source: 'curseforge',
  id: String(p.id),
  slug: p.slug,
  name: p.name,
  description: p.summary,
  author: p.authors?.[0]?.name ?? '',
  icon: p.logo?.thumbnailUrl ?? null,
  downloads: p.downloadCount,
  updatedAt: p.dateReleased,
  url: p.links.websiteUrl,
})
const curseforge: Source = {
  name: 'CurseForge',
  kinds: ['plugin', 'mod', 'modpack', 'datapack', 'resourcepack'],
  async search(kind, query, t, offset) {
    const loader = t?.loaders.map((l) => cfLoader[l]).find(Boolean)
    const r = await cf(
      `/mods/search?${new URLSearchParams({ gameId: '432', classId: String(cfClass[kind]), searchFilter: query, index: String(offset), pageSize: '20', sortField: '2', sortOrder: 'desc', ...(t?.version ? { gameVersion: t.version } : {}), ...(loader && ['mod', 'modpack'].includes(kind) ? { modLoaderType: String(loader) } : {}) })}`,
    )
    return { total: r.pagination.totalCount, items: r.data.map(ch) }
  },
  async project(id) {
    const p = (await cf(`/mods/${Number(id)}`)).data
    return { ...ch(p), body: (await cf(`/mods/${Number(id)}/description`)).data }
  },
  async versions(id, t, kind) {
    const loader = t?.loaders.map((l) => cfLoader[l]).find(Boolean)
    const r = await cf(
      `/mods/${Number(id)}/files?${new URLSearchParams({ pageSize: '30', ...(t?.version ? { gameVersion: t.version } : {}), ...(loader && ['mod', 'modpack'].includes(kind) ? { modLoaderType: String(loader) } : {}) })}`,
    )
    return r.data.map((f: any): Version => {
      const sha1 = f.hashes.find((h: any) => h.algo === 1)?.value
      return {
        source: 'curseforge',
        projectId: String(f.modId),
        id: String(f.id),
        version: f.displayName,
        channel: ['', 'release', 'beta', 'alpha'][f.releaseType]!,
        gameVersions: f.gameVersions.filter((g: string) => /^\d/.test(g)),
        loaders: f.gameVersions.filter((g: string) => !/^\d/.test(g)).map((g: string) => g.toLowerCase()),
        publishedAt: f.fileDate,
        changelog: '',
        external: f.downloadUrl ? null : `https://www.curseforge.com/projects/${f.modId}`,
        file: f.downloadUrl
          ? {
              name: clean(f.fileName),
              url: f.downloadUrl,
              size: f.fileLength,
              checksum: sha1 ? `sha1:${sha1}` : '',
            }
          : null,
        deps: f.dependencies.map((d: any) => ({
          projectId: String(d.modId),
          versionId: null,
          name: null,
          kind:
            ({ 1: 'embedded', 2: 'optional', 3: 'required', 5: 'incompatible' } as any)[d.relationType] ??
            'optional',
        })),
      }
    })
  },
}
export const sources: Record<string, Source> = { modrinth, hangar, curseforge }
const order = ['release', 'beta', 'alpha', 'snapshot']
const rank = (v: Version) => {
  const i = order.indexOf(v.channel)
  return i < 0 ? 1 : i
}
/** The version to offer: matches the server, prefers releases, then the newest. Falls back to the newest build for an older game version and says so. */
export async function best(
  source: string,
  id: string,
  t: Target,
  kind: ContentKind,
): Promise<{ version: Version; exact: boolean } | null> {
  const s =
    sources[source] ??
    (() => {
      throw notFound('source')
    })()
  const pick = (l: Version[]) =>
    l
      .filter((v) => v.file || v.external)
      .sort((a, b) => rank(a) - rank(b) || b.publishedAt.localeCompare(a.publishedAt))[0]
  const v = pick(await s.versions(id, t, kind))
  if (v) return { version: v, exact: true }
  const near = pick(
    (await s.versions(id, { ...t, version: '' }, kind)).filter(
      (x) => !x.gameVersions.length || x.gameVersions.some((g) => compare(g, t.version) <= 0),
    ),
  )
  return near ? { version: near, exact: false } : null
}
export interface Planned {
  source: string
  projectId: string
  name: string
  icon: string | null
  version: Version
  exact: boolean
  requiredBy: string | null
}
export interface Plan {
  items: Planned[]
  missing: { name: string; requiredBy: string; url: string | null }[]
  conflicts: { name: string; with: string }[]
  optional: { source: string; projectId: string; name: string; requiredBy: string }[]
}
/** Works out everything that has to be installed together. */
export async function plan(
  want: { source: string; projectId: string; versionId?: string }[],
  t: Target,
  kind: ContentKind,
  have: Set<string>,
): Promise<Plan> {
  const out: Plan = { items: [], missing: [], conflicts: [], optional: [] }
  const queue = want.map((w) => ({ ...w, by: null as string | null }))
  const seen = new Set<string>()
  while (queue.length && seen.size < 60) {
    const w = queue.shift()!
    const s = sources[w.source]
    if (!s) throw notFound('source')
    const p = await s.project(w.projectId).catch((e) => {
      if (w.by) return null
      throw e
    })
    if (!p) {
      out.missing.push({ name: w.projectId, requiredBy: w.by!, url: null })
      continue
    }
    const key = `${w.source}:${p.id}`
    if (seen.has(key) || (w.by && have.has(key))) continue
    seen.add(key)
    const found = w.versionId
      ? {
          version:
            (await s.versions(p.id, { ...t, version: '' }, kind)).find((v) => v.id === w.versionId) ??
            (await one(w.source, p.id, w.versionId)),
          exact: true,
        }
      : await best(w.source, p.id, t, kind)
    if (!found?.version) {
      out.missing.push({ name: p.name, requiredBy: w.by ?? p.name, url: p.url })
      continue
    }
    const v = found.version
    const exact = found.exact && (!v.gameVersions.length || !t.version || v.gameVersions.includes(t.version))
    if (!v.file) {
      out.missing.push({ name: p.name, requiredBy: w.by ?? p.name, url: v.external ?? p.url })
      continue
    }
    out.items.push({
      source: w.source,
      projectId: p.id,
      name: p.name,
      icon: p.icon,
      version: v,
      exact,
      requiredBy: w.by,
    })
    for (const d of v.deps) {
      if (d.kind === 'required') {
        if (d.external)
          out.missing.push({ name: d.name ?? 'dependency', requiredBy: p.name, url: d.external })
        else
          queue.push({
            source: w.source,
            projectId: d.projectId,
            versionId: d.versionId ?? undefined,
            by: p.name,
          })
      } else if (d.kind === 'incompatible' && have.has(`${w.source}:${d.projectId}`))
        out.conflicts.push({
          name: p.name,
          with: (await s.project(d.projectId).catch(() => null))?.name ?? d.projectId,
        })
      else if (d.kind === 'optional' && !w.by && out.optional.length < 10 && !d.external)
        out.optional.push({
          source: w.source,
          projectId: d.projectId,
          name: d.name ?? (await s.project(d.projectId).catch(() => null))?.name ?? d.projectId,
          requiredBy: p.name,
        })
    }
  }
  for (const a of out.items)
    for (const d of a.version.deps)
      if (d.kind === 'incompatible') {
        const b = out.items.find((x) => x.projectId === d.projectId)
        if (b) out.conflicts.push({ name: a.name, with: b.name })
      }
  return out
}
const one = async (source: string, project: string, id: string): Promise<Version> => {
  if (source === 'modrinth') return mv(await getJson(`${M}/version/${encodeURIComponent(id)}`))
  if (source === 'hangar')
    return hv(
      'PAPER',
      project,
    )(await getJson(`${H}/projects/${encodeURIComponent(project)}/versions/${encodeURIComponent(id)}`))
  throw notFound('version')
}
/** Recognises files that were added by hand. Only checksums are sent. */
export async function identify(sha512: string[]): Promise<Map<string, Version>> {
  if (!sha512.length) return new Map()
  const r = await safeFetch(`${M}/version_files`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'Airlink/2 (server panel)' },
    body: JSON.stringify({ hashes: sha512, algorithm: 'sha512' }),
    maxBytes: 20_000_000,
  })
  return r.status === 200
    ? new Map(Object.entries(r.json() as Record<string, any>).map(([k, v]) => [k, mv(v)]))
    : new Map()
}
export const loadersOf = (id: string) => software[id]?.loaders ?? []
/** Reads names and versions from the descriptors inside a plugin or mod. */
export function describe(
  e: Record<string, string>,
): { name: string; version: string; depends: string[]; loader: string } | null {
  const y = e['paper-plugin.yml'] ?? e['plugin.yml']
  const field = (t: string, k: string) =>
    new RegExp(`^${k}\\s*[:=]\\s*["']?([^"'\\r\\n#]+)`, 'm').exec(t)?.[1]?.trim() ?? ''
  if (y)
    return {
      name: field(y, 'name'),
      version: field(y, 'version'),
      depends: (/^depend:\s*\[([^\]]*)\]/m.exec(y)?.[1] ?? '')
        .split(',')
        .map((x) => x.trim().replace(/["']/g, ''))
        .filter(Boolean),
      loader: 'paper',
    }
  const json = (k: string) => {
    try {
      return JSON.parse(e[k]!)
    } catch {
      return null
    }
  }
  if (e['velocity-plugin.json']) {
    const j = json('velocity-plugin.json')
    return (
      j && {
        name: j.name ?? j.id,
        version: j.version ?? '',
        depends: (j.dependencies ?? []).filter((d: any) => !d.optional).map((d: any) => d.id),
        loader: 'velocity',
      }
    )
  }
  if (e['fabric.mod.json']) {
    const j = json('fabric.mod.json')
    return (
      j && {
        name: j.name ?? j.id,
        version: j.version ?? '',
        depends: Object.keys(j.depends ?? {}).filter(
          (d) => !['minecraft', 'java', 'fabricloader', 'fabric'].includes(d),
        ),
        loader: 'fabric',
      }
    )
  }
  if (e['quilt.mod.json']) {
    const j = json('quilt.mod.json')?.quilt_loader
    return j && { name: j.metadata?.name ?? j.id, version: j.version ?? '', depends: [], loader: 'quilt' }
  }
  const m = e['META-INF/neoforge.mods.toml'] ?? e['META-INF/mods.toml']
  if (m)
    return {
      name: field(m, 'displayName') || field(m, 'modId'),
      version: field(m, 'version').replace(/\$\{.*\}/, ''),
      depends: [],
      loader: e['META-INF/neoforge.mods.toml'] ? 'neoforge' : 'forge',
    }
  return null
}
export function pluginCommands(text: string): { name: string; description: string; plugin: string }[] {
  let y: any
  try {
    y = parse(text, { maxAliasCount: 20 })
  } catch {
    return []
  }
  if (!y?.commands || typeof y.commands !== 'object') return []
  return Object.entries(y.commands as Record<string, any>)
    .slice(0, 300)
    .map(([name, c]) => ({
      name: name.slice(0, 60),
      description: typeof c?.description === 'string' ? c.description.slice(0, 200) : '',
      plugin: String(y.name ?? '').slice(0, 60),
    }))
}
export const descriptors = [
  'paper-plugin.yml',
  'plugin.yml',
  'velocity-plugin.json',
  'fabric.mod.json',
  'quilt.mod.json',
  'META-INF/neoforge.mods.toml',
  'META-INF/mods.toml',
]

/** Names and logos of the plugins that Airlink suggests. */
export const logos = (ids: string[]) =>
  cached(`logos:${ids.join()}`, async () => {
    const l = await getJson(`${M}/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`)
    return Object.fromEntries(
      (l as any[]).map((p) => [p.slug, { name: String(p.title), icon: (p.icon_url as string) ?? null }]),
    )
  })

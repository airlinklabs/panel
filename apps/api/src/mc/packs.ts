import { createHash } from 'node:crypto'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { unzipSync, zipSync } from 'fflate'

export interface Conflict {
  path: string
  sources: number[]
  same: boolean
}
export interface Merged {
  data: Buffer
  sha1: string
  files: number
  merged: string[]
  conflicts: Conflict[]
  warnings: { code: string; path: string }[]
}
const LIMIT = 300_000_000
const obj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)
const uniq = (l: unknown[]) => {
  const seen = new Set<string>()
  return l.filter((x) => {
    const k = JSON.stringify(x)
    return !seen.has(k) && seen.add(k)
  })
}
const deep = (a: any, b: any): any =>
  obj(a) && obj(b)
    ? Object.fromEntries(
        [...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [
          k,
          k in a ? (k in b ? deep(a[k], b[k]) : a[k]) : b[k],
        ]),
      )
    : a

/** Joins two files of the same name where Minecraft's formats allow it. `a` has the higher priority. Null means a person has to decide. */
export function mergeJson(path: string, a: any, b: any): any | null {
  if (!obj(a) || !obj(b)) return null
  const p = path.replace(/^assets\/[^/]+\//, '')
  if (path === 'pack.mcmeta') {
    const over = uniq([...(a.overlays?.entries ?? []), ...(b.overlays?.entries ?? [])])
    const filter = uniq([...(a.filter?.block ?? []), ...(b.filter?.block ?? [])])
    const n = (x: any, k: string, f: (...n: number[]) => number) => {
      const v = [x.pack?.[k]].flat()[0]
      const o = [(k === 'min_format' ? a : a).pack?.[k]].flat()[0]
      return typeof v === 'number' && typeof o === 'number' ? f(v, o) : (o ?? v)
    }
    const pack = {
      ...b.pack,
      ...a.pack,
      pack_format: Math.max(a.pack?.pack_format ?? 0, b.pack?.pack_format ?? 0) || undefined,
      ...(a.pack?.min_format || b.pack?.min_format
        ? { min_format: n(b, 'min_format', Math.min), max_format: n(b, 'max_format', Math.max) }
        : {}),
    }
    return {
      ...b,
      ...a,
      pack,
      ...(over.length ? { overlays: { entries: over } } : {}),
      ...(filter.length ? { filter: { block: filter } } : {}),
    }
  }
  if (p === 'sounds.json')
    return Object.fromEntries(
      [...new Set([...Object.keys(b), ...Object.keys(a)])].map((k) => [
        k,
        !a[k]
          ? b[k]
          : !b[k] || a[k].replace
            ? a[k]
            : { ...b[k], ...a[k], sounds: uniq([...(a[k].sounds ?? []), ...(b[k].sounds ?? [])]) },
      ]),
    )
  if (p.startsWith('lang/')) return { ...b, ...a }
  if (p.startsWith('atlases/'))
    return { ...b, ...a, sources: uniq([...(a.sources ?? []), ...(b.sources ?? [])]) }
  if (p.startsWith('font/')) {
    const all = uniq([...(a.providers ?? []), ...(b.providers ?? [])]) as any[]
    // Two providers that draw the same character with different pictures cannot both win.
    const chars = new Map<string, string>()
    for (const x of all)
      if (x.type === 'bitmap')
        for (const c of (x.chars ?? []).join('')) {
          if (c === '\0' || c === ' ') continue
          const id = JSON.stringify(x)
          if (chars.has(c) && chars.get(c) !== id) return null
          chars.set(c, id)
        }
    return { ...b, ...a, providers: all }
  }
  if (p.startsWith('models/') && (a.overrides || b.overrides)) {
    if (a.parent !== b.parent || JSON.stringify(a.textures) !== JSON.stringify(b.textures)) return null
    const seen = new Map<string, any>()
    for (const o of [...(b.overrides ?? []), ...(a.overrides ?? [])]) {
      const k = JSON.stringify(o.predicate)
      const old = seen.get(k)
      if (old && old.model !== o.model) return null
      seen.set(k, o)
    }
    // The game uses the last entry that matches, so numbers have to grow.
    return {
      ...b,
      ...a,
      overrides: [...seen.values()].sort(
        (x, y) => (x.predicate?.custom_model_data ?? 0) - (y.predicate?.custom_model_data ?? 0),
      ),
    }
  }
  if (p.startsWith('items/')) {
    const [m, n] = [a.model, b.model]
    if (!m || !n || m.type !== n.type || m.property !== n.property || (m.index ?? 0) !== (n.index ?? 0))
      return null
    const [key, id] = /range_dispatch$/.test(m.type)
      ? ['entries', 'threshold']
      : /select$/.test(m.type)
        ? ['cases', 'when']
        : ['', '']
    if (!key) return null
    const seen = new Map<string, any>()
    for (const e of [...(n[key] ?? []), ...(m[key] ?? [])]) {
      const k = JSON.stringify(e[id!])
      const old = seen.get(k)
      if (old && JSON.stringify(old) !== JSON.stringify(e)) return null
      seen.set(k, e)
    }
    const list = [...seen.values()]
    if (id === 'threshold') list.sort((x, y) => x.threshold - y.threshold)
    return { ...b, ...a, model: { ...n, ...m, [key]: list } }
  }
  if (p.startsWith('blockstates/') && a.variants && b.variants) {
    const both = Object.keys(a.variants).filter(
      (k) => k in b.variants && JSON.stringify(a.variants[k]) !== JSON.stringify(b.variants[k]),
    )
    return both.length ? null : { variants: { ...b.variants, ...a.variants } }
  }
  if (p.endsWith('.mcmeta')) return deep(a, b)
  return null
}
export function mergePacks(packs: Buffer[], choose: Record<string, number>): Merged {
  const td = new TextDecoder()
  const warnings: Merged['warnings'] = []
  let total = 0
  const sources = packs.map((data) => {
    const z = unzipSync(data, {
      filter: (f) => {
        total += f.originalSize
        if (total > LIMIT) throw new Error('pack_too_large')
        return (
          !f.name.endsWith('/') &&
          !f.name.includes('..') &&
          !/(^|\/)(\.DS_Store|__MACOSX|Thumbs\.db)/.test(f.name)
        )
      },
    })
    // Many downloads have the pack inside another folder.
    const root = Object.keys(z)
      .find((n) => n.endsWith('pack.mcmeta') && n.split('/').length <= 2)
      ?.slice(0, -'pack.mcmeta'.length)
    if (root === undefined) throw new Error('not_a_resource_pack')
    return Object.fromEntries(
      Object.entries(z)
        .filter(([n]) => n.startsWith(root))
        .map(([n, d]) => [n.slice(root.length), d]),
    )
  })
  const out: Record<string, Uint8Array> = {}
  const from: Record<string, number[]> = {}
  sources.forEach((s, i) => {
    for (const n of Object.keys(s)) (from[n] ??= []).push(i)
  })
  const merged: string[] = []
  const conflicts: Conflict[] = []
  const json = (n: string, d: Uint8Array) => {
    try {
      return JSON.parse(td.decode(d).replace(/^\uFEFF/, ''))
    } catch {
      warnings.push({ code: 'invalid_json', path: n })
      return undefined
    }
  }
  for (const [name, list] of Object.entries(from)) {
    const first = sources[list[0]!]![name]!
    const different = list.filter((i) => !Buffer.from(sources[i]![name]!).equals(first))
    if (!different.length) {
      out[name] = first
      if (/\.(json|mcmeta)$/.test(name)) json(name, first)
      continue
    }
    if (choose[name] !== undefined && list.includes(choose[name]!)) {
      out[name] = sources[choose[name]!]![name]!
      conflicts.push({ path: name, sources: list, same: false })
      continue
    }
    if (/\.(json|mcmeta)$/.test(name)) {
      let v = json(name, first)
      for (const i of different) {
        const n = v === undefined || v === null ? null : json(name, sources[i]![name]!)
        v = n === undefined ? v : n === null ? null : mergeJson(name, v, n)
      }
      if (v) {
        out[name] = new TextEncoder().encode(JSON.stringify(v))
        merged.push(name)
        continue
      }
    }
    conflicts.push({ path: name, sources: list, same: false })
    out[name] = first
  }
  const store = (n: string) => ({
    level: (/\.(png|ogg)$/.test(n) ? 0 : 6) as 0,
    mtime: '1980-01-01T00:00:00',
  })
  const data = Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.keys(out)
          .sort()
          .map((n) => [n, [out[n]!, store(n)] as any]),
      ),
    ),
  )
  return {
    data,
    sha1: createHash('sha1').update(data).digest('hex'),
    files: Object.keys(out).length,
    merged,
    conflicts,
    warnings,
  }
}
/** Packs can be large, so the work happens on another thread and never blocks the panel. */
export const mergeInWorker = (packs: Buffer[], choose: Record<string, number>) =>
  new Promise<Merged>((ok, no) => {
    const w = new Worker(
      new URL(process.env.AIRLINK_BUNDLED ? './packs.js' : './packs.ts', import.meta.url),
      { workerData: { packs, choose }, resourceLimits: { maxOldGenerationSizeMb: 1024 } },
    )
    const t = setTimeout(() => void w.terminate(), 120_000)
    w.once('message', (m) => {
      clearTimeout(t)
      if (m.error) no(new Error(m.error))
      else ok({ ...m, data: Buffer.from(m.data) })
    })
      .once('error', no)
      .once('exit', () => no(new Error('pack_failed')))
  })
if (!isMainThread && workerData?.packs) {
  try {
    parentPort!.postMessage(
      mergePacks(
        (workerData.packs as Uint8Array[]).map((p) => Buffer.from(p)),
        workerData.choose,
      ),
    )
  } catch (e) {
    parentPort!.postMessage({ error: (e as Error).message })
  }
}

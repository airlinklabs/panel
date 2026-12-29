import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { config } from '../core/config.ts'
import { conflict } from '../core/errors.ts'
import { log } from '../core/log.ts'
import { safeFetch } from '../core/net.ts'
import type { Assets } from './render.ts'
import { getJson } from './software.ts'

// ── The drawing thread ──────────────────────────────────────────────────────
let worker: Worker | null = null
let next = 0
let colored = false
const waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()
let idle: ReturnType<typeof setTimeout> | undefined
function run<T>(m: object, ms = 60_000): Promise<T> {
  if (!worker) {
    const w = new Worker(
      new URL(process.env.AIRLINK_BUNDLED ? './render.js' : './render.ts', import.meta.url),
      { resourceLimits: { maxOldGenerationSizeMb: 768 } },
    )
    const gone = (e: Error) => {
      if (worker !== w) return
      worker = null
      colored = false
      for (const x of waiting.values()) x.no(e)
      waiting.clear()
    }
    w.on('message', (r) => {
      const x = waiting.get(r.id)
      waiting.delete(r.id)
      if (r.error) x?.no(new Error(r.error))
      else x?.ok(r.r)
    })
      .on('error', gone)
      .on('exit', () => gone(new Error('render_failed')))
    w.unref()
    worker = w
  }
  const w = worker
  clearTimeout(idle)
  // The thread keeps textures in memory, so it ends when nobody needs it.
  idle = setTimeout(() => {
    if (!waiting.size) void w.terminate()
  }, 120_000)
  idle.unref()
  const id = ++next
  return new Promise<T>((ok, no) => {
    const t = setTimeout(() => {
      waiting.delete(id)
      no(new Error('timeout'))
      void w.terminate()
    }, ms)
    const end =
      <A>(f: (a: A) => void) =>
      (a: A) => {
        clearTimeout(t)
        f(a)
      }
    waiting.set(id, { ok: end(ok), no: end(no) })
    w.postMessage({ id, ...m })
  })
}

// ── Textures of the game ────────────────────────────────────────────────────
/** Changes when the pictures are drawn differently, so old files are not used any more. */
const FORMAT = 1
const dir = resolve(config.dataDir, 'cache', 'minecraft')
let loaded: { at: number; v: Promise<Assets> } | null = null
async function load(): Promise<Assets> {
  await mkdir(dir, { recursive: true })
  const have = (await readdir(dir)).filter((f) => f.startsWith(`assets-${FORMAT}-`)).sort()
  const old = async () => JSON.parse(await readFile(join(dir, have.at(-1)!), 'utf8')) as Assets
  let version: string
  let url: string
  try {
    const m = await getJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')
    version = m.latest.release
    if (!/^[\w.-]{1,40}$/.test(version)) throw new Error('invalid version')
    const file = `assets-${FORMAT}-${version}.json`
    if (have.includes(file)) return JSON.parse(await readFile(join(dir, file), 'utf8'))
    url = (await getJson(m.versions.find((x: any) => x.id === version).url)).downloads.client.url
    if (new URL(url).hostname !== 'piston-data.mojang.com') throw new Error('invalid address')
    const r = await safeFetch(url, { maxBytes: 150_000_000, timeout: 60_000 })
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`)
    const a = await run<Assets>({ kind: 'assets', file: r.body, version }, 120_000)
    await writeFile(join(dir, `${file}.tmp`), JSON.stringify(a))
    await rename(join(dir, `${file}.tmp`), join(dir, file))
    for (const f of await readdir(dir))
      if (f.startsWith('assets-') && f !== file) await rm(join(dir, f), { force: true })
    return a
  } catch (e) {
    if (have.length) return old()
    throw e
  }
}
/** Pictures of all items and colors of all blocks of the newest release. They are kept for a day. */
export function assets(): Promise<Assets> {
  if (!loaded || Date.now() - loaded.at > 86_400_000) {
    const v = load()
    const mine = { at: Date.now(), v }
    loaded = mine
    v.catch((err) => {
      log.warn({ err: (err as Error).message }, 'Minecraft textures could not be loaded')
      // Tried again after a minute, not with every picture.
      mine.at = Date.now() - 86_400_000 + 60_000
    })
  }
  return loaded.v
}
/** Names that changed in newer versions. */
const renamed: Record<string, string> = {
  grass: 'short_grass',
  scute: 'turtle_scute',
  chain: 'iron_chain',
  grass_path: 'dirt_path',
  zombie_pigman_spawn_egg: 'zombified_piglin_spawn_egg',
}
export async function itemIcons(ids: string[]): Promise<Record<string, string>> {
  const a = await assets().catch(() => {
    throw conflict('source_unavailable', { host: 'mojang.com', status: 0 })
  })
  const out: Record<string, string> = {}
  for (const id of ids) {
    const n = id.replace(/^minecraft:/, '')
    const d = Object.hasOwn(a.items, n) ? a.items[n] : a.items[renamed[n] ?? '']
    if (d) out[id] = `data:image/png;base64,${d}`
  }
  return out
}

// ── Heads ───────────────────────────────────────────────────────────────────
/** Players of the Bedrock Edition get an id like this from Floodgate. The rest of it is their Xbox number. */
export const isBedrock = (uuid: string) => /^00000000-0000-0000-/.test(uuid)
const heads = new Map<string, { until: number; v: Promise<Buffer> }>()
async function skin(uuid: string, name: string): Promise<Buffer> {
  let url = ''
  if (isBedrock(uuid)) {
    const xuid = BigInt(`0x${uuid.replaceAll('-', '').slice(16)}`)
    const s = await safeFetch(`https://api.geysermc.org/v2/skin/${xuid}`).then((r) =>
      r.status === 200 ? r.json() : null,
    )
    if (/^[0-9a-f]{32,64}$/.test(s?.texture_id ?? ''))
      url = `https://textures.minecraft.net/texture/${s.texture_id}`
  } else {
    let id = uuid.replaceAll('-', '')
    // Servers without account checks invent ids, so the name is looked up instead.
    if (id[12] !== '4') {
      if (!/^\w{2,16}$/.test(name)) throw new Error('unknown player')
      const r = await safeFetch(`https://api.mojang.com/users/profiles/minecraft/${name}`)
      if (r.status !== 200) throw new Error('unknown player')
      id = r.json().id
    }
    const p = await safeFetch(`https://sessionserver.mojang.com/session/minecraft/profile/${id}`)
    if (p.status !== 200) throw new Error(`HTTP ${p.status}`)
    const t = p.json().properties?.find((x: any) => x.name === 'textures')?.value
    url = JSON.parse(Buffer.from(t ?? 'e30=', 'base64').toString()).textures?.SKIN?.url ?? ''
  }
  const u = url ? new URL(url) : null
  if (u?.hostname !== 'textures.minecraft.net') throw new Error('no skin')
  const r = await safeFetch(`https://textures.minecraft.net${u.pathname}`, { maxBytes: 200_000 })
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`)
  return r.body
}
export async function head(uuid: string, name: string): Promise<Buffer> {
  const k = `${uuid}:${name}`
  const c = heads.get(k)
  if (c && c.until > Date.now()) return c.v
  const entry = { until: Date.now() + 6 * 3_600_000, v: null as unknown as Promise<Buffer> }
  entry.v = skin(uuid, name)
    .then((file) => run<Uint8Array>({ kind: 'head', file }))
    .catch(async () => {
      entry.until = Date.now() + 600_000
      const file = Buffer.from((await assets()).steve, 'base64')
      return run<Uint8Array>({ kind: 'head', file })
    })
    .then((b) => Buffer.from(b))
  entry.v.catch(() => heads.delete(k))
  heads.set(k, entry)
  if (heads.size > 3000) heads.delete(heads.keys().next().value!)
  return entry.v
}

// ── Map tiles ───────────────────────────────────────────────────────────────
const tiles = new Map<string, Promise<Buffer | null>>()
let queue = 0
export async function tile(
  key: string,
  read: () => Promise<Buffer | null>,
  roof: boolean,
): Promise<Buffer | null> {
  const c = tiles.get(key)
  if (c) return c
  if (queue > 200) throw conflict('server_busy')
  queue++
  const v = (async () => {
    const { colors } = await assets()
    const file = await read()
    if (!file || file.length < 8192) return null
    const send = !colored
    colored = true
    const r = await run<Uint8Array | null>(
      { kind: 'region', file, roof, ...(send ? { colors } : {}) },
      60_000,
    )
    return r && Buffer.from(r)
  })()
  tiles.set(key, v)
  v.catch(() => tiles.delete(key)).finally(() => queue--)
  if (tiles.size > 300) tiles.delete(tiles.keys().next().value!)
  return v
}

import { isMainThread, parentPort } from 'node:worker_threads'
import { crc32, deflateSync, gunzipSync, inflateSync } from 'node:zlib'
import { unzipSync } from 'fflate'

/**
 * Pictures for the panel, drawn on another thread: items the way the game shows them, and maps of worlds.
 * The textures come from the game client that the panel downloads from Mojang. None are part of Airlink.
 */
export interface Assets {
  version: string
  /** Item name to PNG in base64 */
  items: Record<string, string>
  /** Block name to its average color from above */
  colors: Record<string, [number, number, number]>
  steve: string
  server: string
}
interface Image {
  w: number
  h: number
  d: Uint8Array
}
type Rgb = [number, number, number]

// ── PNG ─────────────────────────────────────────────────────────────────────
export function decodePng(b: Uint8Array): Image {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (b.length < 33 || v.getUint32(0) !== 0x89504e47) throw new Error('invalid png')
  const w = v.getUint32(16)
  const h = v.getUint32(20)
  const [depth, type, , , inter] = b.subarray(24, 29)
  if (inter || w * h > 4_000_000 || !w || !h) throw new Error('unsupported png')
  const data: Uint8Array[] = []
  let plte: Uint8Array | null = null
  let trns: Uint8Array | null = null
  for (let o = 8; o + 12 <= b.length; ) {
    const n = v.getUint32(o)
    const t = String.fromCharCode(...b.subarray(o + 4, o + 8))
    const c = b.subarray(o + 8, o + 8 + n)
    if (t === 'IDAT') data.push(c)
    else if (t === 'PLTE') plte = c
    else if (t === 'tRNS') trns = c
    else if (t === 'IEND') break
    o += 12 + n
  }
  const ch = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type!]!
  const bits = ch * depth!
  const row = Math.ceil((w * bits) / 8)
  const bpp = Math.max(1, bits >> 3)
  const raw = inflateSync(Buffer.concat(data), { maxOutputLength: (row + 1) * h + 64 })
  const px = new Uint8Array(row * h)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)]
    for (let x = 0; x < row; x++) {
      const p = y * row + x
      const a = x >= bpp ? px[p - bpp]! : 0
      const u = y ? px[p - row]! : 0
      const c = y && x >= bpp ? px[p - row - bpp]! : 0
      let add = 0
      if (f === 1) add = a
      else if (f === 2) add = u
      else if (f === 3) add = (a + u) >> 1
      else if (f === 4) {
        const q = a + u - c
        const [pa, pb, pc] = [Math.abs(q - a), Math.abs(q - u), Math.abs(q - c)]
        add = pa <= pb && pa <= pc ? a : pb <= pc ? u : c
      }
      px[p] = raw[y * (row + 1) + 1 + x]! + add
    }
  }
  const d = new Uint8Array(w * h * 4)
  const max = (1 << Math.min(depth!, 8)) - 1
  const at = (y: number, i: number) => {
    if (depth === 8) return px[y * row + i]!
    if (depth === 16) return px[y * row + i * 2]!
    const bit = i * depth!
    return (px[y * row + (bit >> 3)]! >> (8 - depth! - (bit & 7))) & max
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      const s = (i: number) => at(y, x * ch + i)
      if (type === 3) {
        const i = s(0)
        d.set([plte?.[i * 3] ?? 0, plte?.[i * 3 + 1] ?? 0, plte?.[i * 3 + 2] ?? 0, trns?.[i] ?? 255], o)
      } else if (type === 0 || type === 4) {
        const g = depth! < 8 ? Math.round((s(0) * 255) / max) : s(0)
        const clear = type === 0 && trns && trns[1] === s(0)
        d.set([g, g, g, type === 4 ? s(1) : clear ? 0 : 255], o)
      } else d.set([s(0), s(1), s(2), type === 6 ? s(3) : 255], o)
    }
  return { w, h, d }
}
export function encodePng(m: Image): Buffer {
  const raw = Buffer.alloc((m.w * 4 + 1) * m.h)
  for (let y = 0; y < m.h; y++) raw.set(m.d.subarray(y * m.w * 4, (y + 1) * m.w * 4), y * (m.w * 4 + 1) + 1)
  const chunk = (t: string, d: Uint8Array) => {
    const b = Buffer.alloc(d.length + 12)
    b.writeUInt32BE(d.length)
    b.write(t, 4, 'latin1')
    b.set(d, 8)
    b.writeUInt32BE(crc32(b.subarray(4, d.length + 8)), d.length + 8)
    return b
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(m.w)
  head.writeUInt32BE(m.h, 4)
  head.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', new Uint8Array()),
  ])
}
const blank = (w: number, h: number): Image => ({ w, h, d: new Uint8Array(w * h * 4) })
const crop = (m: Image, x: number, y: number, w: number, h: number): Image => {
  const r = blank(w, h)
  for (let j = 0; j < h; j++)
    r.d.set(m.d.subarray(((y + j) * m.w + x) * 4, ((y + j) * m.w + x + w) * 4), j * w * 4)
  return r
}
/** Draws one picture over another. The upper one may be tinted. */
function over(to: Image, m: Image, tint?: Rgb) {
  for (let y = 0; y < to.h; y++)
    for (let x = 0; x < to.w; x++) {
      const s = (Math.floor((y * m.h) / to.h) * m.w + Math.floor((x * m.w) / to.w)) * 4
      const a = m.d[s + 3]! / 255
      if (!a) continue
      const o = (y * to.w + x) * 4
      for (let i = 0; i < 3; i++)
        to.d[o + i] = to.d[o + i]! * (1 - a) + ((m.d[s + i]! * (tint?.[i] ?? 255)) / 255) * a
      to.d[o + 3] = Math.max(to.d[o + 3]!, m.d[s + 3]!)
    }
}
/** The front of the head with its second layer, 8×8 pixels. */
export function headOf(skin: Uint8Array): Buffer {
  const m = decodePng(skin)
  const k = m.w / 64
  const r = crop(m, 8 * k, 8 * k, 8 * k, 8 * k)
  for (let i = 3; i < r.d.length; i += 4) r.d[i] = 255
  const hat = crop(m, 40 * k, 8 * k, 8 * k, 8 * k)
  // Very old skins have a solid block of color where the hat is. The game ignores it.
  let solid = m.h * 2 === m.w
  for (let i = 3; solid && i < hat.d.length; i += 4) if (hat.d[i]! < 128) solid = false
  if (!solid) over(r, hat)
  return encodePng(r)
}

// ── Items ───────────────────────────────────────────────────────────────────
type Vec = [number, number, number]
interface Face {
  uv?: [number, number, number, number]
  texture: string
  rotation?: number
  tintindex?: number
}
interface Element {
  from: Vec
  to: Vec
  rotation?: { origin: Vec; axis?: 'x' | 'y' | 'z'; angle?: number; x?: number; y?: number; z?: number }
  faces: Record<string, Face>
}
interface Model {
  parent?: string
  textures?: Record<string, any>
  elements?: Element[]
  display?: Record<string, { rotation?: Vec }>
}
const bare = (s: string) => s.replace(/^minecraft:/, '')
const rgb = (n: number): Rgb => [(n >> 16) & 255, (n >> 8) & 255, n & 255]
const spin = (v: Vec, axis: string, deg: number): Vec => {
  const a = (deg * Math.PI) / 180
  const [s, c] = [Math.sin(a), Math.cos(a)]
  const [x, y, z] = v
  return axis === 'x'
    ? [x, y * c - z * s, y * s + z * c]
    : axis === 'y'
      ? [x * c + z * s, y, -x * s + z * c]
      : [x * c - y * s, x * s + y * c, z]
}
const SIZE = 48
interface Shape {
  model: Model
  tints: Rgb[]
  move: Vec
}
/** Draws models like the inventory of the game does: from the front right, a little from above. */
function draw(shapes: Shape[], tex: (n: string) => Image | null): Image {
  const out = blank(SIZE, SIZE)
  const depth = new Float32Array(SIZE * SIZE).fill(-1e9)
  const gui = shapes[0]!.model.display?.gui?.rotation ?? [30, 225, 0]
  const scale = (0.625 * SIZE) / 16
  for (const { model, tints, move } of shapes)
    for (const e of model.elements ?? []) {
      const [x1, y1, z1] = e.from
      const [x2, y2, z2] = e.to
      const [dx, dy, dz] = [x2 - x1, y2 - y1, z2 - z1]
      const sides: Record<string, [Vec, Vec, Vec, [number, number, number, number]]> = {
        up: [
          [x1, y2, z1],
          [dx, 0, 0],
          [0, 0, dz],
          [x1, z1, x2, z2],
        ],
        down: [
          [x1, y1, z2],
          [dx, 0, 0],
          [0, 0, -dz],
          [x1, 16 - z2, x2, 16 - z1],
        ],
        north: [
          [x2, y2, z1],
          [-dx, 0, 0],
          [0, -dy, 0],
          [16 - x2, 16 - y2, 16 - x1, 16 - y1],
        ],
        south: [
          [x1, y2, z2],
          [dx, 0, 0],
          [0, -dy, 0],
          [x1, 16 - y2, x2, 16 - y1],
        ],
        west: [
          [x1, y2, z1],
          [0, 0, dz],
          [0, -dy, 0],
          [z1, 16 - y2, z2, 16 - y1],
        ],
        east: [
          [x2, y2, z2],
          [0, 0, -dz],
          [0, -dy, 0],
          [16 - z2, 16 - y2, 16 - z1, 16 - y1],
        ],
      }
      const turn = (v: Vec, point: boolean): Vec => {
        const r = e.rotation
        let p = v
        if (r) {
          if (point) p = [p[0] - r.origin[0], p[1] - r.origin[1], p[2] - r.origin[2]]
          if (r.axis) p = spin(p, r.axis, r.angle ?? 0)
          else for (const a of ['x', 'y', 'z'] as const) if (r[a]) p = spin(p, a, r[a])
          if (point) p = [p[0] + r.origin[0], p[1] + r.origin[1], p[2] + r.origin[2]]
        }
        if (point) p = [p[0] + move[0] * 16 - 8, p[1] + move[1] * 16 - 8, p[2] + move[2] * 16 - 8]
        return spin(spin(spin(p, 'z', gui[2]), 'y', gui[1]), 'x', gui[0])
      }
      for (const [side, f] of Object.entries(e.faces ?? {})) {
        const q = sides[side]
        const t = q && tex(named(model, f.texture))
        if (!q || !t) continue
        const o = turn(q[0], true)
        const u = turn(q[1], false)
        const v = turn(q[2], false)
        // Seen from the front: the normal points to the viewer.
        const nz = v[0] * u[1] - v[1] * u[0]
        if (nz <= 1e-6) continue
        const shade =
          side === 'up' ? 1 : side === 'down' ? 0.5 : side === 'north' || side === 'south' ? 0.8 : 0.62
        const tint = f.tintindex !== undefined && f.tintindex >= 0 ? tints[f.tintindex] : undefined
        const [cx, cy] = [SIZE / 2 + o[0] * scale, SIZE / 2 - o[1] * scale]
        const [ux, uy, vx, vy] = [u[0] * scale, -u[1] * scale, v[0] * scale, -v[1] * scale]
        const det = ux * vy - uy * vx
        if (Math.abs(det) < 1e-6) continue
        const uv = f.uv ?? q[3]
        const xs = [cx, cx + ux, cx + vx, cx + ux + vx]
        const ys = [cy, cy + uy, cy + vy, cy + uy + vy]
        for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(SIZE, Math.max(...ys) + 1); y++)
          for (
            let x = Math.max(0, Math.floor(Math.min(...xs)));
            x < Math.min(SIZE, Math.max(...xs) + 1);
            x++
          ) {
            const [px, py] = [x + 0.5 - cx, y + 0.5 - cy]
            let a = (px * vy - py * vx) / det
            let b = (py * ux - px * uy) / det
            if (a < -0.001 || b < -0.001 || a > 1.001 || b > 1.001) continue
            const z = o[2] + a * u[2] + b * v[2]
            const i = y * SIZE + x
            if (z <= depth[i]! + 0.001) continue
            if (f.rotation === 90) [a, b] = [b, 1 - a]
            else if (f.rotation === 180) [a, b] = [1 - a, 1 - b]
            else if (f.rotation === 270) [a, b] = [1 - b, a]
            // Animated textures are a strip of squares. The first one is shown.
            const th = t.h > t.w && t.h % t.w === 0 ? t.w : t.h
            const sx = Math.min(t.w - 1, Math.max(0, Math.floor(((uv[0] + (uv[2] - uv[0]) * a) / 16) * t.w)))
            const sy = Math.min(th - 1, Math.max(0, Math.floor(((uv[1] + (uv[3] - uv[1]) * b) / 16) * th)))
            const s = (sy * t.w + sx) * 4
            const alpha = t.d[s + 3]!
            if (alpha < 25) continue
            const solid = alpha > 200
            const k = alpha / 255
            for (let c = 0; c < 3; c++) {
              const n = ((t.d[s + c]! * (tint?.[c] ?? 255)) / 255) * shade
              out.d[i * 4 + c] = solid ? n : out.d[i * 4 + c]! * (1 - k) + n * k
            }
            out.d[i * 4 + 3] = solid ? 255 : Math.max(out.d[i * 4 + 3]!, alpha)
            if (solid) depth[i] = z
          }
      }
    }
  return out
}
const named = (m: Model, n: string): string => {
  let t: any = n
  for (let i = 0; i < 10 && typeof t === 'string' && t.startsWith('#'); i++) t = m.textures?.[t.slice(1)]
  // Newer versions may write a texture as an object.
  return typeof t === 'string' ? bare(t) : t?.sprite ? bare(t.sprite) : ''
}
/** A box whose sides are parts of a texture. Positions are pixels of the texture. */
const box = (
  from: Vec,
  to: Vec,
  size: number,
  parts: Record<string, [number, number, number, number]>,
): Element => ({
  from,
  to,
  faces: Object.fromEntries(
    Object.entries(parts).map(([k, v]) => [
      k,
      { texture: '#0', uv: v.map((n) => (n * 16) / size) as [number, number, number, number] },
    ]),
  ),
})
const GRASS: Rgb = [121, 192, 90]
const LEAVES: Rgb = [89, 174, 48]

export function buildAssets(jar: Uint8Array, version: string): Assets {
  const root = 'assets/minecraft/'
  const z = unzipSync(jar, {
    filter: (f) =>
      f.originalSize < 2_000_000 &&
      /^assets\/minecraft\/(items\/|blockstates\/|models\/(item|block)\/|textures\/(item|block|entity)\/|textures\/misc\/unknown_server)/.test(
        f.name,
      ),
  })
  const doc = (p: string) => {
    const d = z[`${root}${p}.json`]
    return d ? JSON.parse(new TextDecoder().decode(d)) : null
  }
  const images = new Map<string, Image | null>()
  const tex = (n: string) => {
    if (!images.has(n)) {
      let m: Image | null = null
      try {
        const d = z[`${root}textures/${n}.png`]
        m = d ? decodePng(d) : null
      } catch {
        // A picture in an unusual format is left out.
      }
      images.set(n, m)
    }
    return images.get(n)!
  }
  const models = new Map<string, Model & { flat?: boolean }>()
  const model = (name: string, depth = 0): Model & { flat?: boolean } => {
    const n = bare(name)
    const known = models.get(n)
    if (known) return known
    const m = (doc(`models/${n}`) ?? {}) as Model
    const p: Model & { flat?: boolean } =
      m.parent && depth < 20
        ? bare(m.parent) === 'builtin/generated'
          ? { flat: true }
          : model(m.parent, depth + 1)
        : {}
    const r = {
      ...p,
      ...m,
      textures: { ...p.textures, ...m.textures },
      display: { ...p.display, ...m.display },
      elements: m.elements ?? p.elements,
      flat: m.elements ? false : p.flat,
    } as Model & { flat?: boolean }
    models.set(n, r)
    return r
  }
  const tintOf = (t: any): Rgb => {
    const type = bare(t?.type ?? '')
    if (type === 'grass') return GRASS
    const n = typeof t?.value === 'number' ? t.value : t?.default
    return typeof n === 'number' ? rgb(n >>> 0) : [255, 255, 255]
  }
  /** Items can look different depending on time, use or trim. The usual look is taken. */
  const parts = (m: any, move: Vec = [0, 0, 0]): { m: any; move: Vec }[] => {
    if (!m) return []
    const type = bare(m.type ?? '')
    if (type === 'special') return [{ m, move: [0, 0, 0] }]
    if (type === 'model') {
      const t = m.transformation?.translation
      return [{ m, move: t ? [move[0] + t[0], move[1] + t[1], move[2] + t[2]] : move }]
    }
    if (type === 'composite') return m.models.flatMap((x: any) => parts(x, move))
    if (type === 'condition') return parts(m.on_false, move)
    return parts(m.fallback ?? m.cases?.[0]?.model ?? m.entries?.[0]?.model, move)
  }
  const special = (m: any): Element[] | null => {
    const kind = bare(m.model?.type ?? '')
    if (kind === 'chest')
      return [
        box([1, 0, 1], [15, 10, 15], 64, {
          up: [14, 19, 28, 33],
          north: [42, 43, 56, 33],
          south: [42, 43, 56, 33],
          east: [28, 43, 42, 33],
          west: [0, 43, 14, 33],
        }),
        box([1, 10, 1], [15, 14, 15], 64, {
          up: [28, 14, 42, 0],
          north: [42, 19, 56, 15],
          south: [42, 19, 56, 15],
          east: [28, 19, 42, 15],
          west: [0, 19, 14, 15],
        }),
        box([7, 7, 0], [9, 11, 1], 64, {
          up: [3, 0, 5, 1],
          north: [4, 5, 6, 1],
          east: [0, 5, 1, 1],
          west: [0, 5, 1, 1],
        }),
      ]
    if (kind === 'shulker_box')
      return [
        {
          ...box([0, 0, 0], [16, 16, 16], 64, {
            up: [16, 0, 32, 16],
            north: [0, 16, 16, 28],
            east: [16, 16, 32, 28],
            west: [32, 16, 48, 28],
            south: [0, 16, 16, 28],
          }),
          from: [0, 4, 0],
        },
        box([0, 0, 0], [16, 4, 16], 64, {
          north: [0, 48, 16, 52],
          east: [16, 48, 32, 52],
          west: [32, 48, 48, 52],
          south: [0, 48, 16, 52],
        }),
      ]
    if (kind === 'shield')
      return [
        box([2, -3, 7], [14, 19, 8], 64, {
          north: [1, 1, 13, 23],
          up: [1, 0, 13, 1],
          east: [0, 1, 1, 23],
          west: [13, 1, 14, 23],
        }),
      ]
    if (kind === 'head' || kind === 'player_head')
      return [
        box([4, 4, 4], [12, 12, 12], 64, {
          up: [8, 0, 16, 8],
          north: [8, 8, 16, 16],
          south: [24, 8, 32, 16],
          east: [0, 8, 8, 16],
          west: [16, 8, 24, 16],
        }),
      ]
    return null
  }
  const specialTexture = (m: any): string => {
    const t = bare(m.model?.texture ?? '')
    const kind = bare(m.model?.type ?? '')
    const heads: Record<string, string> = {
      skeleton: 'skeleton/skeleton',
      wither_skeleton: 'skeleton/wither_skeleton',
      zombie: 'zombie/zombie',
      creeper: 'creeper/creeper',
      piglin: 'piglin/piglin',
    }
    if (kind === 'chest') return `entity/chest/${t}`
    if (kind === 'shulker_box') return `entity/shulker/${t.replace(/^(?!shulker)/, 'shulker_')}`
    if (kind === 'shield')
      return ['entity/shield/shield_base_nopattern', 'entity/shield_base_nopattern'].find(tex) ?? ''
    return `entity/${heads[m.model?.kind] ?? 'player/wide/steve'}`
  }
  const items: Record<string, string> = {}
  const flat = (m: Model, tints: Rgb[], onto?: Image) => {
    const out = onto ?? blank(16, 16)
    for (let i = 0; i < 6; i++) {
      const n = named(m, `#layer${i}`)
      const t = n && tex(n)
      if (t) over(out, t.h > t.w ? crop(t, 0, 0, t.w, t.w) : t, tints[i])
    }
    return out
  }
  for (const path of Object.keys(z)) {
    const id = /^assets\/minecraft\/items\/(\w+)\.json$/.exec(path)?.[1]
    if (!id) continue
    try {
      const l = parts(doc(`items/${id}`).model)
      const shapes: Shape[] = []
      let icon: Image | null = null
      for (const { m, move } of l) {
        const base = model(m.model?.type ? m.base : m.model)
        const tints = (m.tints ?? []).map(tintOf)
        const el = m.model?.type ? special(m) : null
        if (el)
          shapes.push({
            model: {
              display: {
                gui: {
                  rotation: el[0]!.from[1] < 0 ? [10, 200, 0] : (base.display?.gui?.rotation ?? [30, 45, 0]),
                },
              },
              textures: { 0: specialTexture(m) },
              elements: el,
            },
            tints,
            move,
          })
        else if (base.elements) shapes.push({ model: base, tints, move })
        else if (base.flat || base.textures?.layer0) icon = flat(base, tints, icon ?? undefined)
        else {
          // Shields, banners and the like are built by the game's code. Their material stands in for them.
          const t = tex(named(base, '#particle'))
          if (t) {
            icon ??= blank(16, 16)
            over(icon, t)
          }
        }
      }
      const r = shapes.length ? draw(shapes, tex) : icon
      if (r) items[id] = encodePng(r).toString('base64')
    } catch {
      // The panel shows the name of an item without a picture.
    }
  }

  const colors: Record<string, Rgb> = {}
  const average = (t: Image): Rgb | null => {
    const s = [0, 0, 0]
    let n = 0
    for (let i = 0; i < t.d.length; i += 4)
      if (t.d[i + 3]! > 100) {
        for (let c = 0; c < 3; c++) s[c]! += t.d[i + c]!
        n++
      }
    return n ? (s.map((x) => Math.round(x / n)) as Rgb) : null
  }
  for (const path of Object.keys(z)) {
    const id = /^assets\/minecraft\/blockstates\/(\w+)\.json$/.exec(path)?.[1]
    if (!id) continue
    try {
      const b = doc(`blockstates/${id}`)
      const v = b.variants
        ? (b.variants['axis=y'] ??
          b.variants['snowy=false'] ??
          b.variants['type=double'] ??
          Object.values(b.variants)[0])
        : b.multipart?.[0]?.apply
      const m = model((Array.isArray(v) ? v[0] : v).model)
      const top = [...(m.elements ?? [])].sort((x, y) => y.to[1] - x.to[1]).find((e) => e.faces?.up)
      const face = top?.faces.up
      const t = tex(face ? named(m, face.texture) : named(m, '#particle')) ?? tex(named(m, '#particle'))
      let c = t && average(t)
      if (!c) continue
      const tint =
        /leaves|vine/.test(id) && !/cherry|azalea|pale/.test(id)
          ? LEAVES
          : /^(grass_block|short_grass|tall_grass|fern|large_fern|sugar_cane|bush)$/.test(id)
            ? GRASS
            : null
      if (tint) c = c.map((x, i) => Math.round((x * tint[i]!) / 255)) as Rgb
      colors[id] = c
    } catch {
      // Unknown blocks get a neutral color on the map.
    }
  }
  colors.water = [54, 92, 176]
  colors.lava = [214, 96, 24]
  const b64 = (p: string) => Buffer.from(z[`${root}textures/${p}.png`] ?? []).toString('base64')
  return {
    version,
    items,
    colors,
    steve: b64('entity/player/wide/steve'),
    server: b64('misc/unknown_server'),
  }
}

// ── Maps ────────────────────────────────────────────────────────────────────
/** Reads chunk data. Long arrays stay as views into the file, because only a few of their values are needed. */
function chunkNbt(b: Buffer): any {
  let o = 0
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const str = () => {
    const n = v.getUint16(o)
    o += 2 + n
    return b.toString('utf8', o - n, o)
  }
  const read = (t: number, depth: number): any => {
    if (depth > 64) throw new Error('invalid nbt')
    switch (t) {
      case 1:
        return v.getInt8(o++)
      case 2:
        o += 2
        return v.getInt16(o - 2)
      case 3:
        o += 4
        return v.getInt32(o - 4)
      case 4:
        o += 8
        return 0
      case 5:
        o += 4
        return 0
      case 6:
        o += 8
        return 0
      case 7: {
        const n = v.getInt32(o)
        o += 4 + n
        return null
      }
      case 8:
        return str()
      case 9: {
        const l = v.getUint8(o++)
        const n = v.getInt32(o)
        o += 4
        const r: any[] = []
        for (let i = 0; i < n; i++) r.push(read(l, depth + 1))
        return r
      }
      case 10: {
        const r: any = {}
        for (;;) {
          const k = v.getUint8(o++)
          if (!k) return r
          const name = str()
          r[name] = read(k, depth + 1)
        }
      }
      case 11: {
        const n = v.getInt32(o)
        o += 4 + n * 4
        return null
      }
      case 12: {
        const n = v.getInt32(o)
        o += 4
        const r = new DataView(b.buffer, b.byteOffset + o, n * 8)
        o += n * 8
        return r
      }
      default:
        throw new Error('invalid nbt')
    }
  }
  o = 1
  str()
  return read(10, 0)
}
const bitsAt = (d: DataView, i: number, bits: number, spans: boolean) => {
  let word: number
  let off: number
  if (spans) {
    const bit = i * bits
    word = bit >>> 6
    off = bit & 63
  } else {
    const per = Math.floor(64 / bits)
    word = Math.floor(i / per)
    off = (i % per) * bits
  }
  const mask = 2 ** bits - 1
  const half = (n: number) => (n * 4 < d.byteLength ? d.getUint32((n >> 1) * 8 + (n & 1 ? 0 : 4)) : 0)
  const n = word * 2 + (off >> 5)
  const s = off & 31
  const low = half(n) >>> s
  return (s + bits > 32 ? low | (half(n + 1) << (32 - s)) : low) & mask
}
const CLEAR =
  /^(air|cave_air|void_air|.*glass(_pane)?|barrier|light|structure_void|tripwire|torch|.*_torch|.*button|iron_bars|chain|.*_chain)$/
const none: Rgb = [128, 128, 128]
/** One region of 32×32 chunks from above. With `roof`, the view starts below the ceiling of the Nether. */
export function drawRegion(file: Uint8Array, colors: Record<string, Rgb>, roof: boolean): Buffer | null {
  const N = 512
  const b = Buffer.from(file.buffer, file.byteOffset, file.byteLength)
  if (b.length < 8192) return null
  const out = blank(N, N)
  const height = new Int16Array(N * N).fill(-32768)
  const deep = new Uint8Array(N * N)
  let any = false
  for (let c = 0; c < 1024; c++) {
    const at = b.readUIntBE(c * 4, 3) * 4096
    if (!at || at + 5 > b.length) continue
    try {
      const n = b.readUInt32BE(at)
      const how = b[at + 4]
      const raw = b.subarray(at + 5, at + 4 + n)
      const o = { maxOutputLength: 64_000_000 }
      const data = how === 2 ? inflateSync(raw, o) : how === 1 ? gunzipSync(raw, o) : how === 3 ? raw : null
      if (!data) continue
      const root = chunkNbt(data)
      const old = root.Level
      const k = old ?? root
      const status = String(k.Status ?? 'full').replace(/^minecraft:/, '')
      if (!['full', 'fullchunk', 'postprocessed', 'spawn', 'heightmaps', 'light'].includes(status)) continue
      const spans = (root.DataVersion ?? 0) < 2529
      const secs = new Map<number, { names: string[]; data: DataView | null; bits: number }>()
      let [min, max] = [99, -99]
      for (const s of k.sections ?? k.Sections ?? []) {
        const st = s.block_states ?? (s.Palette ? { palette: s.Palette, data: s.BlockStates } : null)
        if (!st?.palette) continue
        const names = st.palette.map((p: any) => bare(p.Name ?? ''))
        if (names.length === 1 && /air$/.test(names[0])) continue
        secs.set(s.Y, {
          names,
          data: st.data ?? null,
          bits: Math.max(4, Math.ceil(Math.log2(names.length))),
        })
        min = Math.min(min, s.Y)
        max = Math.max(max, s.Y)
      }
      if (!secs.size) continue
      const block = (x: number, y: number, z: number) => {
        const s = secs.get(y >> 4)
        if (!s) return 'air'
        if (!s.data) return s.names[0]!
        return s.names[bitsAt(s.data, ((y & 15) << 8) | (z << 4) | x, s.bits, spans)] ?? 'air'
      }
      const [cx, cz] = [(c & 31) * 16, (c >> 5) * 16]
      for (let z = 0; z < 16; z++)
        for (let x = 0; x < 16; x++) {
          let y = roof ? Math.min(max * 16 + 15, 120) : max * 16 + 15
          if (roof) while (y > min * 16 && !/air$/.test(block(x, y, z))) y--
          let water = 0
          let name = 'air'
          for (; y >= min * 16; y--) {
            if (!secs.has(y >> 4)) {
              y = (y >> 4) * 16
              continue
            }
            name = block(x, y, z)
            if (name === 'water' || name === 'bubble_column' || /seagrass|kelp/.test(name)) {
              water++
              if (water > 24) break
              continue
            }
            if (!CLEAR.test(name)) break
          }
          if (y < min * 16 && !water) continue
          const i = (cz + z) * N + cx + x
          let col = colors[name] ?? none
          if (water) {
            const w = Math.min(0.92, 0.55 + water * 0.03)
            col = col.map((v, j) => v * (1 - w) + colors.water![j]! * w * (1 - water * 0.012)) as Rgb
          }
          out.d.set([col[0], col[1], col[2], 255], i * 4)
          height[i] = y + water
          deep[i] = water
          any = true
        }
    } catch {
      // A damaged chunk stays empty on the map.
    }
  }
  if (!any) return null
  // Slopes towards the north are darker, so hills are visible.
  for (let i = N; i < N * N; i++) {
    if (height[i] === -32768 || height[i - N] === -32768) continue
    const d = height[i]! - height[i - N]!
    const f = deep[i] ? 1 : d > 0 ? 1 + Math.min(0.16, d * 0.08) : d < 0 ? 1 - Math.min(0.28, -d * 0.12) : 1
    if (f !== 1) for (let c = 0; c < 3; c++) out.d[i * 4 + c] = Math.min(255, out.d[i * 4 + c]! * f)
  }
  return encodePng(out)
}

if (!isMainThread && parentPort) {
  let colors: Record<string, Rgb> = {}
  parentPort.on('message', (m) => {
    try {
      if (m.colors) colors = m.colors
      const r =
        m.kind === 'assets'
          ? buildAssets(m.file, m.version)
          : m.kind === 'region'
            ? drawRegion(m.file, colors, m.roof)
            : headOf(m.file)
      parentPort!.postMessage({ id: m.id, r })
    } catch (e) {
      parentPort!.postMessage({ id: m.id, error: (e as Error).message })
    }
  })
}

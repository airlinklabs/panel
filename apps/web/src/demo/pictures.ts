import { image } from '../lib/image.ts'
import { noise } from './core.ts'
import { users } from './world.ts'

const svg = (size: string, body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size}">${body}</svg>`)}`
const hash = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 9973, 7)
/** A simple pixel face, the same for the same name. */
function face(name: string) {
  const h = hash(name)
  const skin = ['#e0b08c', '#c68e64', '#8d5a3a', '#f0c8a8'][h % 4]
  const hair = ['#3b2414', '#111', '#b5651d', '#d9b55a', '#6b2d2d', '#4a7a3a'][h % 6]
  const eye = ['#3a5fb0', '#2f7a4a', '#5a3a1a'][h % 3]
  const px = (x: number, y: number, w: number, c: string | undefined, k = 1) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${k}" fill="${c}"/>`
  return svg(
    '8 8',
    px(0, 0, 8, skin, 8) +
      px(0, 0, 8, hair, 2) +
      px(0, 2, 1, hair, 1 + (h % 3)) +
      px(7, 2, 1, hair, 1 + (h % 3)) +
      px(1, 4, 1, '#fff') +
      px(2, 4, 1, eye) +
      px(5, 4, 1, eye) +
      px(6, 4, 1, '#fff') +
      px(3, 6, 2, '#8a4a3a'),
  )
}
const letters = (id: string) => {
  const u = users.find((x) => x.id === id)
  return svg(
    '64 64',
    `<rect width="64" height="64" fill="hsl(${hash(id) % 360} 35% 32%)"/><text x="32" y="41" font-family="sans-serif" font-size="25" font-weight="600" fill="#eee" text-anchor="middle">${(u?.username ?? '?').slice(0, 2).toUpperCase()}</text>`,
  )
}
let own: string | null = null
export const setOwn = (x: string | null) => {
  own = x
}
const smooth = (x: number, z: number) => {
  const [i, j] = [Math.floor(x), Math.floor(z)]
  const [f, g] = [x - i, z - j]
  const at = (a: number, b: number) => noise(a * 57.3 + b * 131.9 + 3)
  const [u, v] = [f * f * (3 - 2 * f), g * g * (3 - 2 * g)]
  return (
    (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
  )
}
const height = (x: number, z: number) =>
  smooth(x / 150, z / 150) * 0.6 + smooth(x / 47, z / 47) * 0.28 + smooth(x / 13, z / 13) * 0.12
const lands: Record<string, [number, string][]> = {
  overworld: [
    [0.3, '#2b4c9b'],
    [0.38, '#3f63b8'],
    [0.41, '#dccf98'],
    [0.56, '#6f9a45'],
    [0.67, '#3f6a30'],
    [0.76, '#7c7c7c'],
    [2, '#f2f5f7'],
  ],
  the_nether: [
    [0.38, '#d1571a'],
    [0.6, '#6a2424'],
    [0.7, '#4d1a1c'],
    [2, '#146b60'],
  ],
  the_end: [
    [0.52, '#0000'],
    [2, '#dcdf9d'],
  ],
}
const tiles = new Map<string, string>()
function tile(q: URLSearchParams) {
  const key = `${q.get('dimension')} ${q.get('x')} ${q.get('z')}`
  let t = tiles.get(key)
  if (t) return t
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 256
  const g = c.getContext('2d')!
  const steps = lands[q.get('dimension')!] ?? lands.overworld!
  const [ox, oz] = [Number(q.get('x')) * 256, Number(q.get('z')) * 256]
  for (let z = 0; z < 256; z += 2)
    for (let x = 0; x < 256; x += 2) {
      const h = height(ox + x, oz + z)
      g.fillStyle = steps.find((s) => h < s[0])![1]
      g.fillRect(x, z, 2, 2)
      const light = (h - height(ox + x, oz + z - 2)) * 9
      g.fillStyle =
        light > 0 ? `rgba(255,255,255,${Math.min(0.2, light)})` : `rgba(0,0,0,${Math.min(0.25, -light)})`
      if (steps.find((s) => h < s[0])![1] !== '#0000') g.fillRect(x, z, 2, 2)
    }
  t = c.toDataURL()
  tiles.set(key, t)
  return t
}
/** Simple drawings. The real panel takes the pictures from the game itself. */
export function drawItem(id: string) {
  const n = id.replace('minecraft:', '')
  const block: Record<string, [string, string]> = {
    grass_block: ['#6aa343', '#7a5638'],
    bedrock: ['#8a8a8a', '#3d3d3d'],
    netherrack: ['#7a3030', '#5e2424'],
    end_stone: ['#e0e2a4', '#c6c88a'],
    hay_block: ['#c9a227', '#a8841c'],
    emerald_ore: ['#7f8c80', '#3fae5a'],
    glass: ['#cfe8ee', '#a9d0d9'],
    bricks: ['#a5553f', '#8c4634'],
    oak_log: ['#b08d57', '#6b5130'],
    cobblestone: ['#8b8b8b', '#6f6f6f'],
    shulker_box: ['#a57aa5', '#855f85'],
    dirt_path: ['#9a8046', '#7a5638'],
    quartz_block: ['#f2efe8', '#d9d4c8'],
    map: ['#e6dcb4', '#cdbf8e'],
    enchanted_book: ['#8a3fb0', '#d9d4c8'],
    cake: ['#fff', '#c96a3a'],
  }
  const b = block[n]
  if (b)
    return svg(
      '16 16',
      `<path fill="${b[0]}" d="M8 1l7 3.5L8 8 1 4.5z"/><path fill="${b[1]}" d="M1 4.5L8 8v7.5L1 12z"/><path fill="${b[1]}" d="M15 4.5L8 8v7.5l7-3.5z"/><path fill="#0004" d="M15 4.5L8 8v7.5l7-3.5z"/>`,
    )
  const color = /netherite|wither/.test(n)
    ? '#5a5358'
    : /diamond|star/.test(n)
      ? '#7fe3e0'
      : /emerald/.test(n)
        ? '#3fc36a'
        : /ender/.test(n)
          ? '#2f8f7a'
          : /gold|bell|torch|sunflower/.test(n)
            ? '#f0c040'
            : /iron|elytra|tag/.test(n)
              ? '#d5d5d5'
              : '#8fbf5a'
  if (/sword|pickaxe/.test(n))
    return svg(
      '16 16',
      `<path stroke="#7a5630" stroke-width="2" d="M2 14l5-5"/><path stroke="${color}" stroke-width="3" d="${n.includes('sword') ? 'M6 10l8-8' : 'M5 3c5-2 9 3 8 8'}" fill="none"/>${n.includes('sword') ? '' : '<path stroke="#7a5630" stroke-width="2" d="M6 10l5-5"/>'}`,
    )
  if (/helmet|elytra|leggings|boots|chestplate/.test(n))
    return svg(
      '16 16',
      `<path fill="${color}" d="${
        n.includes('helmet')
          ? 'M3 4h10v8h-3V8H6v4H3z'
          : n.includes('boots')
            ? 'M3 4h4v8H2v-3zM9 4h4l1 5v3H9z'
            : n.includes('leggings')
              ? 'M4 2h8v12H9V6H7v8H4z'
              : 'M7 2L2 6v8l5-4zM9 2l5 4v8l-5-4z'
      }"/>`,
    )
  if (n === 'torch')
    return svg('16 16', '<path fill="#7a5630" d="M7 6h2v9H7z"/><path fill="#ffd34d" d="M6.5 3h3v3h-3z"/>')
  return svg(
    '16 16',
    `<path fill="${color}" d="M8 1l5 5-2 8H5L3 6z"/><path fill="#fff6" d="M8 1v13H5L3 6z"/>`,
  )
}
image.url = (path) => {
  const u = new URL(path, 'http://x')
  const last = u.pathname.split('/').at(-1)!
  if (path.startsWith('/avatars/'))
    return last === users.find((x) => x.id === last)?.id && own && last === mine() ? own : letters(last)
  if (path.includes('/heads/')) return face(u.searchParams.get('name') ?? last)
  if (path.includes('/map/tile')) return tile(u.searchParams)
  return svg(
    '64 64',
    '<rect width="64" height="64" fill="#6b4a2f"/><path fill="#6aa343" d="M0 0h64v18h-8v8h-8v-8H36v10h-8V18H16v6H8v-6H0z"/>',
  )
}
let mine = () => ''
export const setMine = (f: () => string) => {
  mine = f
}

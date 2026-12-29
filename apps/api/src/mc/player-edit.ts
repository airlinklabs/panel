import { randomBytes } from 'node:crypto'
import { conflict, invalid } from '../core/errors.ts'
import { readNbt, type Tag, writeNbt } from './nbt.ts'
import { ask, type Info, type Srv, say } from './server.ts'
import { compare } from './software.ts'

export interface Spot {
  place: 'inventory' | 'ender'
  slot: number
}
export type Edit =
  | { do: 'set'; at: Spot; id: string | null; count: number }
  | { do: 'count'; at: Spot; count: number }
  | { do: 'move'; at: Spot; to: Spot }
  | { do: 'give'; id: string; count: number }
  | { do: 'empty'; place: Spot['place'] }
  | { do: 'gamemode'; value: 'survival' | 'creative' | 'adventure' | 'spectator' }
  | { do: 'heal' }
  | { do: 'level'; value: number }
  | { do: 'teleport'; x: number; y: number; z: number }
  | { do: 'visit'; player: string }

const worn: Record<number, [command: string, equipment: string]> = {
  103: ['armor.head', 'head'],
  102: ['armor.chest', 'chest'],
  101: ['armor.legs', 'legs'],
  100: ['armor.feet', 'feet'],
  [-106]: ['weapon.offhand', 'offhand'],
}
function check(x: Spot) {
  const ok = x.place === 'ender' ? x.slot >= 0 && x.slot < 27 : (x.slot >= 0 && x.slot < 36) || worn[x.slot]
  if (!ok) throw invalid('invalid_slot')
  return x
}
const full = (id: string) => (id.includes(':') ? id : `minecraft:${id}`)
const name = (x: Spot) => {
  check(x)
  if (x.place === 'ender') return `enderchest.${x.slot}`
  return worn[x.slot]?.[0] ?? (x.slot < 9 ? `hotbar.${x.slot}` : `inventory.${x.slot - 9}`)
}
const bad =
  /(?:Unknown|Incorrect|Invalid|Expected|Could not|Cannot|No entity|No player|Failed|can't|is not a|does not)[^\n]*/i
const good =
  /Replaced a slot|Gave \d+|Removed \d+|No items were found|Set [^\n]*(?:game mode|experience levels)|Teleported|Applied effect|Unable to apply|Modified [^\n]*slot|Changed [^\n]*slot|Modified item/i
const quiet = 'Replaced a slot|Summoned new|Killed |Applied effect|Unable to apply'

/** Uses commands, because the running server keeps the player in memory. */
export async function editLive(s: Srv, i: Info, uuid: string, e: Edit) {
  const run = async (line: string) => {
    const r = await ask(s, line, new RegExp(`${good.source}|${bad.source}`, 'i'), 5000, quiet)
    if (!r.match || !good.test(r.match[0]))
      throw conflict('player_not_changed', { answer: r.match?.[0].slice(0, 200) ?? '' })
  }
  const as = (line: string) => run(`execute as ${uuid} at @s run ${line}`)
  const put = (x: Spot, what: string) => run(`item replace entity ${uuid} ${name(x)} ${what}`)
  switch (e.do) {
    case 'set':
      return put(e.at, e.id ? `with ${full(e.id)} ${e.count}` : 'with minecraft:air')
    case 'count':
      if (compare(i.version, '1.20.5') < 0) throw conflict('needs_newer_version', { version: '1.20.5' })
      return run(
        `item modify entity ${uuid} ${name(e.at)} {"function":"minecraft:set_count","count":${e.count}}`,
      )
    case 'move': {
      const [a, b] = [name(e.at), name(e.to)]
      if (a === b) return
      // Something invisible holds one item for a moment, so both keep everything they have.
      const tag = `airlink_${randomBytes(4).toString('hex')}`
      const it = `@e[type=minecraft:armor_stand,tag=${tag},limit=1]`
      await say(
        s,
        `execute at ${uuid} run summon minecraft:armor_stand ~ ~ ~ {Marker:1b,Invisible:1b,Tags:["${tag}"]}`,
        quiet,
      )
      try {
        await run(`item replace entity ${it} weapon.mainhand from entity ${uuid} ${b}`)
        await run(`item replace entity ${uuid} ${b} from entity ${uuid} ${a}`)
        await run(`item replace entity ${uuid} ${a} from entity ${it} weapon.mainhand`)
      } finally {
        await say(s, `item replace entity ${it} weapon.mainhand with minecraft:air`, quiet)
        await say(s, `kill ${it}`, quiet)
      }
      return
    }
    case 'give':
      return as(`give @s ${full(e.id)} ${e.count}`)
    case 'empty':
      if (e.place === 'inventory') return as('clear @s')
      for (let n = 0; n < 27; n++) await say(s, `item replace entity ${uuid} enderchest.${n} with air`, quiet)
      return
    case 'gamemode':
      return as(`gamemode ${e.value} @s`)
    case 'heal':
      await as('effect give @s minecraft:instant_health 1 10')
      return as('effect give @s minecraft:saturation 1 20')
    case 'level':
      return as(`experience set @s ${e.value} levels`)
    case 'teleport':
      return run(`tp ${uuid} ${e.x} ${e.y} ${e.z}`)
    case 'visit':
      return run(`tp ${uuid} ${e.player}`)
  }
}
/** Changes the saved file of somebody who is not playing. All other values stay as they are. */
export function editFile(raw: Buffer, version: string, e: Edit): Buffer {
  const root = readNbt(raw)
  const d = root.v as Record<string, Tag>
  const byte = (v: number): Tag => ({ t: 1, v })
  const modern = compare(version, '1.20.5') >= 0
  const size = (v: number): [string, Tag] => (modern ? ['count', { t: 3, v }] : ['Count', byte(v)])
  const list = (p: Spot['place']): Tag => {
    const k = p === 'ender' ? 'EnderItems' : 'Inventory'
    const x = d[k]
    if (x?.t === 9 && x.v.length) return x
    d[k] = { t: 9, l: 10, v: [] }
    return d[k]!
  }
  /** Since 1.21.5 armor has a place of its own. */
  const own = (x: Spot) =>
    x.place === 'inventory' && worn[x.slot] && compare(version, '1.21.5') >= 0 ? worn[x.slot]![1] : null
  const read = (x: Spot): Tag | undefined => {
    check(x)
    const k = own(x)
    return k ? d.equipment?.v[k] : list(x.place).v.find((y: Tag) => Number(y.v.Slot?.v) === x.slot)
  }
  const write = (x: Spot, item: Tag | undefined) => {
    check(x)
    const k = own(x)
    if (k) {
      d.equipment ??= { t: 10, v: {} }
      if (item) {
        delete item.v.Slot
        d.equipment.v[k] = item
      } else delete d.equipment.v[k]
      return
    }
    const l = list(x.place)
    l.v = l.v.filter((y: Tag) => Number(y.v.Slot?.v) !== x.slot)
    if (item) {
      item.v.Slot = byte(x.slot)
      l.v.push(item)
    }
    l.l = l.v.length ? 10 : 0
  }
  const make = (id: string, n: number): Tag => ({
    t: 10,
    v: Object.fromEntries([['id', { t: 8, v: full(id) }], size(n)]),
  })
  switch (e.do) {
    case 'set':
      write(e.at, e.id ? make(e.id, e.count) : undefined)
      break
    case 'count': {
      const x = read(e.at)
      if (!x) throw invalid('invalid_slot')
      const [k, v] = size(e.count)
      x.v[k] = v
      break
    }
    case 'move': {
      const [a, b] = [read(e.at), read(e.to)]
      write(e.at, undefined)
      write(e.to, a)
      write(e.at, b)
      break
    }
    case 'give': {
      const free = Array.from({ length: 36 }, (_, slot): Spot => ({ place: 'inventory', slot })).filter(
        (x) => !read(x),
      )
      if (free.length * 64 < e.count) throw conflict('inventory_full')
      for (let left = e.count, n = 0; left > 0; left -= 64) write(free[n++]!, make(e.id, Math.min(64, left)))
      break
    }
    case 'empty':
      d[e.place === 'ender' ? 'EnderItems' : 'Inventory'] = { t: 9, l: 0, v: [] }
      if (e.place === 'inventory') delete d.equipment
      break
    case 'gamemode':
      d.playerGameType = { t: 3, v: ['survival', 'creative', 'adventure', 'spectator'].indexOf(e.value) }
      break
    case 'heal':
      d.Health = { t: 5, v: 20 }
      d.foodLevel = { t: 3, v: 20 }
      break
    case 'level':
      d.XpLevel = { t: 3, v: e.value }
      break
    case 'teleport':
      d.Pos = { t: 9, l: 6, v: [e.x, e.y, e.z].map((v) => ({ t: 6, v })) }
      break
    case 'visit':
      throw conflict('player_offline')
  }
  return writeNbt(root)
}

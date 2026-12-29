import { expect, test } from 'vitest'
import { plain, readNbt, type Tag, writeNbt } from '../src/mc/nbt.ts'
import { type Edit, editFile } from '../src/mc/player-edit.ts'

const item = (slot: number, id: string): Tag => ({
  t: 10,
  v: {
    Slot: { t: 1, v: slot },
    id: { t: 8, v: `minecraft:${id}` },
    count: { t: 3, v: 1 },
    components: { t: 10, v: { 'minecraft:damage': { t: 3, v: 7 } } },
  },
})
const file = () =>
  writeNbt({
    t: 10,
    v: {
      Health: { t: 5, v: 3 },
      Inventory: { t: 9, l: 10, v: [item(0, 'diamond_sword')] },
      equipment: { t: 10, v: {} },
      kept: { t: 4, v: 123456789012345678n },
    },
  })
const after = (version: string, ...edits: Edit[]) =>
  plain(readNbt(edits.reduce((f, e) => editFile(f, version, e), file())))
const at = (slot: number, place: 'inventory' | 'ender' = 'inventory') => ({ place, slot })

test('moves an item with everything it has', () => {
  const p = after('1.21.11', { do: 'move', at: at(0), to: at(5, 'ender') })
  expect(p.Inventory).toEqual([])
  expect(p.EnderItems).toEqual([
    { Slot: 5, id: 'minecraft:diamond_sword', count: 1, components: { 'minecraft:damage': 7 } },
  ])
  expect(p.kept).toBe('123456789012345678')
})
test('armor has its own place since 1.21.5', () => {
  const put: Edit = { do: 'set', at: at(103), id: 'iron_helmet', count: 1 }
  expect(after('1.21.11', put).equipment.head).toEqual({ id: 'minecraft:iron_helmet', count: 1 })
  expect(after('1.21.4', put).Inventory[1]).toEqual({ Slot: 103, id: 'minecraft:iron_helmet', count: 1 })
  expect(after('1.20.4', put).Inventory[1]).toEqual({ Slot: 103, id: 'minecraft:iron_helmet', Count: 1 })
})
test('gives into free slots and refuses what does not fit', () => {
  const p = after('1.21.11', { do: 'give', id: 'dirt', count: 130 })
  expect(p.Inventory.slice(1).map((x: any) => [x.Slot, x.count])).toEqual([
    [1, 64],
    [2, 64],
    [3, 2],
  ])
  expect(() => after('1.21.11', { do: 'give', id: 'dirt', count: 36 * 64 })).toThrow('inventory_full')
  expect(() => after('1.21.11', { do: 'set', at: at(50), id: 'dirt', count: 1 })).toThrow('invalid_slot')
})

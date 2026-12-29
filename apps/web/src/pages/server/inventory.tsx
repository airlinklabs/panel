import { useState } from 'react'
import { NumberInput } from '../../app/inputs.tsx'
import { useApi } from '../../lib/api.ts'
import { t } from '../../lib/i18n.ts'
import {
  Button,
  clsx,
  confirm,
  Dialog,
  EmptyState,
  Field,
  Form,
  Input,
  Load,
  Segmented,
} from '../../ui/core.tsx'
import { describe, Item, ItemIcon, label, pretty, type Stack, useIcons } from './items.tsx'

type Place = 'inventory' | 'ender'
interface Spot {
  place: Place
  slot: number
}
export type Edit =
  | { do: 'set'; at: Spot; id: string | null; count: number }
  | { do: 'count'; at: Spot; count: number }
  | { do: 'move'; at: Spot; to: Spot }
  | { do: 'give'; id: string; count: number }
  | { do: 'empty'; place: Place }
  | { do: 'gamemode'; value: string }
  | { do: 'heal' }
  | { do: 'level'; value: number }
  | { do: 'teleport'; x: number; y: number; z: number }
  | { do: 'visit'; player: string }
const armor: [slot: number, equipment: string, empty: string][] = [
  [103, 'head', 'iron_helmet'],
  [102, 'chest', 'iron_chestplate'],
  [101, 'legs', 'iron_leggings'],
  [100, 'feet', 'iron_boots'],
  [-106, 'offhand', 'shield'],
]
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i)
const same = (a: Spot | null, b: Spot) => a?.place === b.place && a.slot === b.slot

/** Looks and works like in the game: pick something up with a click or drag it, and put it down somewhere else. */
export function Inventory({
  d,
  manage,
  busy,
  run,
}: {
  d: any
  manage: boolean
  busy: boolean
  run: (e: Edit) => Promise<unknown>
}) {
  const [place, setPlace] = useState<Place>('inventory')
  const [held, setHeld] = useState<Spot | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const [pick, setPick] = useState<Spot | 'give' | null>(null)
  const inv = (d.inventory ?? []) as Stack[]
  const worn = (d.equipment ?? []) as Stack[]
  const ender = (d.enderChest ?? []) as Stack[]
  const icons = useIcons([...inv, ...worn, ...ender, ...armor.map((a) => ({ id: a[2] }))].map((i) => i.id))
  const find = (x: Spot) =>
    x.place === 'ender'
      ? ender.find((y) => y.slot === x.slot)
      : (worn.find((y) => y.slot === x.slot || y.slot === armor.find((a) => a[0] === x.slot)?.[1]) ??
        inv.find((y) => y.slot === x.slot))
  const drop = (to: Spot) => {
    setOver(null)
    if (held && !same(held, to)) void run({ do: 'move', at: held, to })
    setHeld(null)
  }
  const slot = (n: number, empty?: string) => {
    const x: Spot = { place, slot: n }
    const i = find(x)
    const inside = (
      <>
        {i ? (
          <Item i={i} icons={icons} />
        ) : (
          empty && <ItemIcon src={icons[empty]} className="size-[70%] object-contain opacity-15 grayscale" />
        )}
        <span className="sr-only">{i ? `${label(i)} ${i.count}` : t('Empty slot')}</span>
      </>
    )
    const look = 'mc-slot relative grid size-full place-items-center'
    const chosen = same(held, x) || (!held && d.live && place === 'inventory' && d.selected === n)
    if (!manage)
      return (
        <span key={n} title={i && describe(i)} data-active={chosen || undefined} className={look}>
          {inside}
        </span>
      )
    return (
      <button
        key={n}
        type="button"
        title={i && describe(i)}
        disabled={busy}
        draggable={!!i}
        data-active={chosen || undefined}
        data-over={over === n || undefined}
        aria-pressed={same(held, x)}
        className={look}
        onClick={() => {
          if (held) drop(x)
          else if (i) setHeld(x)
          else setPick(x)
        }}
        onDoubleClick={() => i && setPick(x)}
        onContextMenu={(e) => {
          e.preventDefault()
          setHeld(null)
          setPick(x)
        }}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', i ? label(i) : '')
          setHeld(x)
        }}
        onDragEnd={() => {
          setOver(null)
          setHeld(null)
        }}
        onDragOver={(e) => {
          if (!held) return
          e.preventDefault()
          setOver(n)
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(e) => {
          e.preventDefault()
          drop(x)
        }}
      >
        {inside}
      </button>
    )
  }
  const row = 'grid grid-cols-[repeat(9,minmax(0,40px))] auto-rows-fr *:aspect-square'
  const now = held && find(held)
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          label={t('View')}
          value={place}
          onChange={(v) => {
            setHeld(null)
            setPlace(v)
          }}
          options={[
            { value: 'inventory' as const, label: t('Inventory') },
            { value: 'ender' as const, label: t('Ender chest') },
          ]}
        />
        {manage && (
          <span className="ms-auto flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => setPick('give')}>
              {t('Give item')}
            </Button>
            <Button
              size="sm"
              disabled={busy || !(place === 'ender' ? ender.length : inv.length + worn.length)}
              onClick={async () => {
                if (
                  await confirm({
                    title: place === 'ender' ? t('Empty the ender chest?') : t('Empty the inventory?'),
                    body: t('All items in it are gone for good.'),
                    action: t('Empty'),
                    danger: true,
                  })
                )
                  void run({ do: 'empty', place })
              }}
            >
              {t('Empty')}
            </Button>
          </span>
        )}
      </div>
      <div className="w-fit max-w-full rounded-lg border bg-field p-3">
        {place === 'ender' ? (
          <div className={row}>{range(0, 27).map((n) => slot(n))}</div>
        ) : (
          <div className="grid gap-3">
            <div className={row}>
              {armor.slice(0, 4).map((a) => slot(a[0], a[2]))}
              <span />
              {slot(-106, 'shield')}
            </div>
            <div className={row}>{range(9, 36).map((n) => slot(n))}</div>
            <div className={row}>{range(0, 9).map((n) => slot(n))}</div>
          </div>
        )}
      </div>
      {manage && (
        <div className="mt-2 flex min-h-9 flex-wrap items-center gap-2 text-sm text-dim">
          {held && now ? (
            <>
              <span className="text-ink">{label(now)}</span>
              <Button size="sm" onClick={() => setPick(held)}>
                {t('Change')}
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  void run({ do: 'set', at: held, id: null, count: 1 })
                  setHeld(null)
                }}
              >
                {t('Remove')}
              </Button>
              <span>{t('Or click the slot where it should go.')}</span>
            </>
          ) : (
            t('Click an item to move or change it, or drag it. Click an empty slot to add one.')
          )}
        </div>
      )}
      {pick && (
        <Picker
          at={pick}
          now={pick === 'give' ? undefined : find(pick)}
          run={run}
          onClose={() => {
            setPick(null)
            setHeld(null)
          }}
        />
      )}
    </section>
  )
}
function Picker({
  at,
  now,
  run,
  onClose,
}: {
  at: Spot | 'give'
  now: Stack | undefined
  run: (e: Edit) => Promise<unknown>
  onClose: () => void
}) {
  const q = useApi('/minecraft/items/names', {}, { staleTime: Number.POSITIVE_INFINITY })
  const [find, setFind] = useState('')
  const [id, setId] = useState(now?.id.replace('minecraft:', '') ?? '')
  const [count, setCount] = useState(now?.count ?? 1)
  const words = find
    .toLowerCase()
    .split(/[\s_]+/)
    .filter(Boolean)
  const l = (q.data ?? []).filter((x) => words.every((w) => x.includes(w)))
  const shown = l.slice(0, 90)
  const icons = useIcons(shown)
  return (
    <Dialog
      open
      onClose={onClose}
      title={at === 'give' ? t('Give item') : now ? t('Change item') : t('Add item')}
    >
      <Form
        submit={at === 'give' ? t('Give') : t('Save')}
        cancel={onClose}
        disabled={!id}
        onSubmit={async () => {
          if (at === 'give') await run({ do: 'give', id, count })
          else if (now && id === now.id.replace('minecraft:', '')) {
            // Only the amount changes, so names and enchantments stay.
            if (count !== now.count) await run({ do: 'count', at, count })
          } else await run({ do: 'set', at, id, count: Math.min(99, count) })
          onClose()
        }}
      >
        <Input
          autoFocus
          type="search"
          aria-label={t('Search items')}
          placeholder={t('Search items')}
          value={find}
          onChange={(e) => setFind(e.target.value)}
        />
        <Load q={q} empty={!shown.length && <EmptyState title={t('No item found')} />}>
          <div className="grid max-h-60 grid-cols-[repeat(auto-fill,minmax(40px,1fr))] overflow-y-auto rounded-lg border bg-field p-2">
            {shown.map((x) => (
              <button
                key={x}
                type="button"
                title={pretty(x)}
                aria-label={pretty(x)}
                aria-pressed={x === id}
                data-active={x === id || undefined}
                className="mc-slot relative grid aspect-square place-items-center"
                onClick={() => setId(x)}
              >
                <ItemIcon src={icons[x]} className="size-[76%] object-contain" />
              </button>
            ))}
          </div>
        </Load>
        <div className={clsx('flex items-end gap-4')}>
          <p className="min-w-0 flex-1 truncate pb-2 font-medium">{id ? pretty(id) : t('Choose an item')}</p>
          <Field label={t('Amount')} className="w-32">
            <NumberInput min={1} max={at === 'give' ? 2304 : 99} value={count} onChange={setCount} />
          </Field>
        </div>
      </Form>
    </Dialog>
  )
}

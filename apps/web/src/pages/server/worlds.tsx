import { Download, Folder, MapIcon, Plus, RotateCcw, Settings2, Star, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { showJob } from '../../app/jobs.tsx'
import { isOn, power } from '../../app/servers.tsx'
import { api, refresh, useApi } from '../../lib/api.ts'
import { files, type Listing, useFiles } from '../../lib/files.ts'
import { ago, bytes } from '../../lib/format.ts'
import { msg, t } from '../../lib/i18n.ts'
import { image } from '../../lib/image.ts'
import {
  Badge,
  Button,
  Checkbox,
  confirm,
  Dialog,
  EmptyState,
  Field,
  Form,
  IconButton,
  Input,
  LinkButton,
  Load,
  Menu,
  Note,
  PageHeader,
  Segmented,
  Select,
  Tag,
  Toggle,
  toastError,
  useAction,
} from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'
import { ItemIcon, useIcons } from './items.tsx'
import { WorldMap } from './map.tsx'
import { Tool, useMc } from './minecraft.tsx'
import { Datapacks, ResourcePacks } from './minecraft-more.tsx'

const mc = '/servers/{serverId}/minecraft'
interface World {
  name: string
  damaged: boolean
  active: boolean
  partOf: string | null
  seed: string | null
  version: string | null
  lastPlayed: string | null
  hardcore?: boolean
  size: number | null
}
/** World files can only change while the server is off. It is stopped for that and started again. */
async function whileStopped(s: { id: string; status: string }, fn: () => Promise<unknown>) {
  const state = async () => (await api.get('/servers/{serverId}', at(s))).status
  const on = isOn(await state())
  if (on) {
    await power(s.id, 'stop')
    for (let n = 0; isOn(await state()); n++) {
      if (n > 120) throw new Error(t('The server did not stop in time.'))
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
  try {
    await fn()
  } finally {
    if (on) await power(s.id, 'start')
  }
}
export function Worlds() {
  const [tab, setTab] = useState<'worlds' | 'map' | 'datapacks' | 'packs'>('worlds')
  const [shown, setShown] = useState<string>()
  const m = useMc().data?.tools ?? {}
  return (
    <Tool name="worlds" title={t('Worlds')}>
      {(info) => (
        <>
          <div className="mb-6">
            <Segmented
              label={t('View')}
              value={tab}
              onChange={(v) => {
                setShown(undefined)
                setTab(v)
              }}
              options={[
                { value: 'worlds' as const, label: t('Worlds') },
                { value: 'map' as const, label: t('Map') },
                ...(m.datapacks ? [{ value: 'datapacks' as const, label: t('Datapacks') }] : []),
                ...(m.resourcepacks ? [{ value: 'packs' as const, label: t('Resource packs') }] : []),
              ]}
            />
          </div>
          {tab === 'worlds' ? (
            <WorldGrid
              more={info.kind === 'plugins'}
              onMap={(w) => {
                setShown(w)
                setTab('map')
              }}
            />
          ) : tab === 'map' ? (
            <WorldMap {...(shown ? { world: shown } : {})} />
          ) : tab === 'datapacks' ? (
            <Datapacks />
          ) : (
            <ResourcePacks />
          )}
        </>
      )}
    </Tool>
  )
}
/** The land around the spawn, or the blocks of the dimension. */
function Cover({ name, icon }: { name: string; icon: string | undefined }) {
  const s = useServer()
  const q = useApi(
    '/servers/{serverId}/minecraft/map',
    { ...at(s), query: { world: name } },
    { staleTime: 300_000, retry: false },
  )
  const [seen, setSeen] = useState(false)
  const d = q.data?.dimensions.find((x) => x.regions.length)
  const spawn = q.data?.spawn ?? { x: 0, z: 0 }
  // Pixels per block, so the picture shows the closer surroundings.
  const zoom = 1.6
  const near = d?.regions.filter(
    (r) => Math.abs(r.x * 512 + 256 - spawn.x) < 400 && Math.abs(r.z * 512 + 256 - spawn.z) < 320,
  )
  return d && near?.length ? (
    <span className="relative block h-32 overflow-hidden bg-raise">
      {!seen && (
        <span className="absolute inset-0 grid place-items-center">
          <ItemIcon src={icon} className="size-14" />
        </span>
      )}
      {near.map((r) => (
        <img
          key={`${r.x} ${r.z}`}
          src={image.url(
            `/servers/${s.id}/minecraft/map/tile?${new URLSearchParams({ world: name, dimension: d.id, x: String(r.x), z: String(r.z), v: String(r.v) })}`,
          )}
          alt=""
          loading="lazy"
          onLoad={() => setSeen(true)}
          onError={(e) => {
            e.currentTarget.hidden = true
          }}
          className="absolute max-w-none [image-rendering:pixelated]"
          style={{
            width: 512 * zoom,
            height: 512 * zoom,
            left: `calc(50% + ${(r.x * 512 - spawn.x) * zoom}px)`,
            top: `calc(50% + ${(r.z * 512 - spawn.z) * zoom}px)`,
          }}
        />
      ))}
    </span>
  ) : (
    <span className="grid h-32 place-items-center bg-raise">
      <ItemIcon src={icon} className="size-14" />
    </span>
  )
}
const dimIcon = { overworld: 'grass_block', the_nether: 'netherrack', the_end: 'end_stone' }
function WorldGrid({ more, onMap }: { more: boolean; onMap: (w: string) => void }) {
  const s = useServer()
  const q = useApi('/servers/{serverId}/minecraft/worlds', at(s))
  const icons = useIcons([...Object.values(dimIcon)])
  const [make, setMake] = useState(false)
  const [bring, setBring] = useState(false)
  const [reset, setReset] = useState<World | null>(null)
  const [rules, setRules] = useState<World | null>(null)
  const l = (q.data ?? []) as unknown as World[]
  const write = s.can('server.files.write')
  const done = () => refresh(`${mc}/worlds`, `files:${s.id}`)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await done()
  })
  return (
    <>
      <PageHeader
        title={t('Worlds')}
        actions={
          write && (
            <>
              <Button onClick={() => setBring(true)}>{t('Use an uploaded world')}</Button>
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setMake(true)}>
                {t('New world')}
              </Button>
            </>
          )
        }
      />
      <Load
        q={q}
        empty={
          q.data &&
          !l.length && (
            <div className="panel">
              <EmptyState title={t('No world yet')} hint={t('The server creates one at its first start.')} />
            </div>
          )
        }
      >
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-4">
          {l
            .filter((w) => !w.partOf)
            .map((w) => {
              const parts = l.filter((x) => x.partOf === w.name)
              const save = () =>
                files
                  .download(s.id, { paths: [w.name, ...parts.map((x) => x.name)], root: '' })
                  .catch(toastError)
              return (
                <li key={w.name} className="panel flex flex-col overflow-hidden">
                  <button
                    type="button"
                    onClick={() => onMap(w.name)}
                    aria-label={t('Map of {name}', { name: w.name })}
                  >
                    <Cover
                      name={w.name}
                      icon={
                        icons[
                          /nether/.test(w.name)
                            ? 'netherrack'
                            : /end/.test(w.name)
                              ? 'end_stone'
                              : 'grass_block'
                        ]
                      }
                    />
                  </button>
                  <div className="flex-1 px-4 pt-3 pb-2">
                    <h3 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
                      <span className="min-w-0 truncate">{w.name}</span>
                      {w.active && <Badge tone="ok">{t('In use')}</Badge>}
                      {w.hardcore && <Tag>{t('hardcore')}</Tag>}
                      {w.damaged && <Badge tone="bad">{t('Damaged')}</Badge>}
                    </h3>
                    <p className="text-sm text-dim">
                      {[
                        w.version,
                        w.size !== null && bytes(w.size + parts.reduce((a, x) => a + (x.size ?? 0), 0)),
                        w.lastPlayed && ago(w.lastPlayed),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {w.seed && (
                      <p className="truncate text-sm text-dim">
                        {t('Seed')} <span className="font-mono select-all">{w.seed}</span>
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1 px-2.5 pb-2.5">
                    <Button size="sm" variant="ghost" icon={<Download className="size-4" />} onClick={save}>
                      {t('Download')}
                    </Button>
                    <span className="ms-auto" />
                    <IconButton
                      label={t('Map')}
                      icon={<MapIcon className="size-4" />}
                      onClick={() => onMap(w.name)}
                    />
                    <IconButton
                      label={t('World settings')}
                      icon={<Settings2 className="size-4" />}
                      onClick={() => setRules(w)}
                    />
                    <Menu
                      label={t('Actions for {name}', { name: w.name })}
                      items={[
                        {
                          label: t('Open folder'),
                          icon: <Folder />,
                          to: `/servers/${s.shortId}/files?path=${encodeURIComponent(w.name)}`,
                        },
                        write &&
                          !w.active && {
                            icon: <Star />,
                            label: t('Use as main world'),
                            onClick: async () => {
                              if (
                                await confirm({
                                  title: t('Use {name} as main world?', { name: w.name }),
                                  body: t('A running server is restarted for this.'),
                                  action: t('Use it'),
                                })
                              )
                                void act.run(() =>
                                  whileStopped(s, () =>
                                    api.post('/servers/{serverId}/minecraft/worlds/switch', {
                                      ...at(s),
                                      body: { name: w.name },
                                    }),
                                  ),
                                )
                            },
                          },
                        write && {
                          icon: <RotateCcw />,
                          label: t('Start from the beginning'),
                          onClick: () => setReset(w),
                        },
                        s.can('server.files.delete') &&
                          !w.active && {
                            label: t('Delete'),
                            icon: <Trash2 />,
                            danger: true,
                            onClick: async () => {
                              if (
                                await confirm({
                                  title: t('Delete {name}?', { name: w.name }),
                                  body: t('It goes to the recycle bin.'),
                                  action: t('Delete'),
                                  danger: true,
                                })
                              )
                                void act.run(() =>
                                  api.delete('/servers/{serverId}/minecraft/worlds/{name}', {
                                    path: { serverId: s.id, name: w.name },
                                  }),
                                )
                            },
                          },
                      ]}
                    />
                  </div>
                </li>
              )
            })}
        </ul>
      </Load>
      {make && <NewWorld more={more} onClose={() => setMake(false)} done={done} />}
      {bring && <ImportWorld onClose={() => setBring(false)} done={done} />}
      {reset && <ResetWorld w={reset} onClose={() => setReset(null)} done={done} />}
      {rules && <Rules w={rules} onClose={() => setRules(null)} />}
    </>
  )
}
type Look = [id: string, icon: string, name: string, hint: string, extra?: boolean]
const looks: Look[] = [
  ['normal', 'grass_block', msg('Overworld'), msg('The usual landscape')],
  ['flat', 'hay_block', msg('Flat'), msg('Level ground for building')],
  ['large_biomes', 'oak_sapling', msg('Large biomes'), msg('Every biome is much bigger')],
  ['amplified', 'emerald_ore', msg('Amplified'), msg('Extreme mountains, needs much power')],
  ['single_biome_surface', 'sunflower', msg('One biome'), msg('Plains everywhere')],
  ['nether', 'netherrack', msg('Nether'), msg('Fire, lava and fortresses'), true],
  ['the_end', 'end_stone', msg('End'), msg('Islands in the void'), true],
  ['void', 'glass', msg('Void'), msg('Nothing at all'), true],
]
export const cardClass =
  'flex cursor-pointer items-center gap-3 rounded-lg border border-edge bg-field p-3 text-start transition-colors duration-100 hover:border-ctl has-checked:border-ink has-checked:bg-raise has-disabled:cursor-not-allowed has-disabled:opacity-50 has-focus-visible:outline-2'
function NewWorld({
  more,
  onClose,
  done,
}: {
  more: boolean
  onClose: () => void
  done: () => Promise<unknown>
}) {
  const s = useServer()
  const icons = useIcons(looks.map((x) => x[1]))
  const [look, setLook] = useState('normal')
  const [side, setSide] = useState(more)
  const [f, setF] = useState({ name: '', seed: '', structures: true, hardcore: false })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const only = looks.find((x) => x[0] === look)![4]
  const extra = more && look !== 'single_biome_surface' && (only || side)
  return (
    <Dialog open wide onClose={onClose} title={t('New world')}>
      <Form
        submit={t('Create')}
        cancel={onClose}
        onSubmit={async () => {
          if (extra) {
            const r = await api.post('/servers/{serverId}/minecraft/setups/{setup}', {
              path: { serverId: s.id, setup: 'world' },
              body: {
                settings: {
                  name: f.name,
                  seed: f.seed,
                  structures: f.structures,
                  environment: look === 'nether' || look === 'the_end' ? look : 'normal',
                  type: look === 'nether' || look === 'the_end' ? 'normal' : look,
                },
              },
            })
            showJob(r.jobId)
          } else
            await whileStopped(s, () =>
              api.post('/servers/{serverId}/minecraft/worlds', {
                ...at(s),
                body: { ...f, type: look as 'normal' },
              }),
            )
          await done()
          onClose()
        }}
      >
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend className="mb-2 font-medium">{t('What should it look like?')}</legend>
          {looks
            .filter((x) => more || !x[4])
            .map(([id, icon, name, hint]) => (
              <label key={id} className={cardClass}>
                <input
                  type="radio"
                  name="look"
                  className="sr-only"
                  checked={look === id}
                  onChange={() => setLook(id)}
                />
                <ItemIcon src={icons[icon]} className="size-11 flex-none" />
                <span className="min-w-0">
                  <span className="block font-medium">{t(name)}</span>
                  <span className="block text-sm text-dim">{t(hint)}</span>
                </span>
              </label>
            ))}
        </fieldset>
        {more && !only && look !== 'single_biome_surface' && (
          <Segmented
            label={t('Use')}
            value={side ? 'side' : 'main'}
            onChange={(v) => setSide(v === 'side')}
            options={[
              { value: 'side', label: t('Next to the other worlds') },
              { value: 'main', label: t('As the new main world') },
            ]}
          />
        )}
        <Note>
          {extra
            ? t(
                'The plugin Multiverse manages this world. Airlink installs it if needed and restarts the server for that.',
              )
            : t('A running server is restarted. The current world stays and can be used again.')}
        </Note>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} name="name">
            <Input
              required
              pattern="[A-Za-z0-9_\-]{1,40}"
              value={f.name}
              placeholder="world2"
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <Field label={t('Seed')} name="seed" optional>
            <Input value={f.seed} pattern="[\w\-]*" onChange={(e) => set({ seed: e.target.value })} />
          </Field>
        </div>
        <Toggle
          label={t('Create villages and other structures')}
          checked={f.structures}
          onChange={(structures) => set({ structures })}
        />
        {!extra && (
          <Toggle
            label={t('Hardcore')}
            hint={t('Who dies cannot come back.')}
            checked={f.hardcore}
            onChange={(hardcore) => set({ hardcore })}
          />
        )}
      </Form>
    </Dialog>
  )
}
const ruleText: Record<string, string> = {
  keepinventory: msg('Keep items after death'),
  dodaylightcycle: msg('Time passes'),
  advancetime: msg('Time passes'),
  doweathercycle: msg('Weather changes'),
  advanceweather: msg('Weather changes'),
  domobspawning: msg('Animals and monsters appear'),
  spawnmobs: msg('Animals and monsters appear'),
  mobgriefing: msg('Creepers and others destroy blocks'),
  doimmediaterespawn: msg('Come back at once after death'),
  immediaterespawn: msg('Come back at once after death'),
  announceadvancements: msg('Announce advancements'),
  showadvancementmessages: msg('Announce advancements'),
  showdeathmessages: msg('Show death messages'),
  falldamage: msg('Damage from falling'),
  firedamage: msg('Damage from fire'),
  drowningdamage: msg('Damage from drowning'),
  playerssleepingpercentage: msg('Percent of players who must sleep'),
  randomtickspeed: msg('Growth speed of plants'),
  spawnradius: msg('Distance of new players from the spawn'),
  respawnradius: msg('Distance of new players from the spawn'),
  naturalregeneration: msg('Heal by eating'),
  naturalhealthregeneration: msg('Heal by eating'),
  pvp: msg('Players can hurt each other'),
  spawnmonsters: msg('Monsters appear'),
  dofiretick: msg('Fire spreads'),
}
const ruleKey = (k: string) => k.replace(/^.*:/, '').replaceAll('_', '').toLowerCase()
function Rules({ w, onClose }: { w: World; onClose: () => void }) {
  const s = useServer()
  const q = useApi(
    '/servers/{serverId}/minecraft/worlds/{name}/rules',
    { path: { serverId: s.id, name: w.name } },
    { retry: false },
  )
  const [change, setChange] = useState<Record<string, boolean | number>>({})
  const [find, setFind] = useState('')
  const write = s.can('server.files.write')
  const locked = isOn(s.status) && !w.active
  const label = (k: string) =>
    ruleText[ruleKey(k)]
      ? t(ruleText[ruleKey(k)]!)
      : k
          .replace(/^.*:/, '')
          .replaceAll('_', ' ')
          .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
          .toLowerCase()
          .replace(/^./, (c) => c.toUpperCase())
  const l = Object.entries(q.data ?? {})
    .filter(([k]) => `${k} ${label(k)}`.toLowerCase().includes(find.toLowerCase()))
    .sort(
      ([a], [b]) =>
        Number(!!ruleText[ruleKey(b)]) - Number(!!ruleText[ruleKey(a)]) || label(a).localeCompare(label(b)),
    )
  return (
    <Dialog open wide onClose={onClose} title={t('Settings of {name}', { name: w.name })}>
      <Load q={q}>
        <Form
          submit={write && !locked ? t('Save') : undefined}
          disabled={!Object.keys(change).length}
          onSubmit={async () => {
            await api.patch('/servers/{serverId}/minecraft/worlds/{name}/rules', {
              path: { serverId: s.id, name: w.name },
              body: change,
            })
            onClose()
          }}
        >
          {locked && <Note>{t('Stop the server to change a world that is not the main world.')}</Note>}
          <Input
            type="search"
            aria-label={t('Search')}
            placeholder={t('Search')}
            value={find}
            onChange={(e) => setFind(e.target.value)}
          />
          <ul className="rows">
            {l.map(([k, old]) => {
              const v = change[k] ?? old
              return (
                <li key={k} className="flex min-h-12 items-center gap-4 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block">{label(k)}</span>
                    <span className="block truncate font-mono text-xs text-dim">{k}</span>
                  </span>
                  {typeof v === 'boolean' ? (
                    <Toggle
                      label={<span className="sr-only">{label(k)}</span>}
                      checked={v}
                      disabled={!write || locked}
                      onChange={(x) => setChange({ ...change, [k]: x })}
                    />
                  ) : (
                    <Input
                      type="number"
                      aria-label={label(k)}
                      className="w-28!"
                      disabled={!write || locked}
                      value={v}
                      onChange={(e) => setChange({ ...change, [k]: Number(e.target.value) })}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        </Form>
      </Load>
    </Dialog>
  )
}
function ImportWorld({ onClose, done }: { onClose: () => void; done: () => Promise<unknown> }) {
  const s = useServer()
  const q = useFiles<Listing>(s.id, '', { path: '' })
  const [from, setFrom] = useState('')
  const [name, setName] = useState('')
  const [use, setUse] = useState(true)
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Use an uploaded world')}
      description={t('Upload the world folder or an archive in the file manager and extract it there first.')}
    >
      <Form
        submit={t('Import')}
        cancel={onClose}
        disabled={!from}
        onSubmit={async () => {
          const run = () =>
            api.post('/servers/{serverId}/minecraft/worlds/import', {
              ...at(s),
              body: { from, name: name || from, activate: use },
            })
          await (use ? whileStopped(s, run) : run())
          await done()
          onClose()
        }}
      >
        <Field label={t('Folder')} name="from">
          <Select
            required
            value={from}
            onChange={(e) => {
              setFrom(e.target.value)
              if (!name) setName(e.target.value.replaceAll(/[^\w-]/g, '_'))
            }}
          >
            <option value="" disabled>
              {t('Choose one')}
            </option>
            {q.data?.entries
              .filter((e) => e.kind === 'dir')
              .map((e) => (
                <option key={e.name}>{e.name}</option>
              ))}
          </Select>
        </Field>
        <Field label={t('Name')} name="name">
          <Input
            required
            pattern="[A-Za-z0-9_\-]{1,50}"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Checkbox label={t('Use it from now on')} checked={use} onChange={(e) => setUse(e.target.checked)} />
        <LinkButton className="justify-self-start" to={`/servers/${s.shortId}/files`}>
          {t('Open file manager')}
        </LinkButton>
      </Form>
    </Dialog>
  )
}
function ResetWorld({ w, onClose, done }: { w: World; onClose: () => void; done: () => Promise<unknown> }) {
  const s = useServer()
  const [seed, setSeed] = useState(true)
  const [dims, setDims] = useState<('overworld' | 'the_nether' | 'the_end')[]>([
    'overworld',
    'the_nether',
    'the_end',
  ])
  const names = { overworld: t('Overworld'), the_nether: t('Nether'), the_end: t('End') }
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Start {name} from the beginning?', { name: w.name })}
      description={t('What was built there goes to the recycle bin.')}
    >
      <Form
        danger
        submit={t('Reset')}
        cancel={onClose}
        disabled={!dims.length}
        onSubmit={async () => {
          await whileStopped(s, () =>
            api.post('/servers/{serverId}/minecraft/worlds/reset', {
              ...at(s),
              body: { name: w.name, keepSeed: seed, ...(dims.length < 3 ? { dimensions: dims } : {}) },
            }),
          )
          await done()
          onClose()
        }}
      >
        <fieldset className="grid gap-1">
          <legend className="mb-1 font-medium">{t('Which parts')}</legend>
          {(['overworld', 'the_nether', 'the_end'] as const).map((d) => (
            <Checkbox
              key={d}
              label={names[d]}
              checked={dims.includes(d)}
              onChange={(e) => setDims(e.target.checked ? [...dims, d] : dims.filter((x) => x !== d))}
            />
          ))}
        </fieldset>
        <Checkbox
          label={t('Keep the seed')}
          hint={t('The landscape will look the same.')}
          checked={seed}
          onChange={(e) => setSeed(e.target.checked)}
        />
      </Form>
    </Dialog>
  )
}

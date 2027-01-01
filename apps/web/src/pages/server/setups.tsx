import { Trash2 } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { SetupPrompt, useAssistant } from '../../app/ask.tsx'
import { NumberInput, ServerPicker } from '../../app/inputs.tsx'
import { showJob } from '../../app/jobs.tsx'
import { api, type Result, useApi } from '../../lib/api.ts'
import { msg, t } from '../../lib/i18n.ts'
import { legacy } from '../../lib/motd.ts'
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  Field,
  Form,
  IconButton,
  Input,
  Load,
  Note,
  Segmented,
  Tag,
  Toggle,
} from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'
import { Bedrock, Framed, ItemIcon, pretty, useIcons } from './items.tsx'
import { cardClass } from './worlds.tsx'

type Data = Result<'/servers/{serverId}/minecraft/setups'>
const text: Record<string, [icon: string, name: string, what: string]> = {
  geyser: ['bedrock', msg('Bedrock players'), msg('People on phones, tablets and consoles can join.')],
  voicechat: ['bell', msg('Voice chat'), msg('Players hear each other when they are close.')],
  luckperms: [
    'name_tag',
    msg('Ranks and permissions'),
    msg('Decide who may do what, with colored prefixes.'),
  ],
  via: ['ender_pearl', msg('Other game versions'), msg('Players with newer or older versions can join.')],
  velocity: ['ender_eye', msg('Connect servers with Velocity'), msg('Several servers behind one address.')],
}
const kinds: Record<string, [icon: string, name: string, what: string]> = {
  survival: [
    'iron_pickaxe',
    msg('Survival'),
    msg('Classic survival with homes, spawn and protection against griefers'),
  ],
  friends: ['cake', msg('With friends'), msg('A small, hard world for people who trust each other')],
  community: ['emerald', msg('Community'), msg('Many players, protected areas and ranks')],
  creative: ['bricks', msg('Creative'), msg('Everyone can build and fly, with tools for large buildings')],
  hardcore: ['wither_skeleton_skull', msg('Hardcore'), msg('One life, highest difficulty')],
  lobby: ['nether_star', msg('Lobby'), msg('A place to arrive, where nothing can be broken')],
}
/** Sends the choices and shows the work in the task manager. */
function useRun(setup: string, onClose: () => void) {
  const s = useServer()
  return async (settings: Record<string, unknown>, backends: { id: string; name: string }[] = []) => {
    const r = await api.post('/servers/{serverId}/minecraft/setups/{setup}', {
      path: { serverId: s.id, setup: setup as 'via' },
      body: { settings, backends },
    })
    showJob(r.jobId)
    onClose()
  }
}
export function Setups() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/minecraft/setups', at(s))
  const icons = useIcons([...Object.values(text), ...Object.values(kinds)].map((x) => x[0]))
  const [open, setOpen] = useState<string | null>(null)
  const [kind, setKind] = useState<Data['presets'][number] | null>(null)
  const d = q.data
  const manage = s.can('server.content.manage')
  const [byHand, setByHand] = useState(false)
  const helper = !!useAssistant()?.available && s.can('server.assistant.use') && manage
  const card = (icon: string, name: string, what: string, badge: ReactNode, onClick: () => void) => (
    <button
      key={name}
      type="button"
      disabled={!manage}
      onClick={onClick}
      className="panel flex items-start gap-4 p-4 text-start transition-colors duration-100 hover:border-ctl"
    >
      <ItemIcon src={icons[icon]} className="size-12 flex-none object-contain" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2 font-semibold">
          {t(name)} {badge}
        </span>
        <span className="block text-sm text-dim">{t(what)}</span>
      </span>
    </button>
  )
  const grid = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,290px),1fr))] gap-3'
  return (
    <Load q={q}>
      {d && (
        <div className="grid gap-8">
          {helper && (
            <SetupPrompt
              title={t('Describe the Minecraft server you want')}
              hint={t(
                'The assistant chooses plugins or mods, installs them, writes the settings and tests the result.',
              )}
              prefix={t('Set up this server:')}
              ideas={
                d.presets.length
                  ? [
                      msg('Survival for me and five friends with homes, claims and a shop'),
                      msg('The newest Paper version with voice chat and a small lobby'),
                      msg('Fabric with performance mods and a hard, large world'),
                    ]
                  : [
                      msg('Let Bedrock players join and add voice chat'),
                      msg('Ranks for admins, builders and players with colored prefixes'),
                    ]
              }
            >
              <Button size="sm" variant="ghost" aria-expanded={byHand} onClick={() => setByHand(!byHand)}>
                {t('Choose it yourself')}
              </Button>
            </SetupPrompt>
          )}
          {(!helper || byHand) && d.presets.length > 0 && (
            <section>
              <h2 className="mb-1">{t('Ready-made servers')}</h2>
              <p className="mb-3 text-dim">
                {t(
                  'A complete server with world, plugins, ranks and settings. You can change everything later.',
                )}
              </p>
              <div className={grid}>
                {d.presets.map((p) => {
                  const [icon, name, what] = kinds[p.id] ?? ['chest', p.id, '']
                  return card(icon, name, what, p.active && <Badge tone="ok">{t('Set up')}</Badge>, () =>
                    setKind(p),
                  )
                })}
              </div>
            </section>
          )}
          {(!helper || byHand) && (
            <section>
              <h2 className="mb-1">{t('Features')}</h2>
              <p className="mb-3 text-dim">
                {t('Airlink tests the result and undoes everything if something does not work.')}
              </p>
              <div className={grid}>
                {d.setups
                  .filter((x) => x.available)
                  .map((x) => {
                    const [icon, name, what] = text[x.id]!
                    return card(icon, name, what, x.installed && <Badge tone="ok">{t('Set up')}</Badge>, () =>
                      setOpen(x.id),
                    )
                  })}
              </div>
            </section>
          )}
          {kind && <ServerKind p={kind} d={d} icons={icons} onClose={() => setKind(null)} />}
          {open && <Setup id={open} d={d} onClose={() => setOpen(null)} />}
        </div>
      )}
    </Load>
  )
}
function Setup({ id, d, onClose }: { id: string; d: Data; onClose: () => void }) {
  const x = d.setups.find((y) => y.id === id)!
  const p = {
    v: x.values as Record<string, any>,
    installed: x.installed,
    ports: d.ports,
    ranks: d.ranks,
    onClose,
  }
  const Body = { geyser: Geyser, voicechat: Voice, luckperms: Ranks, via: Via, velocity: Velocity }[id]!
  return (
    <Dialog open wide onClose={onClose} title={t(text[id]![1])} description={t(text[id]![2])}>
      <Body {...p} />
    </Dialog>
  )
}
interface Props {
  v: Record<string, any>
  installed: boolean
  ports: Data['ports']
  ranks: Data['ranks']
  onClose: () => void
}
const restart = () => <Note>{t('The server restarts once or twice.')}</Note>
type Port = 'same' | 'new' | number
function PortChoice({
  ports,
  now,
  same,
  value,
  onChange,
}: {
  ports: Data['ports']
  now: number | undefined
  same: boolean
  value: Port
  onChange: (p: Port) => void
}) {
  const main = ports.find((p) => p.primary)?.port
  const option = (v: Port, name: ReactNode, hint: string) => (
    <label key={v} className={cardClass}>
      <input
        type="radio"
        name="port"
        className="sr-only"
        checked={value === v}
        onChange={() => onChange(v)}
      />
      <span>
        <span className="flex items-center gap-2 font-medium">
          {name} {now !== undefined && (v === now || (v === 'same' && now === main)) && <Tag>{t('now')}</Tag>}
        </span>
        <span className="block text-sm text-dim">{hint}</span>
      </span>
    </label>
  )
  return (
    <fieldset className="grid gap-2 sm:grid-cols-2">
      <legend className="mb-2 font-medium">{t('Port')}</legend>
      {same &&
        option(
          'same',
          t('Same as Java ({port})', { port: String(main ?? '–') }),
          t('One address for everybody. Recommended.'),
        )}
      {ports
        .filter((p) => !p.primary)
        .map((p) => option(p.port, String(p.port), t('A port this server already has')))}
      {option('new', t('A new port'), t('Airlink takes a free one'))}
    </fieldset>
  )
}
const startPort = (now: unknown, ports: Data['ports'], same: boolean): Port => {
  const p = ports.find((x) => x.port === Number(now))
  if (p && !(p.primary && !same)) return p.primary ? 'same' : p.port
  return same ? 'same' : 'new'
}
function Geyser({ v, installed, ports, onClose }: Props) {
  const s = useServer()
  const run = useRun('geyser', onClose)
  const [f, setF] = useState({
    port: startPort(v.port, ports, false),
    prefix: String(v.prefix ?? '.'),
    motd: String(v.motd ?? s.name),
    motd2: String(v.motd2 ?? 'Minecraft'),
  })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const port = f.port === 'new' ? '…' : f.port
  return (
    <Form submit={installed ? t('Save changes') : t('Set up')} cancel={onClose} onSubmit={() => run(f)}>
      <PortChoice ports={ports} now={v.port} same={false} value={f.port} onChange={(p) => set({ port: p })} />
      <p className="-mt-2 text-sm text-dim">
        {t('The newest Bedrock Edition needs a port of its own. The port of the Java Edition does not work.')}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('First line in the server list')}>
          <Input required maxLength={100} value={f.motd} onChange={(e) => set({ motd: e.target.value })} />
        </Field>
        <Field label={t('Second line')} optional>
          <Input maxLength={100} value={f.motd2} onChange={(e) => set({ motd2: e.target.value })} />
        </Field>
      </div>
      <Field
        label={t('Character in front of the names')}
        hint={t(
          'Keeps Bedrock and Java players with the same name apart. In the panel you see a logo instead.',
        )}
        optional
      >
        <Input
          className="w-24!"
          maxLength={8}
          pattern="[^\s@]*"
          value={f.prefix}
          onChange={(e) => set({ prefix: e.target.value })}
        />
      </Field>
      <section aria-label={t('Preview')} className="rounded-lg border bg-term p-4">
        <p className="font-medium">
          <Bedrock /> {f.motd}
        </p>
        <p className="text-sm text-dim">{f.motd2}</p>
        <p className="mt-2 text-sm">
          {t('Address')} <span className="font-mono">{s.address?.host}</span> · {t('Port')}{' '}
          <span className="font-mono">{port}</span> · {t('Name in the game')}{' '}
          <span className="font-mono">{f.prefix}Steve</span>
        </p>
      </section>
      {restart()}
    </Form>
  )
}
function Voice({ v, installed, ports, onClose }: Props) {
  const run = useRun('voicechat', onClose)
  const [f, setF] = useState({
    port: startPort(v.port, ports, true),
    distance: Math.round(Number(v.distance ?? 48)),
    groups: v.groups !== false,
  })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  return (
    <Form submit={installed ? t('Save changes') : t('Set up')} cancel={onClose} onSubmit={() => run(f)}>
      <PortChoice ports={ports} now={v.port} same value={f.port} onChange={(p) => set({ port: p })} />
      <Field label={t('Players hear each other up to {n} blocks', { n: f.distance })}>
        <input
          type="range"
          min={8}
          max={256}
          step={8}
          className="w-full accent-(--ink)"
          value={f.distance}
          onChange={(e) => set({ distance: Number(e.target.value) })}
        />
      </Field>
      <Toggle
        label={t('Players can talk in groups')}
        hint={t('Members of a group hear each other everywhere.')}
        checked={f.groups}
        onChange={(groups) => set({ groups })}
      />
      <Note>{t('Every player needs the mod Simple Voice Chat. Without it they can still play.')}</Note>
      {restart()}
    </Form>
  )
}
function Via({ v, installed, onClose }: Props) {
  const run = useRun('via', onClose)
  const [f, setF] = useState({ older: installed ? !!v.older : true, oldest: !!v.oldest })
  return (
    <Form submit={installed ? t('Save changes') : t('Set up')} cancel={onClose} onSubmit={() => run(f)}>
      <Checkbox label={t('Newer versions than the server')} checked disabled />
      <Checkbox
        label={t('Older versions, back to 1.9')}
        checked={f.older || f.oldest}
        disabled={f.oldest}
        onChange={(e) => setF({ ...f, older: e.target.checked })}
      />
      <Checkbox
        label={t('Very old versions: 1.7 and 1.8')}
        checked={f.oldest}
        onChange={(e) => setF({ ...f, oldest: e.target.checked })}
      />
      {restart()}
    </Form>
  )
}
interface Rank {
  name: string
  prefix: string
  weight: number
  may: string[]
  /** Permissions that belong to none of the groups below. They stay. */
  other?: string[]
}
/** Groups of rights, so nobody has to know the names of permissions. */
const rights: [id: string, name: string, permissions: string[]][] = [
  [
    'basic',
    msg('Home, spawn and teleport requests'),
    [
      'essentials.home',
      'essentials.sethome',
      'essentials.spawn',
      'essentials.tpa',
      'essentials.tpaccept',
      'essentials.tpdeny',
      'essentials.msg',
      'essentials.back',
    ],
  ],
  ['fly', msg('Fly'), ['essentials.fly']],
  ['kick', msg('Kick and mute'), ['minecraft.command.kick', 'essentials.kick', 'essentials.mute']],
  [
    'ban',
    msg('Ban'),
    ['minecraft.command.ban', 'minecraft.command.pardon', 'essentials.ban', 'essentials.unban'],
  ],
  ['inspect', msg('See who changed a block'), ['coreprotect.inspect', 'coreprotect.lookup']],
  ['build', msg('Edit large areas'), ['worldedit.*']],
  ['all', msg('Everything'), ['*']],
]
const defaults: Rank[] = [
  { name: 'default', prefix: '&7', weight: 0, may: ['basic'] },
  { name: 'vip', prefix: '&a[VIP] ', weight: 10, may: ['fly'] },
  { name: 'mod', prefix: '&9[Mod] ', weight: 50, may: ['kick', 'inspect'] },
  { name: 'admin', prefix: '&c[Admin] ', weight: 100, may: ['all'] },
]
const paints = ['c', '6', 'e', 'a', '2', 'b', '9', 'd', '5', '7', 'f']
const known = (r: NonNullable<Data['ranks']>[number]): Rank => {
  const may = rights.filter((x) => x[2].some((y) => r.permissions.includes(y))).map((x) => x[0])
  const covered = rights.filter((x) => may.includes(x[0])).flatMap((x) => x[2])
  return { ...r, may, other: r.permissions.filter((y) => !covered.includes(y)) }
}
function Ranks({ installed, ranks, onClose }: Props) {
  const run = useRun('luckperms', onClose)
  const [l, setL] = useState(() => ranks?.map(known) ?? defaults)
  const set = (i: number, p: Partial<Rank>) => setL(l.map((x, k) => (k === i ? { ...x, ...p } : x)))
  return (
    <Form
      submit={installed ? t('Save ranks') : t('Set up')}
      cancel={onClose}
      onSubmit={() =>
        run({
          ranks: l.map(({ may, other = [], ...r }) => ({
            ...r,
            permissions: [...rights.filter((x) => may.includes(x[0])).flatMap((x) => x[2]), ...other],
          })),
        })
      }
    >
      {l.map((r, i) => (
        <fieldset key={i} className="grid gap-3 rounded-lg border p-4">
          <div className="flex items-end gap-3">
            <Field label={t('Rank')} className="flex-1">
              <Input
                required
                pattern="[a-z0-9_\-]{1,30}"
                disabled={r.name === 'default'}
                value={r.name}
                onChange={(e) => set(i, { name: e.target.value.toLowerCase() })}
              />
            </Field>
            <Field label={t('In front of the name')} className="flex-1">
              <Input value={r.prefix} maxLength={60} onChange={(e) => set(i, { prefix: e.target.value })} />
            </Field>
            {r.name !== 'default' && (
              <IconButton
                label={t('Remove')}
                icon={<Trash2 className="size-4" />}
                onClick={() => setL(l.filter((_, k) => k !== i))}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {paints.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={t('Color {n}', { n: c })}
                className="size-6 rounded-md border"
                style={{ background: legacy(`§${c}x`)[0]?.color }}
                onClick={() => set(i, { prefix: `&${c}${r.prefix.replace(/^&[0-9a-f]/i, '')}` })}
              />
            ))}
            <span className="ms-auto rounded-md bg-[#1d1812] px-3 py-1 font-mono text-sm">
              {legacy(`${r.prefix.replaceAll('&', '§')}Steve§f: ${t('Hello')}`).map((p, n) => (
                <span key={n} style={{ color: p.color }}>
                  {p.text}
                </span>
              ))}
            </span>
          </div>
          <div className="grid gap-1 sm:grid-cols-2">
            {rights.map(([id, name]) => (
              <Checkbox
                key={id}
                label={t(name)}
                checked={r.may.includes(id) || r.may.includes('all')}
                disabled={id !== 'all' && r.may.includes('all')}
                onChange={(e) =>
                  set(i, { may: e.target.checked ? [...r.may, id] : r.may.filter((x) => x !== id) })
                }
              />
            ))}
          </div>
        </fieldset>
      ))}
      <Button
        className="justify-self-start"
        onClick={() =>
          setL([...l, { name: `rank${l.length}`, prefix: '&e', weight: l.length * 10, may: [] }])
        }
      >
        {t('Add rank')}
      </Button>
      <Note>
        {t(
          'Rights that a rank already has stay. The setup of a ready-made server includes a chat plugin that shows the prefixes.',
        )}
      </Note>
    </Form>
  )
}
const worldTypes = [
  ['normal', 'grass_block', msg('New landscape')],
  ['flat', 'dirt_path', msg('New flat world')],
  ['void', 'quartz_block', msg('New empty world with a platform')],
  ['keep', 'map', msg('Keep the world of today')],
] as const
const ruleNames: Record<string, [on: string, off: string]> = {
  keepInventory: [msg('Players keep their items after death'), ''],
  mobGriefing: ['', msg('Creepers destroy nothing')],
  doDaylightCycle: ['', msg('It stays day')],
  doWeatherCycle: ['', msg('No rain')],
  doMobSpawning: ['', msg('No animals and monsters')],
  fallDamage: ['', msg('No damage from falling')],
  announceAdvancements: ['', msg('Advancements are not announced')],
}
/** A complete server. The defaults are ready to use, so one click is enough. */
function ServerKind({
  p,
  d,
  icons,
  onClose,
}: {
  p: Data['presets'][number]
  d: Data
  icons: Record<string, string>
  onClose: () => void
}) {
  const s = useServer()
  const run = useRun('server', onClose)
  const [icon, name, what] = kinds[p.id] ?? ['chest', p.id, '']
  const [title, setTitle] = useState(d.name ?? s.name)
  const [plugins, setPlugins] = useState(p.plugins)
  const [ranks, setRanks] = useState(true)
  const [world, setWorld] = useState<'normal' | 'flat' | 'void' | 'keep'>(p.active ? 'keep' : p.world)
  const [seed, setSeed] = useState('')
  const [f, setF] = useState<Record<string, any>>({ 'max-players': 20, 'view-distance': 10, ...p.properties })
  const set = (k: string, v: unknown) => setF({ ...f, [k]: v })
  const pictures = useIcons(worldTypes.map((w) => w[1]))
  const hasRanks = p.ranks.length > 0 && plugins.includes('luckperms')
  const extra = p.rules
    .map((r) =>
      r.name === 'playersSleepingPercentage'
        ? t('The night passes when {n} % of the players sleep', { n: String(r.value) })
        : t(ruleNames[r.name]?.[r.value ? 0 : 1] ?? r.name),
    )
    .filter(Boolean)
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={
        <span className="flex items-center gap-3">
          <ItemIcon src={icons[icon]} className="size-9 object-contain" /> {t(name)}
        </span>
      }
      description={t(what)}
    >
      <Form
        submit={t('Set up server')}
        cancel={onClose}
        onSubmit={() =>
          run({
            preset: p.id,
            name: title,
            plugins,
            properties: f,
            ranks: hasRanks && ranks,
            world: world === 'keep' ? null : { type: world, seed },
          })
        }
      >
        <Field label={t('Name in the server list')}>
          <Input required maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <fieldset>
          <legend className="mb-2 font-medium">{t('World')}</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {worldTypes.map(([id, item, text]) => (
              <label key={id} className={cardClass}>
                <input
                  type="radio"
                  name="world"
                  className="sr-only"
                  checked={world === id}
                  onChange={() => setWorld(id)}
                />
                <span className="grid gap-2 text-sm">
                  <ItemIcon src={pictures[item]} className="size-9 object-contain" />
                  {t(text)}
                </span>
              </label>
            ))}
          </div>
          <p className="mt-2 text-sm text-dim">
            {world === 'keep'
              ? t('Nothing in it changes.')
              : t('The world of today stays saved. You find it under Worlds.')}
          </p>
        </fieldset>
        {p.plugins.length > 0 && (
          <fieldset>
            <legend className="mb-2 font-medium">{t('Plugins')}</legend>
            <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
              {p.plugins.map((x) => (
                <div key={x} className="flex items-center gap-3">
                  <Framed src={d.logos[x]?.icon} className="size-9" />
                  <Checkbox
                    label={d.logos[x]?.name ?? pretty(x)}
                    checked={plugins.includes(x)}
                    onChange={(e) =>
                      setPlugins(e.target.checked ? [...plugins, x] : plugins.filter((y) => y !== x))
                    }
                  />
                </div>
              ))}
            </div>
          </fieldset>
        )}
        {hasRanks && (
          <div className="grid gap-2">
            <Toggle
              label={t('Ranks')}
              hint={
                d.ranks
                  ? t('Your ranks stay as they are.')
                  : t('You can change them later under Ranks and permissions.')
              }
              checked={ranks}
              onChange={setRanks}
            />
            {ranks && (
              <div className="flex flex-wrap gap-2">
                {(d.ranks ?? p.ranks).map((r) => (
                  <RankPreview key={r.name} prefix={r.prefix} name={r.name} />
                ))}
              </div>
            )}
          </div>
        )}
        {extra.length > 0 && (
          <div>
            <p className="mb-1 font-medium">{t('Also set')}</p>
            <p className="text-sm text-dim">{extra.join(' · ')}</p>
          </div>
        )}
        <details className="rounded-lg border">
          <summary className="cursor-pointer px-4 py-3 font-medium">{t('More settings')}</summary>
          <div className="grid gap-4 border-t p-4">
            {world !== 'keep' && world !== 'void' && (
              <Field label={t('Seed')} optional hint={t('The same seed gives the same landscape.')}>
                <Input
                  maxLength={100}
                  pattern="[\w\-]*"
                  value={seed}
                  onChange={(e) => setSeed(e.target.value)}
                />
              </Field>
            )}
            <Field label={t('Game mode')}>
              <Segmented
                label={t('Game mode')}
                value={String(f.gamemode)}
                onChange={(v) => set('gamemode', v)}
                options={[
                  { value: 'survival', label: t('Survival') },
                  { value: 'creative', label: t('Creative') },
                  { value: 'adventure', label: t('Adventure') },
                ]}
              />
            </Field>
            <Field label={t('Difficulty')}>
              <Segmented
                label={t('Difficulty')}
                value={String(f.difficulty)}
                onChange={(v) => set('difficulty', v)}
                options={[
                  { value: 'peaceful', label: t('Peaceful') },
                  { value: 'easy', label: t('Easy') },
                  { value: 'normal', label: t('Normal') },
                  { value: 'hard', label: t('Hard') },
                ]}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('Players at most')}>
                <NumberInput
                  min={1}
                  max={1000}
                  value={f['max-players']}
                  onChange={(n) => set('max-players', n)}
                />
              </Field>
              <Field label={t('View distance')} hint={t('More needs more power')}>
                <NumberInput
                  min={3}
                  max={32}
                  value={f['view-distance']}
                  onChange={(n) => set('view-distance', n)}
                />
              </Field>
            </div>
            <Toggle
              label={t('Players can hurt each other')}
              checked={!!f.pvp}
              onChange={(v) => set('pvp', v)}
            />
            <Toggle
              label={t('Hardcore')}
              hint={t('Who dies cannot come back.')}
              checked={!!f.hardcore}
              onChange={(v) => set('hardcore', v)}
            />
          </div>
        </details>
        {restart()}
      </Form>
    </Dialog>
  )
}
/** The name of a player as it looks in the chat. */
const RankPreview = ({ prefix, name }: { prefix: string; name: string }) => (
  <span className="rounded-md bg-[#1d1812] px-3 py-1 font-mono text-sm">
    {legacy(`${prefix.replaceAll('&', '§')}${name === 'default' ? t('Player') : 'Steve'}`).map((p, n) => (
      <span key={n} style={{ color: p.color }}>
        {p.text}
      </span>
    ))}
  </span>
)
function Velocity({ onClose }: Props) {
  const run = useRun('velocity', onClose)
  const s = useServer()
  const [l, setL] = useState<{ id: string; name: string }[]>([])
  return (
    <Form
      submit={t('Connect')}
      cancel={onClose}
      disabled={!l.length}
      onSubmit={async () => {
        await run({}, l)
      }}
    >
      {l.map((x, i) => (
        <div key={x.id} className="flex items-end gap-2">
          <Field label={t('Name on the proxy')} className="flex-1">
            <Input
              required
              pattern="[a-z][a-z0-9_\-]*"
              value={x.name}
              onChange={(e) => setL(l.map((y, k) => (k === i ? { ...y, name: e.target.value } : y)))}
            />
          </Field>
          <Button onClick={() => setL(l.filter((_, k) => k !== i))}>{t('Remove')}</Button>
        </div>
      ))}
      <ServerPicker
        key={l.length}
        value={null}
        exclude={[s.id, ...l.map((x) => x.id)]}
        onChange={(x) =>
          x &&
          !l.some((y) => y.id === x.id) &&
          setL([
            ...l,
            {
              id: x.id,
              name:
                x.name
                  .toLowerCase()
                  .replaceAll(/[^a-z0-9]+/g, '-')
                  .replace(/^[^a-z]+|-+$/g, '') || `server${l.length + 1}`,
            },
          ])
        }
      />
      <p className="text-dim">{t('Players join the first server in the list.')}</p>
      <Note>
        {t(
          'Each of these servers must run Paper, Purpur, Folia or Fabric. They only accept players from the proxy afterwards.',
        )}
      </Note>
    </Form>
  )
}

import {
  Ban,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Gamepad2,
  LogOut,
  MessageSquare,
  ShieldCheck,
  ShieldOff,
  Undo2,
  UserMinus,
  UserPlus,
} from 'lucide-react'
import { useState } from 'react'
import { type ApiError, api, refresh, useApi } from '../../lib/api.ts'
import { duration, number } from '../../lib/format.ts'
import { msg, t } from '../../lib/i18n.ts'
import { refreshSoon, useLive } from '../../lib/live.ts'
import {
  Badge,
  Button,
  clsx,
  confirm,
  Definition,
  Dialog,
  EmptyState,
  Field,
  Form,
  IconButton,
  Input,
  Load,
  Menu,
  type MenuItem,
  Meter,
  PageHeader,
  Segmented,
  Sensitive,
  Toggle,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'
import { type Edit, Inventory } from './inventory.tsx'
import { Bedrock, Face, pretty } from './items.tsx'
import { Tool } from './minecraft.tsx'

const mc = '/servers/{serverId}/minecraft'
interface Player {
  uuid: string
  name: string
  /** Without the character that Floodgate puts in front. */
  displayName: string
  bedrock: boolean
  online: boolean
  whitelisted?: boolean
  op?: number
  banned?: { reason?: string; expires?: string }
}
export function Players() {
  return (
    <Tool name="players" title={t('Players')}>
      {() => <PlayerList />}
    </Tool>
  )
}
function PlayerList() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/minecraft/players', at(s), { refetchInterval: 30_000 })
  const [tab, setTab] = useState<'all' | 'online' | 'whitelist' | 'ops' | 'bans'>('all')
  const [find, setFind] = useState('')
  const [open, setOpen] = useState<Player | null>(null)
  const [ask, setAsk] = useState<{ action: 'ban' | 'kick' | 'message' | 'ban-ip'; player?: string } | null>(
    null,
  )
  const [add, setAdd] = useState(false)
  useLive(`server:${s.id}`, (e) => {
    if (e.type === 'player' || e.type === 'state') refreshSoon(`${mc}/players`)
  })
  const act = useAction(async (action: string, player?: string, more: object = {}) => {
    const r = await api.post('/servers/{serverId}/minecraft/players/action', {
      ...at(s),
      body: { action, ...(player ? { player } : {}), ...more } as any,
    })
    toast(r.message || t('Done.'))
    await refresh(`${mc}/players`)
  })
  const d = q.data
  const all = (d?.players ?? []) as unknown as Player[]
  const lists = {
    all,
    online: all.filter((p) => p.online),
    whitelist: all.filter((p) => p.whitelisted),
    ops: all.filter((p) => p.op),
    bans: all.filter((p) => p.banned),
  }
  const l = lists[tab].filter((p) => p.name.toLowerCase().includes(find.toLowerCase()))
  const manage = s.can('server.players.manage')
  const white = !!d?.whitelistEnabled
  const actions = (p: Player): (MenuItem | false | '-')[] => [
    p.online && {
      label: t('Send message'),
      icon: <MessageSquare />,
      onClick: () => setAsk({ action: 'message', player: p.name }),
    },
    {
      label: p.op ? t('Take operator rights') : t('Make operator'),
      icon: p.op ? <ShieldOff /> : <ShieldCheck />,
      onClick: async () => {
        if (
          p.op ||
          (await confirm({
            title: t('Make {name} an operator?', { name: p.name }),
            body: t('Operators can use every command in the game.'),
            action: t('Make operator'),
          }))
        )
          void act.run(p.op ? 'deop' : 'op', p.name)
      },
    },
    (white || !!p.whitelisted) && {
      label: p.whitelisted ? t('Remove from whitelist') : t('Add to whitelist'),
      icon: p.whitelisted ? <UserMinus /> : <UserPlus />,
      onClick: () => void act.run(p.whitelisted ? 'whitelist.remove' : 'whitelist.add', p.name),
    },
    '-',
    p.online && {
      label: t('Kick'),
      icon: <LogOut />,
      danger: true,
      onClick: () => setAsk({ action: 'kick', player: p.name }),
    },
    p.banned
      ? { label: t('Lift ban'), icon: <Undo2 />, onClick: () => void act.run('pardon', p.name) }
      : {
          label: t('Ban'),
          icon: <Ban />,
          danger: true,
          onClick: () => setAsk({ action: 'ban', player: p.name }),
        },
  ]
  const shown = open && (all.find((x) => x.uuid === open.uuid) ?? open)
  return (
    <>
      <PageHeader
        title={t('Players')}
        description={
          d && s.status === 'running'
            ? t('{online} of {max} online', { online: d.online.length, max: d.max ?? '?' })
            : t('The server is not running. Changes apply when it starts.')
        }
        actions={
          manage && (
            <Button variant="primary" onClick={() => setAdd(true)}>
              {t('Add player')}
            </Button>
          )
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented
          label={t('List')}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'all' as const, label: t('All') },
            { value: 'online' as const, label: `${t('Online')} ${lists.online.length}` },
            ...(white
              ? [{ value: 'whitelist' as const, label: `${t('Whitelist')} ${lists.whitelist.length}` }]
              : []),
            { value: 'ops' as const, label: `${t('Operators')} ${lists.ops.length}` },
            {
              value: 'bans' as const,
              label: `${t('Bans')} ${lists.bans.length + (d?.bannedIps.length ?? 0)}`,
            },
          ]}
        />
        <Input
          type="search"
          className="w-56! max-sm:w-full!"
          aria-label={t('Search players')}
          placeholder={t('Search players')}
          value={find}
          onChange={(e) => setFind(e.target.value)}
        />
        {d && (
          <span className="ms-auto max-sm:ms-0">
            <Toggle
              label={t('Whitelist')}
              checked={white}
              disabled={!manage || act.busy}
              onChange={(v) => {
                if (!v && tab === 'whitelist') setTab('all')
                void act.run(v ? 'whitelist.on' : 'whitelist.off')
              }}
            />
          </span>
        )}
      </div>
      <Load
        q={q}
        empty={
          d &&
          !l.length &&
          !(tab === 'bans' && d.bannedIps.length) && (
            <div className="panel">
              <EmptyState
                title={
                  find
                    ? t('No player found')
                    : tab === 'online'
                      ? t('Nobody is online')
                      : t('Nobody here yet')
                }
                hint={tab === 'all' && !find ? t('Everyone who joins the server appears here.') : undefined}
              />
            </div>
          )
        }
      >
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3">
          {l.map((p) => (
            <li
              key={p.uuid}
              className="panel relative flex items-center gap-3 p-3 transition-colors duration-100 hover:border-ctl"
            >
              <Face p={p} className="size-12" />
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  className="flex max-w-full items-center gap-1.5 text-start font-medium after:absolute after:inset-0"
                  onClick={() => setOpen(p)}
                >
                  {p.bedrock && <Bedrock />}
                  <span className="truncate">{p.displayName || p.uuid}</span>
                </button>
                <p className="truncate text-sm text-dim">
                  {p.banned ? (
                    <Badge tone="bad">{p.banned.reason || t('Banned')}</Badge>
                  ) : (
                    <Badge tone={p.online ? 'ok' : 'off'}>{p.online ? t('Online') : t('Offline')}</Badge>
                  )}
                  {!!p.op && <span className="ms-2">{t('operator')}</span>}
                  {white && p.whitelisted && <span className="ms-2">{t('whitelisted')}</span>}
                </p>
              </div>
              <div className="relative z-1 -me-1 self-start">
                {manage && <Menu label={t('Actions for {name}', { name: p.name })} items={actions(p)} />}
              </div>
            </li>
          ))}
          {tab === 'bans' &&
            (d?.bannedIps as any[] | undefined)?.map((b) => (
              <li key={b.ip} className="panel flex items-center gap-3 px-4 py-2">
                <span className="flex-1">
                  <Sensitive>{b.ip}</Sensitive> <span className="text-sm text-dim">{b.reason}</span>
                </span>
                {manage && (
                  <Button size="sm" onClick={() => act.run('pardon-ip', undefined, { ip: b.ip })}>
                    {t('Lift ban')}
                  </Button>
                )}
              </li>
            ))}
        </ul>
      </Load>
      {tab === 'bans' && manage && (
        <Button className="mt-3" onClick={() => setAsk({ action: 'ban-ip' })}>
          {t('Ban an IP address')}
        </Button>
      )}
      {shown && (
        <Detail
          key={shown.uuid}
          p={shown}
          all={l.some((x) => x.uuid === shown.uuid) ? l : all}
          manage={manage}
          actions={actions(shown).filter((x): x is MenuItem => !!x && x !== '-')}
          busy={act.busy}
          onOpen={setOpen}
          onClose={() => setOpen(null)}
        />
      )}
      {ask && <Reason {...ask} run={act.run} onClose={() => setAsk(null)} />}
      {add && <AddPlayer white={white} run={act.run} onClose={() => setAdd(false)} />}
    </>
  )
}
function Reason({
  action,
  player,
  run,
  onClose,
}: {
  action: string
  player?: string
  run: (a: string, p?: string, m?: object) => Promise<unknown>
  onClose: () => void
}) {
  const [text, setText] = useState('')
  const [ip, setIp] = useState('')
  const title = {
    ban: t('Ban {name}', { name: player ?? '' }),
    kick: t('Kick {name}', { name: player ?? '' }),
    message: t('Message to {name}', { name: player ?? '' }),
    'ban-ip': t('Ban an IP address'),
  }[action]!
  return (
    <Dialog open onClose={onClose} title={title}>
      <Form
        submit={action === 'message' ? t('Send') : title}
        danger={action !== 'message'}
        cancel={onClose}
        onSubmit={async () => {
          await run(action, player, { reason: text, ...(ip ? { ip } : {}) })
          onClose()
        }}
      >
        {action === 'ban-ip' && (
          <Field label={t('IP address')}>
            <Input autoFocus required value={ip} onChange={(e) => setIp(e.target.value)} />
          </Field>
        )}
        <Field label={action === 'message' ? t('Message') : t('Reason')} optional={action !== 'message'}>
          <Input
            autoFocus={action !== 'ban-ip'}
            required={action === 'message'}
            maxLength={200}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      </Form>
    </Dialog>
  )
}
function AddPlayer({
  white,
  run,
  onClose,
}: {
  white: boolean
  run: (a: string, p?: string) => Promise<unknown>
  onClose: () => void
}) {
  const [name, setName] = useState('')
  const [to, setTo] = useState(white ? 'whitelist.add' : 'op')
  return (
    <Dialog open onClose={onClose} title={white ? t('Add player') : t('Add an operator or a ban')}>
      <Form
        submit={t('Add')}
        cancel={onClose}
        onSubmit={async () => {
          await run(to, name)
          onClose()
        }}
      >
        <Field label={t('Minecraft name')}>
          <Input
            autoFocus
            required
            pattern="[^\s@]{1,32}"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Segmented
          label={t('List')}
          value={to}
          onChange={setTo}
          options={[
            ...(white ? [{ value: 'whitelist.add', label: t('Whitelist') }] : []),
            { value: 'op', label: t('Operators') },
            { value: 'ban', label: t('Bans') },
          ]}
        />
      </Form>
    </Dialog>
  )
}
const gamemodes = ['survival', 'creative', 'adventure', 'spectator'] as const
const modes: Record<string, string> = {
  survival: msg('Survival'),
  creative: msg('Creative'),
  adventure: msg('Adventure'),
  spectator: msg('Spectator'),
}
function Detail({
  p,
  all,
  manage,
  actions,
  busy,
  onOpen,
  onClose,
}: {
  p: Player
  all: Player[]
  manage: boolean
  actions: MenuItem[]
  busy: boolean
  onOpen: (p: Player) => void
  onClose: () => void
}) {
  const s = useServer()
  const path = { path: { serverId: s.id, uuid: p.uuid } }
  const q = useApi(
    '/servers/{serverId}/minecraft/players/{uuid}',
    path,
    p.online && s.status === 'running' ? { refetchInterval: 2500 } : {},
  )
  const d = q.data as any
  const [ask, setAsk] = useState(false)
  const edit = useAction(async (body: Edit) => {
    await api.post('/servers/{serverId}/minecraft/players/{uuid}/edit', { ...path, body: body as any })
    await refresh(`${mc}/players/{uuid}`)
  })
  // Files of a server that is just starting or stopping cannot be changed.
  const may = manage && !edit.busy
  const n = all.findIndex((x) => x.uuid === p.uuid)
  const go = (by: number) => onOpen(all[(n + by + all.length) % all.length]!)
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={
        <span className="flex items-center gap-3">
          <Face p={p} className="size-11" />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5">
              {p.bedrock && <Bedrock />} {p.displayName}
            </span>
            <span className="block text-sm font-normal text-dim">
              <Badge tone={p.online ? 'ok' : 'off'}>{p.online ? t('Online') : t('Offline')}</Badge>
              {d && !d.live && <span className="ms-2">{t('as last saved')}</span>}
            </span>
          </span>
        </span>
      }
    >
      {all.length > 1 && (
        <nav aria-label={t('Players')} className="mb-5 flex items-center gap-1">
          <IconButton
            size="sm"
            label={t('Previous player')}
            icon={<ChevronLeft className="size-4" />}
            onClick={() => go(-1)}
          />
          <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto p-1">
            {all.map((x) => (
              <button
                key={x.uuid}
                type="button"
                title={x.displayName}
                aria-label={x.displayName}
                aria-current={x.uuid === p.uuid}
                className={clsx(
                  'flex-none rounded-md p-0.5 outline-2 outline-transparent',
                  x.uuid === p.uuid && 'outline-ink!',
                  !x.online && 'opacity-50',
                )}
                onClick={() => onOpen(x)}
              >
                <Face p={x} className="size-8" />
              </button>
            ))}
          </div>
          <IconButton
            size="sm"
            label={t('Next player')}
            icon={<ChevronRight className="size-4" />}
            onClick={() => go(1)}
          />
        </nav>
      )}
      {manage && (
        <div className="mb-6 flex flex-wrap gap-2">
          {actions.map((a) => (
            <Button
              key={String(a.label)}
              size="sm"
              variant={a.danger ? 'danger' : 'default'}
              disabled={busy}
              icon={<span className="[&>svg]:size-4">{a.icon}</span>}
              onClick={() => a.onClick?.()}
            >
              {a.label}
            </Button>
          ))}
        </div>
      )}
      {(q.error as ApiError | null)?.code === 'not_found' ? (
        <EmptyState
          title={t('{name} has not played in this world yet', { name: p.displayName })}
          hint={t('Inventory and position appear after the first visit.')}
        />
      ) : (
        <Load q={q}>
          {d && (
            <div className="grid gap-6">
              <div className="grid grid-cols-3 gap-4">
                {(
                  [
                    [t('Health'), Math.round((d.health ?? 0) * 10) / 10, 20],
                    [t('Food'), d.food ?? 0, 20],
                  ] as const
                ).map(([label, value, max]) => (
                  <div key={label}>
                    <p className="text-sm text-dim">{label}</p>
                    <p className="text-lg font-semibold">
                      {value} <span className="text-sm font-normal text-dim">/ {max}</span>
                    </p>
                    <Meter plain label={label} value={value} max={max} />
                  </div>
                ))}
                <div>
                  <p className="text-sm text-dim">{t('Level')}</p>
                  <p className="text-lg font-semibold">{number(d.level)}</p>
                </div>
              </div>
              {manage && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button disabled={!may} onClick={() => edit.run({ do: 'heal' })}>
                    {t('Heal and feed')}
                  </Button>
                  <Menu
                    label={t('Game mode')}
                    trigger={
                      <Button disabled={!may}>
                        {t(modes[d.gamemode] ?? 'Game mode')} <ChevronDown className="size-4" />
                      </Button>
                    }
                    items={gamemodes.map((g) => ({
                      icon: <Gamepad2 />,
                      label: t(modes[g]!),
                      checked: g === d.gamemode,
                      onClick: () => void edit.run({ do: 'gamemode', value: g }),
                    }))}
                  />
                  <Button disabled={!may} onClick={() => setAsk(true)}>
                    {t('Teleport')}
                  </Button>
                </div>
              )}
              <div className="grid gap-x-8 sm:grid-cols-2">
                <Definition
                  items={[
                    [t('Game mode'), t(modes[d.gamemode] ?? d.gamemode ?? '–')],
                    [t('World'), pretty(d.dimension ?? '–')],
                    !!d.position && [
                      t('Position'),
                      <Sensitive key="p" copyable>
                        {d.position.map((x: number) => Math.round(x)).join(' ')}
                      </Sensitive>,
                    ],
                    [t('Time played'), duration((d.stats.playTicks ?? 0) / 20)],
                  ]}
                />
                <Definition
                  items={[
                    [t('Deaths'), number(d.stats.deaths)],
                    [t('Mobs killed'), number(d.stats.mobKills)],
                    [t('Walked'), t('{n} km', { n: number(d.stats.walkedCm / 100_000, 1) })],
                    [t('Blocks mined'), number(d.stats.mined ?? 0)],
                  ]}
                />
              </div>
              <Inventory d={d} manage={manage} busy={edit.busy} run={edit.run} />
            </div>
          )}
        </Load>
      )}
      {ask && (
        <Teleport
          at={d?.position ?? [0, 64, 0]}
          others={p.online ? all.filter((x) => x.online && x.uuid !== p.uuid) : []}
          run={edit.run}
          onClose={() => setAsk(false)}
          name={p.displayName}
        />
      )}
    </Dialog>
  )
}
function Teleport({
  at: from,
  others,
  name,
  run,
  onClose,
}: {
  at: number[]
  others: Player[]
  name: string
  run: (e: Edit) => Promise<unknown>
  onClose: () => void
}) {
  const [v, setV] = useState(from.map((x) => String(Math.round(x))))
  const go = async (e: Edit) => {
    await run(e)
    onClose()
  }
  return (
    <Dialog open onClose={onClose} title={t('Teleport {name}', { name })}>
      <Form
        submit={t('Teleport')}
        cancel={onClose}
        onSubmit={() => go({ do: 'teleport', x: Number(v[0]), y: Number(v[1]), z: Number(v[2]) })}
      >
        {others.length > 0 && (
          <div className="grid gap-2">
            <p className="font-medium">{t('To a player')}</p>
            <div className="flex flex-wrap gap-2">
              {others.map((o) => (
                <Button key={o.uuid} onClick={() => go({ do: 'visit', player: o.name })}>
                  <Face p={o} className="size-5" /> {o.displayName}
                </Button>
              ))}
            </div>
          </div>
        )}
        <div className="grid grid-cols-3 gap-3">
          {['X', 'Y', 'Z'].map((l, i) => (
            <Field key={l} label={l}>
              <Input
                required
                type="number"
                value={v[i] ?? ''}
                onChange={(e) => setV(v.map((x, k) => (k === i ? e.target.value : x)))}
              />
            </Field>
          ))}
        </div>
      </Form>
    </Dialog>
  )
}

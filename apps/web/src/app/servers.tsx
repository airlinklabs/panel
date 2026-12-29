import type { ServerCardProps } from '@airlink/theme-sdk'
import { Link } from '@tanstack/react-router'
import {
  Archive,
  Copy,
  ExternalLink,
  Folder,
  FolderInput,
  Globe,
  OctagonX,
  Play,
  RotateCw,
  Square,
  Star,
  Tag as TagIcon,
  Terminal,
} from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { api, client, type Item, type Result, refresh } from '../lib/api.ts'
import { bytes, number, percent } from '../lib/format.ts'
import { msg, t } from '../lib/i18n.ts'
import { image } from '../lib/image.ts'
import { refreshSoon, watch } from '../lib/live.ts'
import { part } from '../lib/theme.ts'
import { useIcons } from '../pages/server/items.tsx'
import {
  Badge,
  clsx,
  copy,
  IconButton,
  Menu,
  Meter,
  Sensitive,
  Tag,
  type Tone,
  toastError,
  useAction,
} from '../ui/core.tsx'
import { siteName } from './site.tsx'

export type Server = Item<Result<'/servers'>>
export type Detail = Result<'/servers/{serverId}'>
export interface Prefs {
  favorite: boolean
  folderId: string | null
  tags: string[]
  position: number
  viewedAt: string | null
}
const states: Record<string, [Tone, string]> = {
  running: ['ok', msg('Running')],
  starting: ['warn', msg('Starting')],
  stopping: ['warn', msg('Stopping')],
  offline: ['off', msg('Offline')],
  crashed: ['bad', msg('Crashed')],
  sleeping: ['off', msg('Sleeping')],
  installing: ['info', msg('Installing')],
  install_failed: ['bad', msg('Installation failed')],
  suspended: ['bad', msg('Suspended')],
  transferring: ['info', msg('Moving')],
  unknown: ['off', msg('Unknown')],
}
export const stateText = (s: string) => t(states[s]?.[1] ?? s)
export function StatusBadge({ status }: { status: string }) {
  const Themed = part('StatusBadge')
  return Themed ? (
    <Themed status={status} label={stateText(status)} />
  ) : (
    <Badge tone={states[status]?.[0] ?? 'off'}>{stateText(status)}</Badge>
  )
}
export const addressOf = (a: Server['address']) => (a ? `${a.host}:${a.port}` : '')
export type PowerAction = 'start' | 'stop' | 'restart' | 'kill'
export const power = (id: string, action: PowerAction) =>
  api.post(`/servers/{serverId}/power/${action}`, { path: { serverId: id } })
export const isOn = (s: string) => ['running', 'starting', 'stopping'].includes(s)

/** Writes live values into every cached list and page, so cards never need to reload for them. */
export function useServersLive(ids: string[]) {
  const key = ids.join()
  useEffect(() => {
    const patch = (id: string, fn: (s: any) => any) =>
      client.setQueriesData(
        { predicate: (q) => q.queryKey[0] === '/servers' || q.queryKey[0] === '/servers/{serverId}' },
        (d: any) =>
          !d
            ? d
            : d.pages
              ? {
                  ...d,
                  pages: d.pages.map((p: any) => ({
                    ...p,
                    items: p.items.map((s: any) => (s.id === id ? fn(s) : s)),
                  })),
                }
              : d.items
                ? { ...d, items: d.items.map((s: any) => (s.id === id ? fn(s) : s)) }
                : d.id === id
                  ? fn(d)
                  : d,
      )
    const off = ids.slice(0, 200).map((id) =>
      watch(`server:${id}`, (e) => {
        if (e.type === 'server.usage') {
          const { id: _i, ...u } = e.data
          patch(id, (s) => ({ ...s, usage: { ...s.usage, ...u } }))
        } else if (e.type === 'server.state') {
          patch(id, (s) =>
            ['installing', 'install_failed', 'suspended', 'transferring'].includes(s.status)
              ? s
              : {
                  ...s,
                  status: e.data.state,
                  usage:
                    e.data.state === 'offline'
                      ? s.usage
                        ? { ...s.usage, cpu: 0, memory: 0, netRx: 0, netTx: 0, players: null }
                        : null
                      : s.usage,
                },
          )
          refreshSoon('/servers/{serverId}')
        } else if (e.type === 'server') refreshSoon('/servers')
      }),
    )
    return () => {
      for (const f of off) f()
    }
  }, [key])
}
export function PowerButtons({
  id,
  status,
  can,
  size = 'md',
}: {
  id: string
  status: string
  can: (p: string) => boolean
  size?: 'sm' | 'md'
}) {
  const a = useAction((x: PowerAction) => power(id, x))
  const locked = ['installing', 'suspended', 'transferring', 'install_failed'].includes(status) || a.busy
  const on = isOn(status)
  return (
    <div className="flex items-center">
      {!on && can('server.power.start') && (
        <IconButton
          size={size}
          label={status === 'sleeping' ? t('Wake up') : t('Start')}
          disabled={locked}
          icon={<Play className="size-4" />}
          onClick={() => a.run('start')}
        />
      )}
      {on && can('server.power.restart') && (
        <IconButton
          size={size}
          label={t('Restart')}
          disabled={locked}
          icon={<RotateCw className="size-4" />}
          onClick={() => a.run('restart')}
        />
      )}
      {on && status !== 'stopping' && can('server.power.stop') && (
        <IconButton
          size={size}
          label={t('Stop')}
          disabled={locked}
          icon={<Square className="size-4" />}
          onClick={() => a.run('stop')}
        />
      )}
      {status === 'stopping' && can('server.power.kill') && (
        <IconButton
          size={size}
          label={t('Force stop. Unsaved progress is lost.')}
          disabled={a.busy}
          icon={<OctagonX className="size-4" />}
          className="text-bad"
          onClick={() => a.run('kill')}
        />
      )}
    </div>
  )
}
/** The picture players see in the server list. */
export function ServerIcon({
  s,
  className = 'size-10',
}: {
  s: { id: string; image: { features: string[] } }
  className?: string
}) {
  const [bad, setBad] = useState(false)
  const mc = s.image.features.includes('eula')
  const block = useIcons(mc && bad ? ['grass_block'] : []).grass_block
  if (!mc) return null
  const src = bad ? block : image.url(`/servers/${s.id}/minecraft/icon`)
  return src ? (
    <img
      src={src}
      alt=""
      className={clsx('flex-none rounded-lg object-contain [image-rendering:pixelated]', className)}
      onError={() => setBad(true)}
    />
  ) : (
    <span className={clsx('flex-none rounded-lg bg-raise', className)} />
  )
}
/** Lists do not carry rights, so buttons show for own servers and errors explain the rest. */
export const always = () => true
export async function setPrefs(id: string, p: Partial<Prefs>) {
  try {
    await api.patch('/servers/{serverId}/prefs', { path: { serverId: id }, body: p })
    await refresh('/servers')
  } catch (e) {
    toastError(e)
  }
}
export function ServerMenu({
  server: s,
  folders,
  onTags,
}: {
  server: Server
  folders: { id: string; name: string }[]
  onTags: () => void
}) {
  const p = s.prefs as Prefs
  const b = `/servers/${s.shortId}`
  return (
    <Menu
      label={t('Actions for {name}', { name: s.name })}
      items={[
        s.kind === 'site'
          ? { label: t('Overview'), icon: <Globe />, to: b }
          : { label: t('Console'), icon: <Terminal />, to: b },
        { label: t('Files'), icon: <FolderInput />, to: `${b}/files` },
        { label: t('Backups'), icon: <Archive />, to: `${b}/backups` },
        !!s.site?.url && {
          label: t('Open website'),
          icon: <ExternalLink />,
          onClick: () => void window.open(s.site!.url!, '_blank', 'noreferrer'),
        },
        s.address && {
          label: t('Copy address'),
          icon: <Copy />,
          onClick: () => void copy(addressOf(s.address)),
        },
        '-',
        {
          label: p?.favorite ? t('Remove from favorites') : t('Add to favorites'),
          icon: <Star />,
          onClick: () => void setPrefs(s.id, { favorite: !p?.favorite }),
        },
        { label: t('Tags'), icon: <TagIcon />, onClick: onTags },
        ...(folders.length
          ? ([
              '-',
              ...folders.map((f) => ({
                icon: <Folder />,
                label: t('Move to {folder}', { folder: f.name }),
                checked: p?.folderId === f.id,
                onClick: () => void setPrefs(s.id, { folderId: p?.folderId === f.id ? null : f.id }),
              })),
            ] as const)
          : []),
      ]}
    />
  )
}
const Usage = ({
  label,
  value,
  sub,
  now,
  max,
}: {
  label: string
  value: string
  sub?: string
  now: number
  max: number
}) => (
  <div className="min-w-0">
    <p className="truncate text-xs text-dim">{label}</p>
    <p className="truncate font-medium" title={sub ? `${value} / ${sub}` : undefined}>
      {value}
    </p>
    <div className="mt-1">
      <Meter label={label} value={now} max={max} />
    </div>
  </div>
)
export function ServerCard({
  server: s,
  menu,
  select,
}: {
  server: Server
  menu: ReactNode
  select?: ReactNode
}) {
  const Themed = part('ServerCard')
  const u = s.usage
  const on = isOn(s.status)
  const href = `/servers/${s.shortId}`
  if (Themed) {
    const props: ServerCardProps = {
      server: {
        id: s.id,
        name: s.name,
        status: s.status,
        address: addressOf(s.address),
        image: s.image.name,
        players: typeof u?.players === 'number' ? { online: u.players, max: 0 } : null,
        cpu: u?.cpu ?? 0,
        memory: u?.memory ?? 0,
        memoryLimit: s.limits.memory,
      },
      href,
      label: stateText(s.status),
      actions: (
        <div className="flex">
          {select}
          <PowerButtons id={s.id} status={s.status} can={always} />
          {menu}
        </div>
      ),
    }
    return <Themed {...props} />
  }
  const p = s.prefs as Prefs
  return (
    <Card
      href={href}
      name={s.name}
      bad={s.status === 'crashed'}
      background={s.background}
      icon={
        <>
          {select}
          <ServerIcon s={s} />
        </>
      }
      star={p?.favorite}
      status={<StatusBadge status={s.status} />}
      owner={s.relation !== 'owner' && s.owner.username}
      online={s.node.online}
      actions={
        <>
          <PowerButtons id={s.id} status={s.status} can={always} />
          {menu}
        </>
      }
      on={on}
      cpu={[u?.cpu ?? 0, s.limits.cpu]}
      memory={[u?.memory ?? 0, s.limits.memory]}
      disk={[u?.disk, s.limits.disk]}
      address={s.site ? s.site.host : s.address ? addressOf(s.address) : null}
      {...(s.site ? { url: s.site.url, noAddress: t('No domain') } : {})}
      info={
        on && typeof u?.players === 'number'
          ? t('{n, plural, one {# player} other {# players}}', { n: u.players })
          : s.site
            ? siteName(s.site.type)
            : s.image.name
      }
      tags={p?.tags}
    />
  )
}
/** One look for everything that runs: servers, websites and virtual machines. */
export function Card(c: {
  href: string
  name: string
  bad?: boolean
  background?: string | null
  icon?: ReactNode
  star?: boolean
  status: ReactNode
  owner?: string | false
  online: boolean
  actions: ReactNode
  on: boolean
  /** What is used, and the limit. 0 is no limit. */
  cpu: [number, number]
  memory: [number, number]
  disk: [number | undefined, number]
  address: string | null
  /** Opens the address instead of copying it. */
  url?: string | null
  noAddress?: string
  info: ReactNode
  tags?: string[]
}) {
  return (
    <article
      className={clsx(
        'panel relative grid grid-cols-1 content-start gap-3 overflow-hidden px-4 py-3.5 transition-colors duration-100 hover:border-ctl',
        c.bad && 'border-bad',
      )}
      style={
        c.background
          ? {
              backgroundImage: `linear-gradient(color-mix(in oklab, var(--panel) 45%, transparent), color-mix(in oklab, var(--panel) 85%, transparent)), url(${JSON.stringify(c.background)})`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
            }
          : undefined
      }
    >
      <div className="flex items-start gap-3">
        {c.icon}
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-1.5 text-lg font-semibold">
            <Link to={c.href} className="min-w-0 truncate after:absolute after:inset-0">
              {c.name}
            </Link>
            {c.star && (
              <Star className="size-3.5 flex-none fill-current text-dim" aria-label={t('Favorite')} />
            )}
          </h3>
          <p className="flex flex-wrap items-center gap-x-3">
            {c.status}
            {c.owner && <span className="text-sm text-dim">{c.owner}</span>}
            {!c.online && <span className="text-sm text-warn">{t('Node offline')}</span>}
          </p>
        </div>
        <div className="relative z-1 -me-2 flex">{c.actions}</div>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Usage
          label="CPU"
          value={c.on ? percent(c.cpu[0]) : '–'}
          {...(c.cpu[1] ? { sub: percent(c.cpu[1]) } : {})}
          now={c.on ? c.cpu[0] : 0}
          max={c.cpu[1] || 100}
        />
        <Usage
          label="RAM"
          value={c.on ? bytes(c.memory[0]) : '–'}
          {...(c.memory[1] ? { sub: bytes(c.memory[1]) } : {})}
          now={c.on ? c.memory[0] : 0}
          max={c.memory[1]}
        />
        <Usage
          label={t('Disk')}
          value={c.disk[0] === undefined ? '–' : bytes(c.disk[0])}
          {...(c.disk[1] ? { sub: bytes(c.disk[1]) } : {})}
          now={c.disk[0] ?? 0}
          max={c.disk[1]}
        />
      </div>
      <div className="flex items-center gap-3 text-sm text-dim">
        <span className="relative z-1 min-w-0 truncate font-mono">
          {c.url ? (
            <a className="hover:underline" href={c.url} target="_blank" rel="noreferrer">
              {c.address}
            </a>
          ) : c.address ? (
            <Sensitive copyable>{c.address}</Sensitive>
          ) : (
            (c.noAddress ?? t('No port'))
          )}
        </span>
        <span className="ms-auto truncate">{c.info}</span>
      </div>
      {!!c.tags?.length && (
        <div className="flex flex-wrap gap-1">
          {c.tags.map((x) => (
            <Tag key={x}>{x}</Tag>
          ))}
        </div>
      )}
    </article>
  )
}
export const rate = (n: number) => `${bytes(n)}/s`
export const cpuText = (n: number) => `${number(n)} %`

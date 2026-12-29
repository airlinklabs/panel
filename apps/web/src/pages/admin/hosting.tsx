import { Link, Navigate, useNavigate, useParams } from '@tanstack/react-router'
import {
  ArrowRightLeft,
  Ban,
  CircleCheck,
  Copy,
  Download,
  ExternalLink,
  Pencil,
  RefreshCw,
  Server as ServerIcon,
  Trash2,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { EditServer } from '../../app/edit-server.tsx'
import { FeatureFields, type Features, LimitFields, type Limits, startLimits } from '../../app/inputs.tsx'
import { showJob } from '../../app/jobs.tsx'
import {
  addressOf,
  isOn,
  PowerButtons,
  power,
  type Server,
  ServerIcon as ServerPicture,
  StatusBadge,
  useServersLive,
} from '../../app/servers.tsx'
import { useCan } from '../../app/session.tsx'
import { api, type Result, refresh, useApi, usePages } from '../../lib/api.ts'
import { issueText } from '../../lib/egg-issues.ts'
import { ago, bytes, percent } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { place } from '../../lib/place.ts'
import {
  Button,
  Checkbox,
  confirm,
  Definition,
  Dialog,
  EmptyState,
  Field,
  Form,
  Input,
  LinkButton,
  Load,
  Menu,
  More,
  Note,
  PageHeader,
  Panel,
  Segmented,
  Select,
  Sensitive,
  Tag,
  Textarea,
  Toggle,
  toast,
  useAction,
  useDebounced,
} from '../../ui/core.tsx'
import { placeLabel } from './storage.tsx'

/** What an administrator can do with a server or a website. Its page and the lists offer the same. */
type One = Pick<Server, 'id' | 'shortId' | 'name' | 'node' | 'kind'> & { suspended?: unknown }
const homeOf = (s: Pick<One, 'kind'>) => (s.kind === 'site' ? '/admin/websites' : '/admin/servers')
function useActions(onDeleted?: () => void) {
  const can = useCan()
  const nodes = useApi('/admin/nodes', can('admin.nodes.read') ? {} : null).data ?? []
  const [move, setMove] = useState<One | null>(null)
  const [clone, setClone] = useState<One | null>(null)
  const [suspend, setSuspend] = useState<One | null>(null)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/servers')
  })
  const remove = async (s: One) => {
    if (
      !(await confirm({
        title: t('Delete {name}?', { name: s.name }),
        body: t(
          'It stops at once. You can restore it for a while, then its files, databases and backups are gone.',
        ),
        action: t('Delete'),
        danger: true,
        typed: s.name,
      }))
    )
      return
    void act.run(async () => {
      await api.delete('/servers/{serverId}', { path: { serverId: s.id } })
      onDeleted?.()
    })
  }
  const menu = (s: One, list?: boolean) =>
    can('admin.servers.manage') && (
      <Menu
        label={t('Actions for {name}', { name: s.name })}
        items={[
          list && { icon: <Pencil />, label: t('Edit'), to: `${homeOf(s)}/${s.id}` },
          list && { icon: <ExternalLink />, label: t('Open user page'), to: `/servers/${s.shortId}` },
          {
            icon: <ArrowRightLeft />,
            label: t('Move to another node'),
            onClick: () => setMove(s),
          },
          s.kind !== 'site' &&
            can('admin.servers.create') && {
              icon: <Copy />,
              label: t('Copy server'),
              onClick: () => setClone(s),
            },
          s.suspended
            ? {
                icon: <CircleCheck />,
                label: t('Lift suspension'),
                onClick: () =>
                  void act.run(() =>
                    api.post('/admin/servers/{serverId}/unsuspend', { path: { serverId: s.id } }),
                  ),
              }
            : { icon: <Ban />, label: t('Suspend'), onClick: () => setSuspend(s) },
          can('admin.servers.delete') && '-',
          can('admin.servers.delete') && {
            label: t('Delete'),
            danger: true,
            icon: <Trash2 />,
            onClick: () => void remove(s),
          },
        ]}
      />
    )
  const dialogs = (
    <>
      {move && <Move s={move} onClose={() => setMove(null)} />}
      {clone && <Clone s={clone} onClose={() => setClone(null)} />}
      {suspend && <Suspend s={suspend} onClose={() => setSuspend(null)} />}
    </>
  )
  return { menu, dialogs, nodes }
}
/** One server or website for administrators: owner, limits and everything its owner cannot change. */
export function ServerPage() {
  const { server: id } = useParams({ strict: false }) as { server: string }
  const q = useApi('/servers/{serverId}', { path: { serverId: id } })
  const s = q.data
  const go = useNavigate()
  const can = useCan()
  useServersLive(s ? [s.id] : [])
  const [saved, setSaved] = useState(0)
  const { menu, dialogs } = useActions(() => void go({ to: homeOf(s!) }))
  if (!s) return <Load q={q}>{null}</Load>
  const person = can('admin.users.read')
  return (
    <>
      <PageHeader
        title={s.name}
        icon={<ServerPicture s={s} className="size-12" />}
        description={
          <span className="flex flex-wrap items-center gap-x-3">
            <StatusBadge status={s.status} />
            {(s.site?.host || s.address) && (
              <span className="font-mono text-sm">
                <Sensitive copyable>{s.site?.host ?? addressOf(s.address)}</Sensitive>
              </span>
            )}
          </span>
        }
        actions={
          <>
            <PowerButtons id={s.id} status={s.status} can={(x) => s.permissions.includes(x)} />
            <LinkButton to={`/servers/${s.shortId}`}>{t('Open user page')}</LinkButton>
            {menu(s)}
          </>
        }
      />
      <div className="grid gap-5">
        {s.suspended && (
          <Note
            kind="bad"
            title={s.kind === 'site' ? t('This website is suspended') : t('This server is suspended')}
          >
            {s.suspended.reason}
          </Note>
        )}
        <Panel title={t('Details')}>
          <Definition
            items={[
              [
                t('Owner'),
                person ? (
                  <Link key="o" className="link" to={`/admin/users/${s.owner.id}`}>
                    {s.owner.username}
                  </Link>
                ) : (
                  s.owner.username
                ),
              ],
              [
                t('Node'),
                can('admin.nodes.read') ? (
                  <Link key="n" className="link" to={`/admin/nodes/${s.node.id}`}>
                    {s.node.name}
                  </Link>
                ) : (
                  s.node.name
                ),
              ],
              s.kind !== 'site' && [t('Egg'), s.image.name],
              [
                t('ID'),
                <span key="i" className="font-mono text-sm">
                  {s.id}
                </span>,
              ],
            ]}
          />
        </Panel>
        {can('admin.servers.manage') && (
          <Panel title={t('Limits and owner')}>
            <EditServer key={`${s.id} ${saved}`} s={s} onSaved={() => setSaved(saved + 1)} />
          </Panel>
        )}
      </div>
      {dialogs}
    </>
  )
}

export const Servers = () => <List kind="server" />
export const Websites = () => <List kind="site" />
function List({ kind }: { kind: 'server' | 'site' }) {
  const site = kind === 'site'
  const home = site ? '/admin/websites' : '/admin/servers'
  const can = useCan()
  const { menu, dialogs, nodes } = useActions()
  const p = new URLSearchParams(place.search)
  const [search, setSearch] = useState('')
  const [node, setNode] = useState(p.get('node') ?? '')
  const q = usePages('/servers', {
    query: {
      kind,
      scope: 'all',
      limit: 50,
      search: useDebounced(search),
      nodeId: node,
      ownerId: p.get('owner') ?? '',
      imageId: p.get('image') ?? '',
    } as any,
  })
  const l = q.items as Server[]
  useServersLive(l.map((s) => s.id))
  const [chosen, setChosen] = useState<string[]>([])
  const [deleted, setDeleted] = useState(false)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/servers')
  })
  const many = (action: 'start' | 'stop' | 'restart' | 'kill') =>
    act.run(async () => {
      const r = await Promise.allSettled(chosen.map((id) => power(id, action)))
      const bad = r.filter((x) => x.status === 'rejected').length
      setChosen([])
      toast(bad ? t('{n} of {total} did not work.', { n: bad, total: r.length }) : t('Done.'), {
        bad: bad > 0,
      })
    })
  // Old links opened a window here.
  const open = p.get('open')
  if (open) return <Navigate to={`${home}/${open}`} replace />
  const all = l.length > 0 && l.every((s) => chosen.includes(s.id))
  return (
    <>
      <PageHeader
        title={site ? t('Websites') : t('Servers')}
        actions={
          <>
            <Button onClick={() => setDeleted(true)}>{t('Deleted')}</Button>
            {can('admin.servers.create') && (
              <LinkButton variant="primary" to={`${home}/new`}>
                {site ? t('New website') : t('New server')}
              </LinkButton>
            )}
          </>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input
          type="search"
          className="w-64! max-sm:w-full!"
          aria-label={t('Search')}
          placeholder={t('Name, address or owner')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {nodes.length > 1 && (
          <Select
            aria-label={t('Node')}
            className="w-40"
            value={node}
            onChange={(e) => setNode(e.target.value)}
            options={[
              { value: '', label: t('Every node') },
              ...nodes.map((n) => ({ value: n.id, label: n.name })),
            ]}
          />
        )}
        {chosen.length > 0 && (
          <span className="ms-auto flex flex-wrap items-center gap-2">
            <span className="text-dim">{t('{n} selected', { n: chosen.length })}</span>
            <Button size="sm" busy={act.busy} onClick={() => many('start')}>
              {t('Start')}
            </Button>
            <Button size="sm" busy={act.busy} onClick={() => many('restart')}>
              {t('Restart')}
            </Button>
            <Button size="sm" busy={act.busy} onClick={() => many('stop')}>
              {t('Stop')}
            </Button>
          </span>
        )}
      </div>
      <div className="panel">
        <Load
          q={q}
          rows={10}
          empty={!l.length && <EmptyState title={site ? t('No websites yet') : t('No servers found')} />}
        >
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b text-sm text-dim">
                <tr>
                  <th className="w-8 ps-4">
                    <Checkbox
                      label={<span className="sr-only">{t('Select all')}</span>}
                      checked={all}
                      onChange={(e) => setChosen(e.target.checked ? l.map((s) => s.id) : [])}
                    />
                  </th>
                  {[t('Name'), t('State'), t('Owner'), t('Node'), t('CPU'), t('Memory'), t('Disk')].map(
                    (x, i) => (
                      <th
                        key={x}
                        className={`px-3 py-2 font-normal whitespace-nowrap ${i > 3 ? 'text-end' : 'text-start'}`}
                      >
                        {x}
                      </th>
                    ),
                  )}
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody className="rows">
                {l.map((s) => (
                  <tr key={s.id}>
                    <td className="ps-4">
                      <Checkbox
                        label={<span className="sr-only">{t('Select {name}', { name: s.name })}</span>}
                        checked={chosen.includes(s.id)}
                        onChange={(e) =>
                          setChosen(e.target.checked ? [...chosen, s.id] : chosen.filter((x) => x !== s.id))
                        }
                      />
                    </td>
                    <td className="min-w-40 px-3 py-1.5">
                      <Link className="font-medium hover:underline" to={`${home}/${s.id}`}>
                        {s.name}
                      </Link>
                      <span className="block text-sm text-dim">
                        {s.site?.host}
                        {s.address && <Sensitive>{addressOf(s.address)}</Sensitive>}
                      </span>
                    </td>
                    <td className="px-3">
                      <StatusBadge status={s.status} />
                    </td>
                    <td className="px-3 whitespace-nowrap">{s.owner.username}</td>
                    <td className="px-3 whitespace-nowrap">{s.node.name}</td>
                    <td className="px-3 text-end tabular-nums">
                      {s.usage && isOn(s.status) ? percent(s.usage.cpu) : '–'}
                    </td>
                    <td className="px-3 text-end whitespace-nowrap tabular-nums">
                      {s.usage && isOn(s.status) ? bytes(s.usage.memory) : '–'}
                      <span className="text-dim"> / {s.limits.memory ? bytes(s.limits.memory) : '∞'}</span>
                    </td>
                    <td className="px-3 text-end whitespace-nowrap tabular-nums">
                      {s.usage ? bytes(s.usage.disk) : '–'}
                      <span className="text-dim"> / {s.limits.disk ? bytes(s.limits.disk) : '∞'}</span>
                    </td>
                    <td className="pe-3">{menu(s, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <More q={q} />
        </Load>
      </div>
      {deleted && <Deleted onClose={() => setDeleted(false)} />}
      {dialogs}
    </>
  )
}
function Deleted({ onClose }: { onClose: () => void }) {
  const q = useApi('/deleted-servers')
  const act = useAction(
    async (id: string) => {
      await api.post('/deleted-servers/{id}/restore', { path: { id } })
      await refresh('/servers', '/deleted-servers')
    },
    { done: t('Restored.') },
  )
  return (
    <Dialog open onClose={onClose} title={t('Deleted servers')}>
      <Load q={q} empty={q.data && !q.data.length && <EmptyState title={t('Nothing to restore')} />}>
        <ul className="rows rounded-md border">
          {q.data?.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-3 py-2">
              <span className="flex-1">
                <span className="block font-medium">{s.name}</span>
                <span className="text-sm text-dim">
                  {t('gone for good {time}', { time: ago(s.purgeAt) })}
                </span>
              </span>
              <Button size="sm" busy={act.busy} onClick={() => act.run(s.id)}>
                {t('Restore')}
              </Button>
            </li>
          ))}
        </ul>
      </Load>
    </Dialog>
  )
}
function Move({ s, onClose }: { s: One; onClose: () => void }) {
  const all = (useApi('/admin/nodes').data ?? []).filter((n) => n.status === 'online')
  /** Storages of a node that this server is not on already. */
  const free = (n: (typeof all)[number]) =>
    n.storages.filter(
      (p) =>
        p.kinds.includes('servers') &&
        !(n.id === s.node.id && (s.node.storageId ? p.id === s.node.storageId : !p.mount)),
    )
  const others = all.filter((n) => n.id !== s.node.id)
  const nodes = [...others, ...all.filter((n) => n.id === s.node.id && free(n).length)]
  const [to, setTo] = useState('')
  const [storage, setStorage] = useState('')
  const n = nodes.find((x) => x.id === to) ?? nodes[0]
  const same = n?.id === s.node.id
  const places = n ? free(n) : []
  const storageId = storage || (same ? places[0]?.id : undefined)
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Move {name}', { name: s.name })}
      description={
        same
          ? t(
              'The server is offline while its files are copied to the other disk. Its address stays the same. If anything fails, it stays where it is.',
            )
          : t(
              'The server is offline while its files are copied. It gets a port on the new node, so its address can change. If anything fails, it stays here.',
            )
      }
    >
      <Form
        submit={t('Move')}
        cancel={onClose}
        disabled={!n}
        onSubmit={async () => {
          const r = await api.post('/admin/servers/{serverId}/transfer', {
            path: { serverId: s.id },
            body: { nodeId: n!.id, ...(storageId ? { storageId } : {}) },
          })
          onClose()
          showJob(r.jobId)
        }}
      >
        {n ? (
          <>
            <Field label={t('To the node')}>
              <Select
                value={n.id}
                onChange={(e) => {
                  setTo(e.target.value)
                  setStorage('')
                }}
                options={nodes.map((x) => ({
                  value: x.id,
                  label: x.id === s.node.id ? t('{name}, other disk', { name: x.name }) : x.name,
                }))}
              />
            </Field>
            {(same || places.length > 1) && (
              <Field label={t('Storage')}>
                <Select
                  value={storageId ?? ''}
                  onChange={(e) => setStorage(e.target.value)}
                  options={[
                    ...(same ? [] : [{ value: '', label: t('The one with the most room') }]),
                    ...places.map((p) => ({ value: p.id, label: placeLabel(p) })),
                  ]}
                />
              </Field>
            )}
          </>
        ) : (
          <Note>{t('No other node is online, and this one has no other storage for servers.')}</Note>
        )}
      </Form>
    </Dialog>
  )
}
function Clone({ s, onClose }: { s: One; onClose: () => void }) {
  const go = useNavigate()
  const [name, setName] = useState(t('{name} copy', { name: s.name }).slice(0, 100))
  const [files, setFiles] = useState(true)
  return (
    <Dialog open onClose={onClose} title={t('Copy {name}', { name: s.name })}>
      <Form
        submit={t('Copy')}
        cancel={onClose}
        onSubmit={async () => {
          const r = await api.post('/admin/servers/{serverId}/clone', {
            path: { serverId: s.id },
            body: { name, files, start: false },
          })
          await refresh('/servers')
          onClose()
          if (r.jobId) showJob(r.jobId)
          void go({ to: `/admin/servers/${r.id}` })
        }}
      >
        <Field label={t('Name')}>
          <Input required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Checkbox
          label={t('Copy the files too')}
          hint={files ? undefined : t('Only the settings are copied and the egg is installed again.')}
          checked={files}
          onChange={(e) => setFiles(e.target.checked)}
        />
      </Form>
    </Dialog>
  )
}
function Suspend({ s, onClose }: { s: One; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const [until, setUntil] = useState('')
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Suspend {name}', { name: s.name })}
      description={t('The server stops and its owner cannot start it.')}
    >
      <Form
        danger
        submit={t('Suspend')}
        cancel={onClose}
        onSubmit={async () => {
          await api.post('/admin/servers/{serverId}/suspend', {
            path: { serverId: s.id },
            body: { reason, until: until ? new Date(until).toISOString() : null },
          })
          await refresh('/servers')
          onClose()
        }}
      >
        <Field label={t('Reason')} optional hint={t('The owner can read it.')}>
          <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Field label={t('Ends')} optional>
          <Input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
        </Field>
      </Form>
    </Dialog>
  )
}

// ── Eggs ──────────────────────────────────────────────────────────────────────
export function Images() {
  const can = useCan()
  const go = useNavigate()
  const [search, setSearch] = useState('')
  const q = useApi('/admin/images')
  const manage = can('admin.images.manage')
  const [bring, setBring] = useState(false)
  const [update, setUpdate] = useState<{ id: string; name: string } | null>(null)
  const l = (q.data ?? []).filter((i) =>
    `${i.name} ${i.author} ${i.tags.join(' ')}`.toLowerCase().includes(search.toLowerCase()),
  )
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/images')
  })
  const blank = {
    name: t('New egg'),
    startup: './start.sh',
    images: [{ name: 'Debian', ref: 'debian:stable-slim' }],
    stop: { type: 'signal' as const, value: 'SIGTERM' },
    install: { image: 'debian:stable-slim', entrypoint: 'bash', script: '#!/bin/bash\ncd /mnt/server\n' },
  }
  return (
    <>
      <PageHeader
        title={t('Eggs')}
        description={t(
          'Describe how a game is installed, started and stopped. Eggs from Pterodactyl and Pelican work too.',
        )}
        actions={
          manage && (
            <>
              <LinkButton to="/admin/extensions?kind=image">{t('Store')}</LinkButton>
              <Button onClick={() => setBring(true)}>{t('Import')}</Button>
              <Button
                variant="primary"
                busy={act.busy}
                onClick={() =>
                  act.run(async () => {
                    const r = await api.post('/admin/images', { body: { spec: blank } })
                    void go({ to: `/admin/images/${r.id}` })
                  })
                }
              >
                {t('New egg')}
              </Button>
            </>
          )
        }
      />
      {(q.data?.length ?? 0) > 8 && (
        <Input
          type="search"
          className="mb-3 w-64!"
          aria-label={t('Search')}
          placeholder={t('Search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      <div className="panel">
        <Load
          q={q}
          rows={8}
          empty={q.data && !l.length && <EmptyState title={search ? t('Nothing found') : t('No eggs yet')} />}
        >
          <ul className="rows">
            {l.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                <span className="min-w-0 flex-1 basis-64">
                  <Link className="font-medium hover:underline" to={`/admin/images/${i.id}`}>
                    {i.name}
                  </Link>
                  <span className="block truncate text-sm text-dim">{i.description}</span>
                </span>
                {i.outdated > 0 && (
                  <Tag>
                    {t('{n, plural, one {# server} other {# servers}} on an older version', {
                      n: i.outdated,
                    })}
                  </Tag>
                )}
                <span className="text-sm text-dim">
                  {t('{n, plural, =0 {not used} one {# server} other {# servers}}', { n: i.servers })}, v
                  {i.version}
                </span>
                <Menu
                  label={t('Actions for {name}', { name: i.name })}
                  items={[
                    { icon: <Pencil />, label: t('Edit'), to: `/admin/images/${i.id}` },
                    manage &&
                      !!i.updateUrl && {
                        icon: <RefreshCw />,
                        label: t('Look for an update'),
                        onClick: () => setUpdate(i),
                      },
                    { icon: <Download />, label: t('Export'), href: `/api/v1/admin/images/${i.id}/export` },
                    i.servers > 0 && {
                      icon: <ServerIcon />,
                      label: t('Show servers'),
                      to: `/admin/servers?image=${i.id}`,
                    },
                    manage && {
                      label: t('Delete'),
                      danger: true,
                      icon: <Trash2 />,
                      disabled: i.servers > 0,
                      onClick: async () => {
                        if (
                          await confirm({
                            title: t('Delete {name}?', { name: i.name }),
                            body: t('This cannot be undone.'),
                            action: t('Delete'),
                            danger: true,
                          })
                        )
                          void act.run(() =>
                            api.delete('/admin/images/{imageId}', { path: { imageId: i.id } }),
                          )
                      },
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        </Load>
      </div>
      {bring && <ImportEgg onClose={() => setBring(false)} />}
      {update && <UpdateEgg i={update} onClose={() => setUpdate(null)} />}
    </>
  )
}
function ImportEgg({ onClose }: { onClose: () => void }) {
  const go = useNavigate()
  const [kind, setKind] = useState<'file' | 'url'>('file')
  const [source, setSource] = useState('')
  const [url, setUrl] = useState('')
  const [r, setR] = useState<Result<'/admin/images/import', 'post'> | null>(null)
  const send = (dryRun: boolean) =>
    api.post('/admin/images/import', { body: { ...(kind === 'url' ? { url } : { source }), dryRun } })
  return (
    <Dialog open wide onClose={onClose} title={t('Import egg')}>
      <Form
        submit={r ? t('Import') : t('Check')}
        cancel={onClose}
        disabled={kind === 'url' ? !url : !source}
        onSubmit={async () => {
          if (!r) return setR(await send(true))
          const x = await send(false)
          await refresh('/admin/images')
          onClose()
          if (x.id) void go({ to: `/admin/images/${x.id}` })
        }}
      >
        <Segmented
          label={t('From')}
          value={kind}
          onChange={(v) => {
            setKind(v)
            setR(null)
          }}
          options={[
            { value: 'file', label: t('File or text') },
            { value: 'url', label: t('Web address') },
          ]}
        />
        {kind === 'url' ? (
          <Field label={t('Web address')} hint={t('Airlink remembers it and can look for updates there.')}>
            <Input
              type="url"
              required
              autoFocus
              value={url}
              placeholder="https://raw.githubusercontent.com/…/egg.json"
              onChange={(e) => {
                setUrl(e.target.value)
                setR(null)
              }}
            />
          </Field>
        ) : (
          <Field label={t('Egg as JSON or YAML')}>
            <Textarea
              rows={8}
              autoFocus
              className="font-mono text-sm"
              value={source}
              onChange={(e) => {
                setSource(e.target.value)
                setR(null)
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={async (e) => {
                const f = e.dataTransfer.files[0]
                if (f) {
                  e.preventDefault()
                  setSource(await f.text())
                  setR(null)
                }
              }}
            />
          </Field>
        )}
        {kind === 'file' && (
          <input
            type="file"
            accept=".json,.yaml,.yml"
            aria-label={t('Choose file')}
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (f) {
                setSource(await f.text())
                setR(null)
              }
            }}
          />
        )}
        {r && (
          <>
            <Note kind="ok" title={r.spec.name}>
              {t(
                '{variables, plural, one {# setting} other {# settings}}, {images, plural, one {# runtime} other {# runtimes}}, format {format}',
                { variables: r.spec.variables.length, images: r.spec.images.length, format: r.format },
              )}
            </Note>
            {r.warnings.length > 0 && (
              <Note kind="warn" title={t('Please check')}>
                <ul className="list-disc ps-4">
                  {r.warnings.map((w, i) => (
                    <li key={i}>{issueText(w)}</li>
                  ))}
                </ul>
              </Note>
            )}
            {r.spec.install && (
              <details>
                <summary className="text-dim">{t('Install script')}</summary>
                <pre className="mt-2 max-h-64 overflow-auto rounded-md border bg-term p-3 font-mono text-xs">
                  {r.spec.install.script}
                </pre>
              </details>
            )}
            <Note>
              {t('An egg decides which programs run on your node. Only import eggs from sources you trust.')}
            </Note>
          </>
        )}
      </Form>
    </Dialog>
  )
}
function UpdateEgg({ i, onClose }: { i: { id: string; name: string }; onClose: () => void }) {
  const path = { imageId: i.id }
  const [r, setR] = useState<Result<'/admin/images/{imageId}/check-update', 'post'> | null>(null)
  const [ok, setOk] = useState(false)
  const look = useAction(async () => setR(await api.post('/admin/images/{imageId}/check-update', { path })))
  useEffect(() => void look.run(), [])
  return (
    <Dialog open wide onClose={onClose} title={t('Update {name}', { name: i.name })}>
      {!r ? (
        <Load
          q={{
            isLoading: look.busy,
            error: look.busy ? null : new Error(t('The address did not answer.')),
            refetch: () => void look.run(),
          }}
        >
          {null}
        </Load>
      ) : !r.available ? (
        <p>{t('This is the newest version.')}</p>
      ) : (
        <Form
          submit={t('Update')}
          cancel={onClose}
          disabled={r.scriptChanged && !ok}
          onSubmit={async () => {
            await api.post('/admin/images/{imageId}/update', { path, body: { acceptScript: ok } })
            await refresh('/admin/images')
            toast(t('Updated. Existing servers keep their version until you move them.'))
            onClose()
          }}
        >
          <ul className="rows rounded-md border">
            {r.changes.map((c, k) => (
              <li key={k} className="grid gap-1 px-3 py-2">
                <span className="font-medium">{c.field}</span>
                <details>
                  <summary className="text-sm text-dim">{t('Show change')}</summary>
                  <div className="mt-1 grid gap-2 text-xs md:grid-cols-2">
                    <pre className="max-h-60 overflow-auto rounded border bg-term p-2">
                      {typeof c.from === 'string' ? c.from : JSON.stringify(c.from, null, 2)}
                    </pre>
                    <pre className="max-h-60 overflow-auto rounded border bg-term p-2">
                      {typeof c.to === 'string' ? c.to : JSON.stringify(c.to, null, 2)}
                    </pre>
                  </div>
                </details>
              </li>
            ))}
          </ul>
          {r.scriptChanged && (
            <Checkbox
              label={t('I read the new install script and trust it.')}
              checked={ok}
              onChange={(e) => setOk(e.target.checked)}
            />
          )}
        </Form>
      )}
    </Dialog>
  )
}

// ── Templates ─────────────────────────────────────────────────────────────────
type Template = Result<'/server-templates'>[number]
export function Templates() {
  const q = useApi('/server-templates')
  const [edit, setEdit] = useState<Partial<Template> | null>(null)
  const images = useApi('/admin/images').data ?? []
  const act = useAction(async (id: string) => {
    await api.delete('/admin/server-templates/{templateId}', { path: { templateId: id } })
    await refresh('/server-templates')
  })
  return (
    <div>
      <PageHeader
        title={t('Templates')}
        description={t('Ready-made choices for new servers.')}
        actions={
          <Button variant="primary" disabled={!images.length} onClick={() => setEdit({})}>
            {t('New template')}
          </Button>
        }
      />
      <div className="panel">
        <Load
          q={q}
          empty={
            q.data &&
            !q.data.length && (
              <EmptyState
                title={t('No templates')}
                hint={t('For example “Small Minecraft server” with 2 GiB of memory.')}
              />
            )
          }
        >
          <ul className="rows">
            {q.data?.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-4 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-medium">
                    {x.name}
                    {x.selfService && <Tag>{t('for everyone')}</Tag>}
                  </span>
                  <span className="text-sm text-dim">
                    {[
                      images.find((i) => i.id === x.spec.imageId)?.name,
                      x.spec.limits && `${bytes(x.spec.limits.memory)}, ${bytes(x.spec.limits.disk)}`,
                      x.description,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <Menu
                  label={t('Actions for {name}', { name: x.name })}
                  items={[
                    { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(x) },
                    {
                      label: t('Delete'),
                      danger: true,
                      icon: <Trash2 />,
                      onClick: async () => {
                        if (
                          await confirm({
                            title: t('Delete {name}?', { name: x.name }),
                            body: t('Existing servers stay.'),
                            action: t('Delete'),
                            danger: true,
                          })
                        )
                          void act.run(x.id)
                      },
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        </Load>
      </div>
      {edit && <TemplateForm x={edit} images={images} onClose={() => setEdit(null)} />}
    </div>
  )
}
function TemplateForm({
  x,
  images,
  onClose,
}: {
  x: Partial<Template>
  images: Result<'/admin/images'>
  onClose: () => void
}) {
  const [f, setF] = useState({
    name: x.name ?? '',
    description: x.description ?? '',
    selfService: x.selfService ?? true,
    imageId: x.spec?.imageId ?? images[0]?.id ?? '',
    limits: (x.spec?.limits ?? startLimits) as Limits,
    features: (x.spec?.featureLimits ?? {
      databases: 1,
      backups: 5,
      allocations: 1,
      subdomains: 0,
    }) as Features,
    variables: x.spec?.variables ?? {},
  })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const vars =
    useApi('/admin/images/{imageId}', f.imageId ? { path: { imageId: f.imageId } } : null).data?.spec
      .variables ?? []
  return (
    <Dialog open wide onClose={onClose} title={x.id ? t('Change template') : t('New template')}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          const body = {
            name: f.name,
            description: f.description,
            selfService: f.selfService,
            spec: {
              ...x.spec,
              imageId: f.imageId,
              limits: f.limits,
              featureLimits: f.features,
              variables: f.variables,
            },
          }
          await (x.id
            ? api.put('/admin/server-templates/{templateId}', { path: { templateId: x.id }, body })
            : api.post('/admin/server-templates', { body }))
          await refresh('/server-templates')
          onClose()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} name="name">
            <Input required autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t('Egg')}>
            <Select
              value={f.imageId}
              onChange={(e) => set({ imageId: e.target.value, variables: {} })}
              options={images.map((i) => ({ value: i.id, label: i.name }))}
            />
          </Field>
        </div>
        <Field label={t('Description')} optional>
          <Input value={f.description} onChange={(e) => set({ description: e.target.value })} />
        </Field>
        <LimitFields value={f.limits} onChange={(limits) => set({ limits })} />
        <FeatureFields value={f.features} onChange={(features) => set({ features })} />
        {vars.length > 0 && (
          <details>
            <summary className="text-dim">{t('Settings of the egg')}</summary>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              {vars.map((v) => (
                <Field key={v.key} label={v.name}>
                  <Input
                    value={f.variables[v.key] ?? ''}
                    placeholder={v.default}
                    onChange={(e) => {
                      const n = { ...f.variables }
                      if (e.target.value) n[v.key] = e.target.value
                      else delete n[v.key]
                      set({ variables: n })
                    }}
                  />
                </Field>
              ))}
            </div>
          </details>
        )}
        <Toggle
          label={t('Everyone may choose it')}
          hint={t('Only if people may create servers themselves.')}
          checked={f.selfService}
          onChange={(selfService) => set({ selfService })}
        />
      </Form>
    </Dialog>
  )
}

import { ExternalLink, Leaf, Package, Pin, Search, Trash2 } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { showJob } from '../../app/jobs.tsx'
import { Markdown } from '../../app/markdown.tsx'
import { api, refresh, useApi } from '../../lib/api.ts'
import { ago, bytes, number } from '../../lib/format.ts'
import { msg, t } from '../../lib/i18n.ts'
import {
  Badge,
  Button,
  Checkbox,
  clsx,
  confirm,
  Dialog,
  EmptyState,
  Field,
  Form,
  Input,
  Load,
  Menu,
  Note,
  PageHeader,
  Segmented,
  Select,
  Skeleton,
  Tag,
  Toggle,
  toast,
  useAction,
  useDebounced,
} from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'
import { Framed, useIcons } from './items.tsx'
import { Setups } from './setups.tsx'

const mc = '/servers/{serverId}/minecraft'
export const useMc = () => {
  const s = useServer()
  return useApi('/servers/{serverId}/minecraft', at(s), { staleTime: 60_000 })
}
/** Shows the page only when the tool fits this server and is switched on. */
export function Tool({
  name,
  title,
  children,
}: {
  name: string
  title: string
  children: (info: any) => ReactNode
}) {
  const q = useMc()
  const d = q.data
  if (d && !d.supported)
    return (
      <>
        <PageHeader title={title} />
        <div className="panel">
          <EmptyState
            title={t('Airlink did not recognize a Minecraft server here')}
            hint={t('Start or install it first. The server file has to be in the main folder.')}
          />
        </div>
      </>
    )
  if (d && !d.tools[name])
    return (
      <>
        <PageHeader title={title} />
        <div className="panel">
          <EmptyState
            title={t('This tool is not available for this server')}
            hint={t('It does not fit the installed software, or an administrator turned it off.')}
          />
        </div>
      </>
    )
  return <Load q={q}>{d && children(d.info)}</Load>
}
export const Icon = Framed

// ── Plugins and mods ──────────────────────────────────────────────────────────
interface Installed {
  path: string
  file: string
  enabled: boolean
  size: number
  name: string
  version: string
  source: string | null
  projectId: string | null
  icon: string | null
  pinned: boolean
  wrongLoader: boolean
}
interface Project {
  source: string
  id: string
  name: string
  description: string
  author: string
  icon: string | null
  downloads: number
  updatedAt: string
  url: string
  body?: string
}
interface Version {
  id: string
  version: string
  channel: string
  gameVersions: string[]
  loaders?: string[]
  publishedAt?: string
  date?: string
  changelog: string
  file: unknown
}
type Kind = 'plugin' | 'mod' | 'datapack' | 'resourcepack' | 'modpack'
export const Content = () => (
  <Tool name="content" title={t('Plugins')}>
    {(info) => <ContentPage info={info} />}
  </Tool>
)
function ContentPage({ info }: { info: any }) {
  const s = useServer()
  const q = useApi('/servers/{serverId}/minecraft/content', at(s))
  const updates = useApi('/servers/{serverId}/minecraft/updates', at(s), { staleTime: 300_000 })
  const [tab, setTab] = useState<'installed' | 'search' | 'packs' | 'setups'>('installed')
  const [find, setFind] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const [plan, setPlan] = useState<{ kind: Kind; items: any[] } | null>(null)
  const manage = s.can('server.content.manage')
  const d = q.data
  const kind = (d?.kind ?? 'plugin') as Kind
  const list = (d?.items ?? []) as unknown as Installed[]
  const up = ((updates.data as any)?.items ?? []) as {
    path: string
    source: string
    projectId: string
    name: string
    from: string
    to: string
    versionId: string
    changelog: string
  }[]
  const l = list.filter((x) => `${x.name} ${x.file}`.toLowerCase().includes(find.toLowerCase()))
  const auto = d?.auto ?? 'off'
  const setAuto = useAction(async (mode: 'off' | 'install' | 'restart') => {
    await api.put('/servers/{serverId}/minecraft/content/auto', { ...at(s), body: { mode } })
    await refresh(`${mc}/content`)
  })
  const act = useAction(async (action: string, paths: string[]) => {
    if (
      action === 'remove' &&
      !(await confirm({
        title:
          paths.length === 1
            ? t('Remove {name}?', { name: list.find((x) => x.path === paths[0])?.name ?? '' })
            : t('Remove {n} files?', { n: paths.length }),
        body: t('The files go to the recycle bin. Configs stay.'),
        action: t('Remove'),
        danger: true,
      }))
    )
      return
    const r = await api.post('/servers/{serverId}/minecraft/content/action', {
      ...at(s),
      body: { action: action as 'enable', paths },
    })
    if ((action === 'remove' || action === 'disable') && r.neededBy.length)
      toast(
        t('Careful: {list}', {
          list: r.neededBy
            .map((x: any) =>
              t('{by} needs {name}', { by: Array.isArray(x.by) ? x.by.join(', ') : x.by, name: x.name }),
            )
            .join(', '),
        }),
        { bad: true },
      )
    else if (s.status === 'running' && !action.includes('pin')) toast(t('It applies after a restart.'))
    setChosen([])
    await refresh(`${mc}/content`, 'files:' + s.id)
  })
  return (
    <>
      <PageHeader
        title={info.kind === 'mods' ? t('Mods') : t('Plugins')}
        description={`${info.name} ${info.version}`}
        actions={
          manage &&
          up.length > 0 && (
            <Button
              variant="primary"
              onClick={() =>
                setPlan({
                  kind,
                  items: up.map((u) => ({
                    source: u.source,
                    projectId: u.projectId,
                    versionId: u.versionId,
                  })),
                })
              }
            >
              {t('{n, plural, one {Install # update} other {Install # updates}}', { n: up.length })}
            </Button>
          )
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented
          label={t('View')}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'installed' as const, label: `${t('Installed')} ${list.length || ''}` },
            ...(manage
              ? [
                  { value: 'search' as const, label: t('Find new') },
                  ...(info.kind === 'mods' ? [{ value: 'packs' as const, label: t('Modpacks') }] : []),
                  { value: 'setups' as const, label: t('Setups') },
                ]
              : []),
          ]}
        />
        {tab === 'installed' && list.length > 8 && (
          <Input
            type="search"
            className="w-56!"
            aria-label={t('Search')}
            placeholder={t('Search')}
            value={find}
            onChange={(e) => setFind(e.target.value)}
          />
        )}
        {tab === 'installed' && chosen.length > 0 && (
          <>
            <span className="ms-auto text-dim">{t('{n} selected', { n: chosen.length })}</span>
            <Button size="sm" onClick={() => act.run('enable', chosen)}>
              {t('Turn on')}
            </Button>
            <Button size="sm" onClick={() => act.run('disable', chosen)}>
              {t('Turn off')}
            </Button>
            <Button size="sm" onClick={() => act.run('remove', chosen)}>
              {t('Remove')}
            </Button>
          </>
        )}
      </div>
      {tab === 'installed' && d && list.length > 0 && (
        <div className="panel mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
          <span className="min-w-0 flex-1 basis-60">
            <span className="block font-medium">{t('Automatic updates')}</span>
            <span className="text-sm text-dim">
              {auto === 'off'
                ? t('You only get a message about updates.')
                : auto === 'install'
                  ? t('Updates are installed every night and apply at the next start.')
                  : t('Updates are installed every night. The server restarts if nobody plays.')}
            </span>
          </span>
          <Segmented
            label={t('Automatic updates')}
            value={auto}
            onChange={(mode) => manage && void setAuto.run(mode)}
            options={[
              { value: 'off' as const, label: t('Off') },
              { value: 'install' as const, label: t('Install') },
              { value: 'restart' as const, label: t('Install and restart') },
            ]}
          />
        </div>
      )}
      {tab === 'installed' && (
        <div className="panel">
          <Load
            q={q}
            empty={
              d &&
              !list.length && (
                <EmptyState
                  title={t('Nothing installed yet')}
                  action={
                    manage && (
                      <Button variant="primary" onClick={() => setTab('search')}>
                        {t('Find new')}
                      </Button>
                    )
                  }
                />
              )
            }
          >
            <ul className="rows">
              {l.map((x) => {
                const u = up.find((y) => y.path === x.path)
                return (
                  <li key={x.path} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                    {manage && (
                      <Checkbox
                        label={<span className="sr-only">{t('Select {name}', { name: x.name })}</span>}
                        checked={chosen.includes(x.path)}
                        onChange={(e) =>
                          setChosen(
                            e.target.checked ? [...chosen, x.path] : chosen.filter((y) => y !== x.path),
                          )
                        }
                      />
                    )}
                    <Icon src={x.icon} className="size-11" />
                    <span className={clsx('min-w-0 flex-1 basis-40', !x.enabled && 'opacity-60')}>
                      <span className="block truncate font-medium">{x.name}</span>
                      <span className="block truncate text-sm text-dim">
                        {x.version}
                        {x.source ? '' : ` · ${t('added by hand')}`} · {bytes(x.size)}
                      </span>
                    </span>
                    {x.wrongLoader && <Badge tone="bad">{t('Wrong software')}</Badge>}
                    {x.pinned && <Pin aria-label={t('Pinned')} className="size-4 text-dim" />}
                    {u && (
                      <Button
                        size="sm"
                        title={u.changelog.slice(0, 500)}
                        onClick={() =>
                          setPlan({
                            kind,
                            items: [{ source: u.source, projectId: u.projectId, versionId: u.versionId }],
                          })
                        }
                        disabled={!manage}
                      >
                        {t('Update to {version}', { version: u.to })}
                      </Button>
                    )}
                    {manage && (
                      <Toggle
                        label={<span className="sr-only">{t('{name} is on', { name: x.name })}</span>}
                        checked={x.enabled}
                        disabled={act.busy}
                        onChange={(v) => void act.run(v ? 'enable' : 'disable', [x.path])}
                      />
                    )}
                    {manage && (
                      <Menu
                        label={t('Actions for {name}', { name: x.name })}
                        items={[
                          !!x.source && {
                            label: x.pinned ? t('Allow updates') : t('Keep this version'),
                            icon: <Pin />,
                            onClick: () => void act.run(x.pinned ? 'unpin' : 'pin', [x.path]),
                          },
                          {
                            label: t('Remove'),
                            icon: <Trash2 />,
                            danger: true,
                            onClick: () => void act.run('remove', [x.path]),
                          },
                        ]}
                      />
                    )}
                  </li>
                )
              })}
            </ul>
          </Load>
        </div>
      )}
      {tab === 'search' && d && (
        <Finder
          key="s"
          sources={d.sources}
          kinds={[kind]}
          installed={list}
          onInstall={(p, v, k) =>
            setPlan({
              kind: k,
              items: [{ source: p.source, projectId: p.id, ...(v ? { versionId: v } : {}) }],
            })
          }
        />
      )}
      {tab === 'packs' && d && (
        <Finder
          key="p"
          sources={d.sources}
          kinds={['modpack']}
          installed={[]}
          onInstall={async (p, v) => {
            if (!v) return toast(t('Open the modpack and choose a version.'))
            if (
              await confirm({
                title: t('Install {name}?', { name: p.name }),
                body: t(
                  'It replaces the mods, and the software and version if needed. Airlink creates a backup first.',
                ),
                action: t('Install'),
              })
            ) {
              try {
                showJob(
                  (
                    await api.post('/servers/{serverId}/minecraft/content/modpack', {
                      ...at(s),
                      body: { projectId: p.id, versionId: v },
                    })
                  ).jobId,
                )
              } catch (e) {
                toast((e as Error).message, { bad: true })
              }
            }
          }}
        />
      )}
      {tab === 'setups' && <Setups />}
      {plan && <Plan {...plan} onClose={() => setPlan(null)} />}
    </>
  )
}
export function Finder({
  sources,
  kinds,
  installed,
  onInstall,
}: {
  sources: { id: string; name: string; kinds: string[] }[]
  kinds: Kind[]
  installed: Installed[]
  onInstall: (p: Project, version: string | null, kind: Kind) => void
}) {
  const s = useServer()
  const [kind] = kinds
  const fit = sources.filter((x) => x.kinds.includes(kind!))
  const [source, setSource] = useState(fit[0]?.id ?? 'modrinth')
  const [text, setText] = useState('')
  const [everything, setAll] = useState(false)
  const [offset, setOffset] = useState(0)
  const [open, setOpen] = useState<Project | null>(null)
  const query = useDebounced(text, 350)
  const q = useApi(
    '/servers/{serverId}/minecraft/content/search',
    { ...at(s), query: { source, kind, query, offset, ...(everything ? { all: true } : {}) } as any },
    { keep: true, staleTime: 60_000 },
  )
  const items = (q.data?.items ?? []) as unknown as Project[]
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search aria-hidden className="absolute start-2.5 top-2 size-4 text-dim" />
          <Input
            autoFocus
            type="search"
            className="ps-8!"
            aria-label={t('Search')}
            placeholder={t('Search')}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setOffset(0)
            }}
          />
        </div>
        {fit.length > 1 && (
          <Segmented
            label={t('Source')}
            value={source}
            onChange={(v) => {
              setSource(v)
              setOffset(0)
            }}
            options={fit.map((x) => ({ value: x.id, label: x.name }))}
          />
        )}
        <Checkbox
          label={t('Also show what does not fit my version')}
          checked={everything}
          onChange={(e) => {
            setAll(e.target.checked)
            setOffset(0)
          }}
        />
      </div>
      <div className="panel">
        <Load
          q={q}
          rows={8}
          empty={
            q.data &&
            !items.length && (
              <EmptyState
                title={t('Nothing found')}
                hint={everything ? undefined : t('Only what fits your version is shown.')}
              />
            )
          }
        >
          <ul className="rows">
            {items.map((p) => {
              const has = installed.some((x) => x.source === p.source && x.projectId === p.id)
              return (
                <li key={p.id} className="flex items-start gap-3 px-4 py-3">
                  <Icon src={p.icon} />
                  <button type="button" className="min-w-0 flex-1 text-start" onClick={() => setOpen(p)}>
                    <span className="font-medium">{p.name}</span>{' '}
                    <span className="text-sm text-dim">{p.author}</span>
                    <span className="line-clamp-2 text-dim">{p.description}</span>
                    <span className="text-sm text-dim">
                      {t('{n} downloads', { n: number(p.downloads) })} · {ago(p.updatedAt)}
                    </span>
                  </button>
                  {has ? (
                    <Tag>{t('installed')}</Tag>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => (kind === 'modpack' ? setOpen(p) : onInstall(p, null, kind!))}
                    >
                      {kind === 'modpack' ? t('Choose version') : t('Install')}
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
          {(offset > 0 || (q.data?.total ?? 0) > offset + items.length) && (
            <div className="flex items-center justify-center gap-3 border-t p-3">
              <Button size="sm" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 20))}>
                {t('Back')}
              </Button>
              <span className="text-sm text-dim">
                {t('{from} to {to} of {total}', {
                  from: offset + 1,
                  to: offset + items.length,
                  total: number(q.data?.total ?? 0),
                })}
              </span>
              <Button
                size="sm"
                disabled={(q.data?.total ?? 0) <= offset + items.length}
                onClick={() => setOffset(offset + 20)}
              >
                {t('Next')}
              </Button>
            </div>
          )}
        </Load>
      </div>
      {open && (
        <ProjectDialog
          p={open}
          kind={kind!}
          onClose={() => setOpen(null)}
          onInstall={(v) => {
            onInstall(open, v, kind!)
            setOpen(null)
          }}
        />
      )}
    </>
  )
}
function ProjectDialog({
  p,
  kind,
  onClose,
  onInstall,
}: {
  p: Project
  kind: Kind
  onClose: () => void
  onInstall: (version: string) => void
}) {
  const s = useServer()
  const [everything, setAll] = useState(false)
  const [notes, setNotes] = useState<string | null>(null)
  const q = useApi('/servers/{serverId}/minecraft/content/project', {
    ...at(s),
    query: { source: p.source, id: p.id, kind, ...(everything ? { all: true } : {}) } as any,
  })
  const versions = (q.data?.versions ?? []) as unknown as Version[]
  const full = q.data?.project as unknown as Project | undefined
  return (
    <Dialog open wide onClose={onClose} title={p.name} description={p.description}>
      <div className="grid gap-4">
        <a
          className="link inline-flex items-center gap-1 justify-self-start"
          href={p.url}
          target="_blank"
          rel="noreferrer"
        >
          {t('Open the project page')}
          <ExternalLink className="size-3.5" />
        </a>
        <section>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3>{t('Versions')}</h3>
            <Checkbox
              label={t('Also show what does not fit my version')}
              checked={everything}
              onChange={(e) => setAll(e.target.checked)}
            />
          </div>
          <div className="max-h-64 overflow-auto rounded-md border">
            <Load
              q={q}
              empty={
                q.data &&
                !versions.length && <p className="p-4 text-dim">{t('No version fits this server.')}</p>
              }
            >
              <ul className="rows">
                {versions.slice(0, 60).map((v) => (
                  <li key={v.id} className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 truncate">
                        {v.version}{' '}
                        <span className="text-sm text-dim">
                          {v.gameVersions.length > 3
                            ? `${v.gameVersions.at(-1)} – ${v.gameVersions[0]}`
                            : v.gameVersions.join(', ')}
                        </span>
                      </span>
                      {v.channel !== 'release' && <Badge tone="warn">{v.channel}</Badge>}
                      {v.changelog && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-expanded={notes === v.id}
                          onClick={() => setNotes(notes === v.id ? null : v.id)}
                        >
                          {t('Changes')}
                        </Button>
                      )}
                      <Button size="sm" onClick={() => onInstall(v.id)}>
                        {t('Install')}
                      </Button>
                    </div>
                    {notes === v.id && <Markdown className="mt-2 text-sm" text={v.changelog} />}
                  </li>
                ))}
              </ul>
            </Load>
          </div>
        </section>
        {full?.body ? <Markdown text={full.body} /> : q.isLoading && <Skeleton />}
      </div>
    </Dialog>
  )
}
/** Shows everything that comes along before anything is downloaded. */
export function Plan({
  kind,
  items,
  world,
  onClose,
}: {
  kind: Kind
  items: any[]
  world?: string
  onClose: () => void
}) {
  const s = useServer()
  const [extra, setExtra] = useState<any[]>([])
  const [risk, setRisk] = useState(false)
  const [plan, setPlan] = useState<any>(null)
  const load = useAction(async (x: any[]) =>
    setPlan(
      await api.post('/servers/{serverId}/minecraft/content/plan', {
        ...at(s),
        body: { kind: kind as 'plugin', items: [...items, ...x] },
      }),
    ),
  )
  useEffect(() => void load.run([]), [])
  const bad = plan?.items.filter((i: any) => !i.exact) ?? []
  const toggle = (o: any) => {
    const n = extra.some((e) => e.projectId === o.projectId)
      ? extra.filter((e) => e.projectId !== o.projectId)
      : [...extra, { source: o.source, projectId: o.projectId }]
    setExtra(n)
    void load.run(n)
  }
  return (
    <Dialog open wide onClose={onClose} title={t('This will be installed')}>
      {!plan ? (
        load.busy ? (
          <Skeleton rows={4} />
        ) : (
          <Note kind="bad">{t('The source did not answer. Try again later.')}</Note>
        )
      ) : (
        <Form
          submit={t('{n, plural, one {Install} other {Install # files}}', { n: plan.items.length })}
          cancel={onClose}
          disabled={!plan.items.length || load.busy || (bad.length > 0 && !risk)}
          onSubmit={async () => {
            const r = await api.post('/servers/{serverId}/minecraft/content/install', {
              ...at(s),
              body: {
                kind: kind as 'plugin',
                items: [...items, ...extra],
                ...(risk ? { allowIncompatible: true } : {}),
                ...(world ? { world } : {}),
              },
            })
            onClose()
            showJob(r.jobId)
          }}
        >
          <ul className="rows rounded-md border">
            {plan.items.map((i: any) => (
              <li key={i.projectId} className="flex items-center gap-3 px-3 py-2">
                <Icon src={i.icon} className="size-8" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{i.name}</span>
                  <span className="block text-sm text-dim">
                    {i.version.version}
                    {i.requiredBy ? ` · ${t('needed by {name}', { name: i.requiredBy })}` : ''}
                  </span>
                </span>
                {!i.exact && <Badge tone="warn">{t('Not made for your version')}</Badge>}
              </li>
            ))}
          </ul>
          {plan.missing.length > 0 && (
            <Note kind="warn" title={t('You have to add these yourself')}>
              <ul>
                {plan.missing.map((m: any) => (
                  <li key={m.name}>
                    {m.url ? (
                      <a className="link" href={m.url} target="_blank" rel="noreferrer">
                        {m.name}
                      </a>
                    ) : (
                      m.name
                    )}{' '}
                    ({t('needed by {name}', { name: m.requiredBy })})
                  </li>
                ))}
              </ul>
            </Note>
          )}
          {plan.conflicts.length > 0 && (
            <Note kind="bad" title={t('These do not work together')}>
              {plan.conflicts.map((c: any) => `${c.name} – ${c.with}`).join(', ')}
            </Note>
          )}
          {plan.optional.length > 0 && (
            <fieldset className="grid gap-1">
              <legend className="mb-1 text-dim">{t('Works well with')}</legend>
              {plan.optional.map((o: any) => (
                <Checkbox
                  key={o.projectId}
                  label={o.name}
                  checked={extra.some((e) => e.projectId === o.projectId)}
                  onChange={() => toggle(o)}
                />
              ))}
            </fieldset>
          )}
          {bad.length > 0 && (
            <Checkbox
              label={t('Install it anyway. The server might not start.')}
              checked={risk}
              onChange={(e) => setRisk(e.target.checked)}
            />
          )}
        </Form>
      )}
    </Dialog>
  )
}
// ── Software ──────────────────────────────────────────────────────────────────
const logos: Record<string, string> = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>('../../assets/software/*.webp', { eager: true, import: 'default' }),
  ).map(([k, v]) => [k.split('/').at(-1)!.replace('.webp', ''), v]),
)
/** Vanilla has no logo, so it gets the grass block of the game. Folia has none either, but its name means leaves. */
function SoftwareLogo({ id }: { id: string }) {
  const grass = useIcons(id === 'vanilla' ? ['grass_block'] : []).grass_block
  const src = logos[id] ?? grass
  return (
    <span className="grid size-11 flex-none place-items-center rounded-lg bg-raise">
      {src ? (
        <img
          src={src}
          alt=""
          className={clsx('size-8 rounded', id === 'vanilla' && '[image-rendering:pixelated]')}
        />
      ) : id === 'folia' ? (
        <Leaf aria-hidden className="size-7 text-ok" strokeWidth={1.75} />
      ) : (
        <Package aria-hidden className="size-6 text-dim" strokeWidth={1.75} />
      )}
    </span>
  )
}
const softwareText: Record<string, string> = {
  soulshale: msg('Written in Rust. Plays like Vanilla, fast and light on memory.'),
  vanilla: msg('The original server without plugins or mods'),
  paper: msg('Fast, with plugins. The best choice for most servers.'),
  purpur: msg('Paper with many more settings'),
  folia: msg('For very large servers. Many plugins do not work.'),
  fabric: msg('Light mod loader'),
  quilt: msg('Mod loader related to Fabric'),
  forge: msg('Mod loader with many large mods'),
  neoforge: msg('Newer branch of Forge'),
  velocity: msg('Proxy that connects several servers'),
}
export const Software = () => (
  <Tool name="software" title={t('Software')}>
    {(info) => <SoftwarePage info={info} />}
  </Tool>
)
function SoftwarePage({ info }: { info: any }) {
  const s = useServer()
  const list = useApi('/servers/{serverId}/minecraft/software', at(s), { staleTime: 3_600_000 })
  const updates = useApi('/servers/{serverId}/minecraft/updates', at(s), { staleTime: 300_000 })
  const [software, setSoftware] = useState<string>(info.software)
  const versions = useApi(
    '/servers/{serverId}/minecraft/software/{software}/versions',
    { path: { serverId: s.id, software } },
    { staleTime: 600_000 },
  )
  const [version, setVersion] = useState('')
  const [backup, setBackup] = useState(true)
  const v =
    version ||
    (software === info.software && versions.data?.includes(info.version)
      ? info.version
      : (versions.data?.[0] ?? ''))
  const [result, setResult] = useState<any>(null)
  const look = useAction(async () =>
    setResult(
      await api.post('/servers/{serverId}/minecraft/software/check', {
        ...at(s),
        body: { software: software as 'paper', version: v },
      }),
    ),
  )
  const u = (updates.data as any)?.software
  const warn = (w: any): string => {
    const p = w.params
    switch (w.code) {
      case 'world_downgrade':
        return t(
          'Your world was saved with {from}. Older versions often cannot open it and can damage it.',
          p,
        )
      case 'java_change':
        return t('Java changes from {from} to {to}. Airlink does this for you.', p)
      case 'content_type_change':
        return t(
          'Your {count, plural, one {installed file} other {# installed files}} will not work with the new software. They are moved to a separate folder.',
          p,
        )
      case 'world_layout':
        return t(
          'Nether and End are stored in a different place. The software moves them at the first start.',
        )
      case 'content_incompatible':
        return t('There is no matching version of: {names}', { names: p.names.join(', ') })
      case 'folia_plugins':
        return t('Only plugins that are made for Folia work.')
      case 'unstable_build':
        return t('Build {build} is not marked as stable yet.', p)
      default:
        return w.code
    }
  }
  const manage = s.can('server.content.manage')
  return (
    <div>
      <PageHeader
        title={t('Software')}
        description={t('{name} {version}, build {build}, Java {java}', {
          name: info.name,
          version: info.version,
          build: info.build ?? '–',
          java: info.java,
        })}
      />
      {(u?.latest || u?.build) && (
        <div className="mb-4">
          <Note
            title={
              u.latest
                ? t('Version {version} is available', { version: u.latest })
                : t('A newer build is available')
            }
            actions={
              manage && (
                <Button
                  size="sm"
                  onClick={() => {
                    setSoftware(info.software)
                    setVersion(u.latest ?? info.version)
                    setResult(null)
                  }}
                >
                  {t('Choose it')}
                </Button>
              )
            }
          />
        </div>
      )}
      <Load q={list}>
        <fieldset
          disabled={!manage}
          className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,270px),1fr))] gap-3"
        >
          <legend className="sr-only">{t('Software')}</legend>
          {list.data
            ?.filter((x) => (x.kind === 'proxy') === (info.kind === 'proxy') || x.id === info.software)
            .map((x) => (
              <label
                key={x.id}
                className={clsx(
                  'panel flex cursor-pointer items-start gap-3 px-3.5 py-3 transition-colors hover:border-ctl has-focus-visible:outline-2',
                  software === x.id && 'border-ink!',
                )}
              >
                <input
                  type="radio"
                  name="software"
                  className="sr-only"
                  checked={software === x.id}
                  onChange={() => {
                    setSoftware(x.id)
                    setVersion('')
                    setResult(null)
                  }}
                />
                <SoftwareLogo id={x.id} />
                <span className="min-w-0">
                  <span className="flex items-center gap-2 font-medium">
                    {x.name}
                    {x.id === info.software && <Tag>{t('current')}</Tag>}
                  </span>
                  <span className="block text-sm text-dim">{t(softwareText[x.id] ?? '')}</span>
                </span>
              </label>
            ))}
        </fieldset>
      </Load>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <Field label={t('Version')} className="w-56">
          <Select
            value={v}
            disabled={!versions.data || !manage}
            onChange={(e) => {
              setVersion(e.target.value)
              setResult(null)
            }}
          >
            {versions.data?.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </Select>
        </Field>
        {manage && (
          <Button variant="primary" busy={look.busy} disabled={!v} onClick={() => look.run()}>
            {t('Continue')}
          </Button>
        )}
      </div>
      {result && (
        <Dialog
          open
          onClose={() => setResult(null)}
          title={t('Change to {name} {version}', {
            name: list.data?.find((x) => x.id === software)?.name ?? software,
            version: v,
          })}
        >
          <Form
            submit={t('Change software')}
            danger={result.warnings.some((w: any) => w.code === 'world_downgrade')}
            cancel={() => setResult(null)}
            onSubmit={async () => {
              const r = await api.post('/servers/{serverId}/minecraft/software', {
                ...at(s),
                body: {
                  software: software as 'paper',
                  version: v,
                  ...(result.build?.build ? { build: String(result.build.build) } : {}),
                  backup,
                },
              })
              setResult(null)
              showJob(r.jobId)
            }}
          >
            {result.warnings.map((w: any) => (
              <Note
                key={w.code}
                kind={w.code === 'java_change' || w.code === 'world_layout' ? 'info' : 'warn'}
              >
                {warn(w)}
              </Note>
            ))}
            {!result.warnings.length && <p>{t('Everything you have installed fits.')}</p>}
            <Checkbox
              label={t('Create a backup first')}
              hint={backup ? undefined : t('Without a backup you cannot go back.')}
              checked={backup}
              onChange={(e) => setBackup(e.target.checked)}
            />
          </Form>
        </Dialog>
      )}
      <ModpackNote />
    </div>
  )
}
function ModpackNote() {
  const p = useMc().data?.modpack as any
  return p ? (
    <p className="mt-4 text-dim">
      {t('Installed modpack: {name} {version}', { name: p.name ?? '', version: p.version ?? '' })}
    </p>
  ) : null
}

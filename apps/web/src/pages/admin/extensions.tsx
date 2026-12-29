import { Settings, Shield, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { NumberInput } from '../../app/inputs.tsx'
import { Markdown } from '../../app/markdown.tsx'
import { permissionName } from '../../app/permissions.tsx'
import { label, loadLook, useMe } from '../../app/session.tsx'
import { api, type Result, raw, refresh, useApi } from '../../lib/api.ts'
import { ago, bytes } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { place } from '../../lib/place.ts'
import {
  Badge,
  Button,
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
  Panel,
  PasswordInput,
  Segmented,
  Select,
  Tag,
  Textarea,
  Toggle,
  toast,
  useAction,
  useDebounced,
} from '../../ui/core.tsx'

type Installed = Result<'/admin/extensions'>['items'][number]
type Pack = Result<'/admin/store'>['items'][number]
type Label = Parameters<typeof label>[0]
interface Setting {
  key: string
  type: 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'secret'
  label: Label
  help?: Label
  default?: string | number | boolean
  options?: { value: string; label: Label }[]
  required?: boolean
}
const kindName = (k: string) => ({ plugin: t('Plugin'), theme: t('Theme'), image: t('Egg') })[k] ?? k
/** What a plugin wants, in words. */
function right(p: string) {
  if (p === 'database') return t('Keep its own data in the database')
  if (p === 'http:*') return t('Contact any address on the internet')
  if (p.startsWith('http:')) return t('Contact {host}', { host: p.slice(5) })
  const daemon: Record<string, string> = {
    'daemon:files:read': t('Read the files of servers'),
    'daemon:files:write': t('Change the files of servers'),
    'daemon:stats:read': t('Read CPU, memory and disk use of servers'),
    'daemon:console:write': t('Send commands to servers'),
    'daemon:processes:read': t('See which programs run in servers'),
    'guard:server.start': t('Hold back the start of servers'),
    'guard:server.create': t('Refuse new servers'),
    'guard:server.delete': t('Refuse to delete servers'),
    'guard:vm.start': t('Hold back the start of virtual machines'),
    'guard:user.register': t('Refuse new accounts'),
  }
  return daemon[p] ?? permissionName(p)
}
const Rights = ({ l }: { l: string[] }) =>
  l.length ? (
    <ul className="list-disc ps-5">
      {l.map((p) => (
        <li key={p}>{right(p)}</li>
      ))}
    </ul>
  ) : (
    <p className="text-dim">{t('Nothing special.')}</p>
  )
const again = async () => {
  await refresh('/admin/extensions', '/admin/store', '/admin/images')
  await loadLook()
}

export function Extensions() {
  const p = new URLSearchParams(place.search)
  const [tab, setTab] = useState<'installed' | 'store'>(p.has('kind') ? 'store' : 'installed')
  const [grant, setGrant] = useState<{ id: string; name: string; permissions: string[] } | null>(null)
  const [sources, setSources] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const up = useAction(async (f: File) => {
    const r = await raw<Result<'/admin/extensions/upload', 'post'>>('/admin/extensions/upload', {
      method: 'POST',
      body: f,
      headers: { 'content-type': 'application/octet-stream' },
    })
    await again()
    after(r, f.name)
  })
  const after = (r: { id: string; kind: string; permissions: string[] }, name: string) => {
    if (r.kind === 'plugin') setGrant({ id: r.id, name, permissions: r.permissions })
    else toast(t('Installed.'))
  }
  return (
    <>
      <PageHeader
        title={t('Extensions')}
        description={t('Plugins add features, themes change the look.')}
        actions={
          <>
            <Segmented
              label={t('Show')}
              value={tab}
              onChange={setTab}
              options={[
                { value: 'installed', label: t('Installed') },
                { value: 'store', label: t('Store') },
              ]}
            />
            {tab === 'store' && <Button onClick={() => setSources(true)}>{t('Sources')}</Button>}
            <Button icon={<Upload className="size-4" />} busy={up.busy} onClick={() => file.current?.click()}>
              {t('Upload')}
            </Button>
            <input
              ref={file}
              type="file"
              accept=".tgz,.gz"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void up.run(f)
              }}
            />
          </>
        }
      />
      {tab === 'installed' ? (
        <InstalledList onGrant={setGrant} />
      ) : (
        <Store first={p.get('kind') ?? ''} onDone={after} />
      )}
      {grant && <Grant g={grant} onClose={() => setGrant(null)} />}
      {sources && <Sources onClose={() => setSources(false)} />}
    </>
  )
}
function InstalledList({
  onGrant,
}: {
  onGrant: (g: { id: string; name: string; permissions: string[] }) => void
}) {
  const me = useMe()
  const q = useApi('/admin/extensions')
  const [edit, setEdit] = useState<Installed | null>(null)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await again()
  })
  const plugins = q.data?.items.filter((x) => x.kind === 'plugin') ?? []
  const themes = q.data?.items.filter((x) => x.kind === 'theme') ?? []
  const theme = (id: string) => act.run(() => api.put('/admin/extensions/theme', { body: { id } }))
  const drop = async (x: Installed) => {
    if (
      !(await confirm({
        title: t('Remove {name}?', { name: x.name }),
        body:
          x.kind === 'plugin'
            ? t('Everything it saved is deleted too.')
            : t('The built-in look returns if it is in use.'),
        action: t('Remove'),
        danger: true,
      }))
    )
      return
    void act.run(() =>
      x.kind === 'plugin'
        ? api.delete('/admin/extensions/plugins/{plugin}', { path: { plugin: x.id } })
        : api.delete('/admin/extensions/themes/{theme}', { path: { theme: x.id } }),
    )
  }
  const look = (id: string) => {
    sessionStorage.setItem('airlink.preview', id)
    void loadLook()
  }
  return (
    <div className="grid gap-5">
      {q.data?.safeMode && (
        <Note kind="warn" title={t('Safe mode')}>
          {t('No plugin or theme is loaded. Run “airlink safe-mode off” on the machine to end it.')}
        </Note>
      )}
      <Panel flush title={t('Plugins')}>
        <Load
          q={q}
          empty={
            q.data &&
            !plugins.length && <EmptyState title={t('No plugins')} hint={t('Find some in the store.')} />
          }
        >
          <ul className="rows">
            {plugins.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <span className="min-w-0 flex-1 basis-64">
                  <span className="flex flex-wrap items-center gap-2 font-medium">
                    {x.name}
                    <span className="font-normal text-dim">{x.version}</span>
                    {x.enabled &&
                      (x.running ? (
                        <Badge tone="ok">{t('Running')}</Badge>
                      ) : (
                        <Badge tone="bad">{t('Not running')}</Badge>
                      ))}
                  </span>
                  <span className="block text-sm text-dim">
                    {x.disabledReason ? (
                      <span className="text-bad">
                        {t('Turned off: {reason}', { reason: x.disabledReason })}
                      </span>
                    ) : (
                      x.description
                    )}
                  </span>
                </span>
                <Toggle
                  label={<span className="sr-only">{t('{name} is on', { name: x.name })}</span>}
                  disabled={act.busy}
                  checked={x.enabled}
                  onChange={(on) => {
                    if (!on)
                      return void act.run(() =>
                        api.post('/admin/extensions/plugins/{plugin}/disable', { path: { plugin: x.id } }),
                      )
                    const permissions = (x.manifest as any).permissions as string[]
                    if (x.missing.length) onGrant({ id: x.id, name: x.name, permissions })
                    else
                      void act.run(() =>
                        api.post('/admin/extensions/plugins/{plugin}/enable', {
                          path: { plugin: x.id },
                          body: { permissions },
                        }),
                      )
                  }}
                />
                <Menu
                  label={t('Actions for {name}', { name: x.name })}
                  items={[
                    (x.manifest as any).settings?.length > 0 && {
                      icon: <Settings />,
                      label: t('Settings'),
                      onClick: () => setEdit(x),
                    },
                    {
                      icon: <Shield />,
                      label: t('Rights'),
                      onClick: () =>
                        onGrant({ id: x.id, name: x.name, permissions: (x.manifest as any).permissions }),
                    },
                    { label: t('Remove'), danger: true, icon: <Trash2 />, onClick: () => void drop(x) },
                  ]}
                />
              </li>
            ))}
          </ul>
        </Load>
      </Panel>
      <Panel flush title={t('Themes')}>
        <ul className="rows">
          {[
            { id: '', name: 'Airlink', version: '', description: t('The built-in look') } as Installed,
            ...themes,
          ].map((x) => {
            const on = q.data?.activeTheme === x.id
            return (
              <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <span className="min-w-0 flex-1 basis-64">
                  <span className="flex items-center gap-2 font-medium">
                    {x.name}
                    <span className="font-normal text-dim">{x.version}</span>
                  </span>
                  <span className="block text-sm text-dim">{x.description}</span>
                </span>
                {on ? (
                  <Badge tone="ok">{t('In use')}</Badge>
                ) : (
                  <>
                    {x.id && (
                      <Button size="sm" onClick={() => look(x.id)}>
                        {t('Preview')}
                      </Button>
                    )}
                    <Button size="sm" busy={act.busy} onClick={() => theme(x.id)}>
                      {t('Use for everyone')}
                    </Button>
                  </>
                )}
                {x.id && (
                  <Menu
                    label={t('Actions for {name}', { name: x.name })}
                    items={[
                      { label: t('Remove'), danger: true, icon: <Trash2 />, onClick: () => void drop(x) },
                    ]}
                  />
                )}
              </li>
            )
          })}
        </ul>
      </Panel>
      {edit && <PluginSettings x={edit} locale={me.locale} onClose={() => setEdit(null)} />}
    </div>
  )
}
function Grant({
  g,
  onClose,
}: {
  g: { id: string; name: string; permissions: string[] }
  onClose: () => void
}) {
  return (
    <Dialog open onClose={onClose} title={t('What {name} may do', { name: g.name })}>
      <Form
        submit={t('Allow and turn on')}
        cancel={onClose}
        onSubmit={async () => {
          await api.post('/admin/extensions/plugins/{plugin}/enable', {
            path: { plugin: g.id },
            body: { permissions: g.permissions },
          })
          await again()
          onClose()
        }}
      >
        <Rights l={g.permissions} />
        <Note>
          {t(
            'The interface part of a plugin runs in the browser of everyone who uses the panel. Only turn on plugins from people you trust.',
          )}
        </Note>
      </Form>
    </Dialog>
  )
}
function PluginSettings({ x, locale, onClose }: { x: Installed; locale: string; onClose: () => void }) {
  const l = (x.manifest as any).settings as Setting[]
  const [v, setV] = useState<Record<string, any>>(() =>
    Object.fromEntries(
      l.map((s) => [
        s.key,
        s.type === 'secret'
          ? ''
          : ((x.settings as any)[s.key] ?? s.default ?? (s.type === 'boolean' ? false : '')),
      ]),
    ),
  )
  const set = (k: string, y: unknown) => setV({ ...v, [k]: y })
  const old = x.settings as Record<string, unknown>
  return (
    <Dialog open wide onClose={onClose} title={t('Settings of {name}', { name: x.name })}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          await api.patch('/admin/extensions/plugins/{plugin}/settings', {
            path: { plugin: x.id },
            body: Object.fromEntries(
              Object.entries(v)
                .filter(([k, y]) => !(y === '' && l.find((s) => s.key === k)?.type === 'secret'))
                .map(([k, y]) => [k, y === '' ? null : y]),
            ),
          })
          await again()
          toast(t('Saved.'))
          onClose()
        }}
      >
        {l.map((s) =>
          s.type === 'boolean' ? (
            <Toggle
              key={s.key}
              label={label(s.label, locale)}
              hint={s.help && label(s.help, locale)}
              checked={!!v[s.key]}
              onChange={(y) => set(s.key, y)}
            />
          ) : (
            <Field
              key={s.key}
              label={label(s.label, locale)}
              optional={!s.required}
              hint={
                s.help
                  ? label(s.help, locale)
                  : s.type === 'secret' && old[s.key]
                    ? t('Empty keeps the current one.')
                    : undefined
              }
            >
              {s.type === 'number' ? (
                <NumberInput value={v[s.key] === '' ? null : v[s.key]} onChange={(y) => set(s.key, y)} />
              ) : s.type === 'select' ? (
                <Select
                  value={String(v[s.key])}
                  onChange={(e) => set(s.key, e.target.value)}
                  options={(s.options ?? []).map((o) => ({ value: o.value, label: label(o.label, locale) }))}
                />
              ) : s.type === 'textarea' ? (
                <Textarea rows={4} value={v[s.key]} onChange={(e) => set(s.key, e.target.value)} />
              ) : s.type === 'secret' ? (
                <PasswordInput
                  autoComplete="off"
                  value={v[s.key]}
                  onChange={(e) => set(s.key, e.target.value)}
                />
              ) : (
                <Input value={v[s.key]} onChange={(e) => set(s.key, e.target.value)} />
              )}
            </Field>
          ),
        )}
      </Form>
    </Dialog>
  )
}

// ── Store ─────────────────────────────────────────────────────────────────────
function Store({
  first,
  onDone,
}: {
  first: string
  onDone: (r: { id: string; kind: string; permissions: string[] }, name: string) => void
}) {
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState(first)
  const [open, setOpen] = useState<Pack | null>(null)
  const q = useApi(
    '/admin/store',
    { query: { search: useDebounced(search), kind: kind || undefined } } as any,
    { keep: true },
  )
  const l = q.data?.items ?? []
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-3">
        <Input
          type="search"
          className="w-64! max-sm:w-full!"
          aria-label={t('Search')}
          placeholder={t('Search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Segmented
          label={t('Kind')}
          value={kind}
          onChange={setKind}
          options={[
            { value: '', label: t('Everything') },
            { value: 'plugin', label: t('Plugins') },
            { value: 'theme', label: t('Themes') },
            { value: 'image', label: t('Eggs') },
          ]}
        />
      </div>
      {q.data?.errors.map((e) => (
        <div key={e.registry} className="mb-3">
          <Note kind="warn" title={t('{name} does not answer', { name: e.registry })}>
            {e.message}
          </Note>
        </div>
      ))}
      <Load
        q={q}
        empty={
          !l.length && (
            <div className="panel">
              <EmptyState title={t('Nothing found')} />
            </div>
          )
        }
      >
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3">
          {l.map((x) => (
            <li key={`${x.registry.id}${x.id}`}>
              <button
                type="button"
                className="panel flex h-full w-full flex-col gap-1.5 p-4 text-start hover:border-ctl"
                onClick={() => setOpen(x)}
              >
                <span className="flex w-full items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium">{x.name}</span>
                  <Tag>{kindName(x.kind)}</Tag>
                </span>
                <span className="line-clamp-3 flex-1 text-sm text-dim">{x.description}</span>
                <span className="mt-1 flex w-full items-center gap-2 text-sm text-dim">
                  <span className="flex-1">{x.author}</span>
                  {x.updateAvailable ? (
                    <Badge tone="info">{t('Update')}</Badge>
                  ) : x.installed ? (
                    <Badge tone="ok">{t('Installed')}</Badge>
                  ) : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Load>
      {open && <Package x={open} onClose={() => setOpen(null)} onDone={onDone} />}
    </div>
  )
}
interface Version {
  version: string
  size: number
  compatible: boolean
  changelog: string
  airlink: string
  permissions: string[]
  publishedAt?: string
}
function Package({
  x,
  onClose,
  onDone,
}: {
  x: Pack
  onClose: () => void
  onDone: (r: { id: string; kind: string; permissions: string[] }, name: string) => void
}) {
  const versions = x.versions as Version[]
  const [version, setVersion] = useState(x.latest ?? versions[0]?.version ?? '')
  const v = versions.find((y) => y.version === version)
  const act = useAction(async () => {
    const r = await api.post('/admin/store/install', {
      body: { registryId: x.registry.id, id: x.id, version },
    })
    await again()
    onClose()
    onDone(r, x.name)
  })
  const shot = (s: string) =>
    /^https?:/.test(s) ? s : `/api/v1/admin/store/${x.registry.id}/file?path=${encodeURIComponent(s)}`
  return (
    <Dialog open wide onClose={onClose} title={x.name} description={x.description}>
      <div className="grid gap-4">
        {x.screenshots.length > 0 && (
          <div className="flex gap-3 overflow-x-auto pb-1">
            {x.screenshots.map((s) => (
              <img
                key={s}
                src={shot(s)}
                alt={t('Screenshot of {name}', { name: x.name })}
                className="h-56 rounded-md border"
                loading="lazy"
              />
            ))}
          </div>
        )}
        <p className="text-dim">
          {[kindName(x.kind), x.author, v && bytes(v.size), t('from {name}', { name: x.registry.name })]
            .filter(Boolean)
            .join(' · ')}
          {x.homepage && (
            <>
              {' '}
              ·{' '}
              <a className="link" href={x.homepage} target="_blank" rel="noreferrer">
                {t('Website')}
              </a>
            </>
          )}
          {x.registry.reportUrl && (
            <>
              {' '}
              ·{' '}
              <a className="link" href={x.registry.reportUrl} target="_blank" rel="noreferrer">
                {t('Report')}
              </a>
            </>
          )}
        </p>
        {!x.registry.official && (
          <Note kind="warn">
            {x.registry.signed
              ? t('This comes from a source you added. Its list is signed.')
              : t('This comes from a source you added, and its list is not signed.')}
          </Note>
        )}
        <Field label={t('Version')}>
          <Select
            value={version}
            onChange={(e) => setVersion(e.target.value)}
            options={versions.map((y) => ({
              value: y.version,
              label: y.compatible
                ? y.version
                : t('{version} (does not fit this Airlink)', { version: y.version }),
            }))}
          />
        </Field>
        {v?.changelog && <Markdown text={v.changelog} />}
        {x.kind === 'plugin' && v && (
          <div>
            <h3 className="mb-1 font-medium">{t('What it may do')}</h3>
            <Rights l={v.permissions} />
          </div>
        )}
        <div className="flex items-center justify-end gap-3">
          {x.installed && (
            <span className="me-auto text-dim">
              {t('Version {version} is installed', { version: x.installed })}
            </span>
          )}
          <Button onClick={onClose}>{t('Close')}</Button>
          <Button
            variant="primary"
            busy={act.busy}
            disabled={!v?.compatible || x.installed === version}
            onClick={() => act.run()}
          >
            {x.installed ? t('Update') : t('Install')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
function Sources({ onClose }: { onClose: () => void }) {
  const q = useApi('/admin/registries')
  const [f, setF] = useState({ name: '', url: '', publicKey: '' })
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/registries', '/admin/store')
  })
  return (
    <Dialog open wide onClose={onClose} title={t('Sources of the store')}>
      <div className="grid gap-5">
        <Load q={q}>
          <ul className="rows rounded-md border">
            {q.data?.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-medium">
                    {r.name}
                    {r.official && <Tag>{t('official')}</Tag>}
                    {r.publicKey && <Tag>{t('signed')}</Tag>}
                  </span>
                  <span className="block truncate text-sm text-dim">
                    {r.error ? (
                      <span className="text-bad">{r.error}</span>
                    ) : (
                      [
                        t('{n, plural, one {# package} other {# packages}}', { n: r.packages }),
                        r.fetchedAt && ago(r.fetchedAt),
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    )}
                  </span>
                </span>
                <Toggle
                  label={<span className="sr-only">{t('{name} is on', { name: r.name })}</span>}
                  checked={r.enabled}
                  onChange={(enabled) =>
                    void act.run(() =>
                      api.patch('/admin/registries/{registryId}', {
                        path: { registryId: r.id },
                        body: { enabled },
                      }),
                    )
                  }
                />
                {!r.official && (
                  <Menu
                    label={t('Actions for {name}', { name: r.name })}
                    items={[
                      {
                        label: t('Remove'),
                        danger: true,
                        icon: <Trash2 />,
                        onClick: () =>
                          void act.run(() =>
                            api.delete('/admin/registries/{registryId}', { path: { registryId: r.id } }),
                          ),
                      },
                    ]}
                  />
                )}
              </li>
            ))}
          </ul>
        </Load>
        <Form
          submit={t('Add source')}
          onSubmit={async () => {
            const r = await api.post('/admin/registries', {
              body: { name: f.name, url: f.url, publicKey: f.publicKey || null },
            })
            await refresh('/admin/registries', '/admin/store')
            setF({ name: '', url: '', publicKey: '' })
            if (r.error) toast(r.error, { bad: true })
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Name')} name="name">
              <Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </Field>
            <Field label={t('Address')} name="url" hint={t('Of the file index.json')}>
              <Input
                type="url"
                required
                value={f.url}
                onChange={(e) => setF({ ...f, url: e.target.value })}
              />
            </Field>
          </div>
          <Field
            label={t('Public key')}
            name="publicKey"
            optional
            hint={t('Ed25519. With it, Airlink refuses a list that someone else changed.')}
          >
            <Input
              className="font-mono text-sm"
              value={f.publicKey}
              onChange={(e) => setF({ ...f, publicKey: e.target.value })}
            />
          </Field>
        </Form>
      </div>
    </Dialog>
  )
}

import { useNavigate } from '@tanstack/react-router'
import { ArrowDown, ArrowUp, ChevronRight, Download, ExternalLink, Share2, Trash2, X } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'
import { ImagePick } from '../../app/image-pick.tsx'
import { NumberInput } from '../../app/inputs.tsx'
import { showJob } from '../../app/jobs.tsx'
import { power } from '../../app/servers.tsx'
import { pickFiles, upload } from '../../app/uploads.tsx'
import { popEditor } from '../../app/windows.tsx'
import { ApiError, api, type Result, refresh, useApi } from '../../lib/api.ts'
import { ago, bytes, number } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { image } from '../../lib/image.ts'
import { colors, legacy, mini, type Part } from '../../lib/motd.ts'
import { choices, common, properties } from '../../lib/properties.ts'
import {
  Badge,
  Button,
  Checkbox,
  Code,
  clsx,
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
  Panel,
  Select,
  Tag,
  Textarea,
  Toggle,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'
import { Finder, Plan, Tool, useMc } from './minecraft.tsx'

const mc = '/servers/{serverId}/minecraft'
const word = (s: string) =>
  s
    .replaceAll(/[-_.]/g, ' ')
    .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase())

// ── Worlds, datapacks, resource packs ─────────────────────────────────────────
/** Opens a file in the editor: in its own window where that is possible. */
function OpenText({ path }: { path: string }) {
  const s = useServer()
  const go = useNavigate()
  return (
    <Button
      onClick={() => {
        if (!popEditor(s.shortId, path))
          void go({ to: `/servers/${s.shortId}/files`, search: { file: path } as any })
      }}
    >
      {t('Open as text')}
    </Button>
  )
}
interface Pack {
  file: string
  enabled: boolean
  description: string
  problem: string | null
  size: number
}
export function Datapacks() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/minecraft/datapacks', at(s))
  const content = useApi('/servers/{serverId}/minecraft/content', at(s))
  const [find, setFind] = useState(false)
  const [plan, setPlan] = useState<any>(null)
  const manage = s.can('server.content.manage')
  const items = (q.data?.items ?? []) as unknown as Pack[]
  const on = items.filter((x) => x.enabled).map((x) => x.file)
  const save = useAction(async (enabled: string[]) => {
    await api.put('/servers/{serverId}/minecraft/datapacks', {
      ...at(s),
      body: { world: q.data!.world, enabled },
    })
    await refresh(`${mc}/datapacks`)
  })
  const swap = (i: number, d: number) => {
    const n = [...on]
    const [x] = n.splice(i, 1)
    n.splice(i + d, 0, x!)
    void save.run(n)
  }
  const send = async () => {
    const f = await pickFiles(false)
    if (f.length) {
      upload(s.id, `${q.data!.world}/datapacks`, f)
      toast(t('The list updates when the upload is done.'))
    }
  }
  if (find && content.data)
    return (
      <>
        <PageHeader
          title={t('Find datapacks')}
          actions={<Button onClick={() => setFind(false)}>{t('Back')}</Button>}
        />
        <Finder
          sources={content.data.sources}
          kinds={['datapack']}
          installed={content.data.items as any}
          onInstall={(p, v) =>
            setPlan({
              kind: 'datapack',
              world: q.data?.world,
              items: [{ source: p.source as 'modrinth', projectId: p.id, ...(v ? { versionId: v } : {}) }],
            })
          }
        />
        {plan && (
          <Plan
            {...plan}
            onClose={() => {
              setPlan(null)
              void refresh(`${mc}/datapacks`)
            }}
          />
        )}
      </>
    )
  return (
    <>
      <PageHeader
        title={t('Datapacks')}
        description={
          q.data &&
          t('In {world}. If packs change the same thing, the upper one wins.', { world: q.data.world })
        }
        actions={
          manage && (
            <>
              <Button onClick={send}>{t('Upload')}</Button>
              <Button variant="primary" onClick={() => setFind(true)}>
                {t('Find new')}
              </Button>
            </>
          )
        }
      />
      <div className="panel">
        <Load q={q} empty={q.data && !items.length && <EmptyState title={t('No datapacks')} />}>
          <ul className="rows">
            {items.map((x, i) => (
              <li key={x.file} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{x.file}</span>
                  <span className="block truncate text-sm text-dim">
                    {x.problem ? (
                      <span className="text-bad">
                        {x.problem === 'mcmeta_missing'
                          ? t('pack.mcmeta is missing. The pack might be inside another folder.')
                          : t('pack.mcmeta is not valid.')}
                      </span>
                    ) : (
                      x.description
                    )}
                  </span>
                </span>
                {manage && x.enabled && (
                  <span className="flex">
                    {i > 0 && (
                      <IconButton
                        label={t('Move up')}
                        icon={<ArrowUp className="size-4" />}
                        onClick={() => swap(i, -1)}
                      />
                    )}
                    {i < on.length - 1 && (
                      <IconButton
                        label={t('Move down')}
                        icon={<ArrowDown className="size-4" />}
                        onClick={() => swap(i, 1)}
                      />
                    )}
                  </span>
                )}
                <Toggle
                  label={<span className="sr-only">{t('{name} is on', { name: x.file })}</span>}
                  checked={x.enabled}
                  disabled={!manage || save.busy || !!x.problem}
                  onChange={(v) => void save.run(v ? [x.file, ...on] : on.filter((y) => y !== x.file))}
                />
                {manage && (
                  <IconButton
                    label={t('Remove {name}', { name: x.file })}
                    icon={<Trash2 className="size-4" />}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: t('Remove {name}?', { name: x.file }),
                          body: t('It goes to the recycle bin.'),
                          action: t('Remove'),
                          danger: true,
                        })
                      ) {
                        await api
                          .delete('/servers/{serverId}/minecraft/datapacks/{file}', {
                            path: { serverId: s.id, file: x.file },
                            query: { world: q.data!.world },
                          })
                          .catch((e) => toast(e.message, { bad: true }))
                        await refresh(`${mc}/datapacks`)
                      }
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        </Load>
      </div>
    </>
  )
}
export function ResourcePacks() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/minecraft/resourcepacks', at(s))
  const [merge, setMerge] = useState(false)
  const [store, setStore] = useState(false)
  const [offer, setOffer] = useState<{ id: string; name: string } | null>(null)
  const manage = s.can('server.content.manage')
  const d = q.data as any
  const act = useAction(async (fn: () => Promise<any>) => {
    const r = await fn()
    await refresh(`${mc}/resourcepacks`)
    if (r?.restart) toast(t('It applies after a restart.'))
  })
  const send = async () => {
    const f = await pickFiles(false)
    if (f.length) {
      upload(s.id, 'resourcepacks', f)
      toast(t('When the upload is done, add the pack below.'))
    }
  }
  return (
    <>
      <PageHeader
        title={t('Resource packs')}
        description={t('Airlink hosts the pack, so players download it when they join.')}
        actions={
          manage && (
            <>
              <Button onClick={send}>{t('Upload')}</Button>
              <Button variant={store ? 'default' : 'primary'} onClick={() => setStore(!store)}>
                {store ? t('Back to my packs') : t('Find new')}
              </Button>
              <Button disabled={!d || !(d.found.length + d.hosted.length)} onClick={() => setMerge(true)}>
                {t('Add or merge')}
              </Button>
            </>
          )
        }
      />
      {store && (
        <Finder
          sources={[{ id: 'modrinth', name: 'Modrinth', kinds: ['resourcepack'] }]}
          kinds={['resourcepack']}
          installed={[]}
          onInstall={(p, v) =>
            void act.run(async () => {
              const r = await api.post('/servers/{serverId}/minecraft/resourcepacks/store', {
                ...at(s),
                body: { source: p.source as 'modrinth', projectId: p.id, ...(v ? { versionId: v } : {}) },
              })
              setStore(false)
              showJob(r.jobId)
            })
          }
        />
      )}
      <div className={clsx('panel', store && 'hidden')}>
        <Load
          q={q}
          empty={
            d &&
            !d.hosted.length &&
            !d.current.url && (
              <EmptyState
                title={t('No resource pack')}
                hint={t(
                  'Upload one or more packs. Airlink can merge them into one, also those of ItemsAdder, Oraxen and Nexo.',
                )}
              />
            )
          }
        >
          <ul className="rows">
            {d?.current.url && !d.hosted.some((h: any) => h.active) && (
              <li className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <span className="min-w-0 flex-1 truncate">{d.current.url}</span>
                <Badge tone="ok">{t('In use')}</Badge>
              </li>
            )}
            {d?.hosted.map((h: any) => (
              <li key={h.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{h.name}</span>
                  <span className="text-sm text-dim">
                    {bytes(h.size)} · {ago(h.createdAt)}
                  </span>
                </span>
                {h.active && <Badge tone="ok">{t('In use')}</Badge>}
                {manage && (
                  <Menu
                    items={[
                      !h.active && {
                        icon: <Share2 />,
                        label: t('Offer to players'),
                        onClick: () => setOffer(h),
                      },
                      h.active && {
                        icon: <X />,
                        label: t('Stop offering it'),
                        onClick: () =>
                          void act.run(() =>
                            api.post('/servers/{serverId}/minecraft/resourcepacks/apply', {
                              ...at(s),
                              body: { id: null },
                            }),
                          ),
                      },
                      { icon: <Download />, label: t('Download'), href: h.url },
                      {
                        label: t('Delete'),
                        danger: true,
                        icon: <Trash2 />,
                        disabled: h.active,
                        onClick: async () => {
                          if (
                            await confirm({
                              title: t('Delete {name}?', { name: h.name }),
                              body: t('This cannot be undone.'),
                              action: t('Delete'),
                              danger: true,
                            })
                          )
                            void act.run(() =>
                              api.delete('/servers/{serverId}/minecraft/resourcepacks/{fileId}', {
                                path: { serverId: s.id, fileId: h.id },
                              }),
                            )
                        },
                      },
                    ]}
                  />
                )}
              </li>
            ))}
          </ul>
        </Load>
      </div>
      {merge && d && <Merge found={d.found} hosted={d.hosted} onClose={() => setMerge(false)} />}
      {offer && <Offer p={offer} current={d.current} onClose={() => setOffer(null)} run={act.run} />}
    </>
  )
}
function Offer({
  p,
  current,
  onClose,
  run,
}: {
  p: { id: string; name: string }
  current: any
  onClose: () => void
  run: (fn: () => Promise<any>) => Promise<unknown>
}) {
  const s = useServer()
  const [required, setRequired] = useState<boolean>(current.required)
  const [prompt, setPrompt] = useState('')
  return (
    <Dialog open onClose={onClose} title={t('Offer {name} to players', { name: p.name })}>
      <Form
        submit={t('Offer')}
        cancel={onClose}
        onSubmit={async () => {
          await run(() =>
            api.post('/servers/{serverId}/minecraft/resourcepacks/apply', {
              ...at(s),
              body: { id: p.id, required, ...(prompt ? { prompt } : {}) },
            }),
          )
          onClose()
        }}
      >
        <Checkbox
          label={t('Players must accept it')}
          hint={t('Who declines cannot join.')}
          checked={required}
          onChange={(e) => setRequired(e.target.checked)}
        />
        <Field label={t('Message')} optional>
          <Input value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </Field>
      </Form>
    </Dialog>
  )
}
function Merge({
  found,
  hosted,
  onClose,
}: {
  found: { path: string; name: string; size: number }[]
  hosted: { id: string; name: string }[]
  onClose: () => void
}) {
  const s = useServer()
  const all = [
    ...found.map((f) => ({
      key: f.path,
      name: f.name,
      source: { path: f.path } as { path: string } | { id: string },
    })),
    ...hosted.map((h) => ({ key: h.id, name: h.name, source: { id: h.id } })),
  ]
  const [l, setL] = useState<string[]>(all.length === 1 ? [all[0]!.key] : [])
  const [name, setName] = useState('')
  const [choose, setChoose] = useState<Record<string, number>>({})
  const [r, setR] = useState<Result<`/servers/{serverId}/minecraft/resourcepacks/merge`, 'post'> | null>(null)
  const send = (preview: boolean) =>
    api.post('/servers/{serverId}/minecraft/resourcepacks/merge', {
      ...at(s),
      body: {
        name:
          name ||
          l
            .map((k) => all.find((x) => x.key === k)!.name)
            .join(' + ')
            .slice(0, 100),
        sources: l.map((k) => all.find((x) => x.key === k)!.source),
        choose,
        preview,
      },
    })
  const flip = (k: string) => {
    setL(l.includes(k) ? l.filter((x) => x !== k) : [...l, k])
    setR(null)
    setChoose({})
  }
  const move = (i: number, d: number) => {
    const n = [...l]
    const [x] = n.splice(i, 1)
    n.splice(i + d, 0, x!)
    setL(n)
    setR(null)
    setChoose({})
  }
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={t('Add or merge packs')}
      description={t(
        'If packs contain the same file, the upper pack wins. Models and texts are combined where possible.',
      )}
    >
      <Form
        submit={r || l.length === 1 ? t('Create pack') : t('Check')}
        cancel={onClose}
        disabled={!l.length}
        onSubmit={async () => {
          if (!r && l.length > 1) return setR(await send(true))
          await send(false)
          await refresh(`${mc}/resourcepacks`)
          toast(t('The pack is ready. You can offer it to players now.'))
          onClose()
        }}
      >
        <ul className="rows rounded-md border">
          {[...l, ...all.map((x) => x.key).filter((k) => !l.includes(k))].map((k) => {
            const i = l.indexOf(k)
            return (
              <li key={k} className="flex items-center gap-2 px-3 py-1.5">
                <Checkbox
                  className="flex-1"
                  label={all.find((x) => x.key === k)!.name}
                  checked={i >= 0}
                  onChange={() => flip(k)}
                />
                {i > 0 && (
                  <IconButton
                    size="sm"
                    label={t('Move up')}
                    icon={<ArrowUp className="size-4" />}
                    onClick={() => move(i, -1)}
                  />
                )}
                {i >= 0 && i < l.length - 1 && (
                  <IconButton
                    size="sm"
                    label={t('Move down')}
                    icon={<ArrowDown className="size-4" />}
                    onClick={() => move(i, 1)}
                  />
                )}
              </li>
            )
          })}
        </ul>
        <Field label={t('Name')} optional>
          <Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Field>
        {r && (
          <>
            <Note kind={r.conflicts.length ? 'warn' : 'ok'}>
              {t(
                '{files} files, {merged} combined, {n, plural, =0 {no conflicts} one {# conflict} other {# conflicts}}',
                { files: number(r.files), merged: number(r.merged.length), n: r.conflicts.length },
              )}
            </Note>
            {r.conflicts.length > 0 && (
              <ul className="rows max-h-64 overflow-auto rounded-md border">
                {r.conflicts.slice(0, 200).map((c) => (
                  <li key={c.path} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                    <span className="min-w-0 flex-1 truncate font-mono text-sm" title={c.path}>
                      {c.path}
                    </span>
                    <Select
                      aria-label={t('Which pack wins for {file}', { file: c.path })}
                      className="w-44"
                      value={String(choose[c.path] ?? c.sources[0])}
                      onChange={(e) => setChoose({ ...choose, [c.path]: Number(e.target.value) })}
                      options={c.sources.map((x) => ({
                        value: String(x),
                        label: all.find((y) => y.key === l[x])?.name ?? String(x),
                      }))}
                    />
                  </li>
                ))}
              </ul>
            )}
            {r.warnings.length > 0 && (
              <Note kind="warn">
                {t('These files are not valid and are copied as they are: {list}', {
                  list: r.warnings
                    .slice(0, 10)
                    .map((w) => w.path)
                    .join(', '),
                })}
              </Note>
            )}
          </>
        )}
      </Form>
    </Dialog>
  )
}

// ── Game settings ─────────────────────────────────────────────────────────────
type Value = string | number | boolean | null | (string | number | boolean)[]
interface FieldRow {
  path: string[]
  value: Value
  comment: string
}
export const GameSettings = () => (
  <Tool name="configs" title={t('Game settings')}>
    {(info) => <Settings proxy={info.kind === 'proxy'} />}
  </Tool>
)
function Settings({ proxy }: { proxy: boolean }) {
  const s = useServer()
  const list = useApi('/servers/{serverId}/minecraft/configs', at(s))
  const m = useMc().data?.tools ?? {}
  const [path, setPath] = useState('')
  const p = path || list.data?.[0]?.path
  return (
    <>
      <PageHeader title={t('Game settings')} actions={p && <OpenText path={p} />} />
      <Load
        q={list}
        empty={
          list.data &&
          !list.data.length && (
            <EmptyState
              title={t('No config files yet')}
              hint={t('Start the server once, so it creates them.')}
            />
          )
        }
      >
        {list.data && list.data.length > 1 && (
          <div className="my-4 flex flex-wrap items-center gap-2">
            <Select
              aria-label={t('Config file')}
              className="w-72"
              value={p}
              onChange={(e) => setPath(e.target.value)}
              options={list.data.map((c) => ({
                value: c.path,
                label: `${c.name} (${c.path.split('/').at(-1)})`,
              }))}
            />
          </div>
        )}
        {p && <Config key={p} path={p} proxy={proxy} />}
      </Load>
      {m.motd && p && (proxy ? !p.includes('/') : p === 'server.properties') && (
        <div className="mt-5">
          <Motd />
        </div>
      )}
    </>
  )
}
function Config({ path }: { path: string; proxy: boolean }) {
  const s = useServer()
  const q = useApi('/servers/{serverId}/minecraft/config', { ...at(s), query: { path } })
  const [edit, setEdit] = useState<Record<string, Value>>({})
  const [find, setFind] = useState('')
  const [all, setAll] = useState(false)
  const props = path === 'server.properties'
  const write = s.can('server.files.write')
  const rows = (q.data?.fields ?? []) as FieldRow[]
  const key = (r: FieldRow) => r.path.join('\u0000')
  const shown = rows.filter((r) =>
    find
      ? `${r.path.join(' ')} ${properties[r.path[0]!]?.[0] ? t(properties[r.path[0]!]![0]) : ''}`
          .toLowerCase()
          .includes(find.toLowerCase())
      : !props || all || common.includes(r.path[0]!),
  )
  if (props && !all && !find) shown.sort((a, b) => common.indexOf(a.path[0]!) - common.indexOf(b.path[0]!))
  const groups = Map.groupBy(shown, (r) => r.path.slice(0, -1).join(' › '))
  const n = Object.keys(edit).length
  return (
    <Load q={q} rows={8}>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input
          type="search"
          className="w-64! max-sm:w-full!"
          aria-label={t('Search settings')}
          placeholder={t('Search settings')}
          value={find}
          onChange={(e) => setFind(e.target.value)}
        />
        {props && <Checkbox label={t('Show all')} checked={all} onChange={(e) => setAll(e.target.checked)} />}
      </div>
      <Form
        disabled={!n || !write}
        submit={
          write
            ? n
              ? t('{n, plural, one {Save # change} other {Save # changes}}', { n })
              : t('Save')
            : undefined
        }
        onSubmit={async () => {
          try {
            const r = await api.patch('/servers/{serverId}/minecraft/config', {
              ...at(s),
              body: {
                path,
                ...(q.data!.etag ? { etag: q.data!.etag } : {}),
                changes: Object.entries(edit).map(([k, value]) => ({ path: k.split('\u0000'), value })),
              } as any,
            })
            setEdit({})
            await refresh(`${mc}/config`, `files:${s.id}`)
            toast(
              r.restart ? t('Saved. It applies after a restart.') : t('Saved.'),
              r.restart && s.can('server.power.restart')
                ? { action: { label: t('Restart now'), run: () => void power(s.id, 'restart') } }
                : {},
            )
          } catch (e) {
            if (e instanceof ApiError && e.code === 'file_changed') await refresh(`${mc}/config`)
            throw e
          }
        }}
      >
        <div className="panel">
          <div className="rows">
            {[...groups].map(([g, l]) => (
              <section key={g} className="px-4 py-3">
                {g && (
                  <h3 className="mb-2 flex items-center gap-1 text-dim">
                    <ChevronRight className="size-4" />
                    {g}
                  </h3>
                )}
                {/* Switches are lower than fields, so mixing them leaves holes. */}
                {[
                  l.filter((r) => typeof r.value !== 'boolean'),
                  l.filter((r) => typeof r.value === 'boolean'),
                ]
                  .filter((x) => x.length)
                  .map((x, i) => (
                    <div key={i} className="grid gap-x-8 gap-y-4 not-first:mt-5 lg:grid-cols-2">
                      {x.map((r) => (
                        <One
                          key={key(r)}
                          r={r}
                          props={props}
                          disabled={!write}
                          value={key(r) in edit ? edit[key(r)]! : r.value}
                          onChange={(v) => {
                            const n = { ...edit }
                            if (JSON.stringify(v) === JSON.stringify(r.value)) delete n[key(r)]
                            else n[key(r)] = v
                            setEdit(n)
                          }}
                        />
                      ))}
                    </div>
                  ))}
              </section>
            ))}
            {!shown.length && <EmptyState title={t('Nothing found')} />}
          </div>
        </div>
      </Form>
    </Load>
  )
}
function One({
  r,
  value,
  onChange,
  props,
  disabled,
}: {
  r: FieldRow
  value: Value
  onChange: (v: Value) => void
  props: boolean
  disabled: boolean
}) {
  const k = r.path.at(-1)!
  const known = props ? properties[k] : undefined
  const label = known ? t(known[0]) : word(k)
  const hint: ReactNode = (
    <>
      {known?.[1] ? (
        t(known[1])
      ) : !props && r.comment ? (
        <span className="line-clamp-3 whitespace-pre-line" title={r.comment}>
          {r.comment}
        </span>
      ) : null}
      {known && <code className="font-mono text-xs"> {k}</code>}
    </>
  )
  const locked = disabled || (props && (k === 'server-port' || k === 'server-ip'))
  const plain = Array.isArray(r.value) && r.value.every((x) => typeof x !== 'object')
  if (typeof r.value === 'boolean')
    return <Toggle label={label} hint={hint} checked={value === true} disabled={locked} onChange={onChange} />
  if (choices[k]?.includes(String(r.value)))
    return (
      <Field label={label} hint={hint}>
        <Select
          value={String(value)}
          disabled={locked}
          onChange={(e) => onChange(e.target.value)}
          options={choices[k].map((x) => ({ value: x, label: word(x) }))}
        />
      </Field>
    )
  if (typeof r.value === 'number')
    return (
      <Field label={label} hint={hint}>
        <NumberInput step="any" value={value as number} disabled={locked} onChange={onChange} />
      </Field>
    )
  if (Array.isArray(r.value))
    return (
      <Field
        label={label}
        hint={
          plain ? (
            <>
              {t('One entry per line')} {hint}
            </>
          ) : (
            t('Edit this as text.')
          )
        }
      >
        <Textarea
          rows={Math.min(6, r.value.length + 1)}
          className="font-mono text-sm"
          disabled={locked || !plain}
          value={plain ? (value as string[]).join('\n') : JSON.stringify(r.value)}
          onChange={(e) => {
            const nums =
              (r.value as unknown[]).length > 0 && (r.value as unknown[]).every((x) => typeof x === 'number')
            onChange(
              e.target.value === ''
                ? []
                : e.target.value
                    .split('\n')
                    .map((x) => (nums && x !== '' && !Number.isNaN(Number(x)) ? Number(x) : x)),
            )
          }}
        />
      </Field>
    )
  return (
    <Field label={label} hint={hint}>
      <Input
        value={value === null ? '' : String(value)}
        disabled={locked}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  )
}
const Preview = ({ parts, icon, name }: { parts: Part[]; icon: ReactNode; name: string }) => (
  <div className="flex gap-3 rounded-md bg-[#1d1812] p-3 font-mono text-[15px] text-[#aaa]">
    {icon}
    <div className="min-w-0 flex-1">
      <div className="flex justify-between text-white">
        <span className="truncate">{name}</span>
        <span>0/20</span>
      </div>
      <div className="whitespace-pre-wrap">
        {parts.map((p, i) => (
          <span
            key={i}
            style={{
              color: p.color,
              fontWeight: p.bold ? 700 : undefined,
              fontStyle: p.italic ? 'italic' : undefined,
              textDecoration:
                [p.underline && 'underline', p.strike && 'line-through'].filter(Boolean).join(' ') ||
                undefined,
            }}
          >
            {p.text}
          </span>
        ))}
      </div>
    </div>
  </div>
)
function Motd() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/minecraft/motd', at(s))
  return (
    <Panel title={t('Server list')}>
      <Load q={q}>{q.data && <MotdForm key={q.data.motd + (q.data.icon?.length ?? 0)} d={q.data} />}</Load>
    </Panel>
  )
}
function MotdForm({ d }: { d: { motd: string; format: 'legacy' | 'minimessage'; icon: string | null } }) {
  const s = useServer()
  const box = useRef<HTMLTextAreaElement>(null)
  const start = d.motd.replaceAll('\\n', '\n')
  const [motd, setMotd] = useState(start)
  const [icon, setIcon] = useState(d.icon)
  const write = s.can('server.files.write')
  const wrap = (a: string, b = '') => {
    const e = box.current!
    const [x, y] = [e.selectionStart, e.selectionEnd]
    setMotd(motd.slice(0, x) + a + motd.slice(x, y) + b + motd.slice(y))
    requestAnimationFrame(() => {
      e.focus()
      e.setSelectionRange(x + a.length, y + a.length)
    })
  }
  const old = d.format === 'legacy'
  return (
    <Form
      submit={write ? t('Save') : undefined}
      disabled={motd === start && icon === d.icon}
      onSubmit={async () => {
        const r = await api.put('/servers/{serverId}/minecraft/motd', {
          ...at(s),
          body: { ...(motd !== start ? { motd } : {}), ...(icon !== d.icon ? { icon } : {}) },
        })
        await refresh(`${mc}/motd`, `${mc}/config`)
        toast(r.restart ? t('Saved. It applies after a restart.') : t('Saved.'))
      }}
    >
      <Preview
        parts={old ? legacy(motd) : mini(motd)}
        name={s.name}
        icon={
          <ImagePick
            label={t('Change icon')}
            value={icon}
            store="none"
            type="image/png"
            size={[64, 64]}
            disabled={!write}
            onChange={(x) => setIcon(x || null)}
            className="size-16 rounded-none! border-0!"
            imageClass="[image-rendering:pixelated]"
          >
            <img
              src={image.url('/minecraft/default-icon')}
              alt=""
              className="size-16 [image-rendering:pixelated]"
            />
          </ImagePick>
        }
      />
      {write && (
        <>
          <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label={t('Colors')}>
            {Object.entries(colors).map(([c, [name, hex]]) => (
              <button
                key={c}
                type="button"
                title={word(name)}
                aria-label={word(name)}
                className="size-6 rounded border"
                style={{ background: hex }}
                onClick={() => (old ? wrap(`\u00a7${c}`) : wrap(`<${name}>`, `</${name}>`))}
              />
            ))}
            <span className="w-2" />
            {(
              [
                ['l', 'bold', 'B', 'font-bold'],
                ['o', 'italic', 'I', 'italic'],
                ['n', 'underlined', 'U', 'underline'],
                ['m', 'strikethrough', 'S', 'line-through'],
              ] as const
            ).map(([c, tag, label, cls]) => (
              <Button
                key={c}
                size="sm"
                className={clsx(cls, 'min-w-8')}
                aria-label={word(tag)}
                onClick={() => (old ? wrap(`\u00a7${c}`) : wrap(`<${tag}>`, `</${tag}>`))}
              >
                {label}
              </Button>
            ))}
            {old && (
              <Button size="sm" onClick={() => wrap('\u00a7r')}>
                {t('Reset style')}
              </Button>
            )}
          </div>
          <Textarea
            ref={box}
            rows={2}
            aria-label={t('Message in the server list')}
            className="font-mono"
            value={motd}
            onChange={(e) => setMotd(e.target.value.split('\n').slice(0, 2).join('\n'))}
          />
          <p className="text-sm text-dim">{t('Click the picture to change it.')}</p>
        </>
      )}
    </Form>
  )
}

// ── Performance ───────────────────────────────────────────────────────────────
export const Performance = () => (
  <Tool name="performance" title={t('Performance')}>
    {(info) => <Perf proxy={info.kind === 'proxy'} />}
  </Tool>
)
function Perf({ proxy }: { proxy: boolean }) {
  const s = useServer()
  const q = useApi('/servers/{serverId}/minecraft/performance', at(s), { refetchInterval: 15_000 })
  const [url, setUrl] = useState('')
  const [seconds, setSeconds] = useState(30)
  const d = q.data as any
  const spark = useAction(async () =>
    setUrl(
      (await api.post('/servers/{serverId}/minecraft/performance/spark', { ...at(s), body: { seconds } }))
        .url,
    ),
  )
  const preset = useAction(async (id: string) => {
    const r = await api.post('/servers/{serverId}/minecraft/performance/preset', {
      ...at(s),
      body: { preset: id as 'aikar' },
    })
    await refresh('/servers/{serverId}')
    toast(r.restart ? t('Saved. It applies after a restart.') : t('Saved.'))
  })
  const names: Record<string, [string, string]> = {
    aikar: [t('Aikar’s flags'), t('Steady for most servers. Uses the G1 garbage collector.')],
    zgc: ['ZGC', t('Shortest pauses. Needs Java 21 and at least 8 GiB of memory to pay off.')],
    velocity: [t('Flags for Velocity'), t('Recommended by the Velocity team.')],
    default: [t('Flags of the egg'), t('What was set before.')],
  }
  const tps = d?.tps?.[0]
  const tone = tps === undefined ? '' : tps >= 19 ? 'text-ok' : tps >= 15 ? 'text-warn' : 'text-bad'
  const tip =
    tps === undefined
      ? ''
      : tps >= 19
        ? t('The server keeps up. 20 is the maximum.')
        : t(
            'The server is too slow. Record a profile to see what takes the time, and lower the simulation distance.',
          )
  return (
    <div className="grid gap-5">
      <PageHeader
        title={t('Performance')}
        actions={!proxy && <LinkButton to={`/servers/${s.shortId}`}>{t('CPU and memory')}</LinkButton>}
      />
      <Load q={q}>
        {d && (
          <>
            {!proxy && (
              <Panel title={t('Ticks per second')}>
                {d.tps ? (
                  <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
                    <div>
                      <span className={clsx('text-4xl font-semibold tabular-nums', tone)}>
                        {number(d.tps[0], 1)}
                      </span>
                      <p className="text-dim">{tip}</p>
                    </div>
                    {d.tps.length > 1 && (
                      <dl className="flex gap-6 text-sm">
                        {d.tps.slice(1, 4).map((x: number, i: number) => (
                          <div key={i}>
                            <dt className="text-dim">{[t('5 minutes'), t('15 minutes')][i]}</dt>
                            <dd className="text-base tabular-nums">{number(x, 1)}</dd>
                          </div>
                        ))}
                        {d.mspt && (
                          <div>
                            <dt className="text-dim">{t('Time per tick')}</dt>
                            <dd className="text-base tabular-nums">
                              {t('{n} ms', { n: number(d.mspt[0], 1) })}
                            </dd>
                          </div>
                        )}
                        {d.mspt?.[2] !== undefined && (
                          <div>
                            <dt className="text-dim">{t('Longest tick')}</dt>
                            <dd className="text-base tabular-nums">
                              {t('{n} ms', { n: number(d.mspt[2], 1) })}
                            </dd>
                          </div>
                        )}
                      </dl>
                    )}
                  </div>
                ) : (
                  <p className="text-dim">
                    {d.running
                      ? t('This software does not report ticks per second. Install spark to see them.')
                      : t('The server is not running.')}
                  </p>
                )}
              </Panel>
            )}
            <Panel
              title={t('What takes the time?')}
              description={t(
                'Records a profile with spark. The result is uploaded to spark.lucko.me, where everyone with the link can read it.',
              )}
            >
              {d.spark ? (
                <div className="grid gap-3">
                  <div className="flex flex-wrap items-end gap-3">
                    <Field label={t('Seconds')} className="w-28">
                      <NumberInput min={15} max={120} value={seconds} onChange={setSeconds} />
                    </Field>
                    <Button
                      busy={spark.busy}
                      disabled={!d.running || !s.can('server.console.send')}
                      onClick={() => spark.run()}
                    >
                      {spark.busy ? t('Recording…') : t('Record profile')}
                    </Button>
                  </div>
                  {url && (
                    <Note kind="ok">
                      <a
                        className="link inline-flex items-center gap-1"
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {url}
                        <ExternalLink className="size-3.5" />
                      </a>
                    </Note>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-dim">{t('spark is not installed.')}</span>
                  <LinkButton to={`/servers/${s.shortId}/content`}>{t('Plugins and mods')}</LinkButton>
                </div>
              )}
            </Panel>
            <Panel title={t('Java flags')} flush>
              <ul className="rows">
                {d.presets.map((p: any) => (
                  <li key={p.id} className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="min-w-0 flex-1 basis-60">
                        <span className="flex items-center gap-2 font-medium">
                          {names[p.id]?.[0] ?? p.id}
                          {p.recommended && <Tag>{t('recommended')}</Tag>}
                        </span>
                        <span className="text-dim">{names[p.id]?.[1]}</span>
                      </span>
                      {p.active ? (
                        <Badge tone="ok">{t('In use')}</Badge>
                      ) : (
                        <Button
                          disabled={!s.can('server.startup.update')}
                          busy={preset.busy}
                          onClick={() => preset.run(p.id)}
                        >
                          {t('Use')}
                        </Button>
                      )}
                    </div>
                    {p.args && (
                      <details className="mt-1 text-sm">
                        <summary className="text-dim">{t('Show flags')}</summary>
                        <div className="mt-2">
                          <Code>{p.args}</Code>
                        </div>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          </>
        )}
      </Load>
    </div>
  )
}

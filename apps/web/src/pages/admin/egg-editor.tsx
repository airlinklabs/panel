import type { ImageSpec } from '@airlink/schemas'
import { lintImage } from '@airlink/schemas/lint'
import { parseRules } from '@airlink/schemas/rules'
import { useNavigate, useParams } from '@tanstack/react-router'
import { ArrowDown, ArrowUp, CircleAlert, Download, Play, Plus, Server, TriangleAlert, X } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { ImagePick } from '../../app/image-pick.tsx'
import {
  LimitFields,
  type Limits,
  Lines,
  startLimits,
  type Variable,
  VariableField,
} from '../../app/inputs.tsx'
import { showJob } from '../../app/jobs.tsx'
import { useCan } from '../../app/session.tsx'
import { api, type Result, refresh, useApi } from '../../lib/api.ts'
import { issueText } from '../../lib/egg-issues.ts'
import { dateTime } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { CodeBox } from '../../ui/code.tsx'
import {
  Button,
  Checkbox,
  confirm,
  Dialog,
  Field,
  Form,
  IconButton,
  Input,
  Load,
  Menu,
  Note,
  PageHeader,
  Segmented,
  Select,
  Tag,
  Textarea,
  toast,
  useAction,
} from '../../ui/core.tsx'

type Section = 'general' | 'runtime' | 'variables' | 'configs' | 'install' | 'advanced' | 'code'
type Doc = Result<'/admin/images/{imageId}'>
const move = <T,>(l: T[], i: number, d: number) => {
  const n = [...l]
  const [x] = n.splice(i, 1)
  n.splice(i + d, 0, x!)
  return n
}
const put = <T,>(l: T[], i: number, p: Partial<T>) => l.map((x, k) => (k === i ? { ...x, ...p } : x))
const drop = <T,>(l: T[], i: number) => l.filter((_, k) => k !== i)
const ruleText = (r: { name: string; args: string[] }[]) =>
  r.map((x) => (x.args.length ? `${x.name}:${x.args.join(',')}` : x.name)).join('|')
const sectionOf = (at: string): Section =>
  /^(name|author|description|tags)/.test(at)
    ? 'general'
    : /^(startup|images|stop|done|config\.(startup|stop))/.test(at)
      ? 'runtime'
      : at.startsWith('variables')
        ? 'variables'
        : at.startsWith('config')
          ? 'configs'
          : at.startsWith('install')
            ? 'install'
            : 'advanced'

export default function EggEditor() {
  const { image: id } = useParams({ strict: false }) as { image: string }
  const q = useApi('/admin/images/{imageId}', { path: { imageId: id } })
  return <Load q={q}>{q.data && <Editor key={q.data.version} d={q.data} />}</Load>
}
function Editor({ d }: { d: Doc }) {
  const can = useCan()
  const write = can('admin.images.manage')
  const go = useNavigate()
  const start = d.spec as ImageSpec
  const [s, setS] = useState<ImageSpec>(start)
  const [url, setUrl] = useState(d.updateUrl ?? '')
  const [tab, setTab] = useState<Section>('general')
  const [test, setTest] = useState(false)
  const [apply, setApply] = useState(false)
  const set = (p: Partial<ImageSpec>) => setS((x) => ({ ...x, ...p }))
  const dirty = JSON.stringify(s) !== JSON.stringify(start) || url !== (d.updateUrl ?? '')
  const issues = useMemo(() => lintImage(s), [s])
  const errors = issues.filter((i) => i.level === 'error').length
  const save = useAction(async () => {
    await api.put('/admin/images/{imageId}', {
      path: { imageId: d.id },
      body: { spec: s, updateUrl: url || null },
    })
    await refresh('/admin/images', '/servers/images')
    toast(
      d.servers.length
        ? t('Saved as a new version. Existing servers keep theirs until you move them.')
        : t('Saved.'),
    )
  })
  useEffect(() => {
    const f = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault()
    }
    addEventListener('beforeunload', f)
    return () => removeEventListener('beforeunload', f)
  }, [dirty])
  const count = (x: Section) => issues.filter((i) => sectionOf(i.at) === x).length
  const tabs: [Section, string][] = [
    ['general', t('General')],
    ['runtime', t('Start and stop')],
    ['variables', t('Settings')],
    ['configs', t('Config files')],
    ['install', t('Installation')],
    ['advanced', t('More')],
    ['code', t('Code')],
  ]
  const old = d.servers.filter((x) => x.version < d.version)
  return (
    <>
      <PageHeader
        title={s.name || t('Egg')}
        description={t('Version {n}', { n: d.version })}
        actions={
          <>
            <Button
              onClick={async () => {
                if (
                  !dirty ||
                  (await confirm({
                    title: t('Leave without saving?'),
                    body: t('Your changes are lost.'),
                    action: t('Leave'),
                    danger: true,
                  }))
                )
                  void go({ to: '/admin/images' })
              }}
            >
              {t('All eggs')}
            </Button>
            {write && (
              <Button icon={<Play className="size-4" />} disabled={errors > 0} onClick={() => setTest(true)}>
                {t('Test')}
              </Button>
            )}
            <Menu
              items={[
                { icon: <Download />, label: t('Export'), href: `/api/v1/admin/images/${d.id}/export` },
                d.servers.length > 0 && {
                  icon: <Server />,
                  label: t('Servers and versions'),
                  onClick: () => setApply(true),
                },
              ]}
            />
            {write && (
              <Button
                variant="primary"
                busy={save.busy}
                disabled={!dirty || errors > 0}
                onClick={() => save.run()}
              >
                {t('Save')}
              </Button>
            )}
          </>
        }
      />
      {old.length > 0 && (
        <div className="mb-4">
          <Note
            actions={
              write && (
                <Button size="sm" onClick={() => setApply(true)}>
                  {t('Choose servers')}
                </Button>
              )
            }
          >
            {t('{n, plural, one {# server uses} other {# servers use}} an older version.', { n: old.length })}
          </Note>
        </div>
      )}
      <div className="mb-4 overflow-x-auto">
        <Segmented
          label={t('Section')}
          value={tab}
          onChange={setTab}
          options={tabs.map(([value, l]) => ({
            value,
            label: (
              <>
                {l}
                {value !== 'code' && count(value) > 0 && (
                  <span className="ms-1.5 rounded bg-raise px-1 text-xs text-dim">{count(value)}</span>
                )}
              </>
            ),
          }))}
        />
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
        <fieldset disabled={!write} className="min-w-0">
          <Part tab={tab} s={s} set={set} setAll={setS} url={url} setUrl={setUrl} write={write} />
          {tab === 'general' && <Background d={d} write={write} />}
        </fieldset>
        <aside className="panel p-4">
          <h2 className="mb-2">{t('Check')}</h2>
          {issues.length ? (
            <ul className="grid gap-2">
              {issues.map((i, k) => (
                <li key={k}>
                  <button
                    type="button"
                    className="flex items-start gap-2 text-start"
                    onClick={() => setTab(sectionOf(i.at))}
                  >
                    {i.level === 'error' ? (
                      <CircleAlert aria-label={t('Error')} className="mt-0.5 size-4 flex-none text-bad" />
                    ) : (
                      <TriangleAlert
                        aria-label={t('Warning')}
                        className="mt-0.5 size-4 flex-none text-warn"
                      />
                    )}
                    <span>{issueText(i)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-dim">{t('No problems found.')}</p>
          )}
        </aside>
      </div>
      {test && <Test d={d} s={s} onClose={() => setTest(false)} />}
      {apply && <Apply d={d} write={write} onClose={() => setApply(false)} />}
    </>
  )
}
/** Saved at once: it is not part of the versions. */
function Background({ d, write }: { d: Doc; write: boolean }) {
  return (
    <div className="mt-4">
      <Card title={t('Background of server cards')}>
        <p className="-mt-2 text-dim">
          {t('Every server with this egg shows it on the dashboard. A server can have its own.')}
        </p>
        <ImagePick
          label={t('Change background')}
          value={d.background || null}
          size={[960, 360]}
          link
          disabled={!write}
          onChange={async (background) => {
            await api.patch('/admin/images/{imageId}', { path: { imageId: d.id }, body: { background } })
            await refresh('/admin/images', '/servers')
            toast(t('Saved.'))
          }}
          className="h-32 w-full max-w-sm"
        />
      </Card>
    </div>
  )
}
const Card = ({ title, children, tools }: { title: ReactNode; children: ReactNode; tools?: ReactNode }) => (
  <section className="panel grid gap-4 p-4">
    <div className="flex items-center gap-2">
      <h2 className="min-w-0 flex-1 truncate">{title}</h2>
      {tools}
    </div>
    {children}
  </section>
)
const Tools = ({
  i,
  n,
  onMove,
  onDrop,
}: {
  i: number
  n: number
  onMove?: (d: number) => void
  onDrop: () => void
}) => (
  <span className="flex">
    {onMove && i > 0 && (
      <IconButton
        size="sm"
        label={t('Move up')}
        icon={<ArrowUp className="size-4" />}
        onClick={() => onMove(-1)}
      />
    )}
    {onMove && i < n - 1 && (
      <IconButton
        size="sm"
        label={t('Move down')}
        icon={<ArrowDown className="size-4" />}
        onClick={() => onMove(1)}
      />
    )}
    <IconButton size="sm" label={t('Remove')} icon={<X className="size-4" />} onClick={onDrop} />
  </span>
)
function Part({
  tab,
  s,
  set,
  setAll,
  url,
  setUrl,
  write,
}: {
  tab: Section
  s: ImageSpec
  set: (p: Partial<ImageSpec>) => void
  setAll: (s: ImageSpec) => void
  url: string
  setUrl: (s: string) => void
  write: boolean
}) {
  const mono = 'font-mono text-sm'
  if (tab === 'general')
    return (
      <Card title={t('General')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')}>
            <Input required value={s.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t('Author')} optional>
            <Input value={s.author} onChange={(e) => set({ author: e.target.value })} />
          </Field>
        </div>
        <Field label={t('Description')} optional>
          <Textarea rows={3} value={s.description} onChange={(e) => set({ description: e.target.value })} />
        </Field>
        <Field label={t('Tags')} optional hint={t('Separated by commas')}>
          <Input
            value={s.tags.join(', ')}
            onChange={(e) => set({ tags: e.target.value.split(',').map((x) => x.trimStart()) })}
            onBlur={() => set({ tags: s.tags.map((x) => x.trim()).filter(Boolean) })}
          />
        </Field>
        <Field
          label={t('Address for updates')}
          optional
          hint={t('Airlink compares with this file when you look for an update.')}
        >
          <Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
      </Card>
    )
  if (tab === 'runtime')
    return (
      <div className="grid gap-4">
        <Card title={t('Start command')}>
          <Textarea
            aria-label={t('Start command')}
            rows={3}
            spellCheck={false}
            className={mono}
            value={s.startup}
            onChange={(e) => set({ startup: e.target.value })}
          />
          <div className="flex flex-wrap gap-1.5">
            <span className="text-sm text-dim">{t('Insert')}</span>
            {['SERVER_MEMORY', 'SERVER_PORT', ...s.variables.map((v) => v.key)].map((k) => (
              <button
                key={k}
                type="button"
                className="rounded border px-1.5 font-mono text-xs hover:bg-raise"
                onClick={() => set({ startup: `${s.startup}${s.startup.endsWith(' ') ? '' : ' '}{{${k}}}` })}
              >
                {k}
              </button>
            ))}
          </div>
        </Card>
        <Card
          title={t('Container images')}
          tools={
            <Button
              size="sm"
              icon={<Plus className="size-4" />}
              onClick={() => set({ images: [...s.images, { name: '', ref: '' }] })}
            >
              {t('Add')}
            </Button>
          }
        >
          <p className="text-dim">{t('The first one is used unless someone chooses another.')}</p>
          {s.images.map((x, i) => (
            <div key={i} className="flex gap-2">
              <Input
                aria-label={t('Name')}
                className="w-40!"
                placeholder="Java 25"
                value={x.name}
                onChange={(e) => set({ images: put(s.images, i, { name: e.target.value }) })}
              />
              <Input
                aria-label={t('Image')}
                className={mono}
                placeholder="ghcr.io/…:java_25"
                value={x.ref}
                onChange={(e) => set({ images: put(s.images, i, { ref: e.target.value }) })}
              />
              {s.images.length > 1 && (
                <Tools
                  i={i}
                  n={s.images.length}
                  onMove={(d) => set({ images: move(s.images, i, d) })}
                  onDrop={() => set({ images: drop(s.images, i) })}
                />
              )}
            </div>
          ))}
        </Card>
        <Card title={t('Ready and stop')}>
          <Field
            label={t('The server is ready when a line contains')}
            hint={t('One text per line. Start with regex: for a regular expression.')}
          >
            <Lines mono rows={2} value={s.done} onChange={(done) => set({ done })} />
          </Field>
          <Checkbox
            label={t('Ignore colors when reading lines')}
            checked={s.stripAnsi}
            onChange={(e) => set({ stripAnsi: e.target.checked })}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Stop with')}>
              <Select
                value={s.stop.type}
                onChange={(e) =>
                  set({
                    stop: {
                      type: e.target.value as 'signal',
                      value: e.target.value === 'signal' ? 'SIGTERM' : 'stop',
                    },
                  })
                }
                options={[
                  { value: 'command', label: t('Console command') },
                  { value: 'signal', label: t('Signal') },
                ]}
              />
            </Field>
            <Field label={s.stop.type === 'signal' ? t('Signal') : t('Command')}>
              {s.stop.type === 'signal' ? (
                <Select
                  value={s.stop.value}
                  onChange={(e) => set({ stop: { ...s.stop, value: e.target.value } })}
                >
                  {[...new Set([s.stop.value, 'SIGTERM', 'SIGINT', 'SIGQUIT', 'SIGHUP', 'SIGKILL'])].map(
                    (x) => (
                      <option key={x}>{x}</option>
                    ),
                  )}
                </Select>
              ) : (
                <Input
                  className={mono}
                  value={s.stop.value}
                  onChange={(e) => set({ stop: { ...s.stop, value: e.target.value } })}
                />
              )}
            </Field>
          </div>
        </Card>
      </div>
    )
  if (tab === 'variables')
    return (
      <div className="grid gap-4">
        {s.variables.map((v, i) => (
          <Card
            key={i}
            title={
              <>
                {v.name || t('New setting')}{' '}
                <code className="font-mono text-sm font-normal text-dim">{v.key}</code>
              </>
            }
            tools={
              <Tools
                i={i}
                n={s.variables.length}
                onMove={(d) => set({ variables: move(s.variables, i, d) })}
                onDrop={() => set({ variables: drop(s.variables, i) })}
              />
            }
          >
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={t('Name')}>
                <Input
                  value={v.name}
                  onChange={(e) => set({ variables: put(s.variables, i, { name: e.target.value }) })}
                />
              </Field>
              <Field label={t('Variable')}>
                <Input
                  className={mono}
                  value={v.key}
                  pattern="[A-Za-z_][A-Za-z0-9_]*"
                  onChange={(e) =>
                    set({ variables: put(s.variables, i, { key: e.target.value.replaceAll(/[^\w]/g, '_') }) })
                  }
                />
              </Field>
              <Field label={t('Default')}>
                <Input
                  className={mono}
                  value={v.default}
                  onChange={(e) => set({ variables: put(s.variables, i, { default: e.target.value }) })}
                />
              </Field>
            </div>
            <Field label={t('Description')} optional>
              <Input
                value={v.description}
                onChange={(e) => set({ variables: put(s.variables, i, { description: e.target.value }) })}
              />
            </Field>
            <Rules value={v.rules} onChange={(rules) => set({ variables: put(s.variables, i, { rules }) })} />
            <div className="flex flex-wrap gap-6">
              <Checkbox
                label={t('People can see it')}
                checked={v.viewable}
                onChange={(e) =>
                  set({
                    variables: put(s.variables, i, {
                      viewable: e.target.checked,
                      ...(e.target.checked ? {} : { editable: false }),
                    }),
                  })
                }
              />
              <Checkbox
                label={t('People can change it')}
                checked={v.editable}
                onChange={(e) =>
                  set({
                    variables: put(s.variables, i, {
                      editable: e.target.checked,
                      ...(e.target.checked ? { viewable: true } : {}),
                    }),
                  })
                }
              />
            </div>
          </Card>
        ))}
        <Button
          className="justify-self-start"
          icon={<Plus className="size-4" />}
          onClick={() =>
            set({
              variables: [
                ...s.variables,
                {
                  key: `SETTING_${s.variables.length + 1}`,
                  name: '',
                  description: '',
                  default: '',
                  viewable: true,
                  editable: true,
                  rules: [],
                },
              ],
            })
          }
        >
          {t('Add setting')}
        </Button>
      </div>
    )
  if (tab === 'configs')
    return (
      <div className="grid gap-4">
        <p className="text-dim">
          {t('Airlink writes these values before every start. Everything else in the files stays.')}
        </p>
        {s.configs.map((c, i) => (
          <Card
            key={i}
            title={<code className="font-mono text-sm">{c.file || t('New file')}</code>}
            tools={<Tools i={i} n={s.configs.length} onDrop={() => set({ configs: drop(s.configs, i) })} />}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('File')}>
                <Input
                  className={mono}
                  value={c.file}
                  placeholder="server.properties"
                  onChange={(e) => set({ configs: put(s.configs, i, { file: e.target.value }) })}
                />
              </Field>
              <Field label={t('Format')}>
                <Select
                  value={c.parser}
                  onChange={(e) => set({ configs: put(s.configs, i, { parser: e.target.value as 'json' }) })}
                  options={['properties', 'yaml', 'json', 'ini', 'toml', 'xml', 'file'].map((x) => ({
                    value: x,
                    label: x === 'file' ? t('Lines of text') : x,
                  }))}
                />
              </Field>
            </div>
            <div className="grid gap-2">
              <div className="grid grid-cols-[1fr_1fr_auto] gap-2 text-sm text-dim">
                <span>{c.parser === 'file' ? t('Line starts with') : t('Setting')}</span>
                <span>{t('Value')}</span>
                <span className="w-8" />
              </div>
              {c.edits.map((e, k) => (
                <div key={k} className="grid grid-cols-[1fr_1fr_auto] gap-2">
                  <Input
                    aria-label={t('Setting')}
                    className={mono}
                    value={e.match}
                    onChange={(x) =>
                      set({
                        configs: put(s.configs, i, { edits: put(c.edits, k, { match: x.target.value }) }),
                      })
                    }
                  />
                  <Input
                    aria-label={t('Value')}
                    className={mono}
                    value={typeof e.value === 'string' ? e.value : JSON.stringify(e.value)}
                    onChange={(x) => {
                      let value: unknown = x.target.value
                      if (typeof e.value !== 'string')
                        try {
                          value = JSON.parse(x.target.value)
                        } catch {
                          /* keep as text */
                        }
                      set({ configs: put(s.configs, i, { edits: put(c.edits, k, { value }) }) })
                    }}
                  />
                  <Tools
                    i={k}
                    n={c.edits.length}
                    onDrop={() => set({ configs: put(s.configs, i, { edits: drop(c.edits, k) }) })}
                  />
                </div>
              ))}
              <Button
                size="sm"
                className="justify-self-start"
                onClick={() =>
                  set({ configs: put(s.configs, i, { edits: [...c.edits, { match: '', value: '' }] }) })
                }
              >
                {t('Add value')}
              </Button>
            </div>
          </Card>
        ))}
        <Button
          className="justify-self-start"
          icon={<Plus className="size-4" />}
          onClick={() =>
            set({
              configs: [...s.configs, { file: '', parser: 'properties', edits: [{ match: '', value: '' }] }],
            })
          }
        >
          {t('Add file')}
        </Button>
      </div>
    )
  if (tab === 'install') {
    const x = s.install
    return (
      <Card
        title={t('Installation')}
        tools={
          <Checkbox
            label={t('Run a script')}
            checked={!!x}
            onChange={(e) =>
              set({
                install: e.target.checked
                  ? {
                      image: 'debian:stable-slim',
                      entrypoint: 'bash',
                      script: '#!/bin/bash\ncd /mnt/server\n',
                    }
                  : null,
              })
            }
          />
        }
      >
        {x ? (
          <>
            <p className="text-dim">
              {t(
                'Runs once in its own container. Files in /mnt/server become the files of the server. The settings are available as environment variables.',
              )}
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('Container image')}>
                <Input
                  className={mono}
                  value={x.image}
                  onChange={(e) => set({ install: { ...x, image: e.target.value } })}
                />
              </Field>
              <Field label={t('Run with')}>
                <Input
                  className={mono}
                  value={x.entrypoint}
                  onChange={(e) => set({ install: { ...x, entrypoint: e.target.value } })}
                />
              </Field>
            </div>
            <CodeBox
              name="install.sh"
              className="h-[28rem]"
              readOnly={!write}
              value={x.script}
              onChange={(script) => set({ install: { ...x, script } })}
            />
          </>
        ) : (
          <p className="text-dim">{t('New servers start with an empty folder.')}</p>
        )}
      </Card>
    )
  }
  if (tab === 'advanced')
    return (
      <div className="grid gap-4">
        <Card
          title={t('Extra ports')}
          tools={
            <Button
              size="sm"
              icon={<Plus className="size-4" />}
              onClick={() => set({ ports: [...s.ports, { name: '' }] })}
            >
              {t('Add')}
            </Button>
          }
        >
          <p className="text-dim">{t('Every new server gets these ports in addition to its main port.')}</p>
          {s.ports.map((p, i) => (
            <div key={i} className="flex gap-2">
              <Input
                aria-label={t('What is this port for?')}
                placeholder={t('For example: query')}
                value={p.name}
                onChange={(e) => set({ ports: put(s.ports, i, { name: e.target.value }) })}
              />
              <Select
                aria-label={t('Write the port to')}
                value={p.variable ?? ''}
                onChange={(e) =>
                  set({
                    ports: s.ports.map((y, k) =>
                      k === i ? { name: y.name, ...(e.target.value ? { variable: e.target.value } : {}) } : y,
                    ),
                  })
                }
                options={[
                  { value: '', label: t('no setting') },
                  ...s.variables.map((v) => ({ value: v.key, label: v.key })),
                ]}
              />
              <Tools i={i} n={s.ports.length} onDrop={() => set({ ports: drop(s.ports, i) })} />
            </div>
          ))}
        </Card>
        <Card title={t('Files')}>
          <Field label={t('Files nobody may open or change')} optional hint={t('One pattern per line')}>
            <Lines mono value={s.fileDenylist} onChange={(fileDenylist) => set({ fileDenylist })} />
          </Field>
        </Card>
        <Card
          title={t('Backups')}
          tools={
            <Checkbox
              label={t('Prepare the server')}
              checked={!!s.backupHooks}
              onChange={(e) => {
                const { backupHooks: _, ...r } = s
                setAll(
                  e.target.checked
                    ? {
                        ...r,
                        backupHooks: {
                          before: ['save-off', 'save-all flush'],
                          waitFor: 'Saved the game',
                          after: ['save-on'],
                        },
                      }
                    : r,
                )
              }}
            />
          }
        >
          {s.backupHooks ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={t('Commands before')}>
                <Lines
                  mono
                  value={s.backupHooks.before}
                  onChange={(before) => set({ backupHooks: { ...s.backupHooks!, before } })}
                />
              </Field>
              <Field label={t('Wait for this line')}>
                <Input
                  className={mono}
                  value={s.backupHooks.waitFor}
                  onChange={(e) => set({ backupHooks: { ...s.backupHooks!, waitFor: e.target.value } })}
                />
              </Field>
              <Field label={t('Commands afterwards')}>
                <Lines
                  mono
                  value={s.backupHooks.after}
                  onChange={(after) => set({ backupHooks: { ...s.backupHooks!, after } })}
                />
              </Field>
            </div>
          ) : (
            <p className="text-dim">
              {t('Commands can make the game save its world before a backup starts.')}
            </p>
          )}
        </Card>
        <Card title={t('Recognition')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Read players with')}>
              <Select
                value={s.query}
                onChange={(e) => set({ query: e.target.value as 'none' })}
                options={[
                  { value: 'none', label: t('Nothing') },
                  { value: 'minecraft', label: 'Minecraft' },
                  { value: 'source', label: 'Source (Valve)' },
                ]}
              />
            </Field>
            <Field
              label={t('Special features')}
              hint={t('For example eula or java_version, separated by commas')}
            >
              <Input
                className={mono}
                value={s.features.join(', ')}
                onChange={(e) => set({ features: e.target.value.split(',').map((x) => x.trimStart()) })}
                onBlur={() => set({ features: s.features.map((x) => x.trim()).filter(Boolean) })}
              />
            </Field>
          </div>
        </Card>
      </div>
    )
  return <Raw s={s} setAll={setAll} write={write} />
}
function Rules({
  value,
  onChange,
}: {
  value: { name: string; args: string[] }[]
  onChange: (r: { name: string; args: string[] }[]) => void
}) {
  const [text, setText] = useState(ruleText(value))
  const has = (n: string) => value.find((r) => r.name === n)
  const apply = (r: { name: string; args: string[] }[]) => {
    onChange(r)
    setText(ruleText(r))
  }
  const kind = has('in')
    ? 'in'
    : has('boolean')
      ? 'boolean'
      : has('integer') || has('numeric')
        ? 'integer'
        : 'string'
  const type = (k: string) => {
    const rest = value.filter((r) => !['in', 'boolean', 'integer', 'numeric', 'string'].includes(r.name))
    apply([
      ...rest.filter((r) => r.name === 'required' || r.name === 'nullable'),
      k === 'in' ? { name: 'in', args: ['a', 'b'] } : { name: k, args: [] },
      ...rest.filter((r) => r.name !== 'required' && r.name !== 'nullable'),
    ])
  }
  return (
    <div className="grid gap-4 sm:grid-cols-[180px_1fr]">
      <Field label={t('Kind')}>
        <Select
          value={kind}
          onChange={(e) => type(e.target.value)}
          options={[
            { value: 'string', label: t('Text') },
            { value: 'integer', label: t('Number') },
            { value: 'boolean', label: t('On or off') },
            { value: 'in', label: t('Choice') },
          ]}
        />
      </Field>
      <Field label={t('Rules')} hint={t('For example required|string|max:20')}>
        <Input
          className="font-mono text-sm"
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            onChange(parseRules(e.target.value))
          }}
        />
      </Field>
    </div>
  )
}
function Raw({ s, setAll, write }: { s: ImageSpec; setAll: (s: ImageSpec) => void; write: boolean }) {
  const [kind, setKind] = useState<'json' | 'yaml'>('json')
  const [text, setText] = useState('')
  const [bad, setBad] = useState('')
  useEffect(() => {
    void (async () =>
      setText(
        kind === 'json' ? JSON.stringify(s, null, 2) : (await import('yaml')).stringify(s, { lineWidth: 0 }),
      ))()
    setBad('')
  }, [kind])
  const change = async (x: string) => {
    setText(x)
    try {
      const v = kind === 'json' ? JSON.parse(x) : (await import('yaml')).parse(x)
      const { imageSpec } = await import('@airlink/schemas/browser')
      const r = imageSpec.safeParse(v)
      if (!r.success)
        return setBad(
          r.error.issues
            .slice(0, 5)
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('\n'),
        )
      setBad('')
      setAll(r.data)
    } catch (e) {
      setBad((e as Error).message)
    }
  }
  return (
    <div className="grid gap-3">
      <Segmented
        label={t('Format')}
        value={kind}
        onChange={setKind}
        options={[
          { value: 'json', label: 'JSON' },
          { value: 'yaml', label: 'YAML' },
        ]}
      />
      {bad && (
        <Note kind="bad" title={t('This is not applied yet')}>
          <span className="whitespace-pre-line">{bad}</span>
        </Note>
      )}
      {text && (
        <CodeBox
          name={`egg.${kind}`}
          className="h-[36rem]"
          readOnly={!write}
          value={text}
          onChange={(x) => void change(x)}
        />
      )}
    </div>
  )
}
function Test({ d, s, onClose }: { d: Doc; s: ImageSpec; onClose: () => void }) {
  const nodes = (useApi('/admin/nodes').data ?? []).filter((n) => n.status === 'online')
  const [node, setNode] = useState('')
  const [start, setStart] = useState(true)
  const [image, setImage] = useState('')
  const [limits, setLimits] = useState<Limits>({ ...startLimits, disk: 10 * 1024 ** 3 })
  const [vars, setVars] = useState<Record<string, string>>({})
  const need = s.variables.filter((v) => !v.default && v.rules.some((r) => r.name === 'required'))
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={t('Test {name}', { name: s.name })}
      description={t(
        'Airlink installs a temporary server with your unsaved changes, starts it, waits until it is ready, stops it and removes everything again.',
      )}
    >
      <Form
        submit={t('Start test')}
        cancel={onClose}
        disabled={!nodes.length}
        onSubmit={async () => {
          const r = await api.post('/admin/images/{imageId}/test', {
            path: { imageId: d.id },
            body: {
              spec: s,
              nodeId: node || nodes[0]!.id,
              start,
              variables: vars,
              limits,
              ...(image ? { dockerImage: image } : {}),
            },
          })
          onClose()
          showJob(r.jobId)
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Node')}>
            <Select
              value={node || nodes[0]?.id}
              onChange={(e) => setNode(e.target.value)}
              options={nodes.map((n) => ({ value: n.id, label: n.name }))}
            />
          </Field>
          {s.images.length > 1 && (
            <Field label={t('Runtime')}>
              <Select
                value={image}
                onChange={(e) => setImage(e.target.value)}
                options={s.images.map((x, i) => ({ value: i ? x.ref : '', label: x.name }))}
              />
            </Field>
          )}
        </div>
        <LimitFields value={limits} onChange={setLimits} />
        {need.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            {need.map((v) => (
              <VariableField
                key={v.key}
                v={v as Variable}
                value={vars[v.key] ?? ''}
                onChange={(x) => setVars({ ...vars, [v.key]: x })}
              />
            ))}
          </div>
        )}
        <Checkbox
          label={t('Also start the server')}
          hint={t('Without it, only the installation is tested.')}
          checked={start}
          onChange={(e) => setStart(e.target.checked)}
        />
      </Form>
    </Dialog>
  )
}
function Apply({ d, write, onClose }: { d: Doc; write: boolean; onClose: () => void }) {
  const old = d.servers.filter((x) => x.version < d.version)
  const [l, setL] = useState(old.map((x) => x.id))
  const [cmd, setCmd] = useState(false)
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={t('Servers and versions')}
      description={t('The new version applies at the next start of each server. Nothing is installed again.')}
    >
      <Form
        submit={write && old.length ? t('Move to version {n}', { n: d.version }) : undefined}
        cancel={onClose}
        disabled={!l.length}
        onSubmit={async () => {
          const r = await api.post('/admin/images/{imageId}/apply', {
            path: { imageId: d.id },
            body: { serverIds: l, updateStartup: cmd },
          })
          await refresh('/admin/images')
          toast(t('{n, plural, one {# server} other {# servers}} updated.', { n: r.updated }))
          onClose()
        }}
      >
        <ul className="rows rounded-md border">
          {d.servers.map((x) => (
            <li key={x.id} className="flex items-center gap-3 px-3 py-2">
              {x.version < d.version && write ? (
                <Checkbox
                  className="flex-1"
                  label={x.name}
                  checked={l.includes(x.id)}
                  onChange={(e) => setL(e.target.checked ? [...l, x.id] : l.filter((y) => y !== x.id))}
                />
              ) : (
                <span className="flex-1">{x.name}</span>
              )}
              <Tag>v{x.version}</Tag>
            </li>
          ))}
        </ul>
        {old.length > 0 && write && (
          <Checkbox
            label={t('Also use the new start command')}
            hint={t('Servers with their own command lose it.')}
            checked={cmd}
            onChange={(e) => setCmd(e.target.checked)}
          />
        )}
        <details>
          <summary className="text-dim">{t('Versions')}</summary>
          <ul className="mt-2 text-sm">
            {d.versions.map((v) => (
              <li key={v.id}>
                v{v.version} – {dateTime(v.createdAt)}
              </li>
            ))}
          </ul>
        </details>
      </Form>
    </Dialog>
  )
}

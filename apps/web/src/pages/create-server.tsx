import type { ImageSpec } from '@airlink/schemas'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { CreatePrompt } from '../app/ask.tsx'
import { CardBackground } from '../app/edit-server.tsx'
import {
  FeatureFields,
  type Features,
  LimitFields,
  type Limits,
  startLimits,
  UserPicker,
  type UserRow,
  type Variable,
  VariableField,
} from '../app/inputs.tsx'
import { showJob } from '../app/jobs.tsx'
import { useCan, useMe } from '../app/session.tsx'
import { api, refresh, useApi } from '../lib/api.ts'
import { bytes, number } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import {
  Checkbox,
  clsx,
  EmptyState,
  Field,
  Form,
  Input,
  Load,
  Note,
  PageHeader,
  Panel,
  Select,
  Tag,
} from '../ui/core.tsx'
import { placeLabel } from './admin/storage.tsx'

export const NewServer = () => <Create admin={false} />
export const AdminNewServer = () => <Create admin />
function Create({ admin }: { admin: boolean }) {
  const me = useMe()
  const can = useCan()
  const go = useNavigate()
  const images = useApi('/servers/images', {})
  const templates = useApi('/server-templates', {}).data ?? []
  const nodes = useApi('/admin/nodes', admin && can('admin.nodes.read') ? {} : null).data ?? []
  const [filter, setFilter] = useState('')
  const [imageId, setImageId] = useState('')
  const [name, setName] = useState('')
  const [docker, setDocker] = useState('')
  const [vars, setVars] = useState<Record<string, string>>({})
  const [limits, setLimits] = useState<Limits>(startLimits)
  const [features, setFeatures] = useState<Features>({
    databases: 1,
    backups: 5,
    allocations: 1,
    subdomains: 0,
  })
  const [owner, setOwner] = useState<Pick<UserRow, 'id' | 'username' | 'email'> | null>({
    id: me.id,
    username: me.username,
    email: me.email,
  })
  const [nodeId, setNodeId] = useState('')
  const [port, setPort] = useState('')
  const [storageId, setStorage] = useState('')
  const storages =
    nodes.find((n) => n.id === nodeId)?.storages.filter((s) => s.kinds.includes('servers')) ?? []
  const [start, setStart] = useState(true)
  const [startup, setStartup] = useState('')
  const [background, setBackground] = useState('')
  const [template, setTemplate] = useState('')
  const full = useApi(
    '/admin/images/{imageId}',
    admin && imageId && can('admin.images.read') ? { path: { imageId } } : null,
  ).data
  const ports = useApi(
    '/admin/nodes/{nodeId}/allocations',
    admin && nodeId ? { path: { nodeId }, query: { free: true } as any } : null,
  ).data as any
  const image = images.data?.find((i) => i.id === imageId)
  const list = useMemo(
    () =>
      (images.data ?? []).filter((i) =>
        `${i.name} ${i.tags.join(' ')} ${i.description}`.toLowerCase().includes(filter.toLowerCase()),
      ),
    [images.data, filter],
  )
  const variables = ((admin ? (full?.spec as ImageSpec | undefined)?.variables : undefined) ??
    image?.variables ??
    []) as Variable[]
  const shown = admin ? variables : variables.filter((v) => v.editable)
  const quota = me.quota as Record<string, number>
  useEffect(() => {
    const x = templates.find((y) => y.id === template)?.spec
    if (!x) return
    setImageId(x.imageId)
    if (x.dockerImage) setDocker(x.dockerImage)
    if (x.variables) setVars(x.variables)
    if (x.limits) setLimits(x.limits as Limits)
    if (x.featureLimits) setFeatures({ ...features, ...x.featureLimits })
    if (x.startup) setStartup(x.startup)
  }, [template])
  const basic = [...shown.filter((v) => v.rules.some((r) => r.name === 'required') && !v.default)]
  const more = shown.filter((v) => !basic.includes(v))
  const input = (v: Variable) => (
    <VariableField
      key={v.key}
      v={v}
      value={vars[v.key] ?? v.default}
      onChange={(x) => setVars({ ...vars, [v.key]: x })}
    />
  )
  return (
    <>
      <PageHeader title={t('New server')} />
      {!!images.data?.length && <CreatePrompt kind="server" />}
      <Load
        q={images}
        empty={
          images.data?.length === 0 && (
            <div className="panel">
              <EmptyState
                title={t('No eggs yet')}
                hint={t(
                  'An egg describes how to install and start a game. An administrator can add one from the store or a file.',
                )}
              />
            </div>
          )
        }
      >
        <Form
          className=""
          submit={image ? t('Create server') : undefined}
          onSubmit={async () => {
            const body = {
              name,
              imageId,
              limits,
              variables: vars,
              start,
              ...(docker ? { dockerImage: docker } : {}),
              featureLimits: features,
              ...(startup ? { startup } : {}),
            }
            const r = admin
              ? await api.post('/admin/servers', {
                  body: {
                    ...body,
                    ...(owner ? { ownerId: owner.id } : {}),
                    ...(nodeId ? { nodeId } : {}),
                    ...(storageId ? { storageId } : {}),
                    ...(port ? { allocationId: port } : {}),
                    background,
                  },
                })
              : await api.post('/servers', { body })
            await refresh('/servers')
            if (r.jobId) showJob(r.jobId)
            void go({ to: `/servers/${r.id}` })
          }}
        >
          {templates.length > 0 && (
            <Panel title={t('Start from a template')}>
              <Select
                aria-label={t('Template')}
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
                options={[
                  { value: '', label: t('None') },
                  ...templates.map((x) => ({ value: x.id, label: x.name })),
                ]}
              />
              {template && (
                <p className="mt-2 text-dim">{templates.find((x) => x.id === template)?.description}</p>
              )}
            </Panel>
          )}
          <Panel
            title={t('What should run?')}
            actions={
              (images.data?.length ?? 0) > 6 && (
                <Input
                  type="search"
                  aria-label={t('Search')}
                  placeholder={t('Search')}
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  className="w-48!"
                />
              )
            }
          >
            <div
              role="radiogroup"
              aria-label={t('What should run?')}
              className="grid max-h-80 grid-cols-[repeat(auto-fill,minmax(min(100%,210px),1fr))] gap-2 overflow-y-auto p-0.5"
            >
              {list.map((i) => (
                <button
                  key={i.id}
                  type="button"
                  role="radio"
                  aria-checked={i.id === imageId}
                  onClick={() => {
                    setImageId(i.id)
                    setDocker('')
                    setVars({})
                    setStartup('')
                  }}
                  className={clsx(
                    'grid content-start gap-0.5 rounded-lg border px-3 py-2.5 text-start hover:border-ctl',
                    i.id === imageId && 'border-ink bg-raise',
                  )}
                >
                  <span className="font-medium">{i.name}</span>
                  <span className="line-clamp-2 text-sm text-dim">{i.description}</span>
                  {i.tags.length > 0 && (
                    <span className="mt-1 flex flex-wrap gap-1">
                      {i.tags.slice(0, 3).map((x) => (
                        <Tag key={x}>{x}</Tag>
                      ))}
                    </span>
                  )}
                </button>
              ))}
            </div>
            {!list.length && <p className="py-3 text-dim">{t('Nothing found')}</p>}
          </Panel>
          {image && (
            <>
              <Panel title={t('Basics')}>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={t('Name')} name="name">
                    <Input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
                  </Field>
                  {image.images.length > 1 && (
                    <Field label={t('Runtime')} hint={t('The first one fits in most cases.')}>
                      <Select
                        value={docker}
                        onChange={(e) => setDocker(e.target.value)}
                        options={image.images.map((x, i) => ({ value: i ? x.ref : '', label: x.name }))}
                      />
                    </Field>
                  )}
                  {admin && (
                    <>
                      <Field label={t('Owner')}>
                        <UserPicker value={owner} onChange={setOwner} />
                      </Field>
                      <Field
                        label={t('Node')}
                        hint={
                          !nodeId ? t('Airlink picks the online node with the most free memory.') : undefined
                        }
                      >
                        <Select
                          value={nodeId}
                          onChange={(e) => {
                            setNodeId(e.target.value)
                            setPort('')
                            setStorage('')
                          }}
                          options={[
                            { value: '', label: t('Automatic') },
                            ...nodes.map((n) => ({
                              value: n.id,
                              label: `${n.name}${n.status === 'online' ? '' : ` (${t('offline')})`}`,
                            })),
                          ]}
                        />
                      </Field>
                      {storages.length > 1 && (
                        <Field label={t('Storage')}>
                          <Select
                            value={storageId}
                            onChange={(e) => setStorage(e.target.value)}
                            options={[
                              { value: '', label: t('The one with the most room') },
                              ...storages.map((s) => ({ value: s.id, label: placeLabel(s) })),
                            ]}
                          />
                        </Field>
                      )}
                      {nodeId && (
                        <Field label={t('Port')}>
                          <Select
                            value={port}
                            onChange={(e) => setPort(e.target.value)}
                            options={[
                              { value: '', label: t('First free port') },
                              ...((ports?.items ?? ports ?? []) as any[])
                                .filter((a) => !a.server && !a.serverId)
                                .slice(0, 500)
                                .map((a) => ({ value: a.id, label: `${a.ip}:${a.port}` })),
                            ]}
                          />
                        </Field>
                      )}
                    </>
                  )}
                  {basic.map(input)}
                </div>
                {admin && (
                  <div className="mt-4">
                    <CardBackground value={background} egg={full?.background} onChange={setBackground} />
                  </div>
                )}
              </Panel>
              <Panel
                title={t('Resources')}
                description={
                  !admin && Object.values(quota).some(Boolean)
                    ? t(
                        'Your account allows {memory} memory, {disk} disk and {n, plural, one {# server} other {# servers}} in total.',
                        {
                          memory: quota.memory ? bytes(quota.memory) : t('unlimited'),
                          disk: quota.disk ? bytes(quota.disk) : t('unlimited'),
                          n: quota.servers ? number(quota.servers) : 0,
                        },
                      )
                    : undefined
                }
              >
                <div className="grid gap-4">
                  <LimitFields value={limits} onChange={setLimits} advanced={admin} />
                  <FeatureFields value={features} onChange={setFeatures} />
                </div>
              </Panel>
              {more.length > 0 && (
                <Panel
                  title={t('Settings of {name}', { name: image.name })}
                  description={t('The defaults work. You can change them later.')}
                >
                  <details>
                    <summary className="text-dim">
                      {t('Show {n, plural, one {# setting} other {# settings}}', { n: more.length })}
                    </summary>
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">{more.map(input)}</div>
                  </details>
                </Panel>
              )}
              {admin && (
                <Panel title={t('Start command')}>
                  <Field label={t('Command')} hint={t('Empty uses the command of the egg.')}>
                    <Input
                      className="font-mono text-sm"
                      value={startup}
                      placeholder={(full?.spec as ImageSpec | undefined)?.startup}
                      onChange={(e) => setStartup(e.target.value)}
                    />
                  </Field>
                </Panel>
              )}
              <Checkbox
                label={t('Start after the installation')}
                checked={start}
                onChange={(e) => setStart(e.target.checked)}
              />
              {(image.tags.includes('minecraft') || /minecraft|paper|forge|fabric/i.test(image.name)) && (
                <Note>
                  {t('Minecraft servers ask you to accept the EULA once before their first start.')}
                </Note>
              )}
            </>
          )}
        </Form>
      </Load>
    </>
  )
}

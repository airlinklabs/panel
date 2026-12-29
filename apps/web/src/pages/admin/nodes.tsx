import { Link, useNavigate, useParams } from '@tanstack/react-router'
import {
  Archive,
  ArrowRightLeft,
  Check,
  CircleCheck,
  FileText,
  Pencil,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { NumberInput, SizeInput } from '../../app/inputs.tsx'
import { showJob } from '../../app/jobs.tsx'
import { useCan } from '../../app/session.tsx'
import { api, type Result, refresh, useApi } from '../../lib/api.ts'
import { ago, bytes, dateTime, duration, number, percent } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { refreshSoon, useLive } from '../../lib/live.ts'
import { Chart } from '../../ui/chart.tsx'
import {
  Badge,
  Button,
  Checkbox,
  Code,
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
  Meter,
  Note,
  PageHeader,
  Panel,
  Segmented,
  Select,
  Sensitive,
  Tabs,
  Tag,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { Drives, type Place, PlaceForm, Places, storageKinds, useDisks } from './storage.tsx'
import { NodeTunnel } from './tunnel.tsx'

type Node = Result<'/admin/nodes/{nodeId}'>
export const nodeState = (
  n: Pick<Node, 'status' | 'maintenance'>,
): ['ok' | 'bad' | 'warn' | 'off', string] =>
  n.status === 'online'
    ? n.maintenance
      ? ['warn', t('Maintenance')]
      : ['ok', t('Online')]
    : n.status === 'pending'
      ? ['off', t('Waiting for installation')]
      : ['bad', t('Offline')]
export function Nodes() {
  const can = useCan()
  const manage = can('admin.nodes.manage')
  const go = useNavigate()
  const q = useApi('/admin/nodes', {}, { refetchInterval: 15_000 })
  const [make, setMake] = useState(false)
  const [places, setPlaces] = useState(false)
  useLive('admin', (e) => {
    if (e.type.startsWith('node')) refreshSoon('/admin/nodes')
  })
  return (
    <>
      <PageHeader
        title={t('Nodes')}
        description={t('Machines that run servers.')}
        actions={
          manage && (
            <>
              <Button onClick={() => setPlaces(true)}>{t('Locations')}</Button>
              <Button variant="primary" onClick={() => setMake(true)}>
                {t('Add node')}
              </Button>
            </>
          )
        }
      />
      <Load
        q={q}
        empty={
          q.data &&
          !q.data.length && (
            <div className="panel">
              <EmptyState
                title={t('No nodes yet')}
                hint={t('Add this machine or another one. You get one command to run there.')}
                action={
                  manage && (
                    <Button variant="primary" onClick={() => setMake(true)}>
                      {t('Add node')}
                    </Button>
                  )
                }
              />
            </div>
          )
        }
      >
        <div className="grid gap-3">
          {q.data?.map((n) => {
            const [tone, text] = nodeState(n)
            const i = n.info as any
            return (
              <section
                key={n.id}
                className="panel grid items-center gap-x-8 gap-y-3 px-4 py-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,2fr)_auto]"
              >
                <div className="min-w-0">
                  <LinkButton
                    variant="ghost"
                    className="px-0! text-base! font-semibold! hover:bg-transparent! hover:underline"
                    to={`/admin/nodes/${n.id}`}
                  >
                    {n.name}
                  </LinkButton>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge tone={tone}>{text}</Badge>
                    {n.draining && <Tag>{t('being emptied')}</Tag>}
                    <span className="text-dim">
                      {[
                        n.location,
                        t('{n, plural, one {# server} other {# servers}}', { n: n.servers }),
                        n.version,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                </div>
                {n.status === 'online' && i ? (
                  <div className="grid gap-4 sm:grid-cols-3">
                    {(
                      [
                        [t('CPU'), i.cpuPercent, 100, percent(i.cpuPercent)],
                        [
                          t('Memory'),
                          i.memoryUsed,
                          i.memoryTotal,
                          `${bytes(i.memoryUsed)} / ${bytes(i.memoryTotal)}`,
                        ],
                        [t('Disk'), i.diskUsed, i.diskTotal, `${bytes(i.diskUsed)} / ${bytes(i.diskTotal)}`],
                      ] as const
                    ).map(([l, v, m, x]) => (
                      <div key={l}>
                        <div className="mb-1 text-sm">
                          <div className="text-dim">{l}</div>
                          <div className="whitespace-nowrap tabular-nums">{x}</div>
                        </div>
                        <Meter label={l} value={v} max={m} />
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-dim">
                    {n.lastSeenAt
                      ? t('Last seen {time}', { time: ago(n.lastSeenAt) })
                      : t('Run the install command on the machine.')}
                  </p>
                )}
                <LinkButton to={`/admin/nodes/${n.id}`}>{t('Open')}</LinkButton>
              </section>
            )
          })}
        </div>
      </Load>
      <Backups />
      {make && (
        <NodeForm onClose={() => setMake(false)} onDone={(id) => void go({ to: `/admin/nodes/${id}` })} />
      )}
      {places && <Locations onClose={() => setPlaces(false)} />}
    </>
  )
}
function Locations({ onClose }: { onClose: () => void }) {
  const q = useApi('/admin/locations')
  const [f, setF] = useState<{ id?: string; name: string; description: string }>({
    name: '',
    description: '',
  })
  const act = useAction(async (id: string) => {
    await api.delete('/admin/locations/{locationId}', { path: { locationId: id } })
    await refresh('/admin/locations')
  })
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Locations')}
      description={t('Groups of nodes. People can choose one when they create a server.')}
    >
      <div className="grid gap-4">
        <Load q={q}>
          {!!q.data?.length && (
            <ul className="rows rounded-md border">
              {q.data.map((l) => (
                <li key={l.id} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{l.name}</span>{' '}
                    <span className="text-dim">{l.description}</span>
                  </span>
                  <Tag>{t('{n, plural, one {# node} other {# nodes}}', { n: l.nodes })}</Tag>
                  <Menu
                    label={t('Actions for {name}', { name: l.name })}
                    items={[
                      { icon: <Pencil />, label: t('Change'), onClick: () => setF(l) },
                      {
                        label: t('Delete'),
                        danger: true,
                        icon: <Trash2 />,
                        disabled: l.nodes > 0,
                        onClick: () => void act.run(l.id),
                      },
                    ]}
                  />
                </li>
              ))}
            </ul>
          )}
        </Load>
        <Form
          submit={f.id ? t('Save') : t('Add')}
          onSubmit={async () => {
            const body = { name: f.name, description: f.description }
            await (f.id
              ? api.patch('/admin/locations/{locationId}', { path: { locationId: f.id }, body })
              : api.post('/admin/locations', { body }))
            await refresh('/admin/locations', '/admin/nodes')
            setF({ name: '', description: '' })
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Name')} name="name">
              <Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </Field>
            <Field label={t('Description')} optional>
              <Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
            </Field>
          </div>
        </Form>
      </div>
    </Dialog>
  )
}
function NodeForm({ n, onClose, onDone }: { n?: Node; onClose: () => void; onDone: (id: string) => void }) {
  const places = useApi('/admin/locations').data ?? []
  const [f, setF] = useState({
    name: n?.name ?? '',
    locationId: n?.locationId ?? '',
    address: n?.address ?? '',
    directUrl: n?.directUrl ?? '',
    tags: n?.tags.join(', ') ?? '',
    limits: n?.limits ?? { memory: 0, disk: 0, cpu: 0 },
    over: n?.overallocate ?? { memory: null, disk: 0, cpu: null },
  })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  return (
    <Dialog open wide onClose={onClose} title={n ? t('Settings of {name}', { name: n.name }) : t('Add node')}>
      <Form
        submit={n ? t('Save') : t('Continue')}
        cancel={onClose}
        onSubmit={async () => {
          const body = {
            name: f.name,
            locationId: f.locationId || null,
            address: f.address || null,
            directUrl: f.directUrl || null,
            tags: f.tags
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean),
            limits: f.limits,
            overallocate: f.over,
          }
          if (n) {
            await api.patch('/admin/nodes/{nodeId}', { path: { nodeId: n.id }, body })
            await refresh('/admin/nodes')
            onDone(n.id)
          } else {
            const r = await api.post('/admin/nodes', { body })
            sessionStorage.setItem(`node:${r.id}`, JSON.stringify(r))
            await refresh('/admin/nodes')
            onDone(r.id)
          }
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} name="name">
            <Input autoFocus required value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t('Location')} optional>
            <Select
              value={f.locationId}
              onChange={(e) => set({ locationId: e.target.value })}
              options={[
                { value: '', label: t('None') },
                ...places.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </Field>
        </div>
        <Field
          label={t('Address for players')}
          name="address"
          optional
          hint={t(
            'Domain or IP address that is shown for its servers. Without it, Airlink uses the address of each port.',
          )}
        >
          <Input
            value={f.address}
            placeholder="play.example.com"
            onChange={(e) => set({ address: e.target.value })}
          />
        </Field>
        <details open={!!n}>
          <summary className="text-dim">{t('Advanced')}</summary>
          <div className="mt-4 grid gap-4">
            <Field
              label={t('Direct address of the daemon')}
              name="directUrl"
              optional
              hint={t(
                'With HTTPS. Browsers then load files and the console directly from the node, which takes load off the panel.',
              )}
            >
              <Input
                type="url"
                value={f.directUrl}
                placeholder="https://node1.example.com:8443"
                onChange={(e) => set({ directUrl: e.target.value })}
              />
            </Field>
            <fieldset>
              <legend className="mb-1 font-medium">{t('Use at most')}</legend>
              <p className="mb-2 text-sm text-dim">{t('0 uses the whole machine.')}</p>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label={t('Memory')}>
                  <SizeInput
                    value={f.limits.memory}
                    onChange={(memory) => set({ limits: { ...f.limits, memory } })}
                  />
                </Field>
                <Field label={t('Disk')}>
                  <SizeInput
                    value={f.limits.disk}
                    onChange={(disk) => set({ limits: { ...f.limits, disk } })}
                  />
                </Field>
                <Field label={t('CPU in percent')} hint={t('100 is one thread.')}>
                  <NumberInput
                    min={0}
                    value={f.limits.cpu}
                    onChange={(cpu) => set({ limits: { ...f.limits, cpu } })}
                  />
                </Field>
              </div>
            </fieldset>
            <fieldset>
              <legend className="mb-1 font-medium">{t('Overbooking')}</legend>
              <p className="mb-2 text-sm text-dim">
                {t(
                  'How much servers together may reserve beyond what exists, in percent. 50 means 1.5 times.',
                )}
              </p>
              <div className="grid gap-4 sm:grid-cols-3">
                {(['memory', 'disk', 'cpu'] as const).map((k) => (
                  <Field key={k} label={k === 'cpu' ? t('CPU') : k === 'memory' ? t('Memory') : t('Disk')}>
                    {f.over[k] !== null && (
                      <NumberInput
                        min={0}
                        max={1000}
                        value={f.over[k]}
                        onChange={(v) => set({ over: { ...f.over, [k]: v } })}
                      />
                    )}
                    {k !== 'disk' && (
                      <Checkbox
                        label={t('No limit')}
                        checked={f.over[k] === null}
                        onChange={(e) => set({ over: { ...f.over, [k]: e.target.checked ? null : 0 } })}
                      />
                    )}
                  </Field>
                ))}
              </div>
            </fieldset>
            <Field label={t('Tags')} optional hint={t('Separated by commas')}>
              <Input value={f.tags} onChange={(e) => set({ tags: e.target.value })} />
            </Field>
          </div>
        </details>
      </Form>
    </Dialog>
  )
}
const steps = (): Record<string, string> => ({
  installed: t('Daemon installed'),
  connected: t('Connected to the panel'),
  runtime: t('Docker found'),
  direct: t('Reachable for browsers'),
})
const checks = (): Record<string, string> => ({
  engine: t('Container engine'),
  disk: t('Disk'),
  memory: t('Memory'),
  quota: t('Disk limits'),
  firewall: t('Firewall'),
  bandwidth: t('Bandwidth limits'),
  warning: t('Notice'),
  clock: t('Clock'),
  ports: t('Ports'),
})
export function NodePage() {
  const { node: id, section = '' } = useParams({ strict: false }) as { node: string; section?: string }
  const p = { path: { nodeId: id } }
  const go = useNavigate()
  const can = useCan()
  const q = useApi('/admin/nodes/{nodeId}', p, { refetchInterval: 5000 })
  const [edit, setEdit] = useState(false)
  const [backup, setBackup] = useState(false)
  const [install, setInstall] = useState<{ command: string; expiresAt: string } | null>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(`node:${id}`) ?? 'null')
    } catch {
      return null
    }
  })
  const [found, setFound] = useState<Result<'/admin/nodes/{nodeId}/diagnose', 'post'> | null>(null)
  const manage = can('admin.nodes.manage')
  const n = q.data
  const i = n?.info as any
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/nodes')
  })
  const patch = (body: object) => act.run(() => api.patch('/admin/nodes/{nodeId}', { ...p, body }))
  const enroll = () =>
    act.run(async () => {
      const r = await api.post('/admin/nodes/{nodeId}/enroll', p)
      setInstall(r)
    })
  const drain = async () => {
    if (
      !(await confirm({
        title: t('Move all servers away from {name}?', { name: n!.name }),
        body: t(
          'Airlink stops each server, moves it to another node with enough space, and starts it again. New servers are not placed here.',
        ),
        action: t('Move servers'),
      }))
    )
      return
    void act.run(async () => {
      const r = await api.post('/admin/nodes/{nodeId}/drain', p)
      toast(
        t(
          '{n, plural, one {# server is} other {# servers are}} moving. {skipped, plural, =0 {} one {# cannot be moved: } other {# cannot be moved: }}',
          { n: r.jobs.length, skipped: r.skipped.length },
        ) + r.skipped.map((x) => x.name).join(', '),
        { bad: r.skipped.length > 0 },
      )
    })
  }
  if (!n) return <Load q={q}>{null}</Load>
  const [tone, text] = nodeState(n)
  const waiting = n.status !== 'online' && (n.status === 'pending' || install)
  return (
    <>
      <PageHeader
        title={n.name}
        description={[n.location, n.address].filter(Boolean).join(' · ')}
        actions={
          <>
            <Badge tone={tone}>{text}</Badge>
            {manage && (
              <>
                <Button onClick={() => setEdit(true)}>{t('Settings')}</Button>
                <Menu
                  items={[
                    {
                      icon: <Wrench />,
                      label: n.maintenance ? t('End maintenance') : t('Start maintenance'),
                      onClick: () => void patch({ maintenance: !n.maintenance }),
                    },
                    n.draining
                      ? {
                          icon: <CircleCheck />,
                          label: t('Allow new servers again'),
                          onClick: () => void patch({ draining: false }),
                        }
                      : {
                          icon: <ArrowRightLeft />,
                          label: t('Move all servers away'),
                          disabled: n.status !== 'online',
                          onClick: () => void drain(),
                        },
                    can('admin.backups.manage') && {
                      icon: <Archive />,
                      label: t('Back up the whole node'),
                      disabled: n.status !== 'online',
                      onClick: () => setBackup(true),
                    },
                    { icon: <FileText />, label: t('New install command'), onClick: () => void enroll() },
                    '-',
                    {
                      label: t('Remove'),
                      danger: true,
                      icon: <Trash2 />,
                      disabled: n.servers > 0,
                      onClick: async () => {
                        if (
                          await confirm({
                            title: t('Remove {name}?', { name: n.name }),
                            body: t(
                              'The panel forgets this node. The daemon stays installed until you uninstall it.',
                            ),
                            action: t('Remove'),
                            danger: true,
                            typed: n.name,
                          })
                        ) {
                          await api.delete('/admin/nodes/{nodeId}', p).then(
                            async () => {
                              await go({ to: '/admin/nodes' })
                              void refresh('/admin/nodes')
                            },
                            (e) => toast(e.message, { bad: true }),
                          )
                        }
                      },
                    },
                  ]}
                />
              </>
            )}
          </>
        }
      />
      {waiting && (
        <div className="mb-5">
          <Panel
            title={t('Install the daemon')}
            description={t(
              'Run this as root on the machine. It works on Ubuntu and Debian and installs Docker if it is missing.',
            )}
          >
            <div className="grid gap-4">
              {install ? (
                <>
                  <Code>{install.command}</Code>
                  <p className="text-sm text-dim">
                    {t('Works once, until {date}.', { date: dateTime(install.expiresAt) })}
                  </p>
                </>
              ) : (
                <Button className="justify-self-start" busy={act.busy} onClick={enroll}>
                  {t('Show command')}
                </Button>
              )}
              <ol className="grid gap-1.5">
                {Object.entries(steps()).map(([k, l]) => {
                  const s = n.enrollment.find((x) => x.step === k)
                  return (
                    <li key={k} className="flex items-center gap-2">
                      {s ? (
                        s.ok ? (
                          <Check className="size-4 text-ok" />
                        ) : (
                          <X className="size-4 text-bad" />
                        )
                      ) : (
                        <span className="mx-1 size-2 animate-pulse rounded-full bg-line" />
                      )}
                      <span className={s ? '' : 'text-dim'}>{l}</span>
                      {s?.detail && <span className="text-sm text-dim">{s.detail}</span>}
                    </li>
                  )
                })}
              </ol>
            </div>
          </Panel>
        </div>
      )}
      {i?.warnings?.map((w: string) => (
        <div key={w} className="mb-3">
          <Note kind="warn">{w}</Note>
        </div>
      ))}
      <Tabs
        items={[
          { to: `/admin/nodes/${id}`, label: t('Overview'), exact: true },
          { to: `/admin/nodes/${id}/network`, label: t('Ports and internet') },
          { to: `/admin/nodes/${id}/storage`, label: t('Storage') },
        ]}
      />
      {section === 'network' ? (
        <div className="grid gap-5">
          <Ports id={id} manage={manage} />
          <NodeTunnel n={n} manage={manage} />
        </div>
      ) : section === 'storage' ? (
        <Storages n={n} manage={manage} />
      ) : (
        <div className="grid gap-5">
          <div className="grid gap-5 lg:grid-cols-2">
            <Panel title={t('Machine')}>
              <Definition
                items={[
                  !!i?.os && [t('System'), `${i.os}, ${i.arch}`],
                  !!i?.runtime && [t('Containers'), `${i.runtime} ${i.runtimeVersion}`],
                  !!i?.cpuThreads && [t('CPU threads'), number(i.cpuThreads)],
                  !!i?.uptimeSeconds && [t('Running for'), duration(i.uptimeSeconds)],
                  [t('Daemon'), n.version ?? '–'],
                  n.latencyMs !== null && [t('Delay to the panel'), t('{n} ms', { n: n.latencyMs })],
                  [
                    t('Files and console'),
                    n.directUrl ? <Sensitive key="d">{n.directUrl}</Sensitive> : t('through the panel'),
                  ],
                  !!i?.sftpPort && [t('SFTP port'), String(i.sftpPort)],
                ]}
              />
            </Panel>
            <Panel title={t('Promised to servers')}>
              <div className="grid gap-4">
                {(['memory', 'disk', 'cpu'] as const).map((k) => {
                  const max =
                    (n.limits[k] ||
                      (k === 'memory'
                        ? i?.memoryTotal
                        : k === 'disk'
                          ? diskOf(n)
                          : (i?.cpuThreads ?? 0) * 100) ||
                      0) *
                    (1 + (n.overallocate[k] ?? 0) / 100)
                  const l = k === 'cpu' ? t('CPU') : k === 'memory' ? t('Memory') : t('Disk')
                  const f = (v: number) => (k === 'cpu' ? percent(v) : bytes(v))
                  return (
                    <div key={k}>
                      <div className="mb-1 flex justify-between">
                        <span>{l}</span>
                        <span className="text-dim tabular-nums">
                          {t('{used} of {total}', { used: f(n.allocated[k]), total: f(max) })}
                        </span>
                      </div>
                      <Meter label={l} value={n.allocated[k]} max={max || 1} />
                    </div>
                  )
                })}
                <LinkButton className="justify-self-start" to={`/admin/servers?node=${n.id}`}>
                  {t('{n, plural, one {# server} other {# servers}}', { n: n.servers })}
                </LinkButton>
              </div>
            </Panel>
          </div>
          <History id={id} total={i} />
          {manage && (
            <Panel
              title={t('Checks')}
              description={t('Looks for problems on the machine.')}
              actions={
                <Button
                  busy={act.busy}
                  disabled={n.status !== 'online'}
                  onClick={() =>
                    act.run(async () => setFound(await api.post('/admin/nodes/{nodeId}/diagnose', p)))
                  }
                >
                  {t('Run checks')}
                </Button>
              }
            >
              {found && (
                <ul className="grid gap-1.5">
                  {found.map((c, k) => (
                    <li key={k} className="flex items-start gap-2">
                      {c.ok ? (
                        <Check className="mt-0.5 size-4 flex-none text-ok" />
                      ) : (
                        <X className="mt-0.5 size-4 flex-none text-bad" />
                      )}
                      <span>
                        <span className="font-medium">{checks()[c.check] ?? c.check}</span>{' '}
                        <span className="text-dim">{c.detail}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
        </div>
      )}
      {edit && <NodeForm n={n} onClose={() => setEdit(false)} onDone={() => setEdit(false)} />}
      {backup && <BackupNode n={n} onClose={() => setBackup(false)} />}
    </>
  )
}
/** The same sum the panel uses to decide whether a server fits. */
const diskOf = (n: Node) => {
  const l = n.storages.filter((s) => s.kinds.includes('servers') && !(s.error && s.mount))
  return l.length > 1 || l[0]?.mount ? l.reduce((a, s) => a + s.total, 0) : (n.info as any)?.diskTotal
}
function Storages({ n, manage }: { n: Node; manage: boolean }) {
  const path = { path: { nodeId: n.id } }
  const found = useDisks(
    () => api.post('/admin/nodes/{nodeId}/storages/check', path),
    manage && n.status === 'online',
  )
  const [edit, setEdit] = useState<Place | string | null>(null)
  const p = edit !== null && typeof edit === 'object' ? edit : null
  const one = (x: Place) => ({ path: { nodeId: n.id, storageId: x.id } })
  return (
    <Panel
      title={t('Storage')}
      description={t('Where this node keeps servers, backups and virtual machines.')}
      flush
      actions={found.allowed && <Button onClick={() => setEdit('')}>{t('Add storage')}</Button>}
    >
      <Places
        list={n.storages}
        onEdit={manage ? setEdit : undefined}
        onRemove={async (x) => {
          await api.delete('/admin/nodes/{nodeId}/storages/{storageId}', one(x))
          await refresh('/admin/nodes')
        }}
        removable={(x) => !!x.mount}
      />
      {manage && <Drives found={found} onUse={setEdit} />}
      {edit !== null && (
        <PlaceForm
          place={p}
          start={typeof edit === 'string' ? edit : undefined}
          list={n.storages}
          found={found}
          kinds={storageKinds().map(([k]) => k)}
          onSave={async (b) => {
            const r = p
              ? await api.patch('/admin/nodes/{nodeId}/storages/{storageId}', { ...one(p), body: b })
              : await api.post('/admin/nodes/{nodeId}/storages', { ...path, body: b })
            await refresh('/admin/nodes')
            return r
          }}
          onClose={() => setEdit(null)}
        />
      )}
    </Panel>
  )
}
function History({ id, total }: { id: string; total: any }) {
  const [range, setRange] = useState<'1h' | '24h' | '7d' | '30d' | '1y'>('24h')
  const q = useApi(
    '/admin/nodes/{nodeId}/metrics',
    { path: { nodeId: id }, query: { range } },
    { keep: true, refetchInterval: 60_000 },
  )
  const at = useMemo(() => (q.data ?? []).map((x) => new Date(x.at).getTime() / 1000), [q.data])
  const d = q.data ?? []
  return (
    <Panel
      title={t('History')}
      actions={
        <Segmented
          label={t('Period')}
          value={range}
          onChange={setRange}
          options={[
            { value: '1h', label: t('1 hour') },
            { value: '24h', label: t('24 hours') },
            { value: '7d', label: t('7 days') },
            { value: '30d', label: t('30 days') },
            { value: '1y', label: t('1 year') },
          ]}
        />
      }
    >
      <Load q={q} empty={q.data && !q.data.length && <EmptyState title={t('No data yet')} />}>
        <div className="grid gap-6 lg:grid-cols-2">
          <Chart
            label={t('CPU')}
            at={at}
            series={[{ label: t('CPU'), data: d.map((x) => x.cpu) }]}
            max={100}
            format={(n) => percent(n)}
          />
          <Chart
            label={t('Memory')}
            at={at}
            steps="bytes"
            series={[{ label: t('Memory'), data: d.map((x) => x.mem) }]}
            {...(total?.memoryTotal ? { max: total.memoryTotal } : {})}
            format={(n) => bytes(n)}
          />
          <Chart
            label={t('Network')}
            at={at}
            steps="bytes"
            series={[
              { label: t('Received'), data: d.map((x) => x.netRx) },
              { label: t('Sent'), data: d.map((x) => x.netTx) },
            ]}
            format={(n) => `${bytes(n)}/s`}
          />
          <Chart
            label={t('Disk')}
            at={at}
            steps="bytes"
            series={[{ label: t('Disk'), data: d.map((x) => x.disk) }]}
            {...(total?.diskTotal ? { max: total.diskTotal } : {})}
            format={(n) => bytes(n)}
          />
        </div>
      </Load>
    </Panel>
  )
}
function Ports({ id, manage }: { id: string; manage: boolean }) {
  const [free, setFree] = useState(false)
  const q = useApi('/admin/nodes/{nodeId}/allocations', {
    path: { nodeId: id },
    query: free ? { free: true } : {},
  } as any)
  const [chosen, setChosen] = useState<string[]>([])
  const [make, setMake] = useState(false)
  const [edit, setEdit] = useState<Port | null>(null)
  const [f, setF] = useState({ ip: '0.0.0.0', alias: '', ports: '25565-25600' })
  const drop = useAction(async () => {
    const r = await api.delete('/admin/nodes/{nodeId}/allocations', {
      path: { nodeId: id },
      body: { ids: chosen },
    })
    setChosen([])
    await refresh('/admin/nodes')
    toast(t('{n, plural, one {# port} other {# ports}} removed.', { n: r.removed }))
  })
  const remove = async (a: Port) => {
    const user = a.server?.name ?? a.machine?.name
    const yes = await confirm({
      title: t('Delete port {port}?', { port: String(a.port) }),
      body: a.server
        ? t('{name} loses this port with its next restart.', { name: user! })
        : a.machine
          ? t(
              '{name} cannot be reached through this port any more. If it is the one for SSH, that stops too.',
              {
                name: user!,
              },
            )
          : t('Servers and virtual machines do not get it any more.'),
      action: t('Delete'),
      danger: true,
    })
    if (!yes) return
    await api.delete('/admin/nodes/{nodeId}/allocations/{allocationId}', {
      path: { nodeId: id, allocationId: a.id },
    })
    setChosen((c) => c.filter((x) => x !== a.id))
    await refresh('/admin/nodes')
    toast(t('{n, plural, one {# port} other {# ports}} removed.', { n: 1 }))
  }
  const one = useAction(remove)
  const l = q.data ?? []
  const all = l.filter((a) => !a.server && !a.machine)
  return (
    <Panel
      flush
      title={t('Ports')}
      description={t('Servers and virtual machines only get ports from this list.')}
      actions={
        <>
          <Checkbox label={t('Only free ones')} checked={free} onChange={(e) => setFree(e.target.checked)} />
          {chosen.length > 0 && (
            <Button busy={drop.busy} onClick={() => drop.run()}>
              {t('Remove {n}', { n: chosen.length })}
            </Button>
          )}
          {manage && <Button onClick={() => setMake(true)}>{t('Add ports')}</Button>}
        </>
      }
    >
      <Load
        q={q}
        empty={
          !l.length && (
            <EmptyState title={t('No ports')} hint={t('Add a range, so servers can be created here.')} />
          )
        }
      >
        <div className="max-h-80 overflow-auto">
          <table className="w-full">
            <thead className="sticky top-0 bg-panel text-sm text-dim">
              <tr>
                {manage && (
                  <th className="w-10 px-4 py-2">
                    <Checkbox
                      label={<span className="sr-only">{t('Select all free ports')}</span>}
                      checked={all.length > 0 && chosen.length === all.length}
                      onChange={(e) => setChosen(e.target.checked ? all.map((a) => a.id) : [])}
                    />
                  </th>
                )}
                <th className="px-4 py-2 text-start font-normal">{t('Address')}</th>
                <th className="px-4 py-2 text-start font-normal">{t('Port')}</th>
                <th className="px-4 py-2 text-start font-normal">{t('Used by')}</th>
                {manage && (
                  <th className="w-12 px-4 py-2">
                    <span className="sr-only">{t('Actions')}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="rows">
              {l.map((a) => (
                <tr key={a.id}>
                  {manage && (
                    <td className="px-4 py-1.5">
                      <Checkbox
                        label={
                          <span className="sr-only">{t('Select port {port}', { port: String(a.port) })}</span>
                        }
                        disabled={!!a.server || !!a.machine}
                        checked={chosen.includes(a.id)}
                        onChange={(e) =>
                          setChosen(e.target.checked ? [...chosen, a.id] : chosen.filter((x) => x !== a.id))
                        }
                      />
                    </td>
                  )}
                  <td className="px-4 py-1.5">
                    <Sensitive>{a.alias ? `${a.alias} (${a.ip})` : a.ip}</Sensitive>
                  </td>
                  <td className="px-4 py-1.5 font-mono">{a.port}</td>
                  <td className="px-4 py-1.5">
                    {a.server ? (
                      <Link className="font-medium hover:underline" to={`/servers/${a.server.id}`}>
                        {a.server.name}
                      </Link>
                    ) : a.machine ? (
                      <Link className="font-medium hover:underline" to={`/vms/${a.machine.id}`}>
                        {a.machine.name}
                      </Link>
                    ) : a.usable ? (
                      <span className="text-dim">{t('free')}</span>
                    ) : (
                      <span className="text-warn">
                        {t('Not usable: used on another node with the same address')}
                      </span>
                    )}
                  </td>
                  {manage && (
                    <td className="px-4 py-1.5 text-end">
                      <Menu
                        label={t('Actions for {name}', { name: String(a.port) })}
                        items={[
                          { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(a) },
                          {
                            icon: <Trash2 />,
                            label: t('Delete'),
                            danger: true,
                            onClick: () => void one.run(a),
                          },
                        ]}
                      />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Load>
      {edit && <EditPort node={id} a={edit} onClose={() => setEdit(null)} />}
      {make && (
        <Dialog open onClose={() => setMake(false)} title={t('Add ports')}>
          <Form
            submit={t('Add')}
            cancel={() => setMake(false)}
            onSubmit={async () => {
              const r = await api.post('/admin/nodes/{nodeId}/allocations', {
                path: { nodeId: id },
                body: { ip: f.ip, alias: f.alias || null, ports: f.ports },
              })
              await refresh('/admin/nodes')
              setMake(false)
              toast(t('{n, plural, one {# port} other {# ports}} added.', { n: r.added }))
            }}
          >
            <Field
              label={t('IP address')}
              name="ip"
              hint={t('0.0.0.0 listens on every address of the machine.')}
            >
              <Input required value={f.ip} onChange={(e) => setF({ ...f, ip: e.target.value })} />
            </Field>
            <Field
              label={t('Ports')}
              name="ports"
              hint={t('Single ports and ranges, for example 25565, 25570-25600')}
            >
              <Input required value={f.ports} onChange={(e) => setF({ ...f, ports: e.target.value })} />
            </Field>
            <Field
              label={t('Shown as')}
              name="alias"
              optional
              hint={t('A domain that players see instead of the IP address')}
            >
              <Input value={f.alias} onChange={(e) => setF({ ...f, alias: e.target.value })} />
            </Field>
          </Form>
        </Dialog>
      )}
    </Panel>
  )
}
type Port = Result<'/admin/nodes/{nodeId}/allocations'>[number]
function EditPort({ node, a, onClose }: { node: string; a: Port; onClose: () => void }) {
  const [f, setF] = useState({ ip: a.ip, port: a.port, alias: a.alias ?? '' })
  return (
    <Dialog open onClose={onClose} title={t('Change port {port}', { port: String(a.port) })}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          await api.patch('/admin/nodes/{nodeId}/allocations/{allocationId}', {
            path: { nodeId: node, allocationId: a.id },
            body: { ip: f.ip, port: f.port, alias: f.alias || null },
          })
          await refresh('/admin/nodes')
          onClose()
          toast(t('Saved'))
        }}
      >
        {(a.server || a.machine) && (
          <Note>
            {a.server
              ? t('{name} uses this port. It listens on the new one after a restart.', {
                  name: a.server.name,
                })
              : t('{name} uses this port. The new one works at once, and the old one is closed.', {
                  name: a.machine!.name,
                })}
          </Note>
        )}
        <Field label={t('Port')} name="port">
          <Input
            type="number"
            required
            min={1}
            max={65535}
            value={f.port || ''}
            onChange={(e) => setF({ ...f, port: Number(e.target.value) })}
          />
        </Field>
        <Field label={t('IP address')} name="ip" hint={t('0.0.0.0 listens on every address of the machine.')}>
          <Input required value={f.ip} onChange={(e) => setF({ ...f, ip: e.target.value })} />
        </Field>
        <Field
          label={t('Shown as')}
          name="alias"
          optional
          hint={t('A domain that players see instead of the IP address')}
        >
          <Input value={f.alias} onChange={(e) => setF({ ...f, alias: e.target.value })} />
        </Field>
      </Form>
    </Dialog>
  )
}
function BackupNode({ n, onClose }: { n: Node; onClose: () => void }) {
  const targets = (useApi('/admin/backup-targets').data ?? []).filter((x) => x.kind !== 'local')
  const [target, setTarget] = useState('')
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Back up {name}', { name: n.name })}
      description={t(
        'Backs up every server and the configuration of the daemon. You can restore them on another machine.',
      )}
    >
      {targets.length ? (
        <Form
          submit={t('Start backup')}
          cancel={onClose}
          onSubmit={async () => {
            const r = await api.post('/admin/node-backups', {
              body: { nodeId: n.id, targetId: target || targets[0]!.id },
            })
            await refresh('/admin/node-backups')
            onClose()
            showJob(r.jobId)
            if (r.warning) toast(r.warning, { bad: true })
          }}
        >
          <Field label={t('Storage')}>
            <Select
              value={target || targets[0]!.id}
              onChange={(e) => setTarget(e.target.value)}
              options={targets.map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
        </Form>
      ) : (
        <div className="grid gap-4">
          <Note>{t('This needs storage outside of the node, such as S3 or SFTP.')}</Note>
          <LinkButton className="justify-self-start" to="/admin/backup-targets">
            {t('Backup storage')}
          </LinkButton>
        </div>
      )}
    </Dialog>
  )
}
function Backups() {
  const can = useCan()
  const q = useApi('/admin/node-backups', can('admin.backups.manage') ? {} : null)
  const [open, setOpen] = useState('')
  if (!q.data?.length) return null
  return (
    <div className="mt-6">
      <Panel title={t('Backups of whole nodes')} flush>
        <ul className="rows">
          {q.data.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{b.node}</span>{' '}
                <span className="text-dim">
                  {dateTime(b.createdAt)},{' '}
                  {t('{n, plural, one {# server} other {# servers}}', { n: b.servers })}
                </span>
              </span>
              <Badge
                tone={
                  b.status === 'succeeded'
                    ? 'ok'
                    : b.status === 'failed'
                      ? 'bad'
                      : b.status === 'partial'
                        ? 'warn'
                        : 'info'
                }
              >
                {b.status === 'succeeded'
                  ? t('Done')
                  : b.status === 'failed'
                    ? t('Failed')
                    : b.status === 'partial'
                      ? t('Partly done')
                      : t('Running')}
              </Badge>
              {b.jobId && (
                <Button size="sm" onClick={() => showJob(b.jobId!)}>
                  {t('Log')}
                </Button>
              )}
              <Button size="sm" onClick={() => setOpen(b.id)}>
                {t('Restore')}
              </Button>
              <Menu
                label={t('Actions for {name}', { name: b.node })}
                items={[
                  {
                    label: t('Forget'),
                    danger: true,
                    icon: <Trash2 />,
                    onClick: async () => {
                      if (
                        await confirm({
                          title: t('Forget this backup?'),
                          body: t('The backups of its servers stay and can be deleted there.'),
                          action: t('Forget'),
                          danger: true,
                        })
                      ) {
                        await api.delete('/admin/node-backups/{nodeBackupId}', {
                          path: { nodeBackupId: b.id },
                        })
                        await refresh('/admin/node-backups')
                      }
                    },
                  },
                ]}
              />
            </li>
          ))}
        </ul>
      </Panel>
      {open && <RestoreNode id={open} onClose={() => setOpen('')} />}
    </div>
  )
}
function RestoreNode({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useApi('/admin/node-backups/{nodeBackupId}', { path: { nodeBackupId: id } })
  const nodes = (useApi('/admin/nodes').data ?? []).filter((n) => n.status === 'online')
  const [node, setNode] = useState('')
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [start, setStart] = useState(true)
  const [ip, setIp] = useState('')
  const d = q.data
  const items = d?.items.filter((x) => x.backupId) ?? []
  const l = chosen ?? items.map((x) => x.serverId)
  const to = node || nodes.find((n) => n.id === d?.nodeId)?.id || nodes[0]?.id || ''
  return (
    <Dialog open wide onClose={onClose} title={t('Restore servers')}>
      <Load q={q}>
        {d && (
          <Form
            danger
            submit={t('Restore')}
            cancel={onClose}
            disabled={!l.length || !to}
            onSubmit={async () => {
              if (
                !(await confirm({
                  title: t('Restore {n, plural, one {# server} other {# servers}}?', { n: l.length }),
                  body: t('Their current files are replaced.'),
                  action: t('Restore'),
                  danger: true,
                }))
              )
                return
              const r = await api.post('/admin/node-backups/{nodeBackupId}/restore', {
                path: { nodeBackupId: id },
                body: { nodeId: to, servers: l, start, ...(ip ? { ip } : {}) },
              })
              onClose()
              showJob(r.jobId)
            }}
          >
            <Field label={t('To the node')}>
              <Select
                value={to}
                onChange={(e) => setNode(e.target.value)}
                options={nodes.map((n) => ({ value: n.id, label: n.name }))}
              />
            </Field>
            <fieldset>
              <legend className="mb-1 font-medium">{t('Servers')}</legend>
              <div className="grid gap-1">
                {d.items.map((x) => (
                  <Checkbox
                    key={x.serverId}
                    label={
                      <>
                        {x.name}{' '}
                        <span className="text-sm text-dim">
                          {x.error ?? (x.size !== null && bytes(x.size))}
                        </span>
                      </>
                    }
                    disabled={!x.backupId}
                    checked={l.includes(x.serverId)}
                    onChange={(e) =>
                      setChosen(e.target.checked ? [...l, x.serverId] : l.filter((y) => y !== x.serverId))
                    }
                  />
                ))}
              </div>
            </fieldset>
            <Field
              label={t('IP address on the new node')}
              optional
              hint={t('Only if its ports use another address.')}
            >
              <Input value={ip} onChange={(e) => setIp(e.target.value)} />
            </Field>
            <Checkbox
              label={t('Start the servers afterwards')}
              checked={start}
              onChange={(e) => setStart(e.target.checked)}
            />
            <details>
              <summary className="text-dim">{t('Configuration of the daemon')}</summary>
              <div className="mt-2">
                <Code>{d.daemonConfig}</Code>
              </div>
            </details>
          </Form>
        )}
      </Load>
    </Dialog>
  )
}

import type { VmFirewall } from '@airlink/schemas'
import { useParams } from '@tanstack/react-router'
import { ShieldUser, Trash2 } from 'lucide-react'
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from 'react'
import { NumberInput, TrafficNote, TrafficUse } from '../app/inputs.tsx'
import { showJob } from '../app/jobs.tsx'
import { Slot } from '../app/plugins.tsx'
import { useCan, useMe } from '../app/session.tsx'
import { rememberServer, useServerNav } from '../app/shell.tsx'
import {
  type CloudDraft,
  CloudFields,
  Experimental,
  emptyCloud,
  FirewallFields,
  isPrivate,
  nameOfUse,
  useVmsLive,
  VmBadge,
  type VmDetail,
  VmPower,
  vmHost,
} from '../app/vm.tsx'
import { VmLogin } from '../app/vm-login.tsx'
import { OpenPorts } from '../app/vm-ports.tsx'
import { ApiError, api, refresh, useApi } from '../lib/api.ts'
import { ago, bytes, dateTime, duration, percent } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import {
  Badge,
  Button,
  Cards,
  Checkbox,
  codeText,
  confirm,
  Definition,
  Dialog,
  EmptyState,
  Field,
  Form,
  IconButton,
  Input,
  Load,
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
} from '../ui/core.tsx'

const Serial = lazy(() => import('./vm-console.tsx'))
const Chart = lazy(async () => ({ default: (await import('../ui/chart.tsx')).Chart }))
/** Work is done as a task, which opens so that people see it. */
const started = (r: { jobId: string | null } | undefined) => {
  if (r?.jobId) showJob(r.jobId)
}

/** What the owner of this machine may install. */
const installable = <T extends { id: string }>(v: VmDetail, l: T[] = []) =>
  !v.limits.images ? l : l.filter((i) => v.limits.images!.includes(i.id))

function Frame({ children }: { children: (v: VmDetail) => ReactNode }) {
  const { vm } = useParams({ strict: false }) as { vm: string }
  const q = useApi('/vms/{vmId}', { path: { vmId: vm } }, { refetchInterval: 20_000 })
  const v = q.data
  useVmsLive(v ? [v.id] : [])
  useEffect(() => {
    if (v) document.title = `${v.name} · ${document.documentElement.dataset.name ?? 'Airlink'}`
  }, [v?.name])
  const [nav, me, can] = [useServerNav(), useMe(), useCan()]
  useEffect(() => {
    if (v)
      rememberServer({
        vm: true,
        id: v.id,
        name: v.name,
        permissions: [],
        relation: v.admin && v.owner.id !== me.id ? 'admin' : 'owner',
        minecraft: false,
        proxy: false,
        mods: false,
        tools: {},
      })
  }, [v?.id, v?.name, v?.owner.id])
  // Deleted, or given to somebody else.
  const gone = q.error instanceof ApiError && [403, 404].includes(q.error.status)
  useEffect(() => {
    if (gone) rememberServer(null)
  }, [gone])
  if (!v) return <Load q={q}>{null}</Load>
  return (
    <>
      <header className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="truncate">{v.name}</h1>
            <Experimental />
          </div>
          <p className="flex flex-wrap items-center gap-x-3 text-dim">
            <VmBadge v={v} />
            {vmHost(v) && (
              <span className="font-mono text-sm">
                <Sensitive copyable>{vmHost(v)!}</Sensitive>
              </span>
            )}
          </p>
        </div>
        <VmPower v={v} />
      </header>
      {nav[0]?.items[0]?.to === `/vms/${v.id}` && (
        <Tabs
          items={nav[0].items.map((e) => ({
            to: e.to,
            label: e.label,
            exact: !!e.exact,
            icon: <e.icon aria-hidden className="size-4 flex-none" strokeWidth={1.75} />,
          }))}
          end={
            can('admin.vms.read') && {
              to: `/admin/vms/${v.id}`,
              label: t('Admin'),
              icon: <ShieldUser aria-hidden className="size-4 flex-none" strokeWidth={1.75} />,
            }
          }
        />
      )}
      <div className="mb-4 grid gap-2 empty:hidden">
        {!v.node.online && (
          <Note kind="warn">
            {t(
              'The node “{name}” is not connected. The machine may still be running, but it cannot be controlled right now.',
              {
                name: v.node.name,
              },
            )}
          </Note>
        )}
        {v.suspended && (
          <Note kind="bad" title={t('This machine is suspended')}>
            {v.suspendReason}
          </Note>
        )}
        {(v.status === 'failed' || v.error) && (
          <Note
            kind="bad"
            title={v.status === 'failed' ? t('The machine is not ready') : t('The last task failed')}
          >
            {codeText(v.error ?? 'internal')}
          </Note>
        )}
        {v.state === 'offline' && v.stat.error && (
          <Note kind="bad" title={t('It did not start')}>
            <span className="font-mono text-sm wrap-anywhere">{v.stat.error}</span>
          </Note>
        )}
        <TrafficNote use={v.traffic} limit={v.trafficLimit} />
        <Slot name="vm.top" vm={v} />
      </div>
      {children(v)}
    </>
  )
}

// ── Overview ──────────────────────────────────────────────────────────────────
export const Overview = () => <Frame>{(v) => <OverviewBody v={v} />}</Frame>
function OverviewBody({ v }: { v: VmDetail }) {
  const on = v.state === 'running'
  return (
    <div className="grid grid-cols-1 gap-5">
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Screen v={v} />
        <div className="grid grid-cols-1 gap-5">
          <Panel title={t('Usage')}>
            <div className="grid gap-4">
              {(
                [
                  [
                    'CPU',
                    on ? (v.stat.cpu ?? 0) : 0,
                    v.vcpus * 100,
                    percent(on ? (v.stat.cpu ?? 0) : 0),
                    t('{n} vCPU', { n: v.vcpus }),
                  ],
                  [
                    t('Memory'),
                    on ? (v.stat.memory ?? 0) : 0,
                    v.memory,
                    bytes(on ? (v.stat.memory ?? 0) : 0),
                    bytes(v.memory),
                  ],
                  [t('Disk'), v.stat.disk ?? 0, v.disk, bytes(v.stat.disk ?? 0), bytes(v.disk)],
                ] as const
              ).map(([label, value, max, now, total]) => (
                <div key={label} className="grid gap-1">
                  <div className="flex justify-between gap-2">
                    <span className="text-dim">{label}</span>
                    <span>{`${now} / ${total}`}</span>
                  </div>
                  <Meter value={value} max={max} label={label} plain />
                </div>
              ))}
              <TrafficUse use={v.traffic} limit={v.trafficLimit} />
            </div>
          </Panel>
          <VmLogin v={v} />
          <Panel title={t('Details')}>
            <Definition
              items={[
                [t('System'), v.image ?? v.iso?.name ?? '–'],
                [t('Node'), v.node.name],
                on && !!v.stat.uptime && [t('On for'), duration(v.stat.uptime)],
              ]}
            />
          </Panel>
        </div>
      </div>
      <Usage v={v} />
    </div>
  )
}
type View = 'console' | 'screen'
const socket = (v: VmDetail, kind: View) =>
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/vms/${v.id}/${kind}`
function Screen({ v }: { v: VmDetail }) {
  const box = useRef<HTMLDivElement>(null)
  const rfb = useRef<any>(null)
  // Installers from an ISO draw a picture. Ready images talk on the serial line, which is real text.
  const [view, setView] = useState<View>(v.username ? 'console' : 'screen')
  const [state, setState] = useState<'off' | 'connecting' | 'on'>('off')
  const [n, again] = useState(0)
  const [text, setText] = useState<string | null>(null)
  const on = v.state === 'running' || v.state === 'stopping'
  useEffect(() => {
    if (!on || view !== 'screen' || __DEMO__) return
    let r: any
    let gone = false
    setState('connecting')
    void import('@novnc/novnc').then(({ default: RFB }) => {
      if (gone || !box.current) return
      r = new RFB(box.current, socket(v, 'screen'))
      r.scaleViewport = true
      r.background = 'black'
      r.addEventListener('connect', () => setState('on'))
      r.addEventListener('disconnect', () => {
        rfb.current = null
        if (!gone) setState('off')
      })
      rfb.current = r
    })
    return () => {
      gone = true
      rfb.current = null
      setState('off')
      r?.disconnect()
    }
  }, [on, v.id, view, n])
  /** The machine sees key presses, so signs on the upper half of a key need Shift like on a real keyboard. */
  const type = async (s: string) => {
    const r = rfb.current
    r?.focus()
    for (const c of s) {
      const code = c.codePointAt(0)!
      const shift = /[A-Z~!@#$%^&*()_+{}|:"<>?]/.test(c)
      if (shift) r?.sendKey(0xffe1, 'ShiftLeft', true)
      r?.sendKey(code < 0x100 ? code : 0x1000000 + code, null)
      if (shift) r?.sendKey(0xffe1, 'ShiftLeft', false)
      await new Promise((done) => setTimeout(done, 15))
    }
  }
  return (
    <section className="panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <Segmented<View>
          label={t('View')}
          value={view}
          onChange={setView}
          options={[
            { value: 'console', label: t('Console') },
            { value: 'screen', label: t('Screen') },
          ]}
        />
        {view === 'screen' && state === 'on' && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => rfb.current?.sendCtrlAltDel()}>
              Ctrl Alt Del
            </Button>
            <Button size="sm" onClick={() => setText('')}>
              {t('Type text')}
            </Button>
            <Button size="sm" onClick={() => void box.current?.requestFullscreen()}>
              {t('Full screen')}
            </Button>
          </div>
        )}
      </div>
      {on && view === 'console' ? (
        <Suspense fallback={<div className="h-96" />}>
          <Serial key={n} url={__DEMO__ ? null : socket(v, 'console')} onState={setState} />
          {state === 'off' && !__DEMO__ && (
            <p className="flex flex-wrap items-center gap-3 border-t px-5 py-3 text-dim">
              {t('The connection has ended.')}
              <Button size="sm" onClick={() => again(n + 1)}>
                {t('Connect again')}
              </Button>
            </p>
          )}
        </Suspense>
      ) : (
        <div
          className={
            on
              ? 'relative aspect-[4/3] max-h-[75dvh] w-full overflow-hidden rounded-b-xl bg-term'
              : 'relative h-64'
          }
        >
          <div ref={box} className="absolute inset-0" />
          {state !== 'on' && (
            <div className="absolute inset-0 grid place-content-center justify-items-center gap-3 text-center text-dim">
              {!on
                ? t('The machine is off.')
                : state === 'connecting'
                  ? t('Connecting')
                  : t('The connection has ended.')}
              {on && state === 'off' && <Button onClick={() => again(n + 1)}>{t('Connect again')}</Button>}
            </div>
          )}
        </div>
      )}
      <Dialog
        open={text !== null}
        onClose={() => setText(null)}
        title={t('Type text')}
        description={t(
          'It is typed key by key, for example a long password. The machine needs an English keyboard layout for signs.',
        )}
      >
        <Form
          submit={t('Type it')}
          cancel={() => setText(null)}
          onSubmit={async () => {
            const s = text ?? ''
            setText(null)
            await type(s)
          }}
        >
          <Field label={t('Text')}>
            <Input autoComplete="off" value={text ?? ''} onChange={(e) => setText(e.target.value)} />
          </Field>
        </Form>
      </Dialog>
    </section>
  )
}
const ranges = ['1h', '24h', '7d', '30d', '1y'] as const
function Usage({ v }: { v: VmDetail }) {
  const [range, setRange] = useState<(typeof ranges)[number]>('1h')
  const q = useApi(
    '/vms/{vmId}/metrics',
    { path: { vmId: v.id }, query: { range } },
    { keep: true, refetchInterval: 30_000 },
  )
  const d = q.data ?? []
  const at = d.map((x) => new Date(x.at).getTime() / 1000)
  return (
    <Panel
      title={t('Over time')}
      actions={
        <Segmented
          label={t('Period')}
          value={range}
          onChange={setRange}
          options={ranges.map((r) => ({ value: r, label: r }))}
        />
      }
    >
      <Load q={q} empty={!d.length && <EmptyState title={t('No data yet')} />}>
        <Suspense fallback={<div className="h-64" />}>
          <div className="grid gap-x-8 gap-y-5 md:grid-cols-3">
            <Chart
              label="CPU"
              at={at}
              series={[{ label: 'CPU', data: d.map((x) => x.cpu) }]}
              max={v.vcpus * 100}
              format={(n: number) => percent(n)}
            />
            <Chart
              label={t('Memory')}
              at={at}
              steps="bytes"
              series={[{ label: t('Memory'), data: d.map((x) => x.mem) }]}
              max={v.memory}
              format={(n: number) => bytes(n)}
            />
            <Chart
              label={t('Network')}
              at={at}
              steps="bytes"
              series={[
                { label: t('Received'), data: d.map((x) => x.netRx) },
                { label: t('Sent'), data: d.map((x) => x.netTx) },
              ]}
              format={(n: number) => `${bytes(n)}/s`}
            />
          </div>
        </Suspense>
      </Load>
    </Panel>
  )
}

// ── Network ───────────────────────────────────────────────────────────────────
export const NetworkPage = () => <Frame>{(v) => <NetworkBody key={v.id} v={v} />}</Frame>
function NetworkBody({ v }: { v: VmDetail }) {
  const [fw, setFw] = useState<VmFirewall>(v.firewall)
  const path = { vmId: v.id }
  const open = [
    ...(v.dns ? [{ ip: v.dns.host, hint: '' }] : []),
    ...(v.sharedIpv4 && !isPrivate(v.sharedIpv4)
      ? [
          {
            ip: v.sharedIpv4,
            hint: t('Shared with others. The open ports of this address lead to this machine.'),
          },
        ]
      : []),
    ...v.networks.filter((n) => !n.nat && !isPrivate(n.ip)).map((n) => ({ ip: n.ip, hint: '' })),
  ]
  return (
    <Cards>
      <Panel title={t('Addresses')} flush>
        {open.length ? (
          <ul className="rows">
            {open.map((x) => (
              <li key={x.ip} className="px-5 py-3">
                <span className="font-mono">
                  <Sensitive copyable>{x.ip}</Sensitive>
                </span>
                {x.hint && <p className="text-sm text-dim">{x.hint}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title={t('No public address yet')}
            hint={t('Ask an administrator if the machine should be reachable from outside.')}
          />
        )}
        {/* Nobody else can tell a system that was installed by hand what to enter. */}
        {!v.login && v.networks.length > 0 && (
          <details className="border-t px-5 py-3">
            <summary className="text-dim">{t('Set up the network by hand')}</summary>
            <ul className="mt-2 grid gap-1 font-mono text-sm">
              {v.networks.map((n) => (
                <li key={n.id}>
                  <Sensitive copyable>{`${n.ip}/${n.prefix}`}</Sensitive>{' '}
                  <span className="font-sans text-dim">{t('gateway {gateway}', { gateway: n.gateway })}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </Panel>
      <OpenPorts v={v} />
      <Panel
        title={t('Firewall')}
        description={t('It works on the node. Nothing inside the machine can switch it off.')}
      >
        {v.dns?.locked && v.dns.uses.length > 0 && (
          <div className="mb-4">
            <Note>
              {t('From outside, only {uses} is reachable because of the name.', {
                uses: v.dns.uses.map(nameOfUse).join(', '),
              })}
            </Note>
          </div>
        )}
        <Form
          submit={t('Save')}
          disabled={JSON.stringify(fw) === JSON.stringify(v.firewall)}
          onSubmit={async () => {
            await api.put('/vms/{vmId}/firewall', { path, body: fw })
            toast(t('The firewall is active.'))
          }}
        >
          <FirewallFields value={fw} mail={v.limits.mail} onChange={setFw} />
        </Form>
      </Panel>
    </Cards>
  )
}
// ── System ──────────────────────────────────────────────────────────
export const SystemPage = () => <Frame>{(v) => <SystemBody key={v.id} v={v} />}</Frame>
function SystemBody({ v }: { v: VmDetail }) {
  const path = { vmId: v.id }
  const cloud = useApi('/vms/{vmId}/cloud', { path })
  const images = installable(v, useApi('/vms/images', {}).data)
  const [c, setC] = useState<CloudDraft | null>(null)
  const [again, setAgain] = useState(false)
  const old = cloud.data
  const now: CloudDraft | null = c ?? (old ? { ...old, password: '' } : null)
  const isos = images.filter((i) => i.kind === 'iso')
  const iso = useAction(async (imageId: string | null, first: boolean) =>
    started(await api.put('/vms/{vmId}/iso', { path, body: { imageId, first } })),
  )
  return (
    <Cards>
      <Panel
        title={t('Installation disk')}
        description={t('An ISO in the drive of the machine. Changes are active after the next start.')}
      >
        {isos.length || v.iso ? (
          <div className="grid gap-4">
            <Field label={t('ISO')}>
              <Select
                value={v.iso?.id ?? ''}
                disabled={iso.busy}
                onChange={(e) => void iso.run(e.target.value || null, true)}
              >
                <option value="">{t('Empty')}</option>
                {isos.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </Select>
            </Field>
            {v.iso && (
              <Checkbox
                label={t('Start from it first')}
                checked={v.iso.first}
                onChange={(e) => void iso.run(v.iso!.id, e.target.checked)}
              />
            )}
          </div>
        ) : (
          <p className="text-dim">{t('There are no ISO images on this panel.')}</p>
        )}
      </Panel>
      <Panel
        title="cloud-init"
        description={t('User, keys and commands. Changes are applied at the next start.')}
      >
        <Load q={cloud}>
          {now ? (
            <Form
              submit={t('Save')}
              disabled={!c}
              onSubmit={async () => {
                await api.put('/vms/{vmId}/cloud', {
                  path,
                  body: { ...now, password: now.password || undefined } as any,
                })
                setC(null)
                toast(t('Saved. It is applied at the next start.'))
              }}
            >
              <CloudFields value={now} onChange={setC} hasPassword={!!old?.password} />
            </Form>
          ) : (
            <p className="text-dim">{t('This machine was installed by hand, without cloud-init.')}</p>
          )}
        </Load>
      </Panel>
      <Panel
        title={t('Install again')}
        description={t('A fresh system. The first disk is erased, further disks and backups stay.')}
      >
        <Button
          variant="danger"
          onClick={() => setAgain(true)}
          disabled={v.status !== 'ready' && v.status !== 'failed'}
        >
          {t('Choose a system')}
        </Button>
      </Panel>
      {again && <Again v={v} start={now} onClose={() => setAgain(false)} />}
    </Cards>
  )
}
function Again({ v, start, onClose }: { v: VmDetail; start: CloudDraft | null; onClose: () => void }) {
  const images = installable(v, useApi('/vms/images', {}).data).filter((i) => i.kind === 'cloud')
  const [id, setId] = useState('')
  const image = images.find((i) => i.id === id) ?? images.find((i) => i.name === v.image) ?? images[0]
  const [c, setC] = useState<CloudDraft | null>(null)
  const now = c ?? { ...(start ?? emptyCloud()), username: image?.username || start?.username || 'admin' }
  return (
    <Dialog open onClose={onClose} title={t('Install again')} wide>
      {image ? (
        <Form
          danger
          submit={t('Erase and install')}
          cancel={onClose}
          onSubmit={async () => {
            started(
              await api.post('/vms/{vmId}/reinstall', {
                path: { vmId: v.id },
                body: { imageId: image.id, cloud: { ...now, password: now.password || undefined } as any },
              }),
            )
            onClose()
          }}
        >
          <Note kind="warn">{t('Everything on the first disk is lost.')}</Note>
          <Field label={t('System')}>
            <Select
              value={image.id}
              onChange={(e) => {
                setId(e.target.value)
                setC({
                  ...now,
                  username: images.find((i) => i.id === e.target.value)?.username || now.username,
                })
              }}
              options={images.map((i) => ({ value: i.id, label: i.name }))}
            />
          </Field>
          <CloudFields value={now} onChange={setC} hasPassword={!!v.login && v.login.password !== 'none'} />
        </Form>
      ) : (
        <EmptyState title={t('There are no images yet')} />
      )}
    </Dialog>
  )
}

// ── Backups ───────────────────────────────────────────────────────────────────
export const BackupsPage = () => <Frame>{(v) => <BackupsBody key={v.id} v={v} />}</Frame>
function BackupsBody({ v }: { v: VmDetail }) {
  const path = { vmId: v.id }
  const q = useApi('/vms/{vmId}/backups', { path }, { refetchInterval: 15_000 })
  const [make, setMake] = useState<{ name: string; poolId: string } | null>(null)
  const [plan, setPlan] = useState(v.backup)
  const pools = q.data?.pools ?? []
  const label = (p: (typeof pools)[number]) =>
    p.elsewhere ? p.name : t('{name} (same node)', { name: p.name })
  const act = useAction(async (fn: () => Promise<{ jobId: string }>) => started(await fn()))
  const options = [
    { value: '', label: t('Choose automatically') },
    ...pools.map((p) => ({ value: p.id, label: label(p) })),
  ]
  return (
    <Cards>
      <Panel
        title={t('Backups')}
        description={
          q.data &&
          t('{n} of {max} used', {
            n: q.data.items.filter((b) => !b.automatic).length,
            max: q.data.limit,
          })
        }
        flush
        actions={
          <Button
            variant="primary"
            size="sm"
            disabled={!pools.length}
            onClick={() => setMake({ name: '', poolId: '' })}
          >
            {t('Back up now')}
          </Button>
        }
      >
        <Load
          q={q}
          empty={
            q.data &&
            !q.data.items.length && (
              <EmptyState
                title={t('No backups yet')}
                hint={
                  pools.length
                    ? t('The machine keeps running while it is backed up.')
                    : t('No storage for backups is set up.')
                }
              />
            )
          }
        >
          <ul className="rows">
            {q.data?.items.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {b.name || dateTime(b.createdAt)}
                    {b.automatic && <Tag>{t('automatic')}</Tag>}
                    {b.status === 'running' && <Badge tone="info">{t('Saving')}</Badge>}
                    {b.status === 'failed' && <Badge tone="bad">{codeText(b.error ?? 'internal')}</Badge>}
                  </p>
                  <p className="text-sm text-dim">{[bytes(b.size), b.place, ago(b.createdAt)].join(' · ')}</p>
                </div>
                {b.status === 'ready' && (
                  <Button
                    size="sm"
                    disabled={act.busy}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: t('Go back to this backup?'),
                          body: t('All disks return to {date}. What was written since then is lost.', {
                            date: dateTime(b.createdAt),
                          }),
                          action: t('Restore'),
                          danger: true,
                        })
                      )
                        void act.run(() =>
                          api.post('/vms/{vmId}/backups/{backupId}/restore', {
                            path: { ...path, backupId: b.id },
                          }),
                        )
                    }}
                  >
                    {t('Restore')}
                  </Button>
                )}
                {b.status !== 'running' && (
                  <IconButton
                    label={t('Delete backup')}
                    icon={<Trash2 className="size-4" />}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: t('Delete this backup?'),
                          action: t('Delete'),
                          danger: true,
                          body: '',
                        })
                      )
                        void act.run(() =>
                          api.delete('/vms/{vmId}/backups/{backupId}', { path: { ...path, backupId: b.id } }),
                        )
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        </Load>
      </Panel>
      <Panel title={t('Automatic backups')}>
        <Form
          submit={t('Save')}
          disabled={JSON.stringify(plan) === JSON.stringify(v.backup)}
          onSubmit={async () => {
            await api.put('/vms/{vmId}/backup-plan', { path, body: plan })
            toast(t('Saved'))
          }}
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t('How often')}>
              <Select
                value={plan.every}
                onChange={(e) => setPlan({ ...plan, every: e.target.value as 'day' })}
                options={[
                  { value: 'never', label: t('Never') },
                  { value: 'day', label: t('Every day') },
                  { value: 'week', label: t('Every week') },
                ]}
              />
            </Field>
            {plan.every !== 'never' && (
              <>
                <Field label={t('How many to keep')} name="keep">
                  <NumberInput
                    min={1}
                    max={100}
                    value={plan.keep}
                    onChange={(k) => setPlan({ ...plan, keep: k })}
                  />
                </Field>
                <Field label={t('Where')}>
                  <Select
                    value={plan.poolId ?? ''}
                    onChange={(e) => setPlan({ ...plan, poolId: e.target.value || null })}
                    options={options}
                  />
                </Field>
              </>
            )}
          </div>
        </Form>
      </Panel>
      <Dialog open={!!make} onClose={() => setMake(null)} title={t('Back up now')}>
        {make && (
          <Form
            submit={t('Back up now')}
            cancel={() => setMake(null)}
            onSubmit={async () => {
              started(
                await api.post('/vms/{vmId}/backups', {
                  path,
                  body: { name: make.name, ...(make.poolId ? { poolId: make.poolId } : {}) },
                }),
              )
              setMake(null)
            }}
          >
            <Field label={t('Name')} optional>
              <Input
                maxLength={100}
                value={make.name}
                onChange={(e) => setMake({ ...make, name: e.target.value })}
              />
            </Field>
            <Field
              label={t('Where')}
              hint={t('Another node is safer: a copy on the same one is lost together with it.')}
            >
              <Select
                value={make.poolId}
                onChange={(e) => setMake({ ...make, poolId: e.target.value })}
                options={options}
              />
            </Field>
          </Form>
        )}
      </Dialog>
    </Cards>
  )
}

// ── Settings ──────────────────────────────────────────────────────────────────
export const SettingsPage = () => <Frame>{(v) => <SettingsBody key={v.id} v={v} />}</Frame>
function SettingsBody({ v }: { v: VmDetail }) {
  const [name, setName] = useState(v.name)
  return (
    <>
      <PageHeader title={t('Settings')} />
      <Cards>
        <Panel title={t('General')}>
          <Form
            submit={t('Save')}
            disabled={name === v.name || !name.trim()}
            onSubmit={async () => {
              await api.patch('/vms/{vmId}', { path: { vmId: v.id }, body: { name } })
              await refresh('/vms')
              toast(t('Saved.'))
            }}
          >
            <Field label={t('Name')} name="name">
              <Input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </Form>
        </Panel>
      </Cards>
    </>
  )
}

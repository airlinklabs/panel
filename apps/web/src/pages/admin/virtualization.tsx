import type { VmNaming } from '@airlink/schemas'
import { Link } from '@tanstack/react-router'
import { Boxes, Cable, Disc3, HardDrive, Network, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Lines, NumberInput, SizeInput } from '../../app/inputs.tsx'
import { showJob } from '../../app/jobs.tsx'
import { useCan } from '../../app/session.tsx'
import { Experimental, NamingFields } from '../../app/vm.tsx'
import { api, type Result, useApi } from '../../lib/api.ts'
import { ago, bytes, number } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import {
  Badge,
  Button,
  Checkbox,
  Code,
  codeText,
  confirm,
  Dialog,
  EmptyState,
  errorText,
  Field,
  Form,
  Input,
  Load,
  Menu,
  Meter,
  Note,
  PageHeader,
  Panel,
  Segmented,
  Select,
  Tabs,
  Tag,
  Textarea,
  Toggle,
  toast,
  useAction,
} from '../../ui/core.tsx'

type All = Result<'/admin/vm'>
type Host = All['hosts'][number]
type Pool = All['pools'][number]
type Net = All['networks'][number]
type Tunnel = All['tunnels'][number]
type Image = All['images'][number]
interface Report {
  arch?: string
  hardware?: boolean
  kvm?: boolean
  compatible?: boolean
  emulation?: boolean
  ready?: boolean
  missing?: string[]
  installable?: boolean
  packages?: string
  qemu?: string
  wireguard?: boolean
  firewall?: boolean
  mounts?: { path: string; filesystem: string; device: string; total: number; free: number }[]
  disks?: { path: string; size: number; model: string }[]
  /** Free space in LVM: `lvm:<group>` or `lvm:<group>/<thin pool>` */
  spaces?: { path: string; size: number; free: number; thin: boolean }[]
  /** Every disk, also those that cannot be chosen. */
  drives?: {
    path: string
    size: number
    model: string | null
    use: 'system' | 'lvm' | 'mounted' | 'data' | 'empty'
    groups: string[]
  }[]
  addresses?: { device: string; ip: string; prefix: number }[]
}
const report = (h: Host | undefined) => (h?.report ?? {}) as Report

function Page({ actions, children }: { actions?: (d: All) => ReactNode; children: (d: All) => ReactNode }) {
  const q = useApi('/admin/vm', {}, { refetchInterval: 15_000 })
  const b = '/admin/virtualization'
  const c = { 'aria-hidden': true, className: 'size-4 flex-none', strokeWidth: 1.75 } as const
  return (
    <>
      <PageHeader
        title={t('Virtualization')}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {t('Virtual machines with KVM, next to your game servers.')} <Experimental />
          </span>
        }
        actions={q.data && actions?.(q.data)}
      />
      <Tabs
        items={[
          { to: b, label: t('Nodes'), exact: true, icon: <Boxes {...c} /> },
          { to: `${b}/storage`, label: t('Storage'), icon: <HardDrive {...c} /> },
          { to: `${b}/networks`, label: t('Networks'), icon: <Network {...c} /> },
          { to: `${b}/images`, label: t('Images'), icon: <Disc3 {...c} /> },
          { to: `${b}/clusters`, label: t('Clusters'), icon: <Cable {...c} /> },
        ]}
      />
      <Load q={q}>{q.data && children(q.data)}</Load>
    </>
  )
}
const nodeName = (d: All, id: string) => d.hosts.find((h) => h.nodeId === id)?.name ?? '–'
const enabled = (d: All) => d.hosts.filter((h) => h.enabled)
const NeedNode = () => (
  <div className="panel">
    <EmptyState
      title={t('No node can run virtual machines yet')}
      hint={t('Switch it on for a node first.')}
      action={
        <Link to={'/admin/virtualization' as any} className="link">
          {t('Nodes')}
        </Link>
      }
    />
  </div>
)
const ask = (name: string, body: string, action = t('Delete')) =>
  confirm({ title: t('Delete {name}?', { name }), body, action, danger: true })
function NodeSelect({ d, value, onChange }: { d: All; value: string; onChange: (id: string) => void }) {
  return (
    <Field label={t('Node')}>
      <Select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        options={enabled(d).map((h) => ({ value: h.nodeId, label: h.name }))}
      />
    </Field>
  )
}

// ── Nodes ─────────────────────────────────────────────────────────────────────
const roles = () =>
  [
    ['compute', t('Runs machines')],
    ['images', t('Keeps images and ISOs')],
    ['backups', t('Keeps backups')],
  ] as const
export function VirtualNodes() {
  const [on, setOn] = useState<Host | null>(null)
  const [edit, setEdit] = useState<Host | null>(null)
  const manage = useCan()('admin.vms.manage')
  const off = useAction((nodeId: string) =>
    api.post('/admin/vm/nodes/{nodeId}/disable', { path: { nodeId } }),
  )
  return (
    <Page>
      {(d) => (
        <div className="grid gap-4">
          {d.hosts.map((h) => {
            const r = report(h)
            const cluster = d.clusters.find((c) => c.id === h.clusterId)
            return (
              <section key={h.nodeId} className="panel px-5 py-4">
                <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
                  <div className="min-w-0 flex-1 basis-60">
                    <h2>{h.name}</h2>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                      <Badge tone={!h.online ? 'off' : h.enabled ? 'ok' : 'off'}>
                        {!h.online ? t('Offline') : h.enabled ? t('Switched on') : t('Switched off')}
                      </Badge>
                      {h.enabled && (
                        <span className="text-dim">
                          {[
                            t('{n, plural, one {# machine} other {# machines}}', { n: h.vms }),
                            r.qemu && `QEMU ${r.qemu}`,
                            r.kvm ? t('hardware virtualization') : t('emulated, slow'),
                            cluster && t('cluster {name}', { name: cluster.name }),
                            h.talkIp && t('talks over {ip}', { ip: h.talkIp }),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </div>
                    {h.enabled && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {roles()
                          .filter(([x]) => h.roles.includes(x))
                          .map(([x, label]) => (
                            <Tag key={x}>{label}</Tag>
                          ))}
                      </div>
                    )}
                  </div>
                  {h.enabled && (
                    <div className="grid flex-1 basis-72 grid-cols-2 gap-6 text-sm">
                      {(
                        [
                          ['vCPU', h.room.cpu, (n: number) => number(n)],
                          [t('Memory'), h.room.memory, (n: number) => bytes(n)],
                        ] as const
                      ).map(([label, x, f]) => (
                        <div key={label} className="grid content-start gap-1">
                          <span className="text-dim">{label}</span>
                          <span>{`${f(x.used)} / ${x.max === null ? '∞' : f(x.max)}`}</span>
                          <Meter label={label} value={x.used} max={x.max ?? x.total} />
                          {x.max !== null && x.max > x.total && (
                            <span className="text-dim">{t('{n} really there', { n: f(x.total) })}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {manage &&
                    (h.enabled ? (
                      <div className="flex gap-2">
                        <Button onClick={() => setEdit(h)}>{t('Set up')}</Button>
                        <Menu
                          label={t('Actions for {name}', { name: h.name })}
                          items={[
                            {
                              label: t('Switch off'),
                              danger: true,
                              disabled: h.vms > 0,
                              onClick: async () => {
                                if (
                                  await confirm({
                                    title: t('Switch virtual machines off on {name}?', { name: h.name }),
                                    body: t('Storage and networks stay saved. QEMU stays installed.'),
                                    action: t('Switch off'),
                                  })
                                )
                                  void off.run(h.nodeId)
                              },
                            },
                          ]}
                        />
                      </div>
                    ) : (
                      <Button variant="primary" disabled={!h.online || !h.supported} onClick={() => setOn(h)}>
                        {t('Switch on')}
                      </Button>
                    ))}
                </div>
                {!h.supported && (
                  <p className="mt-3 text-sm text-dim">{t('Update the daemon of this node first.')}</p>
                )}
                {h.problems.length > 0 && (
                  <div className="mt-3">
                    <Note kind="warn" title={t('The node reports problems')}>
                      <ul className="font-mono text-sm wrap-anywhere">
                        {h.problems.map((p) => (
                          <li key={p}>{p}</li>
                        ))}
                      </ul>
                    </Note>
                  </div>
                )}
              </section>
            )
          })}
          {on && <Enable h={on} onClose={() => setOn(null)} />}
          {edit && <HostForm d={d} h={edit} onClose={() => setEdit(null)} />}
        </div>
      )}
    </Page>
  )
}
function Enable({ h, onClose }: { h: Host; onClose: () => void }) {
  const [emulation, setEmulation] = useState(false)
  const [r, setR] = useState<Report | null>(null)
  const check = useAction(
    async () =>
      setR((await api.post('/admin/vm/nodes/{nodeId}/check', { path: { nodeId: h.nodeId } })) as Report),
    { quiet: true },
  )
  const [asked, setAsked] = useState(false)
  if (!asked) {
    setAsked(true)
    queueMicrotask(() => void check.run())
  }
  const why = !r
    ? null
    : r.arch !== 'x86_64'
      ? t('Only nodes with a 64-bit Intel or AMD processor are supported.')
      : !r.firewall
        ? t('The firewall of the daemon is switched off in its configuration. Machines need it.')
        : !r.kvm
          ? r.hardware
            ? t('The processor supports it, but KVM is not available. Is the node a container?')
            : t(
                'This node has no hardware virtualization (KVM). On your own computer you switch it on in the BIOS. With a rented server, ask the provider for a dedicated one or for nested virtualization.',
              )
          : null
  return (
    <Dialog open onClose={onClose} title={t('Virtual machines on {name}', { name: h.name })}>
      {!r ? (
        <Load q={{ isLoading: !check.error, error: check.error, refetch: () => check.run() }}>{null}</Load>
      ) : (
        <Form
          submit={r.ready ? t('Switch on') : t('Install and switch on')}
          cancel={onClose}
          disabled={!(r.compatible || (r.emulation && emulation)) || (!r.ready && !r.installable)}
          onSubmit={async () => {
            const x = await api.post('/admin/vm/nodes/{nodeId}/enable', {
              path: { nodeId: h.nodeId },
              body: { emulation },
            })
            if (x.jobId) showJob(x.jobId)
            else toast(t('Virtual machines are switched on.'))
            onClose()
          }}
        >
          {why ? (
            <Note kind="warn" title={t('This node does not fit')}>
              {why}
            </Note>
          ) : (
            <Note kind="ok">{t('This node has everything it needs.')}</Note>
          )}
          {!r.ready && r.installable && (
            <p>
              {t('These packages are installed from your distribution:')}{' '}
              <span className="font-mono text-sm">{r.packages}</span>
            </p>
          )}
          {!r.ready && !r.installable && (
            <Note kind="warn">
              {t('Only Debian and Ubuntu are set up automatically. Install these programs yourself: {list}', {
                list: r.missing?.join(', ') ?? '',
              })}
            </Note>
          )}
          {why && r.emulation && (
            <Checkbox
              label={t('Use it anyway, emulated')}
              hint={t('10 to 50 times slower. Only good for trying it out.')}
              checked={emulation}
              onChange={(e) => setEmulation(e.target.checked)}
            />
          )}
          <p className="text-sm text-dim">
            {t(
              'You also get a first storage in the data folder of the daemon and a private network. You can change both later.',
            )}
          </p>
        </Form>
      )}
    </Dialog>
  )
}
const startName = (d: All): VmNaming => ({
  domainId: d.domains[0]?.id ?? '',
  pattern: 'ssh-{n}.{node}',
  uses: [{ protocol: 'tcp', port: 22 }],
  locked: false,
})
function HostForm({ d, h, onClose }: { d: All; h: Host; onClose: () => void }) {
  const [x, setX] = useState({
    roles: h.roles,
    talkIp: h.talkIp ?? '',
    talkPort: h.talkPort,
    clusterId: h.clusterId ?? '',
    over: h.over,
    naming: h.naming as VmNaming | null,
  })
  const set = (y: Partial<typeof x>) => setX({ ...x, ...y })
  const own = report(h).addresses ?? []
  return (
    <Dialog open onClose={onClose} title={h.name} wide>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          await api.patch('/admin/vm/nodes/{nodeId}', {
            path: { nodeId: h.nodeId },
            body: { ...x, talkIp: x.talkIp || null, clusterId: x.clusterId || null },
          })
          onClose()
        }}
      >
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t('What this node does')}</legend>
          {roles().map(([r, label]) => (
            <Checkbox
              key={r}
              label={label}
              checked={x.roles.includes(r)}
              onChange={(e) =>
                set({ roles: e.target.checked ? [...x.roles, r] : x.roles.filter((k) => k !== r) })
              }
            />
          ))}
        </fieldset>
        <div className="grid gap-4 border-t pt-4 sm:grid-cols-3">
          <Field
            label={t('Talk address')}
            name="talkIp"
            hint={t(
              'Nodes of a cluster exchange disks, images and backups over it, encrypted. A private network is best.',
            )}
          >
            <Input
              className="font-mono text-sm"
              list="own-addresses"
              placeholder="10.0.0.1"
              value={x.talkIp}
              onChange={(e) => set({ talkIp: e.target.value.trim() })}
            />
            <datalist id="own-addresses">
              {own.map((a) => (
                <option key={a.ip} value={a.ip}>
                  {a.device}
                </option>
              ))}
            </datalist>
          </Field>
          <Field label={t('Port')} name="talkPort">
            <NumberInput
              required
              min={1}
              max={65535}
              value={x.talkPort}
              onChange={(talkPort) => set({ talkPort })}
            />
          </Field>
          <Field label={t('Cluster')} name="clusterId">
            <Select value={x.clusterId} onChange={(e) => set({ clusterId: e.target.value })}>
              <option value="">{t('None')}</option>
              {d.clusters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <fieldset className="border-t pt-4">
          <legend className="contents text-sm font-medium">{t('Overallocation')}</legend>
          <p className="mb-3 text-sm text-dim">
            {t('How much more than there really is may be given out, in percent. Empty means no limit.')}
          </p>
          <div className="grid gap-4 sm:grid-cols-3">
            {(
              [
                ['cpu', 'vCPU'],
                ['memory', t('Memory')],
                ['disk', t('Disk')],
              ] as const
            ).map(([k, label]) => (
              <Field key={k} label={label} name={`over.${k}`}>
                <Input
                  type="number"
                  min={0}
                  max={100000}
                  placeholder={t('No limit')}
                  value={x.over[k] ?? ''}
                  onChange={(e) =>
                    set({ over: { ...x.over, [k]: e.target.value === '' ? null : Number(e.target.value) } })
                  }
                />
              </Field>
            ))}
          </div>
          {(x.over.memory === null || x.over.memory > 0) && (
            <div className="mt-3">
              <Note kind="warn">
                {t('If machines really use more memory than the node has, Linux stops some of them.')}
              </Note>
            </div>
          )}
        </fieldset>
        <div className="grid gap-4 border-t pt-4">
          <Toggle
            label={t('Give every new machine a name')}
            hint={
              d.domains.length
                ? t('The panel creates the DNS records and removes them again with the machine.')
                : t('Connect a domain under “Domains” first.')
            }
            disabled={!d.domains.length}
            checked={!!x.naming}
            onChange={(v) => set({ naming: v ? startName(d) : null })}
          />
          {x.naming && (
            <NamingFields
              value={x.naming}
              onChange={(naming) => set({ naming })}
              domains={d.domains}
              example={{ name: 'web', node: h.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') }}
            />
          )}
        </div>
      </Form>
    </Dialog>
  )
}

// ── Storage ───────────────────────────────────────────────────────────────────
const kinds = () =>
  [
    ['disks', t('Disks of machines')],
    ['images', t('Images and ISOs')],
    ['backups', t('Backups')],
  ] as const
const lvmName = (path: string) => path.replace(/^lvm:/, '')
type Start = { nodeId: string; place: string }
/** What the node found, so a disk that is not used yet is not simply missing. */
function Drives({ h, onUse }: { h: Host; onUse: (s: Start) => void }) {
  const can = useCan()('admin.vms.manage')
  const check = useAction(() => api.post('/admin/vm/nodes/{nodeId}/check', { path: { nodeId: h.nodeId } }), {
    quiet: true,
  })
  const [seen, setSeen] = useState<Report | null>(null)
  const look = async () => {
    const x = await check.run()
    if (x) setSeen(x as Report)
  }
  // The saved report is as old as the last look. Disks may have been added since then.
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current || !can || !h.online) return
    asked.current = true
    void look()
  })
  const r = seen ?? report(h)
  const use = (place: string, name: string) =>
    can &&
    h.online && (
      <Button
        aria-label={t('Use {name} as storage', { name })}
        onClick={() => onUse({ nodeId: h.nodeId, place })}
      >
        {t('Use as storage')}
      </Button>
    )
  const row = 'flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-3'
  return (
    <div className="border-t border-line">
      <div className="flex items-center justify-between gap-2 px-5 pt-3">
        <h3 className="text-sm font-medium text-dim">{t('Disks of this node')}</h3>
        {can && h.online && (
          <Button aria-label={t('Search again')} busy={check.busy} onClick={() => void look()}>
            <RefreshCw aria-hidden className="size-4" />
          </Button>
        )}
      </div>
      {check.error ? <p className="px-5 pt-2 text-sm text-bad">{errorText(check.error)}</p> : null}
      {seen && !seen.drives && (
        <p className="px-5 py-3 text-sm text-dim">
          {t('Update the daemon of this node to see all of its disks.')}
        </p>
      )}
      <ul className="rows">
        {r.drives?.map((x) => (
          <li key={x.path} className={row}>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm">{x.path}</span>
                <Tag>
                  {
                    {
                      system: t('System disk'),
                      lvm: x.groups.length ? t('LVM: {names}', { names: x.groups.join(', ') }) : t('LVM'),
                      mounted: t('Mounted'),
                      data: t('Has data on it'),
                      empty: t('Empty'),
                    }[x.use]
                  }
                </Tag>
              </p>
              <p className="text-sm text-dim">{[bytes(x.size), x.model].filter(Boolean).join(' · ')}</p>
            </div>
            {x.use === 'empty' && use(`disk:${x.path}`, x.path)}
          </li>
        ))}
        {r.spaces?.map((x) => (
          <li key={x.path} className={row}>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm">{lvmName(x.path)}</span>
                <Tag>{x.thin ? t('LVM thin pool') : t('LVM volume group')}</Tag>
              </p>
              <p className="text-sm text-dim">
                {t('{free} of {total} can be used', { free: bytes(x.free), total: bytes(x.size) })}
              </p>
            </div>
            {use(`disk:${x.path}`, lvmName(x.path))}
          </li>
        ))}
      </ul>
    </div>
  )
}
export function Storage() {
  const [edit, setEdit] = useState<Pool | Start | true | null>(null)
  const act = useAction((fn: () => Promise<unknown>) => fn())
  return (
    <Page
      actions={(d) =>
        enabled(d).length > 0 && (
          <Button variant="primary" onClick={() => setEdit(true)}>
            {t('Add storage')}
          </Button>
        )
      }
    >
      {(d) =>
        !enabled(d).length ? (
          <NeedNode />
        ) : (
          <div className="grid gap-5">
            {enabled(d).map((h) => (
              <Panel key={h.nodeId} title={h.name} flush>
                <ul className="rows">
                  {d.pools
                    .filter((p) => p.nodeId === h.nodeId)
                    .map((p) => (
                      <li
                        key={p.id}
                        className="grid items-center gap-x-6 gap-y-2 px-5 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                      >
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-2 font-medium">
                            {p.name}
                            {kinds()
                              .filter(([k]) => p.kinds.includes(k))
                              .map(([k, label]) => (
                                <Tag key={k}>{label}</Tag>
                              ))}
                          </p>
                          <p className="truncate font-mono text-sm text-dim">
                            {p.mount || t('data folder of the daemon')}
                          </p>
                          {p.error && <p className="text-sm text-bad">{p.error}</p>}
                        </div>
                        <div className="grid gap-1 text-sm">
                          <span>
                            {t('{used} of {total} used', { used: bytes(p.used), total: bytes(p.total) })}
                            {p.promised > 0 && (
                              <span className="text-dim">
                                {' '}
                                · {t('{size} promised to machines', { size: bytes(p.promised) })}
                              </span>
                            )}
                          </span>
                          <Meter label={p.name} value={p.used} max={p.total} />
                        </div>
                        <Menu
                          label={t('Actions for {name}', { name: p.name })}
                          items={[
                            { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(p) },
                            {
                              icon: <Trash2 />,
                              label: t('Remove'),
                              danger: true,
                              onClick: async () => {
                                if (await ask(p.name, t('Its files stay on the node.'), t('Remove')))
                                  void act.run(() =>
                                    api.delete('/admin/vm/pools/{poolId}', { path: { poolId: p.id } }),
                                  )
                              },
                            },
                          ]}
                        />
                      </li>
                    ))}
                </ul>
                <Drives h={h} onUse={setEdit} />
              </Panel>
            ))}
            {edit && (
              <PoolForm
                d={d}
                p={edit !== true && 'id' in edit ? edit : null}
                start={edit !== true && 'place' in edit ? edit : null}
                onClose={() => setEdit(null)}
              />
            )}
          </div>
        )
      }
    </Page>
  )
}
function PoolForm({
  d,
  p,
  start,
  onClose,
}: {
  d: All
  p: Pool | null
  start: Start | null
  onClose: () => void
}) {
  const [nodeId, setNode] = useState(p?.nodeId ?? start?.nodeId ?? enabled(d)[0]!.nodeId)
  const h = d.hosts.find((x) => x.nodeId === nodeId)
  const check = useAction(() => api.post('/admin/vm/nodes/{nodeId}/check', { path: { nodeId } }))
  const [seen, setSeen] = useState<Report | null>(null)
  const r = seen ?? report(h)
  const used = d.pools.filter((x) => x.nodeId === nodeId).map((x) => x.mount)
  const [name, setName] = useState(p?.name ?? '')
  const [sel, setSel] = useState<string[]>(p?.kinds ?? ['disks', 'images', 'backups'])
  const [place, setPlace] = useState(start?.place ?? '')
  const free = r.mounts?.filter((m) => !used.includes(m.path)) ?? []
  const device = place.startsWith('disk:') ? place.slice(5) : null
  const lvm = !!device?.startsWith('lvm:')
  return (
    <Dialog open onClose={onClose} title={p ? p.name : t('Add storage')}>
      <Form
        submit={lvm ? t('Create and add') : device ? t('Format and add') : t('Save')}
        danger={!!device && !lvm}
        cancel={onClose}
        disabled={!sel.length || (!p && !place)}
        onSubmit={async () => {
          if (p)
            await api.patch('/admin/vm/pools/{poolId}', {
              path: { poolId: p.id },
              body: { name, kinds: sel as any },
            })
          else {
            const x = await api.post('/admin/vm/nodes/{nodeId}/pools', {
              path: { nodeId },
              body: { name, kinds: sel as any, ...(device ? { device } : { mount: place.slice(6) }) },
            })
            if (x.jobId) showJob(x.jobId)
          }
          onClose()
        }}
      >
        {!p && (
          <NodeSelect
            d={d}
            value={nodeId}
            onChange={(id) => {
              setNode(id)
              setSeen(null)
              setPlace('')
            }}
          />
        )}
        <Field label={t('Name')} name="name">
          <Input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {!p && (
          <Field
            label={t('Disk')}
            hint={t('Mounted disks of the node, free space in LVM, and new disks without anything on them.')}
          >
            <div className="flex gap-2">
              <Select value={place} onChange={(e) => setPlace(e.target.value)}>
                <option value="">
                  {free.length || r.disks?.length || r.spaces?.length
                    ? t('Choose a disk')
                    : t('Nothing found')}
                </option>
                {free.map((m) => (
                  <option key={m.path} value={`mount:${m.path}`}>
                    {t('{name} ({size} free)', { name: m.path, size: bytes(m.free) })}
                  </option>
                ))}
                {r.disks?.map((x) => (
                  <option key={x.path} value={`disk:${x.path}`}>
                    {t('{path}, empty, {size} {model}', {
                      path: x.path,
                      size: bytes(x.size),
                      model: x.model,
                    })}
                  </option>
                ))}
                {r.spaces?.map((x) => (
                  <option key={x.path} value={`disk:${x.path}`}>
                    {t('{name}, LVM, {size} free', { name: lvmName(x.path), size: bytes(x.free) })}
                  </option>
                ))}
              </Select>
              <Button
                aria-label={t('Search again')}
                busy={check.busy}
                onClick={async () => {
                  const x = await check.run()
                  if (x) setSeen(x as Report)
                }}
              >
                <RefreshCw aria-hidden className="size-4" />
              </Button>
            </div>
          </Field>
        )}
        {lvm && (
          <Note>
            {t(
              'A new volume takes the free space of {name}, except for a small reserve. Existing volumes stay untouched.',
              { name: lvmName(device!) },
            )}
          </Note>
        )}
        {device && !lvm && (
          <Note kind="warn">
            {t('{device} gets an ext4 file system and is mounted at every start of the node.', { device })}
          </Note>
        )}
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t('Used for')}</legend>
          {kinds().map(([k, label]) => (
            <Checkbox
              key={k}
              label={label}
              checked={sel.includes(k)}
              onChange={(e) => setSel(e.target.checked ? [...sel, k] : sel.filter((x) => x !== k))}
            />
          ))}
        </fieldset>
      </Form>
    </Dialog>
  )
}

// ── Networks and tunnels ──────────────────────────────────────────────────────
export function Networks() {
  const [net, setNet] = useState<Net | true | null>(null)
  const [tun, setTun] = useState<Tunnel | true | null>(null)
  const [other, setOther] = useState<Tunnel | null>(null)
  const act = useAction((fn: () => Promise<unknown>) => fn())
  return (
    <Page
      actions={(d) =>
        enabled(d).length > 0 && (
          <>
            <Button onClick={() => setTun(true)}>{t('Add WireGuard tunnel')}</Button>
            <Button variant="primary" onClick={() => setNet(true)}>
              {t('Add addresses')}
            </Button>
          </>
        )
      }
    >
      {(d) =>
        !enabled(d).length ? (
          <NeedNode />
        ) : (
          <div className="grid gap-5">
            <Panel title={t('Addresses for machines')} flush>
              {d.networks.length ? (
                <ul className="rows">
                  {d.networks.map((n) => (
                    <li key={n.id} className="flex items-center gap-4 px-5 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 font-medium">
                          {n.name} <span className="font-mono text-sm font-normal">{n.cidr}</span>
                          <Tag>
                            {n.nat
                              ? t('behind the node')
                              : n.tunnelId
                                ? t('through {name}', {
                                    name: d.tunnels.find((x) => x.id === n.tunnelId)?.name ?? '',
                                  })
                                : t('public')}
                          </Tag>
                        </p>
                        <p className="text-sm text-dim">
                          {[
                            nodeName(d, n.nodeId),
                            n.size === null
                              ? t('{n} in use', { n: n.used })
                              : t('{n} of {total} in use', { n: n.used, total: n.size }),
                          ].join(' · ')}
                        </p>
                      </div>
                      <Menu
                        label={t('Actions for {name}', { name: n.name })}
                        items={[
                          { icon: <Pencil />, label: t('Change'), onClick: () => setNet(n) },
                          {
                            icon: <Trash2 />,
                            label: t('Delete'),
                            danger: true,
                            disabled: n.used > 0,
                            onClick: async () => {
                              if (await ask(n.name, ''))
                                void act.run(() =>
                                  api.delete('/admin/vm/networks/{networkId}', { path: { networkId: n.id } }),
                                )
                            },
                          },
                        ]}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title={t('No addresses yet')} />
              )}
            </Panel>
            <Panel
              title={t('WireGuard')}
              description={t(
                'Brings addresses from another server to a node, for example when your own line has none.',
              )}
              flush
            >
              {d.tunnels.length ? (
                <ul className="rows">
                  {d.tunnels.map((x) => (
                    <li key={x.id} className="flex items-center gap-4 px-5 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">{x.name}</p>
                        <p className="truncate text-sm text-dim">
                          {[
                            nodeName(d, x.nodeId),
                            x.gatewayNodeId
                              ? t('addresses from {name}', { name: nodeName(d, x.gatewayNodeId) })
                              : x.endpoint || t('waits for the other end'),
                          ].join(' · ')}
                        </p>
                      </div>
                      <Menu
                        label={t('Actions for {name}', { name: x.name })}
                        items={[
                          !x.gatewayNodeId && {
                            icon: <Cable />,
                            label: t('Settings for the other end'),
                            onClick: () => setOther(x),
                          },
                          { icon: <Pencil />, label: t('Change'), onClick: () => setTun(x) },
                          {
                            icon: <Trash2 />,
                            label: t('Delete'),
                            danger: true,
                            onClick: async () => {
                              if (await ask(x.name, t('Its addresses have to be removed first.')))
                                void act.run(() =>
                                  api.delete('/admin/vm/tunnels/{tunnelId}', { path: { tunnelId: x.id } }),
                                )
                            },
                          },
                        ]}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title={t('No tunnels')} />
              )}
            </Panel>
            {net && <NetForm d={d} n={net === true ? null : net} onClose={() => setNet(null)} />}
            {tun && <TunnelForm d={d} x={tun === true ? null : tun} onClose={() => setTun(null)} />}
            {other && <OtherEnd d={d} x={other} onClose={() => setOther(null)} />}
          </div>
        )
      }
    </Page>
  )
}
function NetForm({ d, n, onClose }: { d: All; n: Net | null; onClose: () => void }) {
  const [nodeId, setNode] = useState(n?.nodeId ?? enabled(d)[0]!.nodeId)
  const [kind, setKind] = useState<'nat' | 'routed' | 'direct' | 'tunnel'>(
    !n ? 'routed' : n.nat ? 'nat' : n.tunnelId ? 'tunnel' : n.announce ? 'direct' : 'routed',
  )
  const [x, setX] = useState({
    name: n?.name ?? '',
    cidr: n?.cidr ?? '',
    gateway: n?.gateway ?? '',
    first: n?.first ?? '',
    last: n?.last ?? '',
    announce: n?.announce ?? false,
    tunnelId: n?.tunnelId ?? '',
    dns: n?.dns ?? [],
  })
  const set = (y: Partial<typeof x>) => setX({ ...x, ...y })
  const tunnels = d.tunnels.filter((k) => k.nodeId === nodeId)
  const tunnelId = x.tunnelId || tunnels[0]?.id || ''
  const v6 = x.cidr.includes(':')
  const hints = {
    nat: t('Private addresses. Machines go out with the address of the node, and single ports lead back in.'),
    routed: t('Your provider sends the whole network to the address of the node.'),
    direct: t(
      'Your provider expects the addresses at the network card of the node. The node answers for them. Some providers only allow it for registered network cards.',
    ),
    tunnel: t('The addresses arrive through a WireGuard tunnel.'),
  }
  return (
    <Dialog open onClose={onClose} title={n ? n.name : t('Add addresses')} wide>
      <Form
        submit={t('Save')}
        cancel={onClose}
        disabled={kind === 'tunnel' && !tunnelId}
        onSubmit={async () => {
          const body = {
            name: x.name,
            cidr: x.cidr.includes('/') ? x.cidr : `${x.cidr}/${v6 ? 128 : 32}`,
            nat: kind === 'nat',
            gateway: x.gateway || null,
            first: x.first || null,
            last: x.last || null,
            announce: kind === 'direct' || (kind === 'tunnel' && x.announce),
            tunnelId: kind === 'tunnel' ? tunnelId : null,
            dns: x.dns,
          }
          if (n) await api.put('/admin/vm/networks/{networkId}', { path: { networkId: n.id }, body })
          else await api.post('/admin/vm/nodes/{nodeId}/networks', { path: { nodeId }, body })
          onClose()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {!n && <NodeSelect d={d} value={nodeId} onChange={setNode} />}
          <Field label={t('Name')} name="name">
            <Input required maxLength={60} value={x.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
        </div>
        <Field label={t('How they get here')} hint={hints[kind]}>
          <Select
            value={kind}
            onChange={(e) => setKind(e.target.value as 'nat')}
            options={[
              { value: 'routed', label: t('Routed to the node') },
              { value: 'direct', label: t('In the network of the node') },
              { value: 'tunnel', label: t('Through WireGuard') },
              { value: 'nat', label: t('Private, behind the node') },
            ]}
          />
        </Field>
        {kind === 'tunnel' &&
          (tunnels.length ? (
            <>
              <Field label={t('Tunnel')}>
                <Select
                  value={tunnelId}
                  onChange={(e) => set({ tunnelId: e.target.value })}
                  options={tunnels.map((k) => ({ value: k.id, label: k.name }))}
                />
              </Field>
              {tunnels.find((k) => k.id === tunnelId)?.gatewayNodeId && (
                <Checkbox
                  label={t('The other node answers for the addresses')}
                  hint={t('Needed when its provider expects them at its network card.')}
                  checked={x.announce}
                  onChange={(e) => set({ announce: e.target.checked })}
                />
              )}
            </>
          ) : (
            <Note kind="warn">{t('Add a WireGuard tunnel for this node first.')}</Note>
          ))}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Network or single address')} name="cidr" hint={t('IPv4 or IPv6')}>
            <Input
              required
              className="font-mono text-sm"
              placeholder={kind === 'nat' ? '10.50.0.0/24' : '203.0.113.8/29'}
              value={x.cidr}
              onChange={(e) => set({ cidr: e.target.value.trim() })}
            />
          </Field>
          {!v6 && (
            <Field
              label={t('Gateway')}
              name="gateway"
              optional
              hint={t('The node itself takes this address towards the machines.')}
            >
              <Input
                className="font-mono text-sm"
                placeholder={t('The first address')}
                value={x.gateway}
                onChange={(e) => set({ gateway: e.target.value.trim() })}
              />
            </Field>
          )}
          <Field label={t('Give out from')} name="first" optional>
            <Input
              className="font-mono text-sm"
              value={x.first}
              onChange={(e) => set({ first: e.target.value.trim() })}
            />
          </Field>
          <Field label={t('Give out to')} name="last" optional>
            <Input
              className="font-mono text-sm"
              value={x.last}
              onChange={(e) => set({ last: e.target.value.trim() })}
            />
          </Field>
          <Field
            label={t('Name servers')}
            name="dns"
            optional
            hint={t('One per line. Empty: Cloudflare and Quad9.')}
          >
            <Lines mono rows={2} value={x.dns} onChange={(dns) => set({ dns })} />
          </Field>
        </div>
      </Form>
    </Dialog>
  )
}
/** Reads the file format of wg-quick, which most providers hand out. */
function parseWg(text: string) {
  const o: Record<string, string> = {}
  let part = ''
  for (const raw of text.split('\n')) {
    const l = raw.replace(/#.*/, '').trim()
    const s = /^\[(\w+)\]$/.exec(l)
    if (s) part = s[1]!.toLowerCase()
    const m = /^(\w+)\s*=\s*(.+)$/.exec(l)
    if (m) {
      const k = `${part}.${m[1]!.toLowerCase()}`
      o[k] = o[k] ? `${o[k]},${m[2]}` : m[2]!
    }
  }
  const list = (v?: string) =>
    v
      ?.split(',')
      .map((x) => x.trim())
      .filter(Boolean) ?? []
  return {
    privateKey: o['interface.privatekey'] ?? '',
    addresses: list(o['interface.address']),
    listenPort: Number(o['interface.listenport'] ?? 0),
    mtu: Number(o['interface.mtu'] ?? 1420),
    peerPublicKey: o['peer.publickey'] ?? '',
    presharedKey: o['peer.presharedkey'] ?? '',
    endpoint: o['peer.endpoint'] ?? '',
    allowedIps: list(o['peer.allowedips']),
    keepalive: Number(o['peer.persistentkeepalive'] ?? 25),
  }
}
function TunnelForm({ d, x: old, onClose }: { d: All; x: Tunnel | null; onClose: () => void }) {
  const [nodeId, setNode] = useState(old?.nodeId ?? enabled(d)[0]!.nodeId)
  const [name, setName] = useState(old?.name ?? '')
  const gates = enabled(d).filter((h) => h.nodeId !== nodeId)
  const [way, setWay] = useState<'node' | 'paste' | 'hand'>(old ? 'hand' : gates.length ? 'node' : 'paste')
  const [gate, setGate] = useState('')
  const [text, setText] = useState('')
  const [x, setX] = useState({
    privateKey: '',
    presharedKey: '',
    listenPort: old?.listenPort ?? 0,
    addresses: old?.addresses ?? [],
    mtu: old?.mtu ?? 1420,
    peerPublicKey: old?.peerPublicKey ?? '',
    endpoint: old?.endpoint ?? '',
    allowedIps: old?.allowedIps ?? ['0.0.0.0/0', '::/0'],
    keepalive: old?.keepalive ?? 25,
  })
  const set = (y: Partial<typeof x>) => setX({ ...x, ...y })
  const gatewayNodeId = gates.find((g) => g.nodeId === gate)?.nodeId ?? gates[0]?.nodeId
  return (
    <Dialog open onClose={onClose} title={old ? old.name : t('Add WireGuard tunnel')} wide>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          const v = way === 'paste' ? parseWg(text) : x
          const body = {
            ...v,
            name,
            privateKey: v.privateKey || undefined,
            presharedKey: v.presharedKey || undefined,
            allowedIps: v.allowedIps.length ? v.allowedIps : ['0.0.0.0/0', '::/0'],
          } as any
          if (old) await api.put('/admin/vm/tunnels/{tunnelId}', { path: { tunnelId: old.id }, body })
          else
            await api.post('/admin/vm/nodes/{nodeId}/tunnels', {
              path: { nodeId },
              body: way === 'node' ? { name, gatewayNodeId } : body,
            })
          onClose()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {!old && <NodeSelect d={d} value={nodeId} onChange={setNode} />}
          <Field label={t('Name')} name="name">
            <Input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        {!old && (
          <Segmented
            label={t('Other end')}
            value={way}
            onChange={setWay}
            options={[
              { value: 'node', label: t('Another node') },
              { value: 'paste', label: t('Paste settings') },
              { value: 'hand', label: t('By hand') },
            ]}
          />
        )}
        {way === 'node' &&
          !old &&
          (gates.length ? (
            <Field
              label={t('Node with the addresses')}
              hint={t(
                'Both ends are set up for you. That node must be reachable at its address on a UDP port from 51820.',
              )}
            >
              <Select
                value={gatewayNodeId ?? ''}
                onChange={(e) => setGate(e.target.value)}
                options={gates.map((g) => ({ value: g.nodeId, label: g.name }))}
              />
            </Field>
          ) : (
            <Note kind="warn">{t('No other node has virtual machines switched on.')}</Note>
          ))}
        {way === 'paste' && (
          <Field label={t('Settings')} hint={t('The content of the .conf file that you got for this end.')}>
            <Textarea
              required
              rows={11}
              className="font-mono text-sm"
              placeholder={
                '[Interface]\nPrivateKey = …\nAddress = 10.8.0.2/32\n\n[Peer]\nPublicKey = …\nEndpoint = vpn.example.com:51820\nAllowedIPs = 0.0.0.0/0'
              }
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </Field>
        )}
        {way === 'hand' && !old?.gatewayNodeId && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t('Public key of the other end')}
                name="peerPublicKey"
                optional
                hint={t('You can add it later.')}
              >
                <Input
                  className="font-mono text-sm"
                  value={x.peerPublicKey}
                  onChange={(e) => set({ peerPublicKey: e.target.value.trim() })}
                />
              </Field>
              <Field label={t('Address of the other end')} name="endpoint" optional>
                <Input
                  className="font-mono text-sm"
                  placeholder="vpn.example.com:51820"
                  value={x.endpoint}
                  onChange={(e) => set({ endpoint: e.target.value.trim() })}
                />
              </Field>
              <Field
                label={t('Own addresses in the tunnel')}
                name="addresses"
                optional
                hint={t('One per line.')}
              >
                <Lines mono rows={2} value={x.addresses} onChange={(addresses) => set({ addresses })} />
              </Field>
              <Field label={t('Allowed networks')} name="allowedIps" hint={t('One per line.')}>
                <Lines mono rows={2} value={x.allowedIps} onChange={(allowedIps) => set({ allowedIps })} />
              </Field>
              <Field
                label={t('Private key')}
                name="privateKey"
                optional
                hint={old ? t('Empty keeps the current one.') : t('Empty: a new one is made.')}
              >
                <Input
                  type="password"
                  autoComplete="off"
                  value={x.privateKey}
                  onChange={(e) => set({ privateKey: e.target.value.trim() })}
                />
              </Field>
              <Field label={t('Shared key')} name="presharedKey" optional>
                <Input
                  type="password"
                  autoComplete="off"
                  value={x.presharedKey}
                  onChange={(e) => set({ presharedKey: e.target.value.trim() })}
                />
              </Field>
              <Field label={t('Port of this end')} name="listenPort" hint={t('0 picks one.')}>
                <NumberInput
                  min={0}
                  max={65535}
                  value={x.listenPort}
                  onChange={(listenPort) => set({ listenPort })}
                />
              </Field>
              <Field label="MTU" name="mtu">
                <NumberInput min={1280} max={9000} value={x.mtu} onChange={(mtu) => set({ mtu })} />
              </Field>
            </div>
          </>
        )}
      </Form>
    </Dialog>
  )
}
function OtherEnd({ d, x, onClose }: { d: All; x: Tunnel; onClose: () => void }) {
  const nets = d.networks.filter((n) => n.tunnelId === x.id).map((n) => n.cidr)
  const conf = `[Interface]
PrivateKey = ${t('(private key of the other end)')}
ListenPort = 51820

[Peer]
PublicKey = ${x.publicKey}
AllowedIPs = ${[...x.addresses, ...nets].join(', ') || t('(your addresses)')}`
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Settings for the other end')}
      description={t('For a server with wg-quick, for example in /etc/wireguard/wg0.conf.')}
      wide
    >
      <div className="grid gap-4">
        <pre className="overflow-x-auto rounded-lg border bg-field p-4 font-mono text-sm">{conf}</pre>
        <Field label={t('Public key of this node')}>
          <Code>{x.publicKey}</Code>
        </Field>
        {!nets.length && (
          <Note>{t('Add the addresses that come through this tunnel first. Then they appear here.')}</Note>
        )}
        <p className="text-sm text-dim">
          {t('The other server also has to forward packets:')}{' '}
          <span className="font-mono">sysctl -w net.ipv4.ip_forward=1 net.ipv6.conf.all.forwarding=1</span>
        </p>
      </div>
    </Dialog>
  )
}

// ── Images ────────────────────────────────────────────────────────────────────
export function VmImages() {
  const [edit, setEdit] = useState<Image | true | null>(null)
  const [list, setList] = useState(false)
  const act = useAction((fn: () => Promise<unknown>) => fn())
  return (
    <Page
      actions={() => (
        <>
          <Button onClick={() => setEdit(true)}>{t('Add your own')}</Button>
          <Button variant="primary" onClick={() => setList(true)}>
            {t('Add systems')}
          </Button>
        </>
      )}
    >
      {(d) => (
        <div className="panel">
          {d.images.length ? (
            <ul className="rows">
              {d.images.map((i) => {
                const on = i.files.flatMap((f) => {
                  const p = d.pools.find((x) => x.id === f.poolId)
                  return p ? [{ ...f, node: nodeName(d, p.nodeId) }] : []
                })
                const bad = on.find((f) => f.status === 'failed')
                return (
                  <li key={i.id} className="flex items-center gap-4 px-5 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        {i.name}
                        <Tag>{i.kind === 'iso' ? 'ISO' : t('cloud image')}</Tag>
                        {!i.enabled && <Tag>{t('hidden')}</Tag>}
                      </p>
                      <p className="truncate text-sm text-dim">
                        {[
                          i.size > 0 && bytes(i.size),
                          on.some((f) => f.status === 'ready')
                            ? t('on {nodes}', {
                                nodes: on
                                  .filter((f) => f.status === 'ready')
                                  .map((f) => f.node)
                                  .join(', '),
                              })
                            : t('is loaded when it is needed'),
                          i.url,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      {bad && (
                        <p className="text-sm text-bad">{`${bad.node}: ${codeText(bad.error ?? 'internal')}`}</p>
                      )}
                    </div>
                    <Menu
                      label={t('Actions for {name}', { name: i.name })}
                      items={[
                        ...enabled(d).map((h) => {
                          const has = on.some((f) => f.node === h.name && f.status === 'ready')
                          return {
                            icon: <RefreshCw />,
                            label: has
                              ? t('Load the newest version to {name}', { name: h.name })
                              : t('Load to {name}', { name: h.name }),
                            disabled: !h.online,
                            onClick: () =>
                              void act.run(async () =>
                                showJob(
                                  (
                                    await api.post('/admin/vm/images/{imageId}/load', {
                                      path: { imageId: i.id },
                                      body: { nodeId: h.nodeId, fresh: has },
                                    })
                                  ).jobId,
                                ),
                              ),
                          }
                        }),
                        { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(i) },
                        {
                          icon: <Trash2 />,
                          label: t('Delete'),
                          danger: true,
                          onClick: async () => {
                            if (await ask(i.name, t('Installed machines keep working.')))
                              void act.run(() =>
                                api.delete('/admin/vm/images/{imageId}', { path: { imageId: i.id } }),
                              )
                          },
                        },
                      ]}
                    />
                  </li>
                )
              })}
            </ul>
          ) : (
            <EmptyState
              title={t('There are no images yet')}
              hint={t('Images are the systems that machines are made from.')}
              action={
                <Button variant="primary" onClick={() => setList(true)}>
                  {t('Add systems')}
                </Button>
              }
            />
          )}
          {edit && <ImageForm i={edit === true ? null : edit} onClose={() => setEdit(null)} />}
          {list && <Catalogue have={d.images.map((i) => i.url)} onClose={() => setList(false)} />}
        </div>
      )}
    </Page>
  )
}
function Catalogue({ have, onClose }: { have: string[]; onClose: () => void }) {
  const q = useApi('/admin/vm/catalogue')
  const free = q.data?.filter((x) => !have.includes(x.url)) ?? []
  const [sel, setSel] = useState<string[]>([])
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Add systems')}
      description={t(
        'Official cloud images. They are downloaded from their makers when a machine needs them.',
      )}
    >
      <Load q={q} empty={!free.length && <EmptyState title={t('All of them are added already')} />}>
        <Form
          submit={t('Add {n, plural, one {# system} other {# systems}}', { n: sel.length })}
          disabled={!sel.length}
          cancel={onClose}
          onSubmit={async () => {
            for (const x of free.filter((k) => sel.includes(k.url)))
              await api.post('/admin/vm/images', { body: { ...x, kind: 'cloud' } })
            onClose()
          }}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            {free.map((x) => (
              <Checkbox
                key={x.url}
                label={x.name}
                checked={sel.includes(x.url)}
                onChange={(e) => setSel(e.target.checked ? [...sel, x.url] : sel.filter((u) => u !== x.url))}
              />
            ))}
          </div>
        </Form>
      </Load>
    </Dialog>
  )
}
function ImageForm({ i, onClose }: { i: Image | null; onClose: () => void }) {
  const [x, setX] = useState({
    name: i?.name ?? '',
    kind: i?.kind ?? ('iso' as const),
    url: i?.url ?? '',
    checksum: i?.checksum ?? '',
    os: i?.os ?? '',
    username: i?.username ?? '',
    minDisk: i?.minDisk ?? 0,
    enabled: i?.enabled ?? true,
  })
  const set = (y: Partial<typeof x>) => setX({ ...x, ...y } as typeof x)
  return (
    <Dialog open onClose={onClose} title={i ? i.name : t('Add your own')} wide>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          if (i) await api.put('/admin/vm/images/{imageId}', { path: { imageId: i.id }, body: x })
          else await api.post('/admin/vm/images', { body: x })
          onClose()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} name="name">
            <Input required maxLength={100} value={x.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field
            label={t('Kind')}
            hint={
              x.kind === 'iso'
                ? t('An installer that people go through on the screen.')
                : t('A ready system with cloud-init (qcow2 or raw).')
            }
          >
            <Select
              value={x.kind}
              onChange={(e) => set({ kind: e.target.value as 'iso' })}
              options={[
                { value: 'iso', label: t('ISO installer') },
                { value: 'cloud', label: t('Cloud image') },
              ]}
            />
          </Field>
        </div>
        <Field label={t('Download address')} name="url">
          <Input
            required
            type="url"
            placeholder="https://"
            value={x.url}
            onChange={(e) => set({ url: e.target.value.trim() })}
          />
        </Field>
        <Field label={t('Checksum (SHA-256 or SHA-512)')} name="checksum" optional>
          <Input
            className="font-mono text-sm"
            value={x.checksum}
            onChange={(e) => set({ checksum: e.target.value.trim() })}
          />
        </Field>
        {x.kind === 'cloud' && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t('Usual user name')} name="username" optional>
              <Input value={x.username} onChange={(e) => set({ username: e.target.value.trim() })} />
            </Field>
            <Field label={t('System')} name="os" optional hint={t('Alpine needs “alpine” here.')}>
              <Input placeholder="debian" value={x.os} onChange={(e) => set({ os: e.target.value.trim() })} />
            </Field>
            <Field label={t('Smallest disk')} name="minDisk" optional>
              <SizeInput value={x.minDisk} onChange={(minDisk) => set({ minDisk })} />
            </Field>
          </div>
        )}
        <Checkbox
          label={t('Can be chosen')}
          checked={x.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
        />
      </Form>
    </Dialog>
  )
}

// ── Clusters ──────────────────────────────────────────────────────────────────
const speed = (bits: number) =>
  bits >= 1e9 ? `${number(bits / 1e9, 1)} Gbit/s` : `${number(bits / 1e6)} Mbit/s`
export function Clusters() {
  const [make, setMake] = useState<string | null>(null)
  const act = useAction((fn: () => Promise<unknown>) => fn())
  return (
    <Page
      actions={() => (
        <Button variant="primary" onClick={() => setMake('')}>
          {t('Create cluster')}
        </Button>
      )}
    >
      {(d) => (
        <div className="grid gap-5">
          {!d.clusters.length && (
            <div className="panel">
              <EmptyState
                title={t('No clusters yet')}
                hint={t(
                  'Nodes of a cluster work together: one keeps images, another backups, and machines can move between them.',
                )}
              />
            </div>
          )}
          {d.clusters.map((c) => {
            const mine = d.hosts.filter((h) => h.clusterId === c.id)
            const others = enabled(d).filter((h) => !h.clusterId)
            return (
              <Panel
                key={c.id}
                title={c.name}
                description={
                  c.checkedAt ? t('Checked {time}', { time: ago(c.checkedAt) }) : t('Not checked yet')
                }
                flush
                actions={
                  <>
                    <Button
                      size="sm"
                      busy={act.busy}
                      disabled={mine.length < 2}
                      onClick={() =>
                        act.run(async () => {
                          const r = await api.post('/admin/vm/clusters/{clusterId}/check', {
                            path: { clusterId: c.id },
                          })
                          const bad = r.filter((l) => !l.ok).length
                          toast(
                            bad
                              ? t('{n, plural, one {# connection} other {# connections}} did not work.', {
                                  n: bad,
                                })
                              : t('All connections work.'),
                            { bad: bad > 0 },
                          )
                        })
                      }
                    >
                      {t('Check connections')}
                    </Button>
                    <Menu
                      label={t('Actions for {name}', { name: c.name })}
                      items={[
                        ...others.map((h) => ({
                          label: t('Add {name}', { name: h.name }),
                          onClick: () =>
                            void act.run(() =>
                              api.patch('/admin/vm/nodes/{nodeId}', {
                                path: { nodeId: h.nodeId },
                                body: { clusterId: c.id },
                              }),
                            ),
                        })),
                        {
                          icon: <Trash2 />,
                          label: t('Dissolve'),
                          danger: true,
                          onClick: async () => {
                            if (await ask(c.name, t('Nodes and machines stay as they are.'), t('Dissolve')))
                              void act.run(() =>
                                api.delete('/admin/vm/clusters/{clusterId}', { path: { clusterId: c.id } }),
                              )
                          },
                        },
                      ]}
                    />
                  </>
                }
              >
                {mine.length ? (
                  <ul className="rows">
                    {mine.map((h) => (
                      <li key={h.nodeId} className="grid gap-x-6 gap-y-2 px-5 py-3 md:grid-cols-2">
                        <div className="min-w-0">
                          <p className="font-medium">{h.name}</p>
                          <p className="text-sm text-dim">
                            {h.talkIp ? (
                              <span className="font-mono">{`${h.talkIp}:${h.talkPort}`}</span>
                            ) : (
                              t('Has no talk address. Set one under “Nodes”.')
                            )}
                          </p>
                        </div>
                        <ul className="grid gap-1 text-sm">
                          {c.links
                            .filter((l) => l.from === h.nodeId)
                            .map((l) => (
                              <li key={l.to} className="min-w-0">
                                <Badge tone={l.ok ? 'ok' : 'bad'}>
                                  {t('to {name}', { name: nodeName(d, l.to) })}
                                </Badge>{' '}
                                <span className="text-dim wrap-anywhere">
                                  {l.ok
                                    ? [
                                        l.latency !== null && `${number(l.latency, 1)} ms`,
                                        l.speed !== null && speed(l.speed),
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')
                                    : l.error}
                                </span>
                              </li>
                            ))}
                        </ul>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState title={t('No nodes yet')} hint={t('Add them with the menu above.')} />
                )}
              </Panel>
            )
          })}
          <Dialog open={make !== null} onClose={() => setMake(null)} title={t('Create cluster')}>
            <Form
              submit={t('Create cluster')}
              cancel={() => setMake(null)}
              onSubmit={async () => {
                await api.post('/admin/vm/clusters', { body: { name: make ?? '' } })
                setMake(null)
              }}
            >
              <Field label={t('Name')} name="name">
                <Input required maxLength={60} value={make ?? ''} onChange={(e) => setMake(e.target.value)} />
              </Field>
            </Form>
          </Dialog>
        </div>
      )}
    </Page>
  )
}

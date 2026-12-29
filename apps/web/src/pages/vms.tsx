import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowRightLeft, Ban, CircleCheck, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { EditVm } from '../app/edit-vm.tsx'
import {
  GiB,
  NumberInput,
  SizeInput,
  SpeedField,
  startTraffic,
  TrafficFields,
  UserPicker,
  type UserRow,
} from '../app/inputs.tsx'
import { showJob } from '../app/jobs.tsx'
import { useCan, useMe } from '../app/session.tsx'
import {
  type CloudDraft,
  CloudFields,
  Experimental,
  emptyCloud,
  FirewallFields,
  useVmsLive,
  type Vm,
  VmBadge,
  vmHost,
} from '../app/vm.tsx'
import { api, refresh, useApi } from '../lib/api.ts'
import { bytes, percent } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { history, place } from '../lib/place.ts'
import {
  Button,
  Checkbox,
  confirm,
  Dialog,
  EmptyState,
  Field,
  Form,
  Input,
  LinkButton,
  Load,
  Menu,
  Note,
  PageHeader,
  Panel,
  Select,
  Sensitive,
  toast,
  useAction,
  useDebounced,
} from '../ui/core.tsx'

export function Vms() {
  const can = useCan()
  const p = new URLSearchParams(place.search)
  const [search, setSearch] = useState('')
  const [node, setNode] = useState(p.get('node') ?? '')
  const nodes = useApi('/admin/nodes', can('admin.nodes.read') ? {} : null).data ?? []
  const text = useDebounced(search)
  const q = useApi(
    '/vms',
    { query: { all: 'true' as any, search: text, nodeId: node } },
    { keep: true, refetchInterval: 30_000 },
  )
  const l = q.data ?? []
  // Only an empty list has to know whether a node can run machines at all.
  const hosts = useApi('/admin/vm', q.data && !l.length ? {} : null).data?.hosts
  const ready = !!hosts?.some((h) => h.enabled)
  useVmsLive(l.map((v) => v.id))
  const [chosen, setChosen] = useState<string[]>([])
  const [edit, setEdit] = useState(p.get('open') ?? '')
  const [move, setMove] = useState<Vm | null>(null)
  const [suspend, setSuspend] = useState<Vm | null>(null)
  const manage = can('admin.vms.manage')
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/vms')
  })
  const many = (action: 'start' | 'stop' | 'restart') =>
    act.run(async () => {
      const r = await Promise.allSettled(
        chosen.map((vmId) => api.post('/vms/{vmId}/power', { path: { vmId }, body: { action } })),
      )
      const bad = r.filter((x) => x.status === 'rejected').length
      setChosen([])
      toast(bad ? t('{n} of {total} did not work.', { n: bad, total: r.length }) : t('Done.'), {
        bad: bad > 0,
      })
    })
  const remove = async (v: Vm) => {
    if (
      await confirm({
        title: t('Delete {name}?', { name: v.name }),
        body: v.node.online
          ? t('The machine, its disks and its backups are deleted for good.')
          : t('The node is offline. The machine is removed from the panel, but its files stay on the node.'),
        action: t('Delete'),
        danger: true,
        typed: v.name,
      })
    )
      void act.run(async () => {
        const r = await api.delete('/vms/{vmId}', {
          path: { vmId: v.id },
          query: { force: String(!v.node.online) as any },
        })
        showJob(r.jobId)
      })
  }
  const all = l.length > 0 && l.every((v) => chosen.includes(v.id))
  return (
    <>
      <PageHeader
        title={t('Virtual machines')}
        icon={null}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {t('Whole computers with their own system.')} <Experimental />
          </span>
        }
        actions={
          manage && (
            <LinkButton variant="primary" to="/admin/vms/new">
              {t('Create machine')}
            </LinkButton>
          )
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
              {t('Shut down')}
            </Button>
          </span>
        )}
      </div>
      <div className="panel">
        <Load
          q={q}
          rows={10}
          empty={
            q.data &&
            !l.length && (
              <EmptyState
                title={text || node ? t('Nothing found') : t('No virtual machines yet')}
                hint={
                  text || node || !manage || !hosts
                    ? undefined
                    : ready
                      ? t('Create your first one with the button at the top.')
                      : t('Switch the feature on for a node first, then create a machine.')
                }
                action={
                  !text &&
                  !node &&
                  manage &&
                  hosts &&
                  !ready && <LinkButton to="/admin/virtualization">{t('Virtualization')}</LinkButton>
                }
              />
            )
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b text-sm text-dim">
                <tr>
                  <th className="w-8 ps-4">
                    <Checkbox
                      label={<span className="sr-only">{t('Select all')}</span>}
                      checked={all}
                      onChange={(e) => setChosen(e.target.checked ? l.map((v) => v.id) : [])}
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
                {l.map((v) => {
                  const on = v.state === 'running'
                  return (
                    <tr key={v.id}>
                      <td className="ps-4">
                        <Checkbox
                          label={<span className="sr-only">{t('Select {name}', { name: v.name })}</span>}
                          checked={chosen.includes(v.id)}
                          onChange={(e) =>
                            setChosen(e.target.checked ? [...chosen, v.id] : chosen.filter((x) => x !== v.id))
                          }
                        />
                      </td>
                      <td className="min-w-40 px-3 py-1.5">
                        <Link className="font-medium hover:underline" to={`/vms/${v.id}` as string}>
                          {v.name}
                        </Link>
                        <span className="block text-sm text-dim">
                          {vmHost(v) && <Sensitive>{vmHost(v)!}</Sensitive>}
                        </span>
                      </td>
                      <td className="px-3">
                        <VmBadge v={v} />
                      </td>
                      <td className="px-3 whitespace-nowrap">{v.owner.username}</td>
                      <td className="px-3 whitespace-nowrap">{v.node.name}</td>
                      <td className="px-3 text-end tabular-nums">{on ? percent(v.stat.cpu ?? 0) : '–'}</td>
                      <td className="px-3 text-end whitespace-nowrap tabular-nums">
                        {on ? bytes(v.stat.memory ?? 0) : '–'}
                        <span className="text-dim"> / {bytes(v.memory)}</span>
                      </td>
                      <td className="px-3 text-end whitespace-nowrap tabular-nums">
                        {v.stat.disk === undefined ? '–' : bytes(v.stat.disk)}
                        <span className="text-dim"> / {bytes(v.disk)}</span>
                      </td>
                      <td className="pe-3">
                        {manage && (
                          <Menu
                            label={t('Actions for {name}', { name: v.name })}
                            items={[
                              { icon: <Pencil />, label: t('Edit'), onClick: () => setEdit(v.id) },
                              {
                                icon: <ArrowRightLeft />,
                                label: t('Move to another node'),
                                onClick: () => setMove(v),
                              },
                              v.suspended
                                ? {
                                    icon: <CircleCheck />,
                                    label: t('Lift suspension'),
                                    onClick: () =>
                                      void act.run(() =>
                                        api.post('/vms/{vmId}/suspend', {
                                          path: { vmId: v.id },
                                          body: { suspended: false },
                                        }),
                                      ),
                                  }
                                : { icon: <Ban />, label: t('Suspend'), onClick: () => setSuspend(v) },
                              '-',
                              {
                                icon: <Trash2 />,
                                label: t('Delete'),
                                danger: true,
                                onClick: () => void remove(v),
                              },
                            ]}
                          />
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Load>
      </div>
      {edit && (
        <EditVm
          id={edit}
          onClose={() => {
            setEdit('')
            if (p.has('open')) history.replace('/admin/vms')
          }}
        />
      )}
      {move && <Move v={move} onClose={() => setMove(null)} />}
      {suspend && <Suspend v={suspend} onClose={() => setSuspend(null)} />}
    </>
  )
}
function Suspend({ v, onClose }: { v: Vm; onClose: () => void }) {
  const [reason, setReason] = useState('')
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Suspend {name}', { name: v.name })}
      description={t('It is switched off at once, and its owner cannot use it until you release it.')}
    >
      <Form
        danger
        submit={t('Suspend')}
        cancel={onClose}
        onSubmit={async () => {
          await api.post('/vms/{vmId}/suspend', {
            path: { vmId: v.id },
            body: { suspended: true, reason },
          })
          await refresh('/vms')
          onClose()
        }}
      >
        <Field label={t('Reason')} optional hint={t('The owner can read it.')}>
          <Input autoFocus maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </Form>
    </Dialog>
  )
}
function Move({ v, onClose }: { v: Vm; onClose: () => void }) {
  const q = useApi('/vms/{vmId}/targets', { path: { vmId: v.id } })
  const list = q.data ?? []
  const [id, setId] = useState('')
  const n = list.find((x) => x.id === id) ?? list.find((x) => x.ok) ?? list[0]
  const [poolId, setPool] = useState('')
  const [four, setFour] = useState<string | null>(null)
  const [six, setSix] = useState<string | null>(null)
  const nets = (v6: boolean) => n?.networks.filter((x) => x.v6 === v6) ?? []
  const pick = (x: string | null, v6: boolean) =>
    x === null || (x && !nets(v6).some((k) => k.id === x)) ? (nets(v6)[0]?.id ?? '') : x
  const [a, b] = [pick(four, false), pick(six, true)]
  const pool = n?.pools.find((p) => p.id === poolId) ?? n?.pools[0]
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Move {name}', { name: v.name })}
      description={t('The machine is off while its disks are copied, and it gets new addresses.')}
    >
      <Load
        q={q}
        empty={
          !list.length && (
            <EmptyState
              title={t('There is no other node')}
              hint={t('Machines move between nodes of the same cluster.')}
            />
          )
        }
      >
        {n && (
          <Form
            submit={t('Move')}
            cancel={onClose}
            disabled={!n.ok || !pool}
            onSubmit={async () => {
              const r = await api.post('/vms/{vmId}/move', {
                path: { vmId: v.id },
                body: { nodeId: n.id, poolId: pool!.id, networkIds: [a, b].filter(Boolean) },
              })
              await refresh('/vms')
              onClose()
              showJob(r.jobId)
            }}
          >
            <Field label={t('Node')}>
              <Select
                value={n.id}
                onChange={(e) => setId(e.target.value)}
                options={list.map((x) => ({ value: x.id, label: x.name }))}
              />
            </Field>
            {!n.ok && <Note kind="warn">{t('The nodes do not reach each other. Check the cluster.')}</Note>}
            <Field label={t('Storage')}>
              <Select
                value={pool?.id ?? ''}
                onChange={(e) => setPool(e.target.value)}
                options={n.pools.map((p) => ({
                  value: p.id,
                  label: t('{name} ({size} free)', { name: p.name, size: bytes(p.free) }),
                }))}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              {(
                [
                  ['IPv4', a, setFour, false],
                  ['IPv6', b, setSix, true],
                ] as const
              ).map(([label, value, set, v6]) => (
                <Field key={label} label={label}>
                  <Select value={value} onChange={(e) => set(e.target.value)}>
                    <option value="">{t('None')}</option>
                    {nets(v6).map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              ))}
            </div>
          </Form>
        )}
      </Load>
    </Dialog>
  )
}

const SHARED = 'shared'
export function NewVm() {
  const me = useMe()
  const go = useNavigate()
  const q = useApi('/admin/vm', {})
  const images = useApi('/vms/images', {}).data ?? []
  const d = q.data
  const hosts = d?.hosts.filter((h) => h.enabled && h.roles.includes('compute')) ?? []
  const [picked, setNode] = useState('')
  const host = hosts.find((h) => h.nodeId === picked) ?? hosts.find((h) => h.online) ?? hosts[0]
  const pools = d?.pools.filter((p) => p.nodeId === host?.nodeId && p.kinds.includes('disks')) ?? []
  const nets = d?.networks.filter((n) => n.nodeId === host?.nodeId) ?? []
  const [name, setName] = useState('')
  const [owner, setOwner] = useState<Pick<UserRow, 'id' | 'username' | 'email'> | null>({
    id: me.id,
    username: me.username,
    email: me.email,
  })
  const [imageId, setImage] = useState('')
  const image = images.find((i) => i.id === imageId) ?? images[0]
  const [vcpus, setCpus] = useState(2)
  const [memory, setMemory] = useState(2 * GiB)
  const [disk, setDisk] = useState(20 * GiB)
  const [more, setMore] = useState<{ poolId: string; size: number }[]>([])
  const [poolId, setPool] = useState('')
  const [v4, setV4] = useState<string | null>(null)
  const [v6, setV6] = useState<string | null>(null)
  const [ip, setIp] = useState('')
  const [cloud, setCloud] = useState<CloudDraft | null>(null)
  const [cpuPercent, setPercent] = useState(0)
  const [network, setNetwork] = useState(0)
  const [traffic, setTraffic] = useState(startTraffic)
  const [uefi, setUefi] = useState(false)
  const [autoName, setAuto] = useState(true)
  const [limits, setLimits] = useState({ backups: 3, forwards: 4 })
  const [firewall, setFirewall] = useState<any>({ denyIn: false, denyOut: false, blockMail: true, rules: [] })
  const is6 = (n: { cidr: string }) => n.cidr.includes(':')
  const four = nets.filter((n) => !is6(n))
  const six = nets.filter(is6)
  // Without a network of its own, the machine shares the address of the node.
  const n4 = v4 === '' ? '' : (four.find((n) => n.id === v4) ?? (v4 === SHARED ? null : four[0]))?.id
  const shares = n4 === undefined || !!four.find((n) => n.id === n4)?.nat
  const n6 = v6 === null ? (six[0]?.id ?? '') : six.some((n) => n.id === v6) ? v6 : ''
  const c = cloud ?? emptyCloud(image?.username || 'admin')
  const pool = pools.find((p) => p.id === poolId) ?? pools[0]
  if (!d) return <Load q={q}>{null}</Load>
  if (!host || !image || !pool)
    return (
      <>
        <PageHeader title={t('Create machine')} />
        <div className="panel">
          <EmptyState
            title={
              !host
                ? t('No node can run virtual machines yet')
                : !image
                  ? t('There are no images yet')
                  : t('This node has no storage for disks')
            }
            hint={t('Set this up first.')}
            action={
              <LinkButton
                variant="primary"
                to={!host || !pool ? '/admin/virtualization' : '/admin/virtualization/images'}
              >
                {t('Virtualization')}
              </LinkButton>
            }
          />
        </div>
      </>
    )
  const room = host.room
  return (
    <>
      <PageHeader title={t('Create machine')} description={<Experimental />} />
      <Form
        className="max-w-4xl"
        submit={t('Create machine')}
        onSubmit={async () => {
          const r = await api.post('/vms', {
            body: {
              name,
              nodeId: host.nodeId,
              ownerId: owner!.id,
              imageId: image.id,
              vcpus,
              memory,
              cpuPercent,
              network,
              trafficLimit: traffic,
              disks: [
                { poolId: pool.id, size: disk },
                ...more.map((m) => ({ ...m, poolId: m.poolId || pool.id })),
              ],
              networks: [n4 && { id: n4, ...(ip ? { ip } : {}) }, n6 && { id: n6 }].filter((x) => !!x),
              ipv4: n4 !== '',
              cloud: { ...c, password: c.password || undefined } as any,
              uefi,
              autoName,
              limits,
              firewall,
            },
          })
          showJob(r.jobId)
          await go({ to: `/vms/${r.id}` as any })
        }}
      >
        <Panel title={t('System')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Name')} name="name">
              <Input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label={t('Owner')} name="ownerId">
              <UserPicker value={owner} onChange={setOwner} />
            </Field>
            <Field
              label={t('System')}
              name="imageId"
              hint={
                image.kind === 'iso'
                  ? t(
                      'The installer starts on the screen of the machine. You set up the network there by hand.',
                    )
                  : t('Ready to use after the first start.')
              }
            >
              <Select
                value={image.id}
                onChange={(e) => {
                  setImage(e.target.value)
                  setCloud(null)
                }}
              >
                {images.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                    {i.kind === 'iso' ? ' (ISO)' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('Node')} name="nodeId">
              <Select
                value={host.nodeId}
                onChange={(e) => setNode(e.target.value)}
                options={hosts.map((h) => ({
                  value: h.nodeId,
                  label: h.online ? h.name : `${h.name} (${t('offline')})`,
                }))}
              />
            </Field>
          </div>
        </Panel>
        {image.kind === 'cloud' && (
          <Panel title={t('Access')} description={t('cloud-init sets this up at the first start.')}>
            <div className="grid gap-4">
              <CloudFields key={image.id} value={c} onChange={setCloud} />
            </div>
          </Panel>
        )}
        <Panel title={t('Resources')}>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              label={t('vCPUs')}
              name="vcpus"
              hint={
                room.cpu.max === null
                  ? t('No limit on this node')
                  : t('{n} of {total} free', {
                      n: Math.max(0, room.cpu.max - room.cpu.used),
                      total: room.cpu.max,
                    })
              }
            >
              <NumberInput required min={1} max={256} value={vcpus} onChange={setCpus} />
            </Field>
            <Field
              label={t('Memory')}
              name="memory"
              hint={
                room.memory.max === null
                  ? t('No limit on this node')
                  : t('{n} of {total} free', {
                      n: bytes(Math.max(0, room.memory.max - room.memory.used)),
                      total: bytes(room.memory.max),
                    })
              }
            >
              <SizeInput zero={false} value={memory} onChange={setMemory} />
            </Field>
            <Field
              label={t('Disk')}
              name="disks.0.size"
              hint={image.minDisk > 0 ? t('At least {size}', { size: bytes(image.minDisk) }) : undefined}
            >
              <SizeInput zero={false} value={disk} onChange={setDisk} />
            </Field>
            {pools.length > 1 && (
              <Field label={t('Storage')}>
                <Select
                  value={pool.id}
                  onChange={(e) => setPool(e.target.value)}
                  options={pools.map((p) => ({
                    value: p.id,
                    label: t('{name} ({size} free)', { name: p.name, size: bytes(p.total - p.used) }),
                  }))}
                />
              </Field>
            )}
          </div>
          {more.map((m, i) => (
            <div key={i} className="mt-4 flex flex-wrap items-end gap-3">
              <Field label={t('Disk {n}', { n: i + 2 })} name={`disks.${i + 1}.size`}>
                <SizeInput
                  zero={false}
                  value={m.size}
                  onChange={(size) => setMore(more.map((x, n) => (n === i ? { ...x, size } : x)))}
                />
              </Field>
              <Field label={t('Storage')}>
                <Select
                  value={m.poolId || pool.id}
                  onChange={(e) =>
                    setMore(more.map((x, n) => (n === i ? { ...x, poolId: e.target.value } : x)))
                  }
                  options={pools.map((p) => ({ value: p.id, label: p.name }))}
                />
              </Field>
              <Button variant="ghost" onClick={() => setMore(more.filter((_, n) => n !== i))}>
                {t('Remove')}
              </Button>
            </div>
          ))}
          <div className="mt-4">
            <Button size="sm" onClick={() => setMore([...more, { poolId: '', size: 20 * GiB }])}>
              {t('Another disk')}
            </Button>
          </div>
        </Panel>
        <Panel title={t('Network')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="IPv4">
              <Select value={n4 ?? SHARED} onChange={(e) => setV4(e.target.value)}>
                <option value="">{t('None')}</option>
                {!four.some((n) => n.nat) && (
                  <option value={SHARED}>{t('Shared with the node, with own ports')}</option>
                )}
                {four.map((n) => (
                  <option key={n.id} value={n.id}>
                    {`${n.name} · ${n.cidr}`}
                  </option>
                ))}
              </Select>
            </Field>
            {n4 && (
              <Field label={t('Address')} name="networks.0.ip" optional>
                <Input
                  className="font-mono text-sm"
                  placeholder={t('The next free one')}
                  value={ip}
                  onChange={(e) => setIp(e.target.value.trim())}
                />
              </Field>
            )}
            {shares && (
              <Field label={t('Ports on the IPv4')} hint={t('SSH is one of them.')}>
                <NumberInput
                  min={0}
                  max={1000}
                  value={limits.forwards}
                  onChange={(forwards) => setLimits({ ...limits, forwards })}
                />
              </Field>
            )}
            <Field label="IPv6">
              <Select value={n6} onChange={(e) => setV6(e.target.value)}>
                <option value="">{t('None')}</option>
                {six.map((n) => (
                  <option key={n.id} value={n.id}>
                    {`${n.name} · ${n.cidr}`}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <SpeedField name="network" value={network} onChange={setNetwork} />
            <TrafficFields name="trafficLimit" value={traffic} onChange={setTraffic} />
          </div>
          {shares && (
            <p className="mt-3 text-sm text-dim">
              {t(
                'The machine shares the address of the node. SSH gets its own port there, and you can open more later.',
              )}
            </p>
          )}
          {!!n6 && !firewall.denyIn && (
            <p className="mt-1 text-sm text-dim">
              {t('On its own IPv6 address, every port of the machine is reachable.')}
            </p>
          )}
          {host.naming && (
            <div className="mt-4">
              <Checkbox
                label={t('Give it a name')}
                hint={
                  <span className="font-mono">{`${host.naming.pattern}.${d.domains.find((x) => x.id === host.naming!.domainId)?.name ?? ''}`}</span>
                }
                checked={autoName}
                onChange={(e) => setAuto(e.target.checked)}
              />
            </div>
          )}
          <details className="mt-4">
            <summary className="text-dim">{t('Firewall')}</summary>
            <div className="mt-3">
              <FirewallFields value={firewall} onChange={setFirewall} />
            </div>
          </details>
        </Panel>
        <details className="panel px-5 py-4">
          <summary>{t('Advanced limits')}</summary>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label={t('CPU in percent')} hint={t('100 is one full core. Empty means no limit.')}>
              <NumberInput
                min={0}
                placeholder={t('No limit')}
                value={cpuPercent || null}
                onChange={setPercent}
              />
            </Field>
            <Field label={t('Backups the owner may keep')}>
              <NumberInput
                min={0}
                max={1000}
                value={limits.backups}
                onChange={(backups) => setLimits({ ...limits, backups })}
              />
            </Field>
            <Checkbox
              label={t('Start with UEFI')}
              hint={t('For systems that need it, such as newer Windows versions.')}
              checked={uefi}
              onChange={(e) => setUefi(e.target.checked)}
            />
          </div>
        </details>
        {host.emulation && !(host.report as any).kvm && (
          <Note kind="warn">
            {t('This node has no hardware virtualization. Machines are emulated and very slow.')}
          </Note>
        )}
      </Form>
    </>
  )
}

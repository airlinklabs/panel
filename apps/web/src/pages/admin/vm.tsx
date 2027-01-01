import type { VmNaming } from '@airlink/schemas'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import {
  GiB,
  NumberInput,
  SizeInput,
  SpeedField,
  TrafficFields,
  UserPicker,
  type UserRow,
} from '../../app/inputs.tsx'
import { showJob } from '../../app/jobs.tsx'
import { useCan } from '../../app/session.tsx'
import {
  AddressFields,
  isPrivate,
  NamingFields,
  nameOfUse,
  namingExample,
  startAddresses,
  startNaming,
  toNetworks,
  useVmsLive,
  VmBadge,
  type VmDetail,
  VmPower,
  vmHost,
} from '../../app/vm.tsx'
import { OpenPorts } from '../../app/vm-ports.tsx'
import { api, refresh, useApi } from '../../lib/api.ts'
import { bytes, number } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import {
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
  LinkButton,
  Load,
  Note,
  PageHeader,
  Panel,
  Select,
  Sensitive,
  Tag,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { useVmActions } from '../vms.tsx'

/** Work is done as a task, which opens so that people see it. */
const started = (r: { jobId: string | null } | undefined) => {
  if (r?.jobId) showJob(r.jobId)
}
/** One machine for administrators: owner, size, disks, addresses and everything its owner cannot change. */
export function VmPage() {
  const { vm: id } = useParams({ strict: false }) as { vm: string }
  const q = useApi('/vms/{vmId}', { path: { vmId: id } }, { refetchInterval: 20_000 })
  const v = q.data
  const go = useNavigate()
  const can = useCan()
  const manage = can('admin.vms.manage')
  useVmsLive(v ? [v.id] : [])
  const [saved, setSaved] = useState(0)
  const { menu, dialogs } = useVmActions(() => void go({ to: '/admin/vms' as string }))
  if (!v) return <Load q={q}>{null}</Load>
  return (
    <>
      <PageHeader
        title={v.name}
        description={
          <span className="flex flex-wrap items-center gap-x-3">
            <VmBadge v={v} />
            {vmHost(v, true) && (
              <span className="font-mono text-sm">
                <Sensitive copyable>{vmHost(v, true)!}</Sensitive>
              </span>
            )}
          </span>
        }
        actions={
          <>
            <VmPower v={v} />
            <LinkButton to={`/vms/${v.id}`}>{t('Open user page')}</LinkButton>
            {menu(v)}
          </>
        }
      />
      <div className="mb-5 grid gap-2 empty:hidden">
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
      </div>
      <Cards>
        <Panel title={t('Details')}>
          <Definition
            items={[
              [
                t('Owner'),
                can('admin.users.read') ? (
                  <Link key="o" className="link" to={`/admin/users/${v.owner.id}` as string}>
                    {v.owner.username}
                  </Link>
                ) : (
                  v.owner.username
                ),
              ],
              [
                t('Node'),
                can('admin.nodes.read') ? (
                  <Link key="n" className="link" to={`/admin/nodes/${v.node.id}` as string}>
                    {v.node.name}
                  </Link>
                ) : (
                  v.node.name
                ),
              ],
              [t('System'), v.image ?? v.iso?.name ?? '–'],
              [t('Number on the panel'), number(v.number)],
              [
                t('Network card'),
                <span key="m" className="font-mono text-sm">
                  {v.mac}
                </span>,
              ],
            ]}
          />
        </Panel>
        {manage && (
          <Panel title={t('Limits and owner')}>
            <Limits key={`${v.id} ${saved}`} v={v} onSaved={() => setSaved(saved + 1)} />
          </Panel>
        )}
        <Disks v={v} manage={manage} />
        <AddressCard v={v} manage={manage} />
        <NameCard v={v} manage={manage} />
        {manage && <OpenPorts v={v} admin />}
      </Cards>
      {dialogs}
    </>
  )
}
/** Name, owner and size. What costs room on the node is only for administrators. */
function Limits({ v, onSaved }: { v: VmDetail; onSaved: () => void }) {
  const path = { vmId: v.id }
  const [name, setName] = useState(v.name)
  const [owner, setOwner] = useState<Pick<UserRow, 'id' | 'username' | 'email'> | null>({
    ...v.owner,
    email: '',
  })
  const [r, setR] = useState({
    vcpus: v.vcpus,
    memory: v.memory,
    cpuPercent: v.cpuPercent,
    network: v.network,
    trafficLimit: v.trafficLimit,
    uefi: v.uefi,
    limits: v.limits,
  })
  const off = v.state === 'offline'
  return (
    <Form
      submit={t('Save')}
      onSubmit={async () => {
        const { vcpus, memory, ...rest } = r
        await api.patch('/vms/{vmId}', {
          path,
          body: {
            name,
            ...rest,
            // The size is checked against the free room of the node, so it is only sent when it changes.
            ...(vcpus !== v.vcpus ? { vcpus } : {}),
            ...(memory !== v.memory ? { memory } : {}),
            ...(owner && owner.id !== v.owner.id ? { ownerId: owner.id } : {}),
          },
        })
        await refresh('/vms')
        toast(off ? t('Saved.') : t('Saved. The size changes at the next start.'))
        onSaved()
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Name')} name="name">
          <Input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('Owner')} name="ownerId">
          <UserPicker value={owner} onChange={setOwner} />
        </Field>
        <Field label={t('vCPUs')} name="vcpus">
          <NumberInput
            required
            min={1}
            max={256}
            value={r.vcpus}
            onChange={(vcpus) => setR({ ...r, vcpus })}
          />
        </Field>
        <Field label={t('Memory')} name="memory">
          <SizeInput zero={false} value={r.memory} onChange={(memory) => setR({ ...r, memory })} />
        </Field>
        <SpeedField name="network" value={r.network} onChange={(network) => setR({ ...r, network })} />
        <TrafficFields
          name="trafficLimit"
          value={r.trafficLimit}
          onChange={(trafficLimit) => setR({ ...r, trafficLimit })}
        />
      </div>
      <details>
        <summary className="text-dim">{t('Advanced limits')}</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field label={t('CPU in percent')} hint={t('100 is one full core. Empty means no limit.')}>
            <NumberInput
              min={0}
              placeholder={t('No limit')}
              value={r.cpuPercent || null}
              onChange={(cpuPercent) => setR({ ...r, cpuPercent })}
            />
          </Field>
          <Field label={t('Backups the owner may keep')}>
            <NumberInput
              min={0}
              max={1000}
              value={r.limits.backups}
              onChange={(backups) => setR({ ...r, limits: { ...r.limits, backups } })}
            />
          </Field>
          <Field label={t('Ports the owner may open')}>
            <NumberInput
              min={0}
              max={1000}
              value={r.limits.forwards}
              onChange={(forwards) => setR({ ...r, limits: { ...r.limits, forwards } })}
            />
          </Field>
          <Checkbox
            label={t('The owner may allow outgoing mail')}
            checked={r.limits.mail}
            onChange={(e) => setR({ ...r, limits: { ...r.limits, mail: e.target.checked } })}
          />
          <Checkbox
            label={t('The owner may use the assistant on it')}
            checked={r.limits.assistant}
            onChange={(e) => setR({ ...r, limits: { ...r.limits, assistant: e.target.checked } })}
          />
          <Checkbox
            label={t('Start with UEFI')}
            hint={t('An installed system may not start anymore after a change.')}
            checked={r.uefi}
            onChange={(e) => setR({ ...r, uefi: e.target.checked })}
          />
        </div>
      </details>
    </Form>
  )
}
function Disks({ v, manage }: { v: VmDetail; manage: boolean }) {
  const [disk, setDisk] = useState<{ id: string | null; size: number; poolId: string } | null>(null)
  const drop = useAction(async (diskId: string) =>
    started(await api.delete('/vms/{vmId}/disks/{diskId}', { path: { vmId: v.id, diskId } })),
  )
  return (
    <>
      <Panel
        title={t('Disks')}
        flush
        actions={
          manage && (
            <Button
              size="sm"
              onClick={() => setDisk({ id: null, size: 20 * GiB, poolId: v.disks[0]?.poolId ?? '' })}
            >
              {t('Add disk')}
            </Button>
          )
        }
      >
        <ul className="rows">
          {v.disks.map((d, i) => (
            <li key={d.id} className="flex items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 font-medium">
                  {bytes(d.size)} {i === 0 && <Tag>{t('system')}</Tag>}
                </p>
                <p className="text-sm text-dim">{d.pool}</p>
              </div>
              {manage && (
                <>
                  <Button size="sm" onClick={() => setDisk({ ...d })}>
                    {t('Enlarge')}
                  </Button>
                  {i > 0 && (
                    <IconButton
                      label={t('Delete disk')}
                      icon={<Trash2 className="size-4" />}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: t('Delete this disk?'),
                            body: t('Everything on it is lost. The machine has to be off.'),
                            action: t('Delete'),
                            danger: true,
                          })
                        )
                          void drop.run(d.id)
                      }}
                    />
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      </Panel>
      {disk && <DiskDialog v={v} disk={disk} onClose={() => setDisk(null)} />}
    </>
  )
}
function DiskDialog({
  v,
  disk,
  onClose,
}: {
  v: VmDetail
  disk: { id: string | null; size: number; poolId: string }
  onClose: () => void
}) {
  const q = useApi('/admin/vm', {})
  const [size, setSize] = useState(disk.size)
  const [poolId, setPool] = useState(disk.poolId)
  const pools = q.data?.pools.filter((p) => p.nodeId === v.node.id && p.kinds.includes('disks')) ?? []
  return (
    <Dialog
      open
      onClose={onClose}
      title={disk.id ? t('Enlarge disk') : t('Add disk')}
      description={
        disk.id
          ? t('Cloud images use the new space after a restart. Elsewhere you enlarge the partition yourself.')
          : undefined
      }
    >
      <Form
        submit={disk.id ? t('Enlarge') : t('Add disk')}
        cancel={onClose}
        disabled={disk.id ? size <= disk.size : v.state !== 'offline'}
        onSubmit={async () => {
          started(
            disk.id
              ? await api.patch('/vms/{vmId}/disks/{diskId}', {
                  path: { vmId: v.id, diskId: disk.id },
                  body: { size },
                })
              : await api.post('/vms/{vmId}/disks', { path: { vmId: v.id }, body: { size, poolId } }),
          )
          onClose()
        }}
      >
        {!disk.id && v.state !== 'offline' && <Note kind="warn">{t('Shut the machine down first.')}</Note>}
        <Field label={t('Size')} name="size" hint={disk.id ? t('Disks can only grow.') : undefined}>
          <SizeInput zero={false} value={size} onChange={setSize} />
        </Field>
        {!disk.id && (
          <Field label={t('Storage')}>
            <Select
              value={poolId}
              onChange={(e) => setPool(e.target.value)}
              options={pools.map((p) => ({
                value: p.id,
                label: t('{name} ({size} free)', { name: p.name, size: bytes(p.total - p.used) }),
              }))}
            />
          </Field>
        )}
      </Form>
    </Dialog>
  )
}
function AddressCard({ v, manage }: { v: VmDetail; manage: boolean }) {
  const [edit, setEdit] = useState(false)
  const share = useAction(async () => {
    await api.post('/vms/{vmId}/ipv4', { path: { vmId: v.id } })
    await refresh('/vms')
    toast(t('The machine has IPv4 after its next start from the panel.'))
  })
  return (
    <>
      <Panel
        title={t('Addresses')}
        actions={
          manage && (
            <>
              {v.networks.every((n) => n.ip.includes(':')) && (
                <Button size="sm" busy={share.busy} onClick={() => void share.run()}>
                  {t('Add shared IPv4')}
                </Button>
              )}
              <Button size="sm" onClick={() => setEdit(true)}>
                {t('Change')}
              </Button>
            </>
          )
        }
        flush
      >
        {v.networks.length ? (
          <ul className="rows">
            {v.sharedIpv4 && (
              <li className="px-5 py-3">
                <div className="flex flex-wrap items-center gap-2 font-mono">
                  <Sensitive copyable>{v.sharedIpv4}</Sensitive>
                  <Tag>{isPrivate(v.sharedIpv4) ? t('not public') : t('public')}</Tag>
                </div>
                <p className={isPrivate(v.sharedIpv4) ? 'text-sm text-warn' : 'text-sm text-dim'}>
                  {isPrivate(v.sharedIpv4)
                    ? t(
                        'The node is only known by a private address. An administrator can enter a public one or use a tunnel under Internet connection of the node.',
                      )
                    : t('Shared with others. The open ports of this address lead to this machine.')}
                </p>
              </li>
            )}
            {v.networks.map((n) => (
              <li key={n.id} className="px-5 py-3">
                <div className="flex flex-wrap items-center gap-2 font-mono">
                  <Sensitive copyable>{n.ip}</Sensitive>
                  <Tag>{n.nat ? t('only inside the node') : t('public')}</Tag>
                </div>
                <p className="text-sm text-dim">
                  {t('{network} · network size {prefix} · gateway {gateway}', {
                    network: n.network,
                    prefix: `/${n.prefix}`,
                    gateway: n.gateway,
                  })}
                  {n.onLink && ` (${t('outside of the network: on-link')})`}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title={t('This machine has no network')} />
        )}
      </Panel>
      {edit && <AddressDialog v={v} onClose={() => setEdit(false)} />}
    </>
  )
}
function NameCard({ v, manage }: { v: VmDetail; manage: boolean }) {
  const [edit, setEdit] = useState(false)
  return (
    <>
      <Panel
        title={t('Name')}
        actions={
          manage && (
            <Button size="sm" onClick={() => setEdit(true)}>
              {v.dns ? t('Change') : t('Give it a name')}
            </Button>
          )
        }
      >
        {v.dns ? (
          <div className="grid gap-2">
            <p className="font-mono">
              <Sensitive copyable>{v.dns.host}</Sensitive>
            </p>
            <p className="text-sm text-dim">
              {v.dns.uses.length
                ? t('For {uses}', { uses: v.dns.uses.map(nameOfUse).join(', ') })
                : t('For everything')}
              {v.dns.locked && ` · ${t('everything else is closed')}`}
            </p>
            {v.dns.error && (
              <Note kind="warn">
                {v.dns.error === 'no_public_address'
                  ? t('The machine has no public address for this name.')
                  : t('The name could not be set up: {reason}', { reason: v.dns.error })}
              </Note>
            )}
          </div>
        ) : (
          <p className="text-dim">{t('This machine is only reached by its address.')}</p>
        )}
      </Panel>
      {edit && <NameDialog v={v} onClose={() => setEdit(false)} />}
    </>
  )
}
function NameDialog({ v, onClose }: { v: VmDetail; onClose: () => void }) {
  const q = useApi('/admin/vm', {})
  const domains = q.data?.domains ?? []
  const old = v.dns
  const [n, setN] = useState<VmNaming | null>(null)
  const now = n ?? startNaming(v, q.data)
  const save = async (name: VmNaming | null) => {
    await api.put('/vms/{vmId}/name', { path: { vmId: v.id }, body: { name } })
    onClose()
  }
  return (
    <Dialog open onClose={onClose} title={t('Name')} wide>
      <Load
        q={q}
        empty={
          q.data &&
          !domains.length && (
            <EmptyState
              title={t('No domain is set up')}
              hint={t('Connect a domain first. The panel then creates the names by itself.')}
              action={
                <Link to={'/admin/domains' as any} className="link">
                  {t('Domains')}
                </Link>
              }
            />
          )
        }
      >
        <Form
          submit={t('Save')}
          cancel={onClose}
          footer={
            old && (
              <Button variant="danger" onClick={() => void save(null).catch(() => {})}>
                {t('Remove name')}
              </Button>
            )
          }
          onSubmit={() => save(now)}
        >
          <NamingFields value={now} onChange={setN} domains={domains} example={namingExample(v)} />
        </Form>
      </Load>
    </Dialog>
  )
}
function AddressDialog({ v, onClose }: { v: VmDetail; onClose: () => void }) {
  const q = useApi('/admin/vm', {})
  const nets = q.data?.networks.filter((n) => n.nodeId === v.node.id) ?? []
  const [a, setA] = useState(() => startAddresses(v))
  return (
    <Dialog open onClose={onClose} title={t('Addresses')} wide>
      <Load q={q}>
        <Form
          submit={t('Save')}
          cancel={onClose}
          disabled={v.state !== 'offline'}
          onSubmit={async () => {
            await api.put('/vms/{vmId}/networks', {
              path: { vmId: v.id },
              body: { networks: toNetworks(a) },
            })
            onClose()
          }}
        >
          {v.state !== 'offline' && <Note kind="warn">{t('Shut the machine down first.')}</Note>}
          <AddressFields value={a} onChange={setA} networks={nets} />
          <p className="text-sm text-dim">
            {t(
              'cloud-init sets the new addresses up at the next start. On systems installed by hand you do it yourself.',
            )}
          </p>
        </Form>
      </Load>
    </Dialog>
  )
}

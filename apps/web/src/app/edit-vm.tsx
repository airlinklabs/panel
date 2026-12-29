import type { VmFirewall, VmNaming } from '@airlink/schemas'
import { useState } from 'react'
import { api, refresh, useApi } from '../lib/api.ts'
import { bytes, number } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { Checkbox, Dialog, Field, Form, Input, Load, toast } from '../ui/core.tsx'
import { NumberInput, SizeInput, SpeedField, TrafficFields, UserPicker, type UserRow } from './inputs.tsx'
import { showJob } from './jobs.tsx'
import {
  AddressFields,
  type CloudDraft,
  CloudFields,
  FirewallFields,
  NamingFields,
  namingExample,
  startAddresses,
  startNaming,
  toNetworks,
  type VmDetail,
} from './vm.tsx'

/** Everything that was chosen when the machine was created. For administrators. */
export function EditVm({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useApi('/vms/{vmId}', { path: { vmId: id } })
  return (
    <Dialog open wide onClose={onClose} title={q.data ? t('Edit {name}', { name: q.data.name }) : '…'}>
      <Load q={q}>{q.data && <EditForm v={q.data} onClose={onClose} />}</Load>
    </Dialog>
  )
}
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b)
function EditForm({ v, onClose }: { v: VmDetail; onClose: () => void }) {
  const path = { vmId: v.id }
  const setup = useApi('/admin/vm', {}).data
  const cloud = useApi('/vms/{vmId}/cloud', { path }).data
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
  const [sizes, setSizes] = useState<Record<string, number>>({})
  const [addresses, setAddresses] = useState(() => startAddresses(v))
  const [firewall, setFirewall] = useState<VmFirewall>(v.firewall)
  const [draft, setDraft] = useState<CloudDraft | null>(null)
  const [named, setNamed] = useState(!!v.dns)
  const [naming, setNaming] = useState<VmNaming | null>(null)
  const access: CloudDraft | null = draft ?? (cloud ? { ...cloud, password: '' } : null)
  const rule = naming ?? startNaming(v, setup)
  const domains = setup?.domains ?? []
  const off = v.state === 'offline'
  return (
    <Form
      submit={t('Save')}
      cancel={onClose}
      onSubmit={async () => {
        const { vcpus, memory, ...rest } = r
        let jobId = ''
        try {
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
          if (differs(addresses, startAddresses(v)))
            await api.put('/vms/{vmId}/networks', { path, body: { networks: toNetworks(addresses) } })
          if (named !== !!v.dns || (named && naming))
            await api.put('/vms/{vmId}/name', { path, body: { name: named ? rule : null } })
          if (differs(firewall, v.firewall)) await api.put('/vms/{vmId}/firewall', { path, body: firewall })
          if (draft)
            await api.put('/vms/{vmId}/cloud', {
              path,
              body: { ...draft, password: draft.password || undefined } as any,
            })
          for (const d of v.disks) {
            const size = sizes[d.id]
            if (size && size !== d.size)
              jobId = (
                await api.patch('/vms/{vmId}/disks/{diskId}', {
                  path: { ...path, diskId: d.id },
                  body: { size },
                })
              ).jobId
          }
        } finally {
          // If one step fails, the ones before it are saved and must not be sent again.
          await refresh('/vms')
        }
        toast(off ? t('Saved.') : t('Saved. Resources and access change at the next start.'))
        onClose()
        if (jobId) showJob(jobId)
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
        {v.disks.map((d, i) => (
          <Field
            key={d.id}
            label={i ? t('Disk {n}', { n: i + 1 }) : t('Disk')}
            hint={t('{size} now. Disks can only grow.', { size: bytes(d.size) })}
          >
            <SizeInput
              zero={false}
              value={sizes[d.id] ?? d.size}
              onChange={(size) => setSizes({ ...sizes, [d.id]: size })}
            />
          </Field>
        ))}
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
            label={t('Start with UEFI')}
            hint={t('An installed system may not start anymore after a change.')}
            checked={r.uefi}
            onChange={(e) => setR({ ...r, uefi: e.target.checked })}
          />
        </div>
      </details>
      {setup && (
        <details>
          <summary className="text-dim">{t('Network')}</summary>
          <div className="mt-3 grid gap-4">
            <AddressFields
              value={addresses}
              onChange={setAddresses}
              networks={setup.networks.filter((n) => n.nodeId === v.node.id)}
              disabled={!off}
            />
            <p className="text-sm text-dim">
              {off
                ? t(
                    'cloud-init sets the new addresses up at the next start. On systems installed by hand you do it yourself.',
                  )
                : t('Shut the machine down to change its addresses.')}
            </p>
            {(domains.length > 0 || v.dns) && (
              <Checkbox
                label={t('Give it a name')}
                checked={named}
                onChange={(e) => setNamed(e.target.checked)}
              />
            )}
            {named && (
              <NamingFields value={rule} onChange={setNaming} domains={domains} example={namingExample(v)} />
            )}
          </div>
        </details>
      )}
      <details>
        <summary className="text-dim">{t('Firewall')}</summary>
        <div className="mt-3 grid gap-4">
          <FirewallFields value={firewall} onChange={setFirewall} />
        </div>
      </details>
      {access && (
        <details>
          <summary className="text-dim">{t('Access')}</summary>
          <div className="mt-3 grid gap-4">
            <CloudFields value={access} onChange={setDraft} hasPassword={!!cloud?.password} />
          </div>
        </details>
      )}
      <p className="text-sm text-dim">
        {t('Number {n} on the panel. Network card {mac}.', { n: number(v.number), mac: v.mac })}
      </p>
    </Form>
  )
}

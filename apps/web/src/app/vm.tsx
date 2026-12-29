import type { VmCloud, VmFirewall, VmNaming } from '@airlink/schemas'
import { Play, Plus, RotateCcw, RotateCw, Square, Trash2, Zap } from 'lucide-react'
import { useEffect } from 'react'
import { api, client, type Item, type Result } from '../lib/api.ts'
import { number } from '../lib/format.ts'
import { msg, t } from '../lib/i18n.ts'
import { refreshSoon, watch } from '../lib/live.ts'
import {
  Badge,
  Button,
  Checkbox,
  confirm,
  Field,
  IconButton,
  Input,
  Menu,
  Select,
  Textarea,
  Tip,
  Toggle,
  type Tone,
  useAction,
} from '../ui/core.tsx'
import { Lines, NumberInput } from './inputs.tsx'
import { Card } from './servers.tsx'

export type Vm = Item<Result<'/vms'>>
export type VmDetail = Result<'/vms/{vmId}'>

/** Marks everything that can still change or break. */
export const Experimental = () => (
  <Tip text={t('This part is new. Keep backups elsewhere, and expect changes.')}>
    <span className="inline-block whitespace-nowrap rounded-full border border-warn/40 bg-warn/10 px-2 py-0.5 text-xs font-medium text-warn">
      {t('Experimental')}
    </span>
  </Tip>
)
const states: Record<string, [Tone, string]> = {
  running: ['ok', msg('Running')],
  starting: ['info', msg('Starting')],
  stopping: ['info', msg('Stopping')],
  offline: ['off', msg('Off')],
  unknown: ['off', msg('Node offline')],
  creating: ['info', msg('Installing')],
  busy: ['info', msg('Working')],
  deleting: ['info', msg('Deleting')],
  failed: ['bad', msg('Not ready')],
  suspended: ['warn', msg('Suspended')],
}
/** Work on the disks matters more than whether it runs. A live backup is the exception. */
export const vmState = (v: Pick<Vm, 'status' | 'state' | 'suspended'>) =>
  v.suspended
    ? 'suspended'
    : v.status === 'ready' || (v.status === 'busy' && v.state === 'running')
      ? v.state
      : v.status
export const VmBadge = ({ v }: { v: Pick<Vm, 'status' | 'state' | 'suspended'> }) => {
  const [tone, text] = states[vmState(v)] ?? ['off', vmState(v)]
  return <Badge tone={tone}>{t(text)}</Badge>
}
/** Live numbers go straight into the cached lists and pages. */
export function useVmsLive(ids: string[]) {
  const key = ids.join()
  useEffect(() => {
    const put = (id: string, x: object) => {
      client.setQueriesData({ predicate: (q) => q.queryKey[0] === '/vms' }, (d: any) =>
        Array.isArray(d) ? d.map((v) => (v.id === id ? { ...v, ...x } : v)) : d,
      )
      client.setQueriesData(
        { predicate: (q) => q.queryKey[0] === '/vms/{vmId}' && (q.queryKey[1] as any)?.vmId === id },
        (d: any) => (d ? { ...d, ...x } : d),
      )
    }
    const off = ids.slice(0, 200).map((id) =>
      watch(`vm:${id}`, (e) => {
        if (e.type === 'vm') put(id, { state: e.data.state, stat: e.data.stat })
        else refreshSoon('/vms')
      }),
    )
    return () => {
      for (const f of off) f()
    }
  }, [key])
}
type Action = 'start' | 'stop' | 'restart' | 'reset' | 'kill'
export function VmPower({ v }: { v: Pick<Vm, 'id' | 'name' | 'status' | 'state' | 'suspended'> }) {
  const a = useAction((action: Action) =>
    api.post('/vms/{vmId}/power', { path: { vmId: v.id }, body: { action } }),
  )
  const off = v.state === 'offline'
  const locked = a.busy || v.status === 'creating' || v.status === 'deleting' || v.state === 'unknown'
  const hard = async (action: Action) => {
    if (
      await confirm({
        title:
          action === 'kill'
            ? t('Pull the plug of {name}?', { name: v.name })
            : t('Reset {name}?', { name: v.name }),
        body: t('The system inside cannot save anything first. Data can be lost.'),
        action: action === 'kill' ? t('Pull the plug') : t('Reset'),
        danger: true,
      })
    )
      void a.run(action)
  }
  return (
    <div className="flex items-center">
      {off ? (
        <IconButton
          label={t('Start')}
          disabled={locked || v.status !== 'ready' || v.suspended}
          icon={<Play className="size-4" />}
          onClick={() => a.run('start')}
        />
      ) : (
        <>
          <IconButton
            label={t('Restart')}
            disabled={locked || v.state !== 'running'}
            icon={<RotateCw className="size-4" />}
            onClick={() => a.run('restart')}
          />
          <IconButton
            label={t('Shut down')}
            disabled={locked || v.state !== 'running'}
            icon={<Square className="size-4" />}
            onClick={() => a.run('stop')}
          />
          <Menu
            label={t('More')}
            items={[
              { icon: <RotateCcw />, label: t('Reset'), onClick: () => void hard('reset') },
              { icon: <Zap />, label: t('Pull the plug'), danger: true, onClick: () => void hard('kill') },
            ]}
          />
        </>
      )}
    </div>
  )
}
/** An address that only works inside a network, for example the one of a machine behind its node. */
export const isPrivate = (ip: string) =>
  /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cd][0-9a-f]{2}:|fe80:)/i.test(
    ip,
  )
/** What people use to reach it. Private addresses are of no use to them, so only administrators see those. */
export const vmHost = (v: Pick<Vm, 'host' | 'sharedIpv4' | 'addresses'>, all?: boolean) =>
  [v.host, v.sharedIpv4, ...v.addresses].find((x) => !!x && (all || !isPrivate(x))) ?? null
export const VmCard = ({ v, owner }: { v: Vm; owner: boolean }) => (
  <Card
    href={`/vms/${v.id}`}
    name={v.name}
    bad={v.status === 'failed'}
    status={<VmBadge v={v} />}
    owner={owner && v.owner.username}
    online={v.node.online}
    actions={<VmPower v={v} />}
    on={v.state === 'running'}
    cpu={[v.stat.cpu ?? 0, v.vcpus * 100]}
    memory={[v.stat.memory ?? 0, v.memory]}
    disk={[v.stat.disk, v.disk]}
    address={vmHost(v)}
    info={v.image}
  />
)

// ── Forms ─────────────────────────────────────────────────────────────────────
export interface CloudDraft extends Omit<VmCloud, 'password'> {
  password?: string | undefined
}
export const emptyCloud = (username = 'admin'): CloudDraft => ({
  username,
  sshKeys: [],
  packages: [],
  upgrade: false,
  commands: [],
  custom: '',
  password: '',
})
export function CloudFields({
  value: c,
  onChange,
  hasPassword,
}: {
  value: CloudDraft
  onChange: (c: CloudDraft) => void
  /** A password is set already. It stays while the field is empty. */
  hasPassword?: boolean
}) {
  const set = (x: Partial<CloudDraft>) => onChange({ ...c, ...x })
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('User name')} name="cloud.username">
          <Input
            required
            autoComplete="off"
            value={c.username}
            onChange={(e) => set({ username: e.target.value })}
          />
        </Field>
        <Field
          label={t('Password')}
          name="cloud.password"
          hint={hasPassword ? t('Empty keeps the current one.') : t('Empty: sign in only with an SSH key.')}
        >
          <Input
            type="password"
            autoComplete="new-password"
            value={c.password ?? ''}
            onChange={(e) => set({ password: e.target.value })}
          />
        </Field>
      </div>
      <Field label={t('SSH keys')} name="cloud.sshKeys" hint={t('One public key per line.')} optional>
        <Lines
          mono
          rows={3}
          placeholder="ssh-ed25519 AAAA…"
          value={c.sshKeys}
          onChange={(sshKeys) => set({ sshKeys })}
        />
      </Field>
      <details>
        <summary className="text-dim">{t('Programs, commands and your own cloud-init')}</summary>
        <div className="mt-3 grid gap-4">
          <Checkbox
            label={t('Install all updates at the first start')}
            checked={c.upgrade}
            onChange={(e) => set({ upgrade: e.target.checked })}
          />
          <Field
            label={t('Programs to install')}
            name="cloud.packages"
            hint={t('One package per line.')}
            optional
          >
            <Lines
              mono
              rows={2}
              placeholder="htop"
              value={c.packages}
              onChange={(packages) => set({ packages })}
            />
          </Field>
          <Field
            label={t('Commands at the first start')}
            name="cloud.commands"
            hint={t('One command per line, run as root.')}
            optional
          >
            <Lines mono rows={2} value={c.commands} onChange={(commands) => set({ commands })} />
          </Field>
          <Field
            label={t('Your own cloud-init')}
            name="cloud.custom"
            hint={t(
              'A cloud-config, or a script that starts with #!. It is used in addition to everything above.',
            )}
            optional
          >
            <Textarea
              rows={5}
              className="font-mono text-sm"
              value={c.custom}
              onChange={(e) => set({ custom: e.target.value })}
            />
          </Field>
        </div>
      </details>
    </>
  )
}
export type Rule = VmFirewall['rules'][number]
export function FirewallFields({
  value: f,
  mail = true,
  onChange,
}: {
  value: VmFirewall
  /** Whether mail may be allowed. */
  mail?: boolean
  onChange: (f: VmFirewall) => void
}) {
  const set = (x: Partial<VmFirewall>) => onChange({ ...f, ...x })
  const rule = (i: number, x: Partial<Rule>) =>
    set({ rules: f.rules.map((r, n) => (n === i ? { ...r, ...x } : r)) })
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-3">
        <Toggle
          label={t('Block incoming')}
          hint={t('Only what a rule allows gets in.')}
          checked={f.denyIn}
          onChange={(denyIn) => set({ denyIn })}
        />
        <Toggle
          label={t('Block outgoing')}
          hint={t('Only what a rule allows gets out.')}
          checked={f.denyOut}
          onChange={(denyOut) => set({ denyOut })}
        />
        <Toggle
          disabled={!mail && f.blockMail}
          label={t('Block outgoing mail')}
          hint={t('Port 25. Hacked machines send spam through it.')}
          checked={f.blockMail}
          onChange={(blockMail) => set({ blockMail })}
        />
      </div>
      {f.rules.length > 0 && (
        <ol className="rows rounded-lg border">
          {f.rules.map((r, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2 p-3">
              <Select
                aria-label={t('Direction')}
                className="w-32"
                value={r.direction}
                onChange={(e) => rule(i, { direction: e.target.value as 'in' })}
                options={[
                  { value: 'in', label: t('Incoming') },
                  { value: 'out', label: t('Outgoing') },
                ]}
              />
              <Select
                aria-label={t('Action')}
                className="w-28"
                value={r.action}
                onChange={(e) => rule(i, { action: e.target.value as 'allow' })}
                options={[
                  { value: 'allow', label: t('Allow') },
                  { value: 'deny', label: t('Block') },
                ]}
              />
              <Select
                aria-label={t('Protocol')}
                className="w-28"
                value={r.protocol}
                onChange={(e) => rule(i, { protocol: e.target.value as 'tcp', from: 0, to: 0 })}
                options={[
                  { value: 'any', label: t('Everything') },
                  { value: 'tcp', label: 'TCP' },
                  { value: 'udp', label: 'UDP' },
                  { value: 'icmp', label: 'Ping' },
                ]}
              />
              {(r.protocol === 'tcp' || r.protocol === 'udp') && (
                <Input
                  aria-label={t('Ports')}
                  className="w-32!"
                  pattern="\d{1,5}(-\d{1,5})?"
                  placeholder={t('All ports')}
                  defaultValue={r.from ? (r.to > r.from ? `${r.from}-${r.to}` : r.from) : ''}
                  onChange={(e) => {
                    const [a, b] = e.target.value.split('-').map(Number)
                    rule(i, { from: a || 0, to: a ? b || a : 0 })
                  }}
                />
              )}
              <Input
                aria-label={t('Address or network')}
                className="w-48! flex-1 font-mono text-sm"
                placeholder={r.direction === 'in' ? t('From everywhere') : t('To everywhere')}
                value={r.cidr}
                onChange={(e) => rule(i, { cidr: e.target.value.trim() })}
              />
              <Input
                aria-label={t('Note')}
                className="w-40! flex-1"
                placeholder={t('Note')}
                value={r.note}
                onChange={(e) => rule(i, { note: e.target.value })}
              />
              <IconButton
                label={t('Delete rule')}
                icon={<Trash2 className="size-4" />}
                onClick={() => set({ rules: f.rules.filter((_, n) => n !== i) })}
              />
            </li>
          ))}
        </ol>
      )}
      <div>
        <Button
          size="sm"
          onClick={() =>
            set({
              rules: [
                ...f.rules,
                { direction: 'in', action: 'allow', protocol: 'tcp', cidr: '', from: 0, to: 0, note: '' },
              ],
            })
          }
        >
          <Plus aria-hidden className="size-4" />
          {t('Add rule')}
        </Button>
        {f.rules.length > 1 && (
          <p className="mt-2 text-sm text-dim">{t('The first rule that fits decides.')}</p>
        )}
      </div>
    </div>
  )
}
const known: Record<string, string> = {
  'tcp/22': 'SSH',
  'tcp/80': 'HTTP',
  'tcp/443': 'HTTPS',
  'tcp/3389': 'RDP',
}
export const nameOfUse = (u: { protocol: string; port: number }) =>
  known[`${u.protocol}/${u.port}`] ?? `${u.protocol.toUpperCase()} ${number(u.port).replace(/\D/g, '')}`
/** A name rule for machines: which domain, which pattern, and what it may be used for. */
export function NamingFields({
  value: n,
  onChange,
  domains,
  example,
}: {
  value: VmNaming
  onChange: (n: VmNaming) => void
  domains: { id: string; name: string }[]
  example?: { name: string; node: string }
}) {
  const set = (x: Partial<VmNaming>) => onChange({ ...n, ...x })
  const has = (port: number) => n.uses.some((u) => u.protocol === 'tcp' && u.port === port)
  const others = n.uses.filter((u) => !(u.protocol === 'tcp' && [22, 80, 443].includes(u.port)))
  const domain = domains.find((d) => d.id === n.domainId)?.name ?? 'example.com'
  const shown = `${n.pattern
    .replaceAll('{n}', '01')
    .replaceAll('{name}', example?.name ?? 'web')
    .replaceAll('{node}', example?.node ?? 'node-01')}.${domain}`
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Name')} name="naming.pattern" hint={<span className="font-mono">{shown}</span>}>
          <Input
            required
            className="font-mono text-sm"
            value={n.pattern}
            onChange={(e) => set({ pattern: e.target.value.toLowerCase() })}
          />
        </Field>
        <Field label={t('Domain')} name="naming.domainId">
          <Select
            value={n.domainId}
            onChange={(e) => set({ domainId: e.target.value })}
            options={domains.map((d) => ({ value: d.id, label: d.name }))}
          />
        </Field>
      </div>
      <p className="text-sm text-dim">
        {t('{open} is a running number, {name} the machine and {node} its node.', {
          open: '{n}',
          name: '{name}',
          node: '{node}',
        })}
      </p>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t('What the name is for')}</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {([22, 80, 443] as const).map((port) => (
            <Checkbox
              key={port}
              label={nameOfUse({ protocol: 'tcp', port })}
              checked={has(port)}
              onChange={(e) =>
                set({
                  uses: e.target.checked
                    ? [...n.uses, { protocol: 'tcp', port }]
                    : n.uses.filter((u) => !(u.protocol === 'tcp' && u.port === port)),
                })
              }
            />
          ))}
        </div>
        {others.map((u, i) => (
          <div key={i} className="flex items-center gap-2">
            <Select
              aria-label={t('Protocol')}
              className="w-24"
              value={u.protocol}
              onChange={(e) =>
                set({ uses: n.uses.map((x) => (x === u ? { ...u, protocol: e.target.value as 'tcp' } : x)) })
              }
              options={[
                { value: 'tcp', label: 'TCP' },
                { value: 'udp', label: 'UDP' },
              ]}
            />
            <NumberInput
              aria-label={t('Port')}
              className="w-28!"
              min={1}
              max={65535}
              required
              value={u.port || null}
              onChange={(port) => set({ uses: n.uses.map((x) => (x === u ? { ...u, port } : x)) })}
            />
            <IconButton
              label={t('Remove')}
              icon={<Trash2 className="size-4" />}
              onClick={() => set({ uses: n.uses.filter((x) => x !== u) })}
            />
          </div>
        ))}
        <div>
          <Button size="sm" onClick={() => set({ uses: [...n.uses, { protocol: 'tcp', port: 0 }] })}>
            {t('Another port')}
          </Button>
        </div>
      </fieldset>
      <Toggle
        label={t('Allow nothing else')}
        hint={t(
          'Names do not know ports, so this closes every other port of the machine from outside. Its owner cannot change it.',
        )}
        checked={n.locked && n.uses.length > 0}
        disabled={!n.uses.length}
        onChange={(locked) => set({ locked })}
      />
    </>
  )
}

type Setup = Result<'/admin/vm'>
/** What the name of a machine starts with in a form: its own, the rule of its node, or a plain one. */
export function startNaming(v: VmDetail, d: Setup | undefined): VmNaming {
  const domains = d?.domains ?? []
  const old = v.dns
  if (old) {
    const domain = domains.find((x) => x.id === old.domainId)?.name ?? ''
    return {
      domainId: old.domainId,
      pattern: old.host.slice(0, -(1 + domain.length)),
      uses: old.uses as VmNaming['uses'],
      locked: old.locked,
    }
  }
  return (
    (d?.hosts.find((h) => h.nodeId === v.node.id)?.naming as VmNaming | null | undefined) ?? {
      domainId: domains[0]?.id ?? '',
      pattern: '{name}.{node}',
      uses: [{ protocol: 'tcp', port: 22 }],
      locked: false,
    }
  )
}
export const namingExample = (v: VmDetail) => ({
  name: v.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  node: v.node.name.toLowerCase(),
})

/** One address of each kind, as when a machine is created. */
export interface Addresses {
  four: { id: string; ip: string }
  six: { id: string; ip: string }
}
export const startAddresses = (v: VmDetail): Addresses => {
  const of = (six: boolean) => {
    const n = v.networks.find((x) => x.ip.includes(':') === six)
    return { id: n?.id ?? '', ip: n?.ip ?? '' }
  }
  return { four: of(false), six: of(true) }
}
export const toNetworks = (a: Addresses) =>
  [a.four, a.six].filter((x) => x.id).map((x) => ({ id: x.id, ...(x.ip ? { ip: x.ip } : {}) }))
export function AddressFields({
  value,
  onChange,
  networks,
  disabled,
}: {
  value: Addresses
  onChange: (a: Addresses) => void
  networks: Setup['networks']
  disabled?: boolean
}) {
  return (
    <>
      {(
        [
          ['IPv4', 'four'],
          ['IPv6', 'six'],
        ] as const
      ).map(([label, k]) => (
        <div key={k} className="grid gap-4 sm:grid-cols-2">
          <Field label={label}>
            <Select
              disabled={disabled}
              value={value[k].id}
              onChange={(e) => onChange({ ...value, [k]: { id: e.target.value, ip: '' } })}
            >
              <option value="">{t('None')}</option>
              {networks
                .filter((n) => n.cidr.includes(':') === (k === 'six'))
                .map((n) => (
                  <option key={n.id} value={n.id}>
                    {`${n.name} · ${n.cidr}`}
                  </option>
                ))}
            </Select>
          </Field>
          {value[k].id && (
            <Field label={t('Address')} optional>
              <Input
                disabled={disabled}
                className="font-mono text-sm"
                placeholder={t('The next free one')}
                value={value[k].ip}
                onChange={(e) => onChange({ ...value, [k]: { ...value[k], ip: e.target.value.trim() } })}
              />
            </Field>
          )}
        </div>
      ))}
    </>
  )
}

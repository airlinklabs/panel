import type { ServerLimits, ServerPermission, TrafficLimit } from '@airlink/schemas'
import { X } from 'lucide-react'
import { useId, useState } from 'react'
import { type Item, type Result, useApi } from '../lib/api.ts'
import { bytes, dateTime, number } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import {
  Checkbox,
  Field,
  IconButton,
  Input,
  Meter,
  Note,
  Select,
  Textarea,
  useDebounced,
} from '../ui/core.tsx'

export const GiB = 1024 ** 3
export const MiB = 1024 ** 2
/** People type gigabytes, the API wants bytes. Empty and 0 mean no limit. */
export function SizeInput({
  value,
  onChange,
  zero = true,
  id,
  ...p
}: {
  value: number
  onChange: (v: number) => void
  zero?: boolean
  id?: string
  'aria-label'?: string
}) {
  const [unit, setUnit] = useState<number>(value && value % GiB ? MiB : GiB)
  const [text, setText] = useState(value ? String(Number((value / unit).toFixed(3))) : '')
  const send = (s: string, u: number) => onChange(Math.round((Number(s) || 0) * u))
  return (
    <span className="flex gap-1">
      <Input
        {...p}
        {...(id ? { id } : {})}
        type="number"
        min={0}
        step="any"
        required={!zero}
        placeholder={zero ? t('No limit') : ''}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          send(e.target.value, unit)
        }}
      />
      <Select
        aria-label={t('Unit')}
        className="w-24 flex-none"
        value={String(unit)}
        onChange={(e) => {
          const u = Number(e.target.value)
          setUnit(u)
          send(text, u)
        }}
        options={[
          { value: String(MiB), label: 'MiB' },
          { value: String(GiB), label: 'GiB' },
        ]}
      />
    </span>
  )
}
export const NumberInput = ({
  value,
  onChange,
  ...p
}: { value: number | null; onChange: (v: number) => void } & Omit<
  React.ComponentProps<'input'>,
  'value' | 'onChange'
>) => <Input type="number" {...p} value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))} />

export interface Variable {
  key: string
  name: string
  description: string
  default: string
  editable: boolean
  rules: { name: string; args: string[] }[]
}
/** The control follows the rules of the variable: a list, a switch, a number or text. */
export function VariableField({
  v,
  value,
  onChange,
  disabled,
}: {
  v: Variable
  value: string
  onChange: (v: string) => void
  disabled?: boolean
}) {
  const rule = (n: string) => v.rules.find((r) => r.name === n)
  const bool = rule('boolean') || rule('bool')
  const list = rule('in')?.args
  const required = !!rule('required')
  const common = { disabled: disabled ?? false, name: v.key }
  return (
    <Field
      label={v.name || v.key}
      name={`variables.${v.key}`}
      hint={v.description ? <span className="whitespace-pre-line">{v.description}</span> : undefined}
      optional={!required}
    >
      {bool || (list && list.length === 2 && list.every((x) => x === '0' || x === '1')) ? (
        <Select {...common} value={value} onChange={(e) => onChange(e.target.value)}>
          {!required && value === '' && <option value="">{t('Not set')}</option>}
          <option value={/true|false/.test(v.default + value) ? 'true' : '1'}>{t('Yes')}</option>
          <option value={/true|false/.test(v.default + value) ? 'false' : '0'}>{t('No')}</option>
        </Select>
      ) : list ? (
        <Select {...common} value={value} onChange={(e) => onChange(e.target.value)}>
          {(!required || !list.includes(value)) && <option value="">{t('Not set')}</option>}
          {list.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </Select>
      ) : rule('multiline') ? (
        <Textarea
          {...common}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="font-mono text-sm"
        />
      ) : (
        <Input
          {...common}
          required={required}
          {...(rule('integer') || rule('numeric') ? { inputMode: 'numeric' as const } : {})}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={/password|token|secret/i.test(v.key) ? 'font-mono' : ''}
        />
      )}
    </Field>
  )
}
export const startTraffic: TrafficLimit = { max: 0, count: 'both', after: 'slow', slow: 1_000_000 }
/** Bits per second, typed in Mbit/s. */
export function BitInput({
  value,
  onChange,
  required,
  id,
}: {
  value: number
  onChange: (v: number) => void
  required?: boolean
  id?: string
}) {
  return (
    <Input
      {...(id ? { id } : {})}
      type="number"
      min={required ? 0.064 : 0}
      step="any"
      required={required}
      placeholder={required ? '' : t('No limit')}
      value={value ? value / 1e6 : ''}
      onChange={(e) => onChange(Math.round(Number(e.target.value) * 1e6))}
    />
  )
}
export const SpeedField = ({
  value,
  onChange,
  name,
}: {
  value: number
  onChange: (v: number) => void
  name: string
}) => (
  <Field label={t('Network speed in Mbit/s')} name={name} hint={t('For each direction.')}>
    <BitInput value={value} onChange={onChange} />
  </Field>
)
/** The limit for a month. What happens after it only shows when there is one. */
export function TrafficFields({
  value: l,
  onChange,
  name,
}: {
  value: TrafficLimit
  onChange: (l: TrafficLimit) => void
  name: string
}) {
  const set = (p: Partial<TrafficLimit>) => onChange({ ...l, ...p })
  return (
    <>
      <Field label={t('Traffic per month')} name={`${name}.max`}>
        <SizeInput value={l.max} onChange={(max) => set({ max })} />
      </Field>
      {l.max > 0 && (
        <>
          <Field label={t('What counts')} name={`${name}.count`}>
            <Select
              value={l.count}
              onChange={(e) => set({ count: e.target.value as TrafficLimit['count'] })}
              options={[
                { value: 'both', label: t('Received and sent') },
                { value: 'out', label: t('Only sent') },
                { value: 'in', label: t('Only received') },
              ]}
            />
          </Field>
          <Field label={t('When it is used up')} name={`${name}.after`}>
            <Select
              value={l.after}
              onChange={(e) => set({ after: e.target.value as TrafficLimit['after'] })}
              options={[
                { value: 'slow', label: t('Slow the network down') },
                { value: 'off', label: t('Switch the network off') },
              ]}
            />
          </Field>
          {l.after === 'slow' && (
            <Field label={t('Speed after that in Mbit/s')} name={`${name}.slow`}>
              <BitInput required value={l.slow} onChange={(slow) => set({ slow })} />
            </Field>
          )}
        </>
      )}
    </>
  )
}
/** What was used this month. `limit` is what the administrator set. */
export function TrafficUse({
  use: u,
  limit: l,
}: {
  use: { received: number; sent: number; used: number; over: boolean; resetsAt: string }
  limit: TrafficLimit
}) {
  return (
    <div className="grid gap-1">
      <div className="flex justify-between gap-2">
        <span className="text-dim">{t('Traffic this month')}</span>
        <span>{l.max ? `${bytes(u.used)} / ${bytes(l.max)}` : bytes(u.used)}</span>
      </div>
      {l.max > 0 && <Meter value={u.used} max={l.max} label={t('Traffic this month')} />}
      <p className="text-sm text-dim">
        {`↓ ${bytes(u.received)} · ↑ ${bytes(u.sent)}`}
        {l.max > 0 && l.count === 'out' && ` · ${t('only sent data counts')}`}
        {l.max > 0 && l.count === 'in' && ` · ${t('only received data counts')}`}
      </p>
    </div>
  )
}
// Months are counted in UTC. Elsewhere the same moment can still be the day before.
const monthEnd = (v: string) => dateTime(v, { dateStyle: 'medium', timeZone: 'UTC' })
export const TrafficNote = ({ use, limit: l }: Parameters<typeof TrafficUse>[0]) =>
  use.over ? (
    <Note kind="warn" title={t('The traffic for this month is used up')}>
      {l.after === 'off'
        ? t('The network is off until {date}.', { date: monthEnd(use.resetsAt) })
        : t('The network is limited to {speed} Mbit/s until {date}.', {
            speed: number(l.slow / 1e6, l.slow % 1e6 ? 2 : 0),
            date: monthEnd(use.resetsAt),
          })}
    </Note>
  ) : null
export type Limits = Pick<ServerLimits, 'memory' | 'disk' | 'cpu'> & Partial<ServerLimits>
export const startLimits: Limits = { memory: 2 * GiB, disk: 10 * GiB, cpu: 0 }
export function LimitFields({
  value: l,
  onChange,
  advanced,
}: {
  value: Limits
  onChange: (l: Limits) => void
  advanced?: boolean
}) {
  const set = (p: Partial<ServerLimits>) => onChange({ ...l, ...p })
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('Memory')} name="limits.memory">
          <SizeInput value={l.memory} onChange={(memory) => set({ memory })} />
        </Field>
        <Field label={t('Disk')} name="limits.disk">
          <SizeInput value={l.disk} onChange={(disk) => set({ disk })} />
        </Field>
        <Field
          label={t('CPU in percent')}
          name="limits.cpu"
          hint={t('100 is one full core. Empty means no limit.')}
        >
          <Input
            type="number"
            min={0}
            value={l.cpu || ''}
            placeholder={t('No limit')}
            onChange={(e) => set({ cpu: Number(e.target.value) })}
          />
        </Field>
      </div>
      {advanced && (
        <div className="grid gap-4 sm:grid-cols-3">
          {/* Servers store bytes per second, machines bits. */}
          <SpeedField
            name="limits.network"
            value={(l.network ?? 0) * 8}
            onChange={(v) => set({ network: Math.round(v / 8) })}
          />
          <TrafficFields
            name="limits.traffic"
            value={l.traffic ?? startTraffic}
            onChange={(traffic) => set({ traffic })}
          />
        </div>
      )}
      {advanced && (
        <details>
          <summary className="text-dim">{t('Advanced limits')}</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            <Field label={t('Swap')} hint={t('0 turns swap off.')}>
              <SizeInput value={Math.max(0, l.swap ?? 0)} onChange={(swap) => set({ swap })} />
            </Field>
            <Field label={t('Disk priority')} name="limits.io" hint={t('10 to 1000. Higher gets more.')}>
              <NumberInput min={0} max={1000} value={l.io ?? 500} onChange={(io) => set({ io })} />
            </Field>
            <Field label={t('Processes')} name="limits.pids">
              <NumberInput min={16} max={65536} value={l.pids ?? 512} onChange={(pids) => set({ pids })} />
            </Field>
            <Field label={t('Pinned cores')} name="limits.cpuset" hint={t('For example 0-3 or 0,2.')}>
              <Input
                value={l.cpuset ?? ''}
                pattern="[0-9,\-]*"
                onChange={(e) => set({ cpuset: e.target.value })}
              />
            </Field>
            <div className="self-center">
              <Checkbox
                label={t('Stop at the memory limit')}
                hint={t('Otherwise the server freezes until memory is free.')}
                checked={l.oomKill ?? true}
                onChange={(e) => set({ oomKill: e.target.checked })}
              />
            </div>
          </div>
        </details>
      )}
    </>
  )
}
export interface Features {
  databases: number
  backups: number
  allocations: number
  subdomains: number
  locked?: ServerPermission[]
}
export function FeatureFields({
  value: f,
  onChange,
  site,
}: {
  value: Features
  onChange: (f: Features) => void
  /** Websites have domains instead of ports. */
  site?: boolean
}) {
  const locked = f.locked ?? []
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-4">
        {(
          [
            ['databases', t('Databases')],
            ['backups', t('Backups')],
            ['allocations', t('Ports')],
            ['subdomains', site ? t('Domains') : t('Subdomains')],
          ] as const
        )
          .filter(([k]) => !site || k !== 'allocations')
          .map(([k, l]) => (
            <Field key={k} label={l} name={`featureLimits.${k}`}>
              <NumberInput min={0} value={f[k]} onChange={(v) => onChange({ ...f, [k]: v })} />
            </Field>
          ))}
      </div>
      <details>
        <summary className="text-dim">{t('Available features')}</summary>
        <p className="mt-2 text-sm text-dim">
          {t('What is off is hidden and refused for everyone on this server except administrators.')}
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {(
            [
              ['server.console.send', t('Send commands')],
              ['server.files.read', t('Files')],
              ['server.files.sftp', t('SFTP')],
              ['server.backups.read', t('Backups')],
              ['server.databases.read', t('Databases')],
              ['server.automations.read', t('Automations')],
              ['server.startup.read', t('Startup')],
              ['server.network.read', t('Network')],
              ['server.users.read', t('People')],
              ['server.activity.read', t('Activity')],
              ['server.assistant.use', t('Assistant')],
              ['server.git.read', t('Git')],
              ['server.settings.update', t('Name and settings')],
              ['server.settings.reinstall', t('Install again')],
            ] as const
          ).map(([p, l]) => (
            <Checkbox
              key={p}
              label={l}
              checked={!locked.includes(p)}
              onChange={(e) =>
                onChange({
                  ...f,
                  locked: e.target.checked ? locked.filter((x) => x !== p) : [...locked, p],
                })
              }
            />
          ))}
        </div>
      </details>
    </>
  )
}

/** Searches while typing. Nothing is preloaded, so it works with thousands of entries. */
function Picker<T extends { id: string }>({
  value,
  onChange,
  show,
  hint,
  items,
  search,
  setSearch,
  label,
}: {
  value: T | null
  onChange: (v: T | null) => void
  show: (x: T) => string
  hint: (x: T) => string
  items: T[]
  search: string
  setSearch: (v: string) => void
  label: string
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  if (value)
    return (
      <span className="control flex items-center gap-2 pe-0!">
        <span className="min-w-0 flex-1 truncate">
          {show(value)} <span className="text-dim">{hint(value)}</span>
        </span>
        <IconButton
          size="sm"
          label={t('Choose another')}
          icon={<X className="size-4" />}
          onClick={() => onChange(null)}
        />
      </span>
    )
  return (
    <div
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
    >
      <Input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        type="text"
        autoComplete="off"
        placeholder={t('Search')}
        value={search}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setSearch(e.target.value)
          setOpen(true)
        }}
      />
      {open && (
        <ul
          id={id}
          role="listbox"
          className="absolute inset-x-0 top-full z-10 mt-1 max-h-60 overflow-auto rounded-lg border bg-panel p-1 shadow-float"
        >
          {items.map((x) => (
            <li key={x.id} role="option" aria-selected={false}>
              <button
                type="button"
                className="flex min-h-8 w-full items-center gap-2 rounded px-2 text-start hover:bg-raise"
                onClick={() => {
                  onChange(x)
                  setOpen(false)
                }}
              >
                <span className="min-w-0 flex-1 truncate">{show(x)}</span>
                <span className="truncate text-sm text-dim">{hint(x)}</span>
              </button>
            </li>
          ))}
          {!items.length && <li className="px-2 py-1.5 text-dim">{t('Nothing found')}</li>}
        </ul>
      )}
    </div>
  )
}
export type UserRow = Item<Result<'/admin/users'>>
export function UserPicker({
  value,
  onChange,
}: {
  value: Pick<UserRow, 'id' | 'username' | 'email'> | null
  onChange: (u: Pick<UserRow, 'id' | 'username' | 'email'> | null) => void
}) {
  const [search, setSearch] = useState('')
  const q = useApi(
    '/admin/users',
    { query: { search: useDebounced(search), limit: 8 } as any },
    { keep: true },
  )
  return (
    <Picker
      label={t('Person')}
      value={value}
      onChange={onChange}
      show={(u) => u.username}
      hint={(u) => u.email}
      items={q.data?.items ?? []}
      search={search}
      setSearch={setSearch}
    />
  )
}
export function ServerPicker({
  value,
  onChange,
  all,
  exclude,
}: {
  value: { id: string; name: string } | null
  onChange: (s: { id: string; name: string } | null) => void
  all?: boolean
  exclude?: string[]
}) {
  const [search, setSearch] = useState('')
  const q = useApi(
    '/servers',
    { query: { search: useDebounced(search), limit: 8, scope: all ? 'all' : 'mine' } as any },
    { keep: true },
  )
  return (
    <Picker
      label={t('Server')}
      value={value}
      onChange={onChange}
      show={(s) => s.name}
      hint={(s) => (s as any).node?.name ?? ''}
      items={(q.data?.items ?? []).filter((s) => !exclude?.includes(s.id))}
      search={search}
      setSearch={setSearch}
    />
  )
}
/** Edits a list of short texts, one per line. */
export function Lines({
  value,
  onChange,
  ...p
}: {
  value: string[]
  onChange: (v: string[]) => void
  rows?: number
  placeholder?: string
  mono?: boolean
}) {
  const { mono, ...rest } = p
  const [text, setText] = useState(value.join('\n'))
  return (
    <Textarea
      {...rest}
      className={mono ? 'font-mono text-sm' : ''}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        onChange(
          e.target.value
            .split('\n')
            .map((x) => x.trim())
            .filter(Boolean),
        )
      }}
    />
  )
}

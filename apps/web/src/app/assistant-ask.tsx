import { ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { api, refresh, useApi } from '../lib/api.ts'
import { bytes, number } from '../lib/format.ts'
import { msg, t } from '../lib/i18n.ts'
import { Button, Checkbox, clsx, useAction } from '../ui/core.tsx'
import { type Did, serverOf, useLabel } from './assistant-words.ts'

type Waiting = Did & { id: string; reason: string | null; sensitive: boolean; admin: boolean }

/** Fields in the words of the panel. What is missing here appears with its own name, split into words. */
const names: Record<string, string> = {
  after: msg('After'),
  allocations: msg('Ports'),
  backups: msg('Backups'),
  before: msg('Before'),
  content: msg('Content'),
  cpu: msg('CPU'),
  cpu_percent: msg('CPU'),
  databases: msg('Databases'),
  description: msg('Description'),
  disk: msg('Disk'),
  disk_mb: msg('Disk'),
  dockerImage: msg('Runtime'),
  egg: msg('Egg'),
  email: msg('Email'),
  enabled: msg('On'),
  extraPorts: msg('More ports'),
  extra_ports: msg('More ports'),
  host: msg('Address'),
  imageId: msg('Egg'),
  limits: msg('Limits'),
  maintenance: msg('Maintenance'),
  memory: msg('Memory'),
  memory_mb: msg('Memory'),
  name: msg('Name'),
  node: msg('Node'),
  nodeId: msg('Node'),
  owner: msg('Owner'),
  ownerId: msg('Owner'),
  password: msg('Password'),
  path: msg('File'),
  paths: msg('Files'),
  perServer: msg('Subdomains for each server'),
  permissions: msg('Permissions'),
  port: msg('Port'),
  start: msg('Start afterwards'),
  startup: msg('Start command'),
  subdomain: msg('Subdomain'),
  subdomains: msg('Subdomains'),
  swap: msg('Swap'),
  text: msg('Text'),
  username: msg('Username'),
  version: msg('Version'),
}
const nameOf = (k: string) => {
  if (Object.hasOwn(names, k)) return t(names[k]!)
  const s = k
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()
  return s.charAt(0).toUpperCase() + s.slice(1)
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-/i
function valueOf(k: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return t('None')
  if (typeof v === 'boolean') return v ? t('Yes') : t('No')
  if (typeof v === 'number') {
    if (/^(memory|disk|swap)(_mb)?$/.test(k)) {
      if (v <= 0) return v < 0 || k !== 'swap' ? t('No limit') : t('None')
      return bytes(k.endsWith('_mb') ? v * 1024 ** 2 : v)
    }
    if (/^cpu(_percent)?$/.test(k)) return v ? `${number(v)} %` : t('No limit')
    return number(v, 2)
  }
  const s = String(v)
  return uuid.test(s) ? t('Another one') : s
}
interface Row {
  key: string
  label: string
  value: string
  before?: string | undefined
  /** The id of a person, whose name is looked up. */
  user?: string | undefined
}
/** What is sent, as a flat list that people can read. It comes from the action itself and not from the words of the model. */
function rowsOf(input: unknown, now: unknown, path = ''): Row[] {
  if (!input || typeof input !== 'object') return []
  return Object.entries(input).flatMap(([k, v]): Row[] => {
    const key = path ? `${path}.${k}` : k
    const old = (now as Record<string, unknown> | null | undefined)?.[k]
    if (Array.isArray(v)) {
      if (!v.some((x) => x && typeof x === 'object'))
        return [{ key, label: nameOf(k), value: v.map((x) => valueOf(k, x)).join(', ') || t('None') }]
      return v.flatMap((x, n) =>
        x && typeof x === 'object'
          ? rowsOf(x, null, `${key}.${n}`).map((r) => ({
              ...r,
              label: v.length > 1 ? `${n + 1}. ${r.label}` : r.label,
            }))
          : [{ key: `${key}.${n}`, label: nameOf(k), value: valueOf(k, x) }],
      )
    }
    if (v && typeof v === 'object') return rowsOf(v, old, key)
    const value = valueOf(k, v)
    const before =
      old === null || ['string', 'number', 'boolean'].includes(typeof old) ? valueOf(k, old) : undefined
    return [
      {
        key,
        label: nameOf(k),
        value,
        before: before === value ? undefined : before,
        user: /^(owner|ownerId|userId)$/.test(k) && uuid.test(String(v)) ? String(v) : undefined,
      },
    ]
  })
}
/** Names already said in the sentence above, or only for the assistant. */
const said: Record<string, string[]> = {
  power: ['action'],
  run_command: ['command'],
  install_content: ['items'],
  create_server: ['name'],
  create_website: ['name'],
  create_vm: ['name'],
}
function fieldsOf(a: Did): unknown {
  const i = a.input ?? {}
  if (a.tool === 'call_api')
    return {
      ...(i.query ?? {}),
      ...(i.body && typeof i.body === 'object' ? i.body : typeof i.body === 'string' ? { text: i.body } : {}),
    }
  if (a.tool === 'edit_file') return { before: i.old, after: i.new }
  if (a.tool === 'write_file') return { content: i.content }
  const { server: _, path: _p, paths: _ps, ...rest } = i
  return Object.fromEntries(Object.entries(rest).filter(([k]) => !said[a.tool]?.includes(k)))
}
/** What an address stands for. The panel looks the name up, so the model cannot claim another one. */
function useTarget(a: Did): [string, string] | null {
  const path = a.tool === 'call_api' ? String(a.input?.path ?? '') : ''
  const server = serverOf(a) ?? /^\/admin\/(?:minecraft\/)?servers\/([0-9a-f-]{8,36})/i.exec(path)?.[1]
  const id = (kind: string) => new RegExp(`^/(?:admin/)?${kind}/([0-9a-f-]{36})`, 'i').exec(path)?.[1]
  const [vm, user, node, domain] = [id('vms'), id('users'), id('nodes'), id('domains')]
  const o = { retry: false, staleTime: 60_000 }
  const s = useApi('/servers/{serverId}', server ? { path: { serverId: server } } : null, o).data
  const v = useApi('/vms/{vmId}', vm ? { path: { vmId: vm } } : null, o).data
  const u = useApi('/admin/users/{userId}', user ? { path: { userId: user } } : null, o).data
  const n = useApi('/admin/nodes/{nodeId}', node ? { path: { nodeId: node } } : null, o).data
  const d = useApi('/admin/domains', domain ? {} : null, o).data?.find((x) => x.id === domain)
  if (s) return [s.kind === 'site' ? t('Website') : t('Server'), s.name]
  if (v) return [t('Virtual machine'), v.name]
  if (u) return [t('User'), u.username]
  if (n) return [t('Node'), n.name]
  if (d) return [t('Domain'), d.name]
  // Something without a name here: at least where it is
  const area = path
    .split('/')
    .filter((x) => x && x !== 'admin' && !/\d/.test(x))
    .slice(0, 2)
  return area.length ? [t('Area'), area.map(nameOf).join(' › ')] : null
}

/** What waits for a decision, all at once. Each one can be taken out. */
export function Decide({ chat, list }: { chat: string; list: Waiting[] }) {
  const [off, setOff] = useState<string[]>([])
  const on = list.filter((a) => !off.includes(a.id))
  const role = list.filter((a) => a.admin).length
  const decide = useAction(async (allow: boolean, always?: boolean) => {
    const post = (actions: Waiting[], yes: boolean) =>
      actions.length
        ? api.post('/assistant/chats/{chatId}/decide', {
            path: { chatId: chat },
            body: { actions: actions.map((a) => a.id), allow: yes, always: !!always },
          })
        : undefined
    if (!allow) await post(list, false)
    else {
      // Allowing comes first: it may ask for the password, and a cancelled question must decide nothing.
      await post(on, true)
      await post(
        list.filter((a) => off.includes(a.id)),
        false,
      )
    }
    await refresh('/assistant')
  })
  return (
    <div
      className="grid gap-3 rounded-lg border border-warn/25 bg-warn/8 p-3.5"
      role="group"
      aria-label={t('Waits for you')}
    >
      <div>
        <p className="flex items-center gap-2 font-semibold">
          {role > 0 && <ShieldCheck aria-hidden className="size-4 flex-none text-warn" />}
          {role > 0
            ? t('Use your administrator rights?')
            : list.length > 1
              ? t('Allow these {n} changes?', { n: list.length })
              : t('Allow this change?')}
        </p>
        {role > 0 && (
          <p className="mt-0.5 text-sm text-dim">
            {t('Your normal rights are not enough for this. As an administrator you can still do it.')}
          </p>
        )}
      </div>
      <div className="grid max-h-[45dvh] gap-3 overflow-y-auto">
        {list.map((a) => (
          <Pending
            key={a.id}
            a={a}
            mark={a.admin && role < list.length}
            {...(list.length > 1
              ? {
                  on: !off.includes(a.id),
                  onChange: (v: boolean) => setOff(v ? off.filter((x) => x !== a.id) : [...off, a.id]),
                }
              : {})}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" busy={decide.busy} disabled={!on.length} onClick={() => decide.run(true)}>
          {list.length > 1 ? t('Allow {n}', { n: on.length }) : t('Allow')}
        </Button>
        <Button disabled={decide.busy} onClick={() => decide.run(false)}>
          {t('Do not allow')}
        </Button>
        {list.some((a) => a.admin || !a.sensitive) && (
          <Button
            size="sm"
            variant="ghost"
            disabled={decide.busy || !on.length}
            onClick={() => decide.run(true, true)}
          >
            {role ? t('Allow for this whole chat') : t('Always allow in this chat')}
          </Button>
        )}
      </div>
    </div>
  )
}
function Pending({
  a,
  mark,
  on,
  onChange,
}: {
  a: Waiting
  mark: boolean
  on?: boolean
  onChange?: (v: boolean) => void
}) {
  const label = useLabel(a)
  const found = useTarget(a)
  const server = serverOf(a) ?? /^\/admin\/servers\/([0-9a-f-]{8,36})/i.exec(a.input?.path ?? '')?.[1]
  const now = useApi('/servers/{serverId}', server ? { path: { serverId: server } } : null, {
    retry: false,
    staleTime: 60_000,
  }).data
  const rows = rowsOf(fieldsOf(a), a.tool === 'call_api' ? now : null)
  // The sentences of the panel name the server already.
  const target = a.tool === 'call_api' || rows.length > 0 ? found : null
  const removes = a.tool === 'delete_files' || a.input?.method === 'DELETE'
  return (
    <div className="grid gap-2">
      {onChange ? (
        <Checkbox label={label} checked={!!on} onChange={(e) => onChange(e.target.checked)} />
      ) : (
        <p>{label}</p>
      )}
      {/* The sentence can come from the model. The list does not. */}
      {(target || rows.length > 0) && (
        <dl className={clsx('rows rounded-lg border bg-bg/40 text-sm', onChange && 'ms-7')}>
          {target && <Fact label={target[0]} value={target[1]} />}
          {rows.map((r) => (
            <Fact key={r.key} label={r.label} value={r.value} before={r.before} user={r.user} />
          ))}
        </dl>
      )}
      {removes && <p className="text-sm text-bad">{t('This removes something.')}</p>}
      {mark && <p className="text-sm text-warn">{t('Uses your administrator rights')}</p>}
      {a.reason && <p className="text-sm text-dim">{a.reason}</p>}
      {a.tool === 'accept_minecraft_eula' && (
        <p className="text-sm">
          <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer" className="link">
            {t('Read the Minecraft EULA')}
          </a>
        </p>
      )}
    </div>
  )
}
function Fact({
  label,
  value: text,
  before,
  user,
}: {
  label: string
  value: string
  before?: string | undefined
  user?: string | undefined
}) {
  const person = useApi('/admin/users/{userId}', user ? { path: { userId: user } } : null, { retry: false })
  const value = person.data?.username ?? text
  // Files and scripts: whole, but only for those who want to read them
  if (value.length > 120 || value.includes('\n'))
    return (
      <details className="px-3 py-1.5">
        <summary className="text-dim">{label}</summary>
        <p className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words">{value}</p>
      </details>
    )
  return (
    <div className="flex flex-wrap justify-between gap-x-4 px-3 py-1.5">
      <dt className="text-dim">{label}</dt>
      <dd className="min-w-0 font-medium break-words">
        {before !== undefined && (
          <>
            <span className="font-normal text-dim">{before}</span>
            <span aria-hidden className="text-dim">
              {' → '}
            </span>
            <span className="sr-only">{t('becomes')}</span>{' '}
          </>
        )}
        {value}
      </dd>
    </div>
  )
}

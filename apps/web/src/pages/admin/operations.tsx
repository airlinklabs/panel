import { Link } from '@tanstack/react-router'
import { Bell, BellOff, Copy, EyeOff, Pencil, Pin, RotateCcw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { ActivityList } from '../../app/activity.tsx'
import { NumberInput, ServerPicker, UserPicker } from '../../app/inputs.tsx'
import { JobTable } from '../../app/job-table.tsx'
import { active, showJob } from '../../app/jobs.tsx'
import { Markdown } from '../../app/markdown.tsx'
import { useCan, useMe } from '../../app/session.tsx'
import { api, type Result, refresh, useApi, usePages } from '../../lib/api.ts'
import { ago, bytes, dateTime, duration, number, percent } from '../../lib/format.ts'
import { msg, t } from '../../lib/i18n.ts'
import { refreshSoon, useLive } from '../../lib/live.ts'
import {
  Badge,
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
  More,
  Note,
  PageHeader,
  Segmented,
  Select,
  Tag,
  Textarea,
  Toggle,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { ScannerSettings } from './system.tsx'

export const Jobs = () => <JobTable title={t('Tasks')} all />
export const Audit = () => (
  <ActivityList path="/admin/audit" title={t('Activity log')} admin download="/admin/audit/export" />
)

// ── Alerts ────────────────────────────────────────────────────────────────────
type Alert = Result<'/admin/alerts'>[number]
type Rule = Result<'/admin/alert-rules'>[number]
const builtin = [
  msg('Node offline'),
  msg('Node disk almost full'),
  msg('Node memory almost full'),
  msg('High latency to node'),
  msg('Backup failed'),
  msg('Server disk almost full'),
  msg('Server crashes repeatedly'),
  msg('Possible mining: full CPU use for hours without players'),
  msg('Possible network abuse: high outgoing traffic'),
]
export const ruleName = (n: string) => (builtin.includes(n) ? t(n) : n)
const metrics: Record<string, string> = {
  node_offline: msg('Node is offline'),
  node_disk: msg('Disk of a node'),
  node_memory: msg('Memory of a node'),
  node_cpu: msg('CPU of a node'),
  node_latency: msg('Delay to a node'),
  server_disk: msg('Disk of a server'),
  server_cpu: msg('CPU of a server'),
  server_network: msg('Outgoing traffic of a server'),
  server_crashes: msg('Crashes of a server'),
  backup_failed: msg('Failed backups'),
}
const plain = ['node_offline', 'backup_failed']
const show = (metric: string, v: number) =>
  metric === 'node_latency'
    ? t('{n} ms', { n: number(v) })
    : metric === 'server_network'
      ? t('{n} Mbit/s', { n: number(v) })
      : metric === 'server_crashes' || metric === 'backup_failed'
        ? number(v)
        : metric === 'node_offline'
          ? ''
          : percent(v)
const unit = (m: string) =>
  m === 'node_latency' ? 'ms' : m === 'server_network' ? 'Mbit/s' : m === 'server_crashes' ? '' : '%'
const tones = {
  critical: 'bad',
  warning: 'warn',
  info: 'info',
  high: 'bad',
  medium: 'warn',
  low: 'info',
} as Record<string, 'bad' | 'warn' | 'info'>
const levels = () =>
  ({
    critical: t('Critical'),
    warning: t('Warning'),
    info: t('Notice'),
    high: t('High'),
    medium: t('Medium'),
    low: t('Low'),
  }) as Record<string, string>
const Level = ({ v }: { v: string }) => <Badge tone={tones[v] ?? 'info'}>{levels()[v] ?? v}</Badge>
export function Alerts() {
  const can = useCan()
  const [open, setOpen] = useState<'open' | 'all'>('open')
  const q = useApi('/admin/alerts', { query: open === 'open' ? { open: true } : {} } as any, {
    refetchInterval: 30_000,
    keep: true,
  })
  const [rules, setRules] = useState(false)
  const manage = can('admin.alerts.manage')
  useLive('admin', (e) => {
    if (e.type.startsWith('alert')) refreshSoon('/admin/alerts')
  })
  const act = useAction(
    async (a: Alert, body: { acknowledged?: boolean; snoozedUntil?: string | null; pinned?: boolean }) => {
      await api.patch('/admin/alerts/{alertId}', { path: { alertId: a.id }, body })
      await refresh('/admin/alerts')
    },
  )
  const later = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()
  return (
    <div>
      <PageHeader
        title={t('Alerts')}
        actions={
          <>
            <Segmented
              label={t('Show')}
              value={open}
              onChange={setOpen}
              options={[
                { value: 'open', label: t('Open##state') },
                { value: 'all', label: t('All') },
              ]}
            />
            <Button onClick={() => setRules(true)}>{t('Rules')}</Button>
            {manage && <LinkButton to="/admin/settings/mail">{t('Notifications')}</LinkButton>}
          </>
        }
      />
      <div className="panel">
        <Load
          q={q}
          empty={
            q.data &&
            !q.data.length && (
              <EmptyState title={open === 'open' ? t('Everything is fine') : t('No alerts yet')} />
            )
          }
        >
          <ul className="rows">
            {q.data?.map((a) => {
              const quiet = !!a.snoozedUntil && new Date(a.snoozedUntil) > new Date()
              return (
                <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                  <span className="w-24">
                    {a.resolvedAt ? <Badge tone="off">{t('Solved')}</Badge> : <Level v={a.severity} />}
                  </span>
                  <span className="min-w-0 flex-1 basis-64">
                    <span className="flex items-center gap-2 font-medium">
                      {a.pinned && <Pin aria-label={t('Pinned')} className="size-3.5" />}
                      {ruleName(a.rule)}
                    </span>
                    <span className="block text-sm text-dim">
                      {a.subject.type === 'node' ? (
                        <Link className="font-medium hover:underline" to={`/admin/nodes/${a.subject.id}`}>
                          {a.subject.name}
                        </Link>
                      ) : (
                        <Link className="font-medium hover:underline" to={`/servers/${a.subject.id}`}>
                          {a.subject.name}
                        </Link>
                      )}
                      {' · '}
                      {[
                        a.value !== null && show(a.metric, a.value),
                        a.detail,
                        t('since {time}', { time: ago(a.openedAt) }),
                        a.acknowledgedBy && t('seen by {name}', { name: a.acknowledgedBy }),
                        quiet && t('muted until {date}', { date: dateTime(a.snoozedUntil!) }),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  {manage && !a.resolvedAt && (
                    <>
                      {!a.acknowledgedAt && (
                        <Button size="sm" busy={act.busy} onClick={() => act.run(a, { acknowledged: true })}>
                          {t('I look into it')}
                        </Button>
                      )}
                      <Menu
                        label={t('Actions for {name}', { name: ruleName(a.rule) })}
                        items={[
                          !!a.acknowledgedAt && {
                            icon: <RotateCcw />,
                            label: t('Open again'),
                            onClick: () => void act.run(a, { acknowledged: false }),
                          },
                          quiet
                            ? {
                                icon: <Bell />,
                                label: t('Unmute'),
                                onClick: () => void act.run(a, { snoozedUntil: null }),
                              }
                            : {
                                icon: <BellOff />,
                                label: t('Mute for 1 hour'),
                                onClick: () => void act.run(a, { snoozedUntil: later(1) }),
                              },
                          !quiet && {
                            icon: <BellOff />,
                            label: t('Mute for 1 day'),
                            onClick: () => void act.run(a, { snoozedUntil: later(24) }),
                          },
                          !quiet && {
                            icon: <BellOff />,
                            label: t('Mute for 1 week'),
                            onClick: () => void act.run(a, { snoozedUntil: later(168) }),
                          },
                          {
                            icon: <Pin />,
                            label: a.pinned ? t('Unpin') : t('Pin'),
                            onClick: () => void act.run(a, { pinned: !a.pinned }),
                          },
                        ]}
                      />
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        </Load>
      </div>
      {rules && <Rules manage={manage} onClose={() => setRules(false)} />}
    </div>
  )
}
function Rules({ manage, onClose }: { manage: boolean; onClose: () => void }) {
  const q = useApi('/admin/alert-rules')
  const [edit, setEdit] = useState<Partial<Rule> | null>(null)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/alert-rules')
  })
  const text = (r: Rule) =>
    [
      plain.includes(r.metric)
        ? t(metrics[r.metric]!)
        : `${t(metrics[r.metric]!)} ${r.op} ${show(r.metric, r.value)}`,
      r.forMinutes > 0 && t('within {time}', { time: duration(r.forMinutes * 60) }),
    ]
      .filter(Boolean)
      .join(', ')
  if (edit) return <RuleForm r={edit} onClose={() => setEdit(null)} />
  return (
    <Dialog open wide onClose={onClose} title={t('Alert rules')}>
      <Load q={q}>
        <ul className="rows rounded-md border">
          {q.data?.map((r) => (
            <li key={r.id} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{ruleName(r.name)}</span>
                <span className="block text-sm text-dim">
                  {levels()[r.severity]} · {text(r)}
                </span>
              </span>
              <Toggle
                label={<span className="sr-only">{t('{name} is on', { name: ruleName(r.name) })}</span>}
                disabled={!manage}
                checked={r.enabled}
                onChange={(enabled) =>
                  void act.run(() =>
                    api.patch('/admin/alert-rules/{ruleId}', { path: { ruleId: r.id }, body: { enabled } }),
                  )
                }
              />
              {manage && (
                <Menu
                  label={t('Actions for {name}', { name: ruleName(r.name) })}
                  items={[
                    { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(r) },
                    !r.builtin && {
                      label: t('Delete'),
                      danger: true,
                      icon: <Trash2 />,
                      onClick: () =>
                        void act.run(() =>
                          api.delete('/admin/alert-rules/{ruleId}', { path: { ruleId: r.id } }),
                        ),
                    },
                  ]}
                />
              )}
            </li>
          ))}
        </ul>
      </Load>
      {manage && (
        <Button className="mt-4" onClick={() => setEdit({})}>
          {t('New rule')}
        </Button>
      )}
    </Dialog>
  )
}
function RuleForm({ r, onClose }: { r: Partial<Rule>; onClose: () => void }) {
  const nodes = useApi('/admin/nodes').data ?? []
  const places = useApi('/admin/locations').data ?? []
  const [f, setF] = useState({
    name: r.name ?? '',
    metric: r.metric ?? 'node_disk',
    op: r.op ?? '>',
    value: r.value ?? 80,
    forMinutes: r.forMinutes ?? 5,
    severity: r.severity ?? 'warning',
    scopeType: r.scopeType ?? 'all',
    scopeId: r.scopeId ?? null,
  } as Pick<Rule, 'name' | 'metric' | 'op' | 'value' | 'forMinutes' | 'severity' | 'scopeType' | 'scopeId'>)
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  return (
    <Dialog open wide onClose={onClose} title={r.id ? t('Change rule') : t('New rule')}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        disabled={f.scopeType !== 'all' && !f.scopeId}
        onSubmit={async () => {
          await (r.id
            ? api.patch('/admin/alert-rules/{ruleId}', { path: { ruleId: r.id }, body: f })
            : api.post('/admin/alert-rules', { body: f }))
          await refresh('/admin/alert-rules')
          onClose()
        }}
      >
        <Field label={t('Name')} name="name">
          <Input required autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-[1fr_120px_120px]">
          <Field label={t('Watch')}>
            <Select
              value={f.metric}
              onChange={(e) =>
                set({
                  metric: e.target.value as Rule['metric'],
                  ...(plain.includes(e.target.value) ? { value: 0, op: '>' } : {}),
                })
              }
              options={Object.entries(metrics).map(([value, l]) => ({ value, label: t(l) }))}
            />
          </Field>
          {!plain.includes(f.metric) && (
            <>
              <Field label={t('Is')}>
                <Select
                  value={f.op}
                  onChange={(e) => set({ op: e.target.value as '>' })}
                  options={[
                    { value: '>', label: t('above') },
                    { value: '<', label: t('below') },
                  ]}
                />
              </Field>
              <Field label={unit(f.metric) ? t('Value in {unit}', { unit: unit(f.metric) }) : t('Value')}>
                <NumberInput min={0} value={f.value} onChange={(value) => set({ value })} />
              </Field>
            </>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={t('For minutes')}
            hint={t('How long it must last, or the time in which events are counted.')}
          >
            <NumberInput
              min={0}
              max={10080}
              value={f.forMinutes}
              onChange={(forMinutes) => set({ forMinutes })}
            />
          </Field>
          <Field label={t('Importance')}>
            <Select
              value={f.severity}
              onChange={(e) => set({ severity: e.target.value as 'info' })}
              options={['info', 'warning', 'critical'].map((value) => ({ value, label: levels()[value]! }))}
            />
          </Field>
          <Field label={t('Where')}>
            <Select
              value={f.scopeType}
              onChange={(e) => set({ scopeType: e.target.value as 'all', scopeId: null })}
              options={[
                { value: 'all', label: t('Everywhere') },
                { value: 'location', label: t('Only a location') },
                { value: 'node', label: t('Only a node') },
                { value: 'server', label: t('Only a server') },
              ]}
            />
          </Field>
          {(f.scopeType === 'node' || f.scopeType === 'location') && (
            <Field label={t('Which one')}>
              <Select
                value={f.scopeId ?? ''}
                onChange={(e) => set({ scopeId: e.target.value })}
                options={[
                  { value: '', label: t('Choose…') },
                  ...(f.scopeType === 'node' ? nodes : places).map((n) => ({ value: n.id, label: n.name })),
                ]}
              />
            </Field>
          )}
          {f.scopeType === 'server' && (
            <Field label={t('Which one')}>
              <ServerPicker
                all
                value={f.scopeId ? { id: f.scopeId, name: f.scopeId.slice(0, 8) } : null}
                onChange={(s) => set({ scopeId: s?.id ?? null })}
              />
            </Field>
          )}
        </div>
      </Form>
    </Dialog>
  )
}

// ── Scanner ───────────────────────────────────────────────────────────────────
const findings: Record<string, string> = {
  eicar: msg('Test file for virus scanners'),
  miner_pool: msg('Connects to a crypto mining pool'),
  miner_program: msg('Crypto mining program'),
  miner_text: msg('Settings of a crypto miner'),
  reverse_shell: msg('Opens remote access to the server'),
  shell_download: msg('Downloads and runs a program'),
  webshell: msg('Web page that runs commands'),
  java_process_hidden: msg('Plugin that hides that it starts programs'),
  java_loader: msg('Plugin that loads more code from the internet'),
  java_session_theft: msg('Steals Minecraft sessions'),
  java_token_theft: msg('Steals Discord or browser logins'),
  plugin_infector: msg('Infects other plugins'),
  persistence: msg('Installs itself permanently'),
  container_escape: msg('Tries to break out of the container'),
  ddos_tool: msg('Program for attacks on other servers'),
  ddos_text: msg('Traces of attacks on other servers'),
  packed_binary: msg('Packed program that hides its content'),
  hidden_executable: msg('Hidden program'),
}
export function RadarPage() {
  const can = useCan()
  const manage = can('admin.scanner.manage')
  const [status, setStatus] = useState<'open' | 'quarantined' | 'ignored'>('open')
  const [scan, setScan] = useState(false)
  const q = usePages('/admin/radar', { query: { status, limit: 50 } } as any)
  const me = useMe()
  useLive(`user:${me.id}`, (e) => {
    if (e.type === 'job' && !active(e.data)) refreshSoon('/admin/radar')
  })
  const l = q.items as Result<'/admin/radar'>['items']
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/radar')
  })
  return (
    <div>
      <PageHeader
        title={t('Radar')}
        description={t('Looks for miners, stolen logins and other abuse in the files of servers.')}
        actions={
          <>
            <Segmented
              label={t('Show')}
              value={status}
              onChange={setStatus}
              options={[
                { value: 'open', label: t('Open##state') },
                { value: 'quarantined', label: t('Quarantine') },
                { value: 'ignored', label: t('Ignored') },
              ]}
            />
            {manage && (
              <Button variant="primary" onClick={() => setScan(true)}>
                {t('Scan now')}
              </Button>
            )}
          </>
        }
      />
      <div className="panel">
        <Load
          q={q}
          empty={
            !l.length && (
              <EmptyState title={status === 'open' ? t('Nothing suspicious found') : t('Nothing here')} />
            )
          }
        >
          <ul className="rows">
            {l.map((f) => {
              const p = { path: { findingId: f.id } }
              const vt = f.virustotal as {
                known?: boolean
                malicious?: number
                suspicious?: number
                harmless?: number
              } | null
              return (
                <li key={f.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                  <span className="w-24">
                    <Level v={f.severity} />
                  </span>
                  <span className="min-w-0 flex-1 basis-72">
                    <span className="font-medium">{t(findings[f.rule] ?? f.rule)}</span>
                    <span className="block text-sm text-dim">
                      <LinkButton
                        size="sm"
                        variant="ghost"
                        className="-ms-2"
                        to={`/servers/${f.server.id}/files`}
                      >
                        {f.server.name}
                      </LinkButton>
                      <code className="font-mono break-all">
                        {f.path}
                        {f.inner && ` → ${f.inner}`}
                      </code>{' '}
                      · {bytes(f.size)} · {ago(f.createdAt)}
                    </span>
                    {f.match && <code className="block truncate font-mono text-xs text-dim">{f.match}</code>}
                    {vt && (
                      <span className="block text-sm text-dim">
                        VirusTotal:{' '}
                        {vt.known === false
                          ? t('unknown file')
                          : t('{n} of {total} scanners warn', {
                              n: (vt.malicious ?? 0) + (vt.suspicious ?? 0),
                              total: (vt.malicious ?? 0) + (vt.suspicious ?? 0) + (vt.harmless ?? 0),
                            })}
                      </span>
                    )}
                  </span>
                  {manage &&
                    (status === 'quarantined' ? (
                      <Button
                        size="sm"
                        busy={act.busy}
                        onClick={() => act.run(() => api.post('/admin/radar/{findingId}/restore', p))}
                      >
                        {t('Put back')}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        busy={act.busy}
                        onClick={() => act.run(() => api.post('/admin/radar/{findingId}/quarantine', p))}
                      >
                        {t('Quarantine')}
                      </Button>
                    ))}
                  {manage && status !== 'quarantined' && (
                    <Menu
                      label={t('Actions for {name}', { name: f.path })}
                      items={[
                        {
                          icon: <EyeOff />,
                          label: status === 'ignored' ? t('Do not ignore') : t('Ignore this file everywhere'),
                          onClick: () =>
                            void act.run(() =>
                              api.post('/admin/radar/{findingId}/ignore', {
                                ...p,
                                body: { ignored: status !== 'ignored' },
                              }),
                            ),
                        },
                        {
                          label: t('Copy checksum'),
                          icon: <Copy />,
                          onClick: () => void navigator.clipboard.writeText(f.sha256),
                        },
                      ]}
                    />
                  )}
                </li>
              )
            })}
          </ul>
          <More q={q} />
        </Load>
      </div>
      {scan && <Scan onClose={() => setScan(false)} />}
      {can('admin.settings.read') && (
        <div className="mt-5">
          <ScannerSettings />
        </div>
      )}
    </div>
  )
}
function Scan({ onClose }: { onClose: () => void }) {
  const [server, setServer] = useState<{ id: string; name: string } | null>(null)
  const [deep, setDeep] = useState(false)
  return (
    <Dialog open onClose={onClose} title={t('Scan now')}>
      <Form
        submit={t('Scan')}
        cancel={onClose}
        onSubmit={async () => {
          const r = await api.post('/admin/radar/scan', {
            body: { deep, ...(server ? { serverId: server.id } : {}) },
          })
          onClose()
          if (r.jobs.length === 1) showJob(r.jobs[0]!)
          else toast(t('{n, plural, one {# scan} other {# scans}} started.', { n: r.jobs.length }))
        }}
      >
        <Field label={t('Server')} optional hint={t('Empty scans all servers.')}>
          <ServerPicker all value={server} onChange={setServer} />
        </Field>
        <Checkbox
          label={t('Thorough scan')}
          hint={t('Also reads files that did not change and looks into archives. Takes longer.')}
          checked={deep}
          onChange={(e) => setDeep(e.target.checked)}
        />
      </Form>
    </Dialog>
  )
}

// ── Announcements ─────────────────────────────────────────────────────────────
type News = Result<'/admin/announcements'>[number]
const newsLevels = () =>
  ({
    info: t('Information'),
    success: t('Good news'),
    warning: t('Warning'),
    critical: t('Critical'),
  }) as Record<string, string>
export function Announcements() {
  const q = useApi('/admin/announcements')
  const [edit, setEdit] = useState<Partial<News> | null>(null)
  const act = useAction(async (id: string) => {
    await api.delete('/admin/announcements/{announcementId}', { path: { announcementId: id } })
    await refresh('/admin/announcements')
  })
  const state = (n: News) =>
    new Date(n.startsAt) > new Date() ? (
      <Tag>{t('from {date}', { date: dateTime(n.startsAt) })}</Tag>
    ) : n.endsAt && new Date(n.endsAt) < new Date() ? (
      <Tag>{t('over')}</Tag>
    ) : (
      <Badge tone="ok">{t('visible')}</Badge>
    )
  return (
    <div>
      <PageHeader
        title={t('Announcements')}
        description={t('Shown at the top of the panel.')}
        actions={
          <Button variant="primary" onClick={() => setEdit({})}>
            {t('Write announcement')}
          </Button>
        }
      />
      <div className="panel">
        <Load
          q={q}
          empty={
            q.data &&
            !q.data.length && (
              <EmptyState title={t('No announcements')} hint={t('For example about planned maintenance.')} />
            )
          }
        >
          <ul className="rows">
            {q.data?.map((n) => (
              <li key={n.id} className="flex items-center gap-4 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 font-medium">
                    {n.title}
                    {state(n)}
                  </span>
                  <span className="block truncate text-sm text-dim">
                    {[newsLevels()[n.severity], n.public && t('also on the status page'), n.body]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <Menu
                  label={t('Actions for {name}', { name: n.title })}
                  items={[
                    { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(n) },
                    {
                      label: t('Delete'),
                      danger: true,
                      icon: <Trash2 />,
                      onClick: async () => {
                        if (
                          await confirm({
                            title: t('Delete {name}?', { name: n.title }),
                            body: t('It disappears for everyone.'),
                            action: t('Delete'),
                            danger: true,
                          })
                        )
                          void act.run(n.id)
                      },
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        </Load>
      </div>
      {edit && <NewsForm n={edit} onClose={() => setEdit(null)} />}
    </div>
  )
}
type Who = { type: 'all' | 'admins' | 'users' | 'nodes' | 'servers'; ids?: string[] }
const local = (iso?: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
function NewsForm({ n, onClose }: { n: Partial<News>; onClose: () => void }) {
  const nodes = useApi('/admin/nodes').data ?? []
  const [f, setF] = useState({
    title: n.title ?? '',
    body: n.body ?? '',
    severity: n.severity ?? 'info',
    public: n.public ?? false,
    dismissible: n.dismissible ?? true,
    startsAt: local(n.startsAt),
    endsAt: local(n.endsAt),
  })
  const [who, setWho] = useState<Who>((n.audience as Who | undefined) ?? { type: 'all' })
  const [names, setNames] = useState<Record<string, string>>({})
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const ids = who.ids ?? []
  const add = (x: { id: string; name: string } | null) => {
    if (x && !ids.includes(x.id)) {
      setNames({ ...names, [x.id]: x.name })
      setWho({ ...who, ids: [...ids, x.id] })
    }
  }
  return (
    <Dialog open wide onClose={onClose} title={n.id ? t('Change announcement') : t('Write announcement')}>
      <Form
        submit={n.id ? t('Save') : t('Publish')}
        cancel={onClose}
        disabled={!['all', 'admins'].includes(who.type) && !ids.length}
        onSubmit={async () => {
          const body = {
            ...f,
            audience: who,
            startsAt: f.startsAt ? new Date(f.startsAt).toISOString() : new Date().toISOString(),
            endsAt: f.endsAt ? new Date(f.endsAt).toISOString() : null,
          } as any
          await (n.id
            ? api.put('/admin/announcements/{announcementId}', { path: { announcementId: n.id }, body })
            : api.post('/admin/announcements', { body }))
          await refresh('/admin/announcements', '/announcements')
          onClose()
        }}
      >
        <Field label={t('Title')} name="title">
          <Input
            required
            autoFocus
            maxLength={200}
            value={f.title}
            onChange={(e) => set({ title: e.target.value })}
          />
        </Field>
        <Field label={t('Text')} optional hint={t('You can use Markdown.')}>
          <Textarea rows={4} value={f.body} onChange={(e) => set({ body: e.target.value })} />
        </Field>
        {f.body && (
          <Note
            kind={
              ({ success: 'ok', warning: 'warn', critical: 'bad' } as Record<string, 'ok' | 'warn' | 'bad'>)[
                f.severity
              ] ?? 'info'
            }
            title={f.title}
          >
            <Markdown text={f.body} />
          </Note>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Kind')}>
            <Select
              value={f.severity}
              onChange={(e) => set({ severity: e.target.value })}
              options={Object.entries(newsLevels()).map(([value, label]) => ({ value, label }))}
            />
          </Field>
          <Field label={t('For')}>
            <Select
              value={who.type}
              onChange={(e) =>
                setWho({
                  type: e.target.value as 'all',
                  ...(['all', 'admins'].includes(e.target.value) ? {} : { ids: [] }),
                })
              }
              options={[
                { value: 'all', label: t('Everyone') },
                { value: 'admins', label: t('Administrators') },
                { value: 'nodes', label: t('People with servers on a node') },
                { value: 'servers', label: t('People of a server') },
                { value: 'users', label: t('Some people') },
              ]}
            />
          </Field>
        </div>
        {who.type === 'nodes' && (
          <div className="grid gap-1 sm:grid-cols-2">
            {nodes.map((x) => (
              <Checkbox
                key={x.id}
                label={x.name}
                checked={ids.includes(x.id)}
                onChange={(e) =>
                  setWho({ ...who, ids: e.target.checked ? [...ids, x.id] : ids.filter((y) => y !== x.id) })
                }
              />
            ))}
          </div>
        )}
        {who.type === 'users' && (
          <UserPicker value={null} onChange={(u) => add(u && { id: u.id, name: u.username })} />
        )}
        {who.type === 'servers' && <ServerPicker all value={null} onChange={add} />}
        {(who.type === 'users' || who.type === 'servers') && ids.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {ids.map((id) => (
              <li key={id}>
                <button
                  type="button"
                  className="rounded border px-2 py-0.5 hover:bg-raise"
                  aria-label={t('Remove {name}', { name: names[id] ?? id })}
                  onClick={() => setWho({ ...who, ids: ids.filter((x) => x !== id) })}
                >
                  {names[id] ?? id.slice(0, 8)} ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Starts')} optional hint={t('Empty means now.')}>
            <Input
              type="datetime-local"
              value={f.startsAt}
              onChange={(e) => set({ startsAt: e.target.value })}
            />
          </Field>
          <Field label={t('Ends')} optional>
            <Input type="datetime-local" value={f.endsAt} onChange={(e) => set({ endsAt: e.target.value })} />
          </Field>
        </div>
        <Checkbox
          label={t('People can close it')}
          checked={f.dismissible}
          onChange={(e) => set({ dismissible: e.target.checked })}
        />
        <Checkbox
          label={t('Also show it on the status page')}
          checked={f.public}
          onChange={(e) => set({ public: e.target.checked })}
        />
      </Form>
    </Dialog>
  )
}

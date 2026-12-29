import type { AutomationAction, AutomationGraph, AutomationTrigger } from '@airlink/schemas'
import { useNavigate, useParams } from '@tanstack/react-router'
import {
  ArrowDown,
  ArrowUp,
  Bell,
  CalendarClock,
  Clock,
  Database,
  FileText,
  Gauge,
  GitBranch,
  type LucideIcon,
  Plus,
  Power,
  Puzzle,
  Send,
  Server,
  Skull,
  Terminal,
  Trash2,
  Users,
  Webhook,
  X,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Lines, NumberInput } from '../../app/inputs.tsx'
import { stateText } from '../../app/servers.tsx'
import { api, type Result, refresh, useApi, usePages } from '../../lib/api.ts'
import { cronText, type Plan, parseCron, toCron, weekday } from '../../lib/cron.ts'
import { ago, dateTime, duration, percent } from '../../lib/format.ts'
import { msg, t } from '../../lib/i18n.ts'
import { refreshSoon, useLive } from '../../lib/live.ts'
import { place } from '../../lib/place.ts'
import { getPrefs } from '../../lib/prefs.ts'
import {
  Badge,
  Button,
  buttonClass,
  Checkbox,
  Code,
  clsx,
  confirm,
  Dialog,
  EmptyState,
  Field,
  Form,
  IconButton,
  Input,
  LinkButton,
  Load,
  Menu,
  More,
  Note,
  PageHeader,
  Panel,
  Select,
  Textarea,
  Toggle,
  type Tone,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { at, type Ctx, useServer } from './context.tsx'

type Row = Result<'/servers/{serverId}/automations'>[number]
type Step = AutomationGraph['actions'][number]
type Condition = AutomationGraph['conditions'][number]
const triggerInfo: Record<AutomationTrigger['type'], [LucideIcon, string]> = {
  cron: [CalendarClock, msg('At a time')],
  state: [Power, msg('Status changes')],
  crash: [Skull, msg('Crash')],
  resource: [Gauge, msg('Resource use')],
  player_join: [Users, msg('Player joins')],
  player_leave: [Users, msg('Player leaves')],
  player_count: [Users, msg('Number of players')],
  console: [Terminal, msg('Console line')],
  backup: [Database, msg('Backup finishes')],
  webhook: [Webhook, msg('Incoming webhook')],
  node: [Server, msg('Node goes online or offline')],
}
const actionInfo: Record<AutomationAction['type'], [LucideIcon, string]> = {
  power: [Power, msg('Start or stop')],
  command: [Terminal, msg('Send a command')],
  backup: [Database, msg('Create a backup')],
  delay: [Clock, msg('Wait')],
  file: [FileText, msg('Change a file')],
  notify: [Bell, msg('Notify people')],
  webhook: [Send, msg('Call a webhook')],
  automation: [GitBranch, msg('Run another automation')],
  plugin: [Puzzle, msg('Plugin action')],
}
const newTrigger = (type: AutomationTrigger['type']): AutomationTrigger =>
  ({
    cron: { type: 'cron', expression: '0 5 * * *', onlyWhenOnline: false },
    state: { type: 'state', states: ['running'] },
    crash: { type: 'crash' },
    resource: { type: 'resource', metric: 'memory', op: '>', value: 90, forMinutes: 5 },
    player_join: { type: 'player_join' },
    player_leave: { type: 'player_leave' },
    player_count: { type: 'player_count', op: '=', value: 0 },
    console: { type: 'console', pattern: '', regex: false },
    backup: { type: 'backup', result: 'failed' },
    webhook: { type: 'webhook' },
    node: { type: 'node', event: 'offline' },
  })[type] as AutomationTrigger
const newAction = (type: AutomationAction['type']): AutomationAction =>
  ({
    power: { type: 'power', action: 'restart' },
    command: { type: 'command', command: '' },
    backup: { type: 'backup', name: '', ignore: [] },
    delay: { type: 'delay', seconds: 60 },
    file: { type: 'file', op: 'delete', path: '', target: '', content: '' },
    notify: { type: 'notify', message: '' },
    webhook: { type: 'webhook', url: '', body: '' },
    automation: { type: 'automation', automationId: '' },
    plugin: { type: 'plugin', name: '', input: {} },
  })[type] as AutomationAction
/** What fits the egg: players only for games that report them, commands only where something reads them. */
const fits = (s: Ctx, type: string) =>
  type.startsWith('player') || type === 'trigger.player'
    ? s.image.players
    : type === 'command'
      ? s.kind !== 'site'
      : type !== 'plugin'
const metric = (m: string) => (m === 'cpu' ? 'CPU' : m === 'memory' ? t('Memory') : t('Disk'))
const power = (a: string) =>
  ({ start: t('Start'), stop: t('Stop'), restart: t('Restart'), kill: t('Force stop') })[a] ?? a
function triggerText(x: AutomationTrigger): string {
  switch (x.type) {
    case 'cron':
      return cronText(x.expression)
    case 'state':
      return t('Becomes: {states}', { states: x.states.map(stateText).join(', ') })
    case 'resource':
      return t('{metric} {op} {value} for {n, plural, one {# minute} other {# minutes}}', {
        metric: metric(x.metric),
        op: x.op,
        value: percent(x.value),
        n: x.forMinutes,
      })
    case 'player_count':
      return t('Players {op} {value}', { op: x.op, value: x.value })
    case 'console':
      return t('Console shows “{text}”', { text: x.pattern })
    case 'backup':
      return x.result === 'failed'
        ? t('Backup fails')
        : x.result === 'succeeded'
          ? t('Backup succeeds')
          : t('Backup finishes')
    case 'node':
      return x.event === 'offline' ? t('Node goes offline') : t('Node comes online')
    default:
      return t(triggerInfo[x.type][1])
  }
}
function actionText(x: AutomationAction): string {
  switch (x.type) {
    case 'power':
      return power(x.action)
    case 'command':
      return x.command
    case 'delay':
      return t('Wait {time}', { time: duration(x.seconds) })
    case 'notify':
      return t('Notify: {message}', { message: x.message })
    case 'file':
      return `${{ delete: t('Delete'), copy: t('Copy'), move: t('Move'), write: t('Write') }[x.op]} ${x.path}`
    case 'plugin':
      return x.name
    default:
      return t(actionInfo[x.type][1])
  }
}
const runs: Record<string, [Tone, string]> = {
  succeeded: ['ok', msg('Done')],
  failed: ['bad', msg('Failed')],
  running: ['info', msg('Running')],
  cancelled: ['off', msg('Cancelled')],
  skipped: ['off', msg('Skipped')],
  loop: ['warn', msg('Stopped: it started itself')],
  pending: ['off', msg('Waiting')],
}
const RunBadge = ({ status }: { status: string }) => {
  const [tone, x] = runs[status] ?? ['off', status]
  return <Badge tone={tone}>{t(x)}</Badge>
}

export default function Automations() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/automations', at(s))
  const templates = useApi('/servers/{serverId}/automations/templates', at(s)).data ?? []
  const [pterodactyl, setPterodactyl] = useState(false)
  const manage = s.can('server.automations.manage')
  const b = `/servers/${s.shortId}/automations`
  const toggle = useAction(async (r: Row, enabled: boolean) => {
    await api.patch('/servers/{serverId}/automations/{automationId}', {
      path: { serverId: s.id, automationId: r.id },
      body: { enabled },
    })
    await refresh('/servers/{serverId}/automations')
  })
  useLive(`server:${s.id}`, (e) => {
    if (e.type === 'automation') refreshSoon('/servers/{serverId}/automations')
  })
  const names: Record<string, [string, string]> = {
    daily_restart: [t('Daily restart'), t('Restarts every morning at 5.')],
    restart_with_warning: [
      t('Restart with a warning'),
      t('Tells players five minutes and one minute before.'),
    ],
    nightly_backup: [t('Nightly backup'), t('Creates a backup every night at 3:30.')],
    welcome: [t('Welcome players'), t('Greets everyone who joins.')],
    crash_notice: [t('Tell me about crashes'), t('Sends a notification with the last line of the log.')],
    memory_restart: [t('Restart when memory runs out'), t('Restarts before everything becomes slow.')],
    stop_when_empty: [t('Stop when empty'), t('Saves resources while nobody plays.')],
  }
  const cards = manage && templates.length > 0 && (
    <section className="mt-6">
      <h2 className="mb-2">{t('Start from an example')}</h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,230px),1fr))] gap-2">
        {templates.map((x) => (
          <LinkButton
            key={x.id}
            to={`${b}/new?template=${x.id}`}
            className="h-auto! flex-col items-start! justify-start! gap-0.5! whitespace-normal! px-4! py-3! text-start"
          >
            <span className="font-medium">{names[x.id]?.[0] ?? x.id}</span>
            <span className="text-sm text-dim">{names[x.id]?.[1]}</span>
          </LinkButton>
        ))}
      </div>
    </section>
  )
  return (
    <>
      <PageHeader
        title={t('Automations')}
        description={t('Something happens, and Airlink reacts.')}
        actions={
          manage && (
            <>
              <Button onClick={() => setPterodactyl(true)}>{t('Import schedules')}</Button>
              <LinkButton variant="primary" to={`${b}/new`}>
                {t('New automation')}
              </LinkButton>
            </>
          )
        }
      />
      <div className="panel">
        <Load
          q={q}
          empty={
            q.data?.length === 0 && (
              <EmptyState
                title={t('No automations yet')}
                hint={t('Restart every night, back up before that, or get a message when something breaks.')}
              />
            )
          }
        >
          <ul className="rows">
            {q.data?.map((r) => {
              const g = r.graph as AutomationGraph
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                  <span className="min-w-0 flex-1 basis-60">
                    <LinkButton
                      variant="ghost"
                      to={`${b}/${r.id}`}
                      className="-ms-1.5 h-auto! min-h-0! px-1.5! py-0! font-medium!"
                    >
                      {r.name}
                    </LinkButton>
                    <span className="block truncate text-sm text-dim">
                      {g.triggers.map(triggerText).join(', ') || t('Only started by hand')} →{' '}
                      {g.actions
                        .slice(0, 3)
                        .map((a) => actionText(a.action))
                        .join(', ')}
                      {g.actions.length > 3 ? '…' : ''}
                    </span>
                  </span>
                  <span className="text-sm text-dim">
                    {r.enabled && r.nextRunAt
                      ? t('Next: {date}', { date: dateTime(r.nextRunAt) })
                      : r.lastRunAt
                        ? t('Last: {date}', { date: ago(r.lastRunAt) })
                        : ''}
                  </span>
                  {r.lastStatus && <RunBadge status={r.lastStatus} />}
                  <Toggle
                    label={<span className="sr-only">{t('{name} is on', { name: r.name })}</span>}
                    checked={r.enabled}
                    disabled={!manage || toggle.busy}
                    onChange={(v) => void toggle.run(r, v)}
                  />
                </li>
              )
            })}
          </ul>
        </Load>
      </div>
      {cards}
      {pterodactyl && <Import onClose={() => setPterodactyl(false)} />}
    </>
  )
}
function Import({ onClose }: { onClose: () => void }) {
  const s = useServer()
  const [text, setText] = useState('')
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Import schedules')}
      description={t('Paste a schedule that you exported from Pterodactyl or Pelican.')}
    >
      <Form
        submit={t('Import')}
        cancel={onClose}
        onSubmit={async () => {
          let j: any
          try {
            j = JSON.parse(text)
          } catch {
            throw new Error(t('This is not valid JSON.'))
          }
          const l = Array.isArray(j)
            ? j
            : (j.schedules ?? (j.data ? j.data.map((d: any) => d.attributes ?? d) : [j.attributes ?? j]))
          const r = await api.post('/servers/{serverId}/automations/import', {
            ...at(s),
            body: {
              schedules: l.map((x: any) => ({
                ...x,
                tasks: Array.isArray(x.tasks)
                  ? x.tasks
                  : (x.relationships?.tasks?.data ?? []).map((d: any) => d.attributes),
              })),
              timezone: getPrefs().timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
          })
          await refresh('/servers/{serverId}/automations')
          toast(t('{n, plural, one {# schedule} other {# schedules}} imported.', { n: r.ids.length }))
          onClose()
        }}
      >
        <Field label="JSON">
          <Textarea
            autoFocus
            required
            rows={10}
            className="font-mono text-sm"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      </Form>
    </Dialog>
  )
}

export function Editor() {
  const s = useServer()
  const { automation } = useParams({ strict: false }) as { automation: string }
  const list = useApi('/servers/{serverId}/automations', at(s))
  const templates = useApi('/servers/{serverId}/automations/templates', at(s))
  const wanted = new URLSearchParams(place.search).get('template')
  const r = automation === 'new' ? null : list.data?.find((x) => x.id === automation)
  if (automation !== 'new' && !r)
    return <Load q={list}>{list.data && <EmptyState title={t('This automation does not exist')} />}</Load>
  if (automation === 'new' && wanted && !templates.data) return <Load q={templates}>{null}</Load>
  const start = r
    ? (r.graph as AutomationGraph)
    : ((templates.data?.find((x) => x.id === wanted)?.graph as AutomationGraph | undefined) ?? {
        triggers: [],
        match: 'all',
        conditions: [],
        actions: [],
      })
  return (
    <Build
      key={automation}
      r={r ?? null}
      start={start}
      others={(list.data ?? []).filter((x) => x.id !== automation)}
    />
  )
}
function Build({ r, start, others }: { r: Row | null; start: AutomationGraph; others: Row[] }) {
  const s = useServer()
  const go = useNavigate()
  const [name, setName] = useState(r?.name ?? '')
  const [zone, setZone] = useState(
    r?.timezone ?? (getPrefs().timezone || Intl.DateTimeFormat().resolvedOptions().timeZone),
  )
  const [g, setG] = useState<AutomationGraph>(start)
  const [url, setUrl] = useState('')
  const manage = s.can('server.automations.manage')
  const path = r && { path: { serverId: s.id, automationId: r.id } }
  const b = `/servers/${s.shortId}/automations`
  const dirty = !r || JSON.stringify(g) !== JSON.stringify(start) || name !== r.name || zone !== r.timezone
  const run = useAction(
    async () => {
      await api.post('/servers/{serverId}/automations/{automationId}/run', path!)
      await refresh('/servers/{serverId}/automations/{automationId}/runs')
    },
    { done: t('Started.') },
  )
  const hook = useAction(async () => {
    setUrl((await api.post('/servers/{serverId}/automations/{automationId}/hook', path!)).url)
    await refresh('/servers/{serverId}/automations')
  })
  const put = <T,>(l: T[], i: number, v: T) => l.map((x, k) => (k === i ? v : x))
  const drop = <T,>(l: T[], i: number) => l.filter((_, k) => k !== i)
  const swap = (i: number, d: number) => {
    const l = [...g.actions]
    const [x] = l.splice(i, 1)
    l.splice(i + d, 0, x!)
    setG({ ...g, actions: l })
  }
  const set = (p: Partial<AutomationGraph>) => setG({ ...g, ...p })
  return (
    <>
      <PageHeader
        title={r ? r.name : t('New automation')}
        actions={
          <>
            <LinkButton to={b}>{t('All automations')}</LinkButton>
            {r && manage && (
              <Button busy={run.busy} disabled={dirty} onClick={() => run.run()}>
                {t('Test now')}
              </Button>
            )}
            {r && manage && (
              <Menu
                items={[
                  {
                    icon: <Trash2 />,
                    label: t('Delete'),
                    danger: true,
                    onClick: async () => {
                      if (
                        await confirm({
                          title: t('Delete {name}?', { name: r.name }),
                          body: t('This cannot be undone.'),
                          action: t('Delete'),
                          danger: true,
                        })
                      ) {
                        await api.delete('/servers/{serverId}/automations/{automationId}', path!)
                        await go({ to: b })
                        void refresh('/servers/{serverId}/automations')
                      }
                    },
                  },
                ]}
              />
            )}
          </>
        }
      />
      <Form
        className=""
        submit={manage ? t('Save') : undefined}
        disabled={!dirty}
        onSubmit={async () => {
          const body = {
            name:
              name ||
              g.actions
                .map((a) => actionText(a.action))
                .join(', ')
                .slice(0, 80),
            timezone: zone,
            graph: g,
          }
          if (r) {
            await api.put('/servers/{serverId}/automations/{automationId}', {
              ...path!,
              body: { ...body, enabled: r.enabled },
            })
            toast(t('Saved.'))
          }
          await (r ? Promise.resolve() : api.post('/servers/{serverId}/automations', { ...at(s), body }))
          await refresh('/servers/{serverId}/automations')
          if (!r) void go({ to: b })
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} name="name">
            <Input
              value={name}
              maxLength={120}
              placeholder={t('For example: nightly restart')}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label={t('Time zone')} name="timezone">
            <Select value={zone} onChange={(e) => setZone(e.target.value)}>
              {[...new Set([zone, 'UTC', ...Intl.supportedValuesOf('timeZone')])].map((z) => (
                <option key={z}>{z}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Stage
          title={t('When')}
          hint={t('Any of these starts it.')}
          add={
            <Add
              label={t('Add trigger')}
              items={Object.entries(triggerInfo).filter(([k]) => fits(s, k))}
              onAdd={(k) => set({ triggers: [...g.triggers, newTrigger(k as AutomationTrigger['type'])] })}
            />
          }
        >
          {!g.triggers.length && (
            <p className="text-dim">{t('Nothing. It runs only when you or another automation starts it.')}</p>
          )}
          {g.triggers.map((x, i) => (
            <Block
              key={i}
              icon={triggerInfo[x.type][0]}
              title={t(triggerInfo[x.type][1])}
              onRemove={() => set({ triggers: drop(g.triggers, i) })}
            >
              <Trigger x={x} set={(v) => set({ triggers: put(g.triggers, i, v) })} />
              {x.type === 'webhook' &&
                (r ? (
                  <div className="grid gap-2">
                    {url ? (
                      <>
                        <Note kind="ok">{t('Copy this address now. It is shown only once.')}</Note>
                        <Code>{url}</Code>
                      </>
                    ) : (
                      <>
                        <p className="text-dim">
                          {r.hasHook
                            ? t('The address was shown when it was created.')
                            : t('It needs an address first. Save before you create one.')}
                        </p>
                        <Button className="justify-self-start" busy={hook.busy} onClick={() => hook.run()}>
                          {r.hasHook ? t('Create a new address') : t('Create address')}
                        </Button>
                      </>
                    )}
                  </div>
                ) : (
                  <p className="text-dim">{t('You get the address after saving.')}</p>
                ))}
            </Block>
          ))}
        </Stage>
        <Stage
          title={t('If')}
          hint={g.conditions.length > 1 ? undefined : t('Optional. Without conditions it always continues.')}
          extra={
            g.conditions.length > 1 && (
              <Select
                aria-label={t('How to combine conditions')}
                className="w-44"
                value={g.match}
                onChange={(e) => set({ match: e.target.value as 'all' })}
                options={[
                  { value: 'all', label: t('All must be true') },
                  { value: 'any', label: t('One is enough') },
                ]}
              />
            )
          }
          add={
            <Button
              size="sm"
              icon={<Plus className="size-4" />}
              onClick={() =>
                set({
                  conditions: [
                    ...g.conditions,
                    s.image.players
                      ? { field: 'players', op: '=', value: '0' }
                      : { field: 'server.state', op: '=', value: 'running' },
                  ],
                })
              }
            >
              {t('Add condition')}
            </Button>
          }
        >
          {g.conditions.map((c, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <If c={c} set={(v) => set({ conditions: put(g.conditions, i, v) })} />
              <IconButton
                label={t('Remove')}
                icon={<X className="size-4" />}
                onClick={() => set({ conditions: drop(g.conditions, i) })}
              />
            </div>
          ))}
        </Stage>
        <Stage
          last
          title={t('Then')}
          hint={t('One after another, from top to bottom.')}
          add={
            <Add
              label={t('Add action')}
              items={Object.entries(actionInfo).filter(([k]) => fits(s, k))}
              onAdd={(k) =>
                set({
                  actions: [
                    ...g.actions,
                    { action: newAction(k as AutomationAction['type']), continueOnError: false, retries: 0 },
                  ],
                })
              }
            />
          }
        >
          {g.actions.map((x, i) => (
            <Block
              key={i}
              n={i + 1}
              icon={actionInfo[x.action.type][0]}
              title={t(actionInfo[x.action.type][1])}
              onRemove={() => set({ actions: drop(g.actions, i) })}
              {...(i ? { up: () => swap(i, -1) } : {})}
              {...(i < g.actions.length - 1 ? { down: () => swap(i, 1) } : {})}
            >
              <Action
                x={x.action}
                others={others}
                set={(action) => set({ actions: put<Step>(g.actions, i, { ...x, action }) })}
              />
              {x.action.type !== 'delay' && (
                <details className="text-sm">
                  <summary className="text-dim">
                    {x.retries || x.continueOnError
                      ? t('If it fails: {n, plural, =0 {no retry} one {# retry} other {# retries}}', {
                          n: x.retries,
                        }) + (x.continueOnError ? `, ${t('then continue')}` : '')
                      : t('If it fails')}
                  </summary>
                  <div className="mt-2 flex flex-wrap items-end gap-5">
                    <Field label={t('Try again')} className="w-32">
                      <NumberInput
                        min={0}
                        max={5}
                        value={x.retries}
                        onChange={(retries) => set({ actions: put<Step>(g.actions, i, { ...x, retries }) })}
                      />
                    </Field>
                    <Checkbox
                      label={t('Continue with the next step anyway')}
                      checked={x.continueOnError}
                      onChange={(e) =>
                        set({ actions: put<Step>(g.actions, i, { ...x, continueOnError: e.target.checked }) })
                      }
                    />
                  </div>
                </details>
              )}
            </Block>
          ))}
          <p className="text-sm text-dim">
            {t('Texts can contain {names}.', {
              names: `${s.image.players ? '{player} {players} ' : ''}{line} {server} {state} {cpu} {memory} {disk}`,
            })}
          </p>
        </Stage>
      </Form>
      {r && <Runs path={path!} graph={start} />}
    </>
  )
}
const Stage = ({
  title,
  hint,
  add,
  extra,
  children,
  last,
}: {
  title: string
  hint?: string | undefined
  add: ReactNode
  extra?: ReactNode
  children?: ReactNode
  last?: boolean
}) => (
  <section
    className={clsx(
      'relative grid gap-3 ps-8',
      !last &&
        'pb-3 before:absolute before:start-[7px] before:top-6 before:-bottom-5 before:w-px before:bg-line',
    )}
  >
    <span aria-hidden className="absolute start-0 top-1 size-3.5 rounded-full border-2 border-ink bg-bg" />
    <div className="flex flex-wrap items-center gap-x-3">
      <h2>{title}</h2>
      <span className="me-auto text-dim">{hint}</span>
      {extra}
    </div>
    {children}
    <div>{add}</div>
  </section>
)
const Add = ({
  label,
  items,
  onAdd,
}: {
  label: string
  items: [string, [LucideIcon, string]][]
  onAdd: (k: string) => void
}) => (
  <Menu
    trigger={
      <button type="button" className={buttonClass('default', 'sm')}>
        <Plus className="size-4" />
        {label}
      </button>
    }
    items={items.map(([k, [I, l]]) => ({ label: t(l), icon: <I />, onClick: () => onAdd(k) }))}
  />
)
const Block = ({
  n,
  icon: I,
  title,
  children,
  onRemove,
  up,
  down,
}: {
  n?: number
  icon: LucideIcon
  title: string
  children?: ReactNode
  onRemove?: () => void
  up?: () => void
  down?: () => void
}) => (
  <div className="panel grid gap-3 px-4 py-3">
    <div className="flex items-center gap-2">
      <I aria-hidden className="size-4 text-dim" />
      <h3 className="flex-1">
        {n ? `${n}. ` : ''}
        {title}
      </h3>
      {up && <IconButton size="sm" label={t('Move up')} icon={<ArrowUp className="size-4" />} onClick={up} />}
      {down && (
        <IconButton size="sm" label={t('Move down')} icon={<ArrowDown className="size-4" />} onClick={down} />
      )}
      {onRemove && (
        <IconButton size="sm" label={t('Remove')} icon={<X className="size-4" />} onClick={onRemove} />
      )}
    </div>
    {children}
  </div>
)
function Trigger({ x, set }: { x: AutomationTrigger; set: (x: AutomationTrigger) => void }) {
  if (x.type === 'cron')
    return (
      <>
        <Schedule value={x.expression} onChange={(expression) => set({ ...x, expression })} />
        <Checkbox
          label={t('Only while it is running')}
          checked={x.onlyWhenOnline}
          onChange={(e) => set({ ...x, onlyWhenOnline: e.target.checked })}
        />
      </>
    )
  if (x.type === 'state')
    return (
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        {(['running', 'offline', 'starting', 'stopping'] as const).map((k) => (
          <Checkbox
            key={k}
            label={stateText(k)}
            checked={x.states.includes(k)}
            onChange={(e) => {
              const states = e.target.checked ? [...x.states, k] : x.states.filter((y) => y !== k)
              if (states.length) set({ ...x, states })
            }}
          />
        ))}
      </div>
    )
  if (x.type === 'resource')
    return (
      <div className="grid items-end gap-3 sm:grid-cols-4">
        <Field label={t('What')}>
          <Select
            value={x.metric}
            onChange={(e) => set({ ...x, metric: e.target.value as 'cpu' })}
            options={['cpu', 'memory', 'disk'].map((m) => ({ value: m, label: metric(m) }))}
          />
        </Field>
        <Field label={t('Is')}>
          <Select
            value={x.op}
            onChange={(e) => set({ ...x, op: e.target.value as '>' })}
            options={[
              { value: '>', label: t('above') },
              { value: '<', label: t('below') },
            ]}
          />
        </Field>
        <Field label={t('Percent')}>
          <NumberInput min={0} required value={x.value} onChange={(value) => set({ ...x, value })} />
        </Field>
        <Field label={t('For minutes')}>
          <NumberInput
            min={0}
            max={1440}
            required
            value={x.forMinutes}
            onChange={(forMinutes) => set({ ...x, forMinutes })}
          />
        </Field>
      </div>
    )
  if (x.type === 'player_count')
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('Players are')}>
          <Select
            value={x.op}
            onChange={(e) => set({ ...x, op: e.target.value as '=' })}
            options={[
              { value: '=', label: t('exactly') },
              { value: '>', label: t('more than') },
              { value: '<', label: t('fewer than') },
            ]}
          />
        </Field>
        <Field label={t('Number')}>
          <NumberInput min={0} required value={x.value} onChange={(value) => set({ ...x, value })} />
        </Field>
      </div>
    )
  if (x.type === 'console')
    return (
      <>
        <Field label={t('A line contains')}>
          <Input
            required
            className="font-mono"
            value={x.pattern}
            onChange={(e) => set({ ...x, pattern: e.target.value })}
          />
        </Field>
        <Checkbox
          label={t('This is a regular expression')}
          checked={x.regex}
          onChange={(e) => set({ ...x, regex: e.target.checked })}
        />
      </>
    )
  if (x.type === 'backup')
    return (
      <Select
        aria-label={t('Result')}
        className="max-w-60"
        value={x.result}
        onChange={(e) => set({ ...x, result: e.target.value as 'any' })}
        options={[
          { value: 'failed', label: t('It failed') },
          { value: 'succeeded', label: t('It succeeded') },
          { value: 'any', label: t('Either way') },
        ]}
      />
    )
  if (x.type === 'node')
    return (
      <Select
        aria-label={t('Event')}
        className="max-w-60"
        value={x.event}
        onChange={(e) => set({ ...x, event: e.target.value as 'online' })}
        options={[
          { value: 'offline', label: t('Goes offline') },
          { value: 'online', label: t('Comes online') },
        ]}
      />
    )
  return null
}
function Schedule({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [p, setP] = useState<Plan>(() => parseCron(value))
  const set = (n: Plan) => {
    setP(n)
    onChange(toCron(n))
  }
  const time = 'time' in p ? p.time : '05:00'
  const kinds: Record<Plan['kind'], [string, () => Plan]> = {
    minutes: [t('Every few minutes'), () => ({ kind: 'minutes', every: 15 })],
    hourly: [t('Every hour'), () => ({ kind: 'hourly', minute: 0 })],
    daily: [t('Every day'), () => ({ kind: 'daily', time })],
    weekly: [t('On weekdays'), () => ({ kind: 'weekly', time, days: [1] })],
    monthly: [t('Every month'), () => ({ kind: 'monthly', time, day: 1 })],
    custom: [t('Cron expression'), () => ({ kind: 'custom', expression: value })],
  }
  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('Repeat')} className="w-48">
          <Select
            value={p.kind}
            onChange={(e) => set(kinds[e.target.value as Plan['kind']][1]())}
            options={Object.entries(kinds).map(([k, [l]]) => ({ value: k, label: l }))}
          />
        </Field>
        {p.kind === 'minutes' && (
          <Field label={t('Minutes')} className="w-28">
            <NumberInput
              min={1}
              max={59}
              required
              value={p.every}
              onChange={(every) => set({ ...p, every })}
            />
          </Field>
        )}
        {p.kind === 'hourly' && (
          <Field label={t('At minute')} className="w-28">
            <NumberInput
              min={0}
              max={59}
              required
              value={p.minute}
              onChange={(minute) => set({ ...p, minute })}
            />
          </Field>
        )}
        {p.kind === 'monthly' && (
          <Field label={t('Day')} className="w-24">
            <NumberInput min={1} max={31} required value={p.day} onChange={(day) => set({ ...p, day })} />
          </Field>
        )}
        {'time' in p && (
          <Field label={t('Time')} className="w-32">
            <Input
              type="time"
              required
              value={p.time}
              onChange={(e) => e.target.value && set({ ...p, time: e.target.value })}
            />
          </Field>
        )}
        {p.kind === 'custom' && (
          <Field label={t('Expression')} className="w-56" hint={t('Minute, hour, day, month, weekday')}>
            <Input
              className="font-mono"
              required
              value={p.expression}
              onChange={(e) => set({ ...p, expression: e.target.value })}
            />
          </Field>
        )}
      </div>
      {p.kind === 'weekly' && (
        <div className="flex flex-wrap gap-1">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={p.days.includes(d)}
              className={clsx(
                'min-h-8 min-w-11 rounded-md border px-2',
                p.days.includes(d) && 'border-ink bg-raise font-medium',
              )}
              onClick={() => {
                const days = p.days.includes(d) ? p.days.filter((x) => x !== d) : [...p.days, d]
                if (days.length) set({ ...p, days })
              }}
            >
              {weekday(d)}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
function If({ c, set }: { c: Condition; set: (c: Condition) => void }) {
  const s = useServer()
  const fields: Record<Condition['field'], string> = {
    players: t('Players online'),
    'server.state': t('Server state'),
    cpu: t('CPU in percent'),
    memory: t('Memory in percent'),
    disk: t('Disk in percent'),
    'time.hour': t('Hour of the day'),
    'time.weekday': t('Weekday (0 is Sunday)'),
    'trigger.line': t('Console line'),
    'trigger.player': t('Player name'),
    'trigger.body': t('Webhook content'),
  }
  const text = c.field.startsWith('trigger') || c.field === 'server.state'
  const ops: Record<string, string> = {
    '=': t('is'),
    '!=': t('is not'),
    ...(text
      ? { contains: t('contains'), matches: t('matches the expression') }
      : { '>': t('is above'), '>=': t('is at least'), '<': t('is below'), '<=': t('is at most') }),
  }
  return (
    <>
      <Select
        aria-label={t('What to check')}
        className="w-48"
        value={c.field}
        onChange={(e) => {
          const field = e.target.value as Condition['field']
          set({ field, op: '=', value: field === 'server.state' ? 'running' : '' })
        }}
        options={Object.entries(fields)
          .filter(([k]) => k === c.field || fits(s, k))
          .map(([value, label]) => ({ value, label }))}
      />
      <Select
        aria-label={t('Comparison')}
        className="w-44"
        value={c.op}
        onChange={(e) => set({ ...c, op: e.target.value as '=' })}
        options={Object.entries(ops).map(([value, label]) => ({ value, label }))}
      />
      {c.field === 'server.state' && !['contains', 'matches'].includes(c.op) ? (
        <Select
          aria-label={t('Value')}
          className="w-36"
          value={c.value}
          onChange={(e) => set({ ...c, value: e.target.value })}
          options={['running', 'offline', 'starting', 'stopping'].map((x) => ({
            value: x,
            label: stateText(x),
          }))}
        />
      ) : (
        <Input
          aria-label={t('Value')}
          required
          className="w-36!"
          type={text ? 'text' : 'number'}
          value={c.value}
          onChange={(e) => set({ ...c, value: e.target.value })}
        />
      )}
    </>
  )
}
function Action({
  x,
  set,
  others,
}: {
  x: AutomationAction
  set: (x: AutomationAction) => void
  others: Row[]
}) {
  const { players } = useServer().image
  switch (x.type) {
    case 'power':
      return (
        <Select
          aria-label={t('What to do')}
          className="max-w-60"
          value={x.action}
          onChange={(e) => set({ ...x, action: e.target.value as 'start' })}
          options={['start', 'stop', 'restart', 'kill'].map((v) => ({ value: v, label: power(v) }))}
        />
      )
    case 'command':
      return (
        <Input
          aria-label={t('Command')}
          required
          className="font-mono"
          placeholder={players ? 'say Hello' : undefined}
          value={x.command}
          onChange={(e) => set({ ...x, command: e.target.value })}
        />
      )
    case 'backup':
      return (
        <>
          <Field label={t('Name')} optional>
            <Input
              value={x.name}
              placeholder={t('Date and time')}
              onChange={(e) => set({ ...x, name: e.target.value })}
            />
          </Field>
          <details>
            <summary className="text-dim">{t('Leave out files')}</summary>
            <Lines
              mono
              value={x.ignore}
              onChange={(ignore) => set({ ...x, ignore })}
              placeholder={'logs/\n*.zip'}
            />
          </details>
        </>
      )
    case 'delay': {
      const u = x.seconds % 3600 === 0 ? 3600 : x.seconds % 60 === 0 ? 60 : 1
      return (
        <span className="flex max-w-60 gap-1">
          <NumberInput
            aria-label={t('How long')}
            min={1}
            required
            value={x.seconds / u}
            onChange={(v) => set({ ...x, seconds: Math.max(1, Math.min(86_400, Math.round(v * u))) })}
          />
          <Select
            aria-label={t('Unit')}
            className="w-32 flex-none"
            value={String(u)}
            onChange={(e) =>
              set({ ...x, seconds: Math.min(86_400, (x.seconds / u) * Number(e.target.value)) })
            }
            options={[
              { value: '1', label: t('seconds') },
              { value: '60', label: t('minutes') },
              { value: '3600', label: t('hours') },
            ]}
          />
        </span>
      )
    }
    case 'file':
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('What to do')}>
            <Select
              value={x.op}
              onChange={(e) => set({ ...x, op: e.target.value as 'copy' })}
              options={[
                { value: 'delete', label: t('Delete') },
                { value: 'copy', label: t('Copy') },
                { value: 'move', label: t('Move') },
                { value: 'write', label: t('Write') },
              ]}
            />
          </Field>
          <Field label={t('File or folder')}>
            <Input
              required
              className="font-mono"
              value={x.path}
              onChange={(e) => set({ ...x, path: e.target.value })}
            />
          </Field>
          {(x.op === 'copy' || x.op === 'move') && (
            <Field label={x.op === 'copy' ? t('Into the folder') : t('New path')}>
              <Input
                required
                className="font-mono"
                value={x.target}
                onChange={(e) => set({ ...x, target: e.target.value })}
              />
            </Field>
          )}
          {x.op === 'write' && (
            <Field label={t('Content')} className="sm:col-span-2">
              <Textarea
                className="font-mono text-sm"
                value={x.content}
                onChange={(e) => set({ ...x, content: e.target.value })}
              />
            </Field>
          )}
        </div>
      )
    case 'notify':
      return (
        <Input
          aria-label={t('Message')}
          required
          placeholder={t('{server} was restarted.', { server: '{server}' })}
          value={x.message}
          onChange={(e) => set({ ...x, message: e.target.value })}
        />
      )
    case 'webhook':
      return (
        <>
          <Field label={t('Address')}>
            <Input
              type="url"
              required
              placeholder="https://"
              value={x.url}
              onChange={(e) => set({ ...x, url: e.target.value })}
            />
          </Field>
          <Field label={t('JSON content')} optional hint={t('Empty sends the details of the event.')}>
            <Textarea
              className="font-mono text-sm"
              value={x.body}
              onChange={(e) => set({ ...x, body: e.target.value })}
            />
          </Field>
        </>
      )
    case 'automation':
      return others.length ? (
        <Select
          aria-label={t('Automation')}
          required
          value={x.automationId}
          onChange={(e) => set({ ...x, automationId: e.target.value })}
        >
          <option value="" disabled>
            {t('Choose one')}
          </option>
          {others.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      ) : (
        <p className="text-dim">{t('There is no other automation yet.')}</p>
      )
    case 'plugin':
      return (
        <Field label={x.name}>
          <Textarea
            className="font-mono text-sm"
            defaultValue={JSON.stringify(x.input, null, 2)}
            onChange={(e) => {
              try {
                set({ ...x, input: JSON.parse(e.target.value) })
              } catch {
                /* not complete yet */
              }
            }}
          />
        </Field>
      )
  }
}
function Runs({
  path,
  graph,
}: {
  path: { path: { serverId: string; automationId: string } }
  graph: AutomationGraph
}) {
  const q = usePages('/servers/{serverId}/automations/{automationId}/runs', {
    ...path,
    query: { limit: 20 } as any,
  })
  const cancel = useAction(async (runId: string) => {
    await api.post('/servers/{serverId}/automations/{automationId}/runs/{runId}/cancel', {
      path: { ...path.path, runId },
    })
    await refresh('/servers/{serverId}/automations/{automationId}/runs')
  })
  return (
    <div className="mt-6">
      <Panel title={t('History')} flush>
        <Load q={q} empty={!q.items.length && <EmptyState title={t('It has not run yet')} />}>
          <ul className="rows">
            {q.items.map((r) => (
              <li key={r.id}>
                <details className="px-4 py-2">
                  <summary className="flex flex-wrap items-center gap-3">
                    <span className="flex-1">{dateTime(r.startedAt)}</span>
                    <RunBadge status={r.status} />
                    {r.status === 'running' && (
                      <Button
                        size="sm"
                        busy={cancel.busy}
                        onClick={(e) => {
                          e.preventDefault()
                          void cancel.run(r.id)
                        }}
                      >
                        {t('Cancel')}
                      </Button>
                    )}
                  </summary>
                  <ol className="mt-2 grid gap-1 text-sm">
                    {((r.steps as any[]) ?? []).map((x, i) => (
                      <li key={i} className="flex flex-wrap items-center gap-3">
                        <span className="min-w-0 flex-1 truncate">
                          {i + 1}.{' '}
                          {graph.actions[i]?.action.type === x.type
                            ? actionText(graph.actions[i]!.action)
                            : t(actionInfo[x.type as AutomationAction['type']]?.[1] ?? x.type)}
                        </span>
                        <RunBadge status={x.status} />
                        {(x.error || x.output) && (
                          <span
                            className={clsx('w-full font-mono text-xs', x.error ? 'text-bad' : 'text-dim')}
                          >
                            {x.error || x.output}
                          </span>
                        )}
                      </li>
                    ))}
                  </ol>
                </details>
              </li>
            ))}
          </ul>
          <More q={q} />
        </Load>
      </Panel>
    </div>
  )
}

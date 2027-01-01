import { Link } from '@tanstack/react-router'
import { ChevronDown, ListTodo, RotateCcw, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, freshen, type Item, type Result, useApi } from '../lib/api.ts'
import { codeText } from '../lib/errors.ts'
import { bytes, number } from '../lib/format.ts'
import { msg, t } from '../lib/i18n.ts'
import { refreshSoon, useLive, watch } from '../lib/live.ts'
import { usePrefs } from '../lib/prefs.ts'
import { Badge, Button, clsx, IconButton, Progress, store, type Tone, toast, useAction } from '../ui/core.tsx'
import { useMe } from './session.tsx'
import { UploadRows, useKeptUploads, useUploads } from './uploads.tsx'

export type Job = Item<Result<'/jobs'>> & { result?: any }
const names: Record<string, string> = {
  'server.scan': msg('Scan for malware'),
  'backup.create': msg('Create backup'),
  'backup.restore': msg('Restore backup'),
  'backup.delete': msg('Delete backup'),
  'backup.verify': msg('Check backup'),
  'backup.import': msg('Import backup'),
  'version.save': msg('Keep a version'),
  'version.restore': msg('Go back to a version'),
  'version.rollback': msg('Put files back'),
  'server.install': msg('Install server'),
  'git.run': msg('Run Git'),
  'git.deploy': msg('Deploy from Git'),
  'site.publish': msg('Publish website'),
  'site.build': msg('Build website'),
  'transfer.send': msg('Send files'),
  'transfer.receive': msg('Receive files'),
  'server.transfer': msg('Move server'),
  'server.storage': msg('Move server to another disk'),
  'server.clone': msg('Clone server'),
  'server.import': msg('Import server'),
  'panel.backup': msg('Back up panel'),
  'nodes.update': msg('Update nodes'),
  'migration.run': msg('Migrate'),
  'image.test': msg('Trial run'),
  'node.backup': msg('Back up node'),
  'node.restore': msg('Restore node'),
  'mc.script': msg('Prepare software'),
  'mc.software': msg('Change software'),
  'mc.content': msg('Change content'),
  'mc.modpack': msg('Install modpack'),
  'mc.pack': msg('Install resource pack'),
  'mc.setup': msg('Guided setup'),
  'plugin.job': msg('Plugin'),
  'files.archive': msg('Create archive'),
  'files.extract': msg('Extract archive'),
  'files.copy': msg('Copy files'),
  'files.fetch': msg('Download file'),
  'files.fetchMany': msg('Download files'),
  'files.delete': msg('Delete files'),
  'database.export': msg('Export database'),
  'database.import': msg('Import database'),
  'automation.run': msg('Automation'),
  'vm.create': msg('Create virtual machine'),
  'vm.delete': msg('Delete virtual machine'),
  'vm.move': msg('Move virtual machine'),
  'vm.restore': msg('Restore virtual machine'),
  'vm.backup': msg('Back up virtual machine'),
  'vm.disk': msg('Change disk'),
  'vm.iso': msg('Insert ISO'),
  'vm.image': msg('Load image'),
  'vm.setup': msg('Set up virtualization'),
  'vm.task': msg('Virtual machine'),
}
const phases: Record<string, string> = {
  building: msg('Building'),
  checking: msg('Checking'),
  formatting: msg('Formatting'),
  image: msg('Getting the image'),
  snapshot: msg('Copying while it runs'),
  backup: msg('Saving'),
  backups: msg('Backups'),
  configuring: msg('Configuring'),
  creating_world: msg('Creating world'),
  connecting: msg('Connecting'),
  copying: msg('Copying'),
  copying_settings: msg('Copying settings'),
  copying_backups: msg('Moving backups'),
  deleting: msg('Deleting'),
  deploying: msg('Deploying'),
  downloading: msg('Downloading'),
  downloading_image: msg('Downloading image'),
  downloading_mods: msg('Downloading mods'),
  extracting: msg('Extracting'),
  finishing: msg('Finishing'),
  images: msg('Eggs'),
  installing: msg('Installing'),
  measuring: msg('Measuring'),
  packing: msg('Packing'),
  preparing: msg('Preparing'),
  reading: msg('Reading'),
  restarting: msg('Restarting'),
  restoring: msg('Restoring'),
  rolling_back: msg('Going back'),
  running: msg('Running'),
  saving: msg('Saving'),
  scanning: msg('Scanning'),
  servers: msg('Servers'),
  starting: msg('Starting'),
  stopping: msg('Stopping'),
  switching: msg('Switching'),
  updating: msg('Updating'),
  uploading: msg('Uploading'),
  users: msg('Users'),
  verifying: msg('Checking'),
  wiping: msg('Deleting old files'),
}
export const jobName = (type: string) => t(names[type] ?? type)
/** The guided setups by name instead of by id */
const setups: Record<string, string> = {
  geyser: msg('Bedrock players'),
  voicechat: msg('Voice chat'),
  luckperms: msg('Ranks and permissions'),
  via: msg('Other game versions'),
  velocity: msg('Connect servers with Velocity'),
  world: msg('New world'),
  server: msg('Set up server'),
}
export const jobTitle = (j: Pick<Job, 'type' | 'label'>) =>
  j.type === 'plugin.job' && j.label
    ? j.label
    : j.type === 'mc.setup' && setups[j.label ?? '']
      ? t(setups[j.label!]!)
      : j.label
        ? `${jobName(j.type)}: ${j.label}`
        : jobName(j.type)
export const active = (j: Pick<Job, 'status'>) => j.status === 'queued' || j.status === 'running'
const tones: Record<string, [Tone, string]> = {
  queued: ['off', msg('Waiting')],
  running: ['info', msg('Running')],
  succeeded: ['ok', msg('Done')],
  failed: ['bad', msg('Failed')],
  cancelled: ['off', msg('Cancelled')],
}
export const JobStatus = ({ job }: { job: Pick<Job, 'status' | 'phase'> }) => {
  const [tone, text] = tones[job.status] ?? ['off', job.status]
  return (
    <Badge tone={tone}>
      {job.status === 'running' && job.phase ? t(phases[job.phase] ?? job.phase) : t(text)}
    </Badge>
  )
}
export const amount = (j: Pick<Job, 'done' | 'total' | 'unit'>) =>
  !j.done && !j.total
    ? ''
    : j.unit === 'bytes'
      ? j.total
        ? t('{done} of {total}', { done: bytes(j.done), total: bytes(j.total) })
        : bytes(j.done)
      : j.total
        ? t('{done} of {total}', { done: number(j.done), total: number(j.total) })
        : number(j.done)

/** Follows one task until it ends. */
export function useJob(id: string | null | undefined, onDone?: (j: Job) => void) {
  const q = useApi('/jobs/{jobId}', id ? { path: { jobId: id } } : null, {
    refetchInterval: ((x: any) => (x.state.data && !active(x.state.data) ? false : 4000)) as any,
  })
  useLive(id ? `job:${id}` : null, () => refreshSoon('/jobs/{jobId}'))
  const [told, setTold] = useState<string | null>(null)
  const j = q.data as Job | undefined
  useEffect(() => {
    if (j && !active(j) && j.id !== told) {
      setTold(j.id)
      onDone?.(j)
    }
  }, [j, told, onDone])
  return j
}
export function JobLog({ id }: { id: string }) {
  const [lines, setLines] = useState<{ id: number; line: string }[]>([])
  useEffect(() => {
    let last = 0
    let on = true
    setLines([])
    const load = async () => {
      const r = await api
        .get('/jobs/{jobId}/log', { path: { jobId: id }, query: { after: last } as any })
        .catch(() => null)
      if (!on || !r?.lines.length) return
      last = r.lines.at(-1)!.id
      setLines((l) => [...l, ...r.lines].slice(-2000))
    }
    void load()
    let soon: ReturnType<typeof setTimeout> | undefined
    const off = watch(`job:${id}`, () => {
      clearTimeout(soon)
      soon = setTimeout(load, 200)
    })
    return () => {
      on = false
      clearTimeout(soon)
      off()
    }
  }, [id])
  return lines.length ? (
    <pre className="max-h-60 overflow-auto rounded-md border bg-term p-3 font-mono text-xs whitespace-pre-wrap">
      {lines.map((l) => l.line).join('\n')}
    </pre>
  ) : (
    <p className="text-dim">{t('No log entries.')}</p>
  )
}
const tray = store<{ open: boolean; id: string | null }>({ open: false, id: null })
/** Opens the task manager and unfolds this task there. */
export const showJob = (id: string) => tray.set({ open: true, id })
/** Steps of a larger task. The larger one shows the progress. */
const step = (j: Pick<Job, 'type' | 'label'>) =>
  ['site.build', 'version.save', 'version.rollback'].includes(j.type) ||
  (j.type === 'files.fetchMany' && !j.label)

function Row({ j: listed, open, onFlip }: { j: Job; open: boolean; onFlip: () => void }) {
  const j = useJob(open ? listed.id : null) ?? listed
  const cancel = useAction(() => api.post('/jobs/{jobId}/cancel', { path: { jobId: j.id } }))
  const retry = useAction(() => api.post('/jobs/{jobId}/retry', { path: { jobId: j.id } }))
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={onFlip}
        className="grid w-full gap-1.5 px-4 py-2.5 text-start hover:bg-raise/60"
      >
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">{jobTitle(j)}</span>
          <JobStatus job={j} />
        </span>
        {active(j) && <Progress value={j.done} max={j.total} label={jobTitle(j)} />}
        {active(j) && amount(j) && <span className="text-xs text-dim">{amount(j)}</span>}
      </button>
      {open && (
        <div className="grid gap-2 px-4 pb-3">
          {j.errorCode && (
            <p className="text-sm text-bad">
              {codeText(j.errorCode, { message: j.errorMessage ?? '', reason: j.errorMessage ?? '' })}
              {j.errorMessage && (
                <span className="block font-mono text-xs whitespace-pre-wrap text-dim">{j.errorMessage}</span>
              )}
            </p>
          )}
          <JobLog id={j.id} />
          {(active(j) || j.status === 'failed') && (
            <div className="flex justify-end">
              {active(j) ? (
                <Button size="sm" busy={cancel.busy} onClick={() => cancel.run()}>
                  {t('Cancel')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  busy={retry.busy}
                  icon={<RotateCcw className="size-4" />}
                  onClick={() => retry.run()}
                >
                  {t('Repeat')}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  )
}
const useJobs = () => {
  const q = useApi('/jobs', { query: { limit: 30 } as any })
  return ((q.data?.items ?? []) as Job[]).filter((j) => !step(j))
}
export function TaskButton() {
  const n = useJobs().filter(active).length
  const { open } = tray.use()
  return (
    <IconButton
      label={n ? t('{n, plural, one {# task} other {# tasks}} running', { n }) : t('Tasks')}
      aria-expanded={open}
      onClick={() => tray.set({ open: !open, id: null })}
      icon={
        <span className="relative">
          <ListTodo className="size-4" />
          {n > 0 && (
            <span aria-hidden className="absolute -end-1 -top-1 size-2 animate-pulse rounded-full bg-info" />
          )}
        </span>
      }
    />
  )
}
/** The task manager in the corner. It comes by itself while something runs and goes when everything is done. */
export function TaskTray() {
  const me = useMe()
  const { tray: auto } = usePrefs()
  const { open, id } = tray.use()
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  const [old, setOld] = useState(false)
  const all = useJobs()
  const extra = useJob(id && !all.some((j) => j.id === id) ? id : null)
  useLive(`user:${me.id}`, (e) => {
    if (e.type !== 'job' || step(e.data)) return
    refreshSoon('/jobs')
    if (active(e.data)) return
    freshen()
    const { id: done, status } = e.data as Job
    // A finished task stays for a moment, a failed one until somebody closes it.
    setFresh((s) => new Set([...s, done]))
    if (status !== 'failed')
      setTimeout(() => setFresh((s) => new Set([...s].filter((x) => x !== done))), 6000)
    if (status === 'failed' && !auto)
      toast(t('{task} failed.', { task: jobTitle(e.data) }), {
        bad: true,
        action: { label: t('Details'), run: () => showJob(done) },
      })
  })
  useKeptUploads()
  const ups = useUploads()
  const running = all.filter((j) => active(j) && (open || !hidden.has(j.id)))
  const recent = all.filter((j) => !active(j) && fresh.has(j.id) && !hidden.has(j.id))
  const focus = extra ?? all.find((j) => j.id === id && !active(j) && !fresh.has(j.id))
  const past = all.filter((j) => !active(j) && !fresh.has(j.id) && j.id !== focus?.id)
  const waiting = ups.some((u) => ['exists', 'failed', 'asleep'].includes(u.state))
  if (!open && !(auto ? running.length || recent.length || ups.length : waiting)) return null
  const flip = (j: string) => tray.set({ open: true, id: id === j ? null : j })
  const row = (j: Job) => <Row key={j.id} j={j} open={id === j.id} onFlip={() => flip(j.id)} />
  return (
    <section
      aria-label={t('Tasks')}
      className="fixed end-5 bottom-5 z-30 xl:in-data-assistant:end-[calc(var(--assistant)+1.25rem)] flex max-h-[70dvh] w-96 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border bg-panel shadow-float max-md:end-4 max-md:bottom-[calc(4.75rem+env(safe-area-inset-bottom))]"
    >
      <div className="flex items-center gap-2 border-b py-2 ps-4 pe-2">
        <h2 className="flex-1">{t('Tasks')}</h2>
        <IconButton
          size="sm"
          label={t('Close')}
          icon={<X className="size-4" />}
          onClick={() => {
            setHidden(new Set([...hidden, ...all.map((j) => j.id)]))
            tray.set({ open: false, id: null })
          }}
        />
      </div>
      <div className="min-h-0 overflow-y-auto">
        <ul className="rows">
          <UploadRows />
          {focus && row(focus)}
          {running.map(row)}
          {recent.map(row)}
        </ul>
        {!running.length && !recent.length && !focus && !ups.length && (
          <p className="px-4 py-4 text-dim">{t('Nothing is running.')}</p>
        )}
        {open && past.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={old}
              onClick={() => setOld(!old)}
              className="flex w-full items-center gap-2 border-t px-4 py-2.5 text-start text-dim hover:text-ink"
            >
              <span className="flex-1">
                {t('Finished')} {past.length}
              </span>
              <ChevronDown className={clsx('size-4 transition-transform', !old && '-rotate-90')} />
            </button>
            {old && <ul className="rows border-t">{past.map(row)}</ul>}
          </>
        )}
      </div>
      {open && (
        <Link to="/account/tasks" className="border-t px-4 py-2.5 text-sm text-dim hover:text-ink">
          {t('All tasks')}
        </Link>
      )}
    </section>
  )
}

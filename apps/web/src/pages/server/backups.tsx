import {
  ChevronRight,
  Download,
  File,
  Folder,
  Lock,
  LockOpen,
  Pencil,
  ScrollText,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { useState } from 'react'
import { Lines } from '../../app/inputs.tsx'
import { showJob } from '../../app/jobs.tsx'
import { api, type Item, type Result, refresh, useApi } from '../../lib/api.ts'
import { join } from '../../lib/files.ts'
import { bytes, dateTime, number } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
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
  Note,
  PageHeader,
  Segmented,
  Select,
  useAction,
} from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'

type Backup = Item<Result<'/servers/{serverId}/backups'>>
export default function Backups() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/backups', at(s))
  const [open, setOpen] = useState<{ kind: 'new' | 'edit' | 'restore'; b?: Backup } | null>(null)
  useLive(`server:${s.id}`, (e) => {
    if (e.type === 'job' || e.type === 'backup') refreshSoon('/servers/{serverId}/backups')
  })
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/servers/{serverId}/backups')
  })
  const d = q.data
  const p = (b: Backup) => ({ path: { serverId: s.id, backupId: b.id } })
  const full =
    !!d && d.limit > 0 && d.items.filter((b) => !['failed', 'deleting'].includes(b.status)).length >= d.limit
  const create = s.can('server.backups.create') && (
    <Button
      variant="primary"
      disabled={!!d && (d.limit === 0 || full)}
      onClick={() => setOpen({ kind: 'new' })}
    >
      {t('Create backup')}
    </Button>
  )
  return (
    <>
      <PageHeader
        title={t('Backups')}
        description={
          d
            ? t(
                '{used} of {limit} used. They take {size} of storage, because unchanged files are only stored once.',
                { used: d.items.length, limit: d.limit, size: bytes(d.stored) },
              )
            : undefined
        }
        actions={create}
      />
      {d?.limit === 0 && (
        <Note>{t('Backups are turned off for this server. An administrator can raise the limit.')}</Note>
      )}
      {full && (
        <div className="mb-3">
          <Note>
            {t(
              'The limit is reached. Delete a backup before you create another one. Automations replace their own oldest backup that is not locked.',
            )}
          </Note>
        </div>
      )}
      <div className="panel">
        <Load
          q={q}
          empty={
            d?.items.length === 0 && (
              <EmptyState
                title={t('No backups yet')}
                hint={t('Create one now, or let an automation do it every night.')}
                action={
                  <>
                    {create}{' '}
                    <LinkButton to={`/servers/${s.shortId}/automations`}>{t('Automations')}</LinkButton>
                  </>
                }
              />
            )
          }
        >
          <table className="table-list">
            <thead>
              <tr>
                <th>{t('Name')}</th>
                <th>{t('Status')}</th>
                <th>{t('Size')}</th>
                <th>{t('Storage')}</th>
                <th>{t('Created')}</th>
                <th>
                  <span className="sr-only">{t('Actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {d?.items.map((b) => (
                <tr key={b.id}>
                  <td>
                    <span className="flex items-center gap-2 font-medium">
                      {b.locked && <Lock className="size-3.5 text-dim" aria-label={t('Locked')} />}
                      {b.name}
                    </span>
                    {b.note && <span className="block text-sm text-dim">{b.note}</span>}
                  </td>
                  <td>
                    <Badge tone={b.status === 'ready' ? 'ok' : b.status === 'failed' ? 'bad' : 'info'}>
                      {b.status === 'failed'
                        ? t('Failed')
                        : b.status === 'deleting'
                          ? t('Deleting')
                          : b.status === 'ready'
                            ? b.verifiedAt
                              ? t('Checked')
                              : t('Ready')
                            : t('Running')}
                    </Badge>
                  </td>
                  <td
                    data-label={t('Size')}
                    title={t('{n} files, {size} new', { n: number(b.files), size: bytes(b.addedSize) })}
                  >
                    {b.size ? bytes(b.size) : '–'}
                  </td>
                  <td data-label={t('Storage')}>{b.target}</td>
                  <td data-label={t('Created')}>
                    {dateTime(b.createdAt)}
                    {b.automatic && <span className="text-sm text-dim"> {t('automatic')}</span>}
                  </td>
                  <td>
                    <div className="flex justify-end gap-1">
                      {b.status === 'ready' && s.can('server.backups.restore') && (
                        <Button size="sm" onClick={() => setOpen({ kind: 'restore', b })}>
                          {t('Restore')}
                        </Button>
                      )}
                      {!b.finishedAt && b.jobId && (
                        <Button size="sm" onClick={() => showJob(b.jobId!)}>
                          {t('Progress')}
                        </Button>
                      )}
                      <Menu
                        label={t('Actions for {name}', { name: b.name })}
                        items={[
                          b.status === 'ready' &&
                            s.can('server.backups.download') && {
                              label: t('Download'),
                              icon: <Download />,
                              href: `/api/v1/servers/${s.id}/backups/${b.id}/download`,
                            },
                          b.status === 'failed' &&
                            !!b.jobId && {
                              icon: <ScrollText />,
                              label: t('Show log'),
                              onClick: () => showJob(b.jobId!),
                            },
                          s.can('server.backups.create') && {
                            label: t('Edit'),
                            icon: <Pencil />,
                            onClick: () => setOpen({ kind: 'edit', b }),
                          },
                          s.can('server.backups.create') && {
                            label: b.locked ? t('Unlock') : t('Lock'),
                            icon: b.locked ? <LockOpen /> : <Lock />,
                            onClick: () =>
                              void act.run(() =>
                                api.patch('/servers/{serverId}/backups/{backupId}', {
                                  ...p(b),
                                  body: { locked: !b.locked },
                                }),
                              ),
                          },
                          b.status === 'ready' && {
                            label: t('Check integrity'),
                            icon: <ShieldCheck />,
                            onClick: () =>
                              void act.run(async () =>
                                showJob(
                                  (await api.post('/servers/{serverId}/backups/{backupId}/verify', p(b)))
                                    .jobId,
                                ),
                              ),
                          },
                          s.can('server.backups.delete') && '-',
                          s.can('server.backups.delete') && {
                            label: t('Delete'),
                            icon: <Trash2 />,
                            danger: true,
                            disabled: b.locked,
                            onClick: async () => {
                              if (
                                await confirm({
                                  title: t('Delete {name}?', { name: b.name }),
                                  body: t('This backup cannot be restored afterwards.'),
                                  action: t('Delete'),
                                  danger: true,
                                })
                              )
                                void act.run(() => api.delete('/servers/{serverId}/backups/{backupId}', p(b)))
                            },
                          },
                        ]}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Load>
      </div>
      {open?.kind === 'new' && d && <New targets={d.targets} onClose={() => setOpen(null)} />}
      {open?.kind === 'edit' && <Edit b={open.b!} onClose={() => setOpen(null)} />}
      {open?.kind === 'restore' && <Restore b={open.b!} onClose={() => setOpen(null)} />}
    </>
  )
}
function New({
  targets,
  onClose,
}: {
  targets: Result<'/servers/{serverId}/backups'>['targets']
  onClose: () => void
}) {
  const s = useServer()
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [target, setTarget] = useState(targets.find((x) => x.isDefault)?.id ?? '')
  const [ignore, setIgnore] = useState<string[]>([])
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Create backup')}
      description={t('The server keeps running. Games that support it save the world first.')}
    >
      <Form
        submit={t('Create backup')}
        cancel={onClose}
        onSubmit={async () => {
          const r = await api.post('/servers/{serverId}/backups', {
            ...at(s),
            body: { ...(name ? { name } : {}), note, ignore, ...(target ? { targetId: target } : {}) },
          })
          await refresh('/servers/{serverId}/backups', '/jobs')
          showJob(r.jobId)
          onClose()
        }}
      >
        <Field label={t('Name')} name="name" optional>
          <Input
            autoFocus
            value={name}
            maxLength={120}
            placeholder={t('Date and time')}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label={t('Note')} name="note" optional>
          <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {targets.length > 1 && (
          <Field label={t('Storage')}>
            <Select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              options={targets.map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
        )}
        <Field
          label={t('Leave out')}
          name="ignore"
          optional
          hint={t('One pattern per line, for example logs/ or *.zip.')}
        >
          <Lines mono value={ignore} onChange={setIgnore} />
        </Field>
      </Form>
    </Dialog>
  )
}
function Edit({ b, onClose }: { b: Backup; onClose: () => void }) {
  const s = useServer()
  const [name, setName] = useState(b.name)
  const [note, setNote] = useState(b.note)
  return (
    <Dialog open onClose={onClose} title={t('Edit backup')}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          await api.patch('/servers/{serverId}/backups/{backupId}', {
            path: { serverId: s.id, backupId: b.id },
            body: { name, note },
          })
          await refresh('/servers/{serverId}/backups')
          onClose()
        }}
      >
        <Field label={t('Name')} name="name">
          <Input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('Note')} name="note" optional>
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </Form>
    </Dialog>
  )
}
function Restore({ b, onClose }: { b: Backup; onClose: () => void }) {
  const s = useServer()
  const [mode, setMode] = useState<'all' | 'some'>('all')
  const [wipe, setWipe] = useState(true)
  const [path, setPath] = useState('')
  const [paths, setPaths] = useState<string[]>([])
  const q = useApi(
    '/servers/{serverId}/backups/{backupId}/files',
    mode === 'some' ? { path: { serverId: s.id, backupId: b.id }, query: { path } as any } : null,
    { keep: true },
  )
  return (
    <Dialog open wide onClose={onClose} title={t('Restore {name}', { name: b.name })}>
      <Form
        danger={mode === 'all'}
        submit={
          mode === 'all'
            ? t('Restore everything')
            : t('Restore {n, plural, one {# item} other {# items}}', { n: paths.length })
        }
        disabled={mode === 'some' && !paths.length}
        cancel={onClose}
        onSubmit={async () => {
          const r = await api.post('/servers/{serverId}/backups/{backupId}/restore', {
            path: { serverId: s.id, backupId: b.id },
            body: mode === 'all' ? { wipe } : { paths },
          })
          onClose()
          showJob(r.jobId)
        }}
      >
        <Segmented
          label={t('What to restore')}
          value={mode}
          onChange={setMode}
          options={[
            { value: 'all', label: t('Whole server') },
            { value: 'some', label: t('Selected files') },
          ]}
        />
        {mode === 'all' ? (
          <>
            <p>
              {t(
                'The server is stopped, the files of this backup replace the current ones, and the server starts again if it was running.',
              )}
            </p>
            <Checkbox
              label={t('Delete files that are not in the backup')}
              hint={t('Off: newer files that the backup does not know stay.')}
              checked={wipe}
              onChange={(e) => setWipe(e.target.checked)}
            />
          </>
        ) : (
          <>
            <nav aria-label={t('Folder')} className="flex flex-wrap items-center text-dim">
              <button type="button" className="rounded px-1.5 hover:bg-raise" onClick={() => setPath('')}>
                {t('Files')}
              </button>
              {path
                .split('/')
                .filter(Boolean)
                .map((c, i, l) => (
                  <span key={i} className="flex items-center">
                    <ChevronRight aria-hidden className="size-3.5" />
                    <button
                      type="button"
                      className="rounded px-1.5 hover:bg-raise"
                      onClick={() => setPath(l.slice(0, i + 1).join('/'))}
                    >
                      {c}
                    </button>
                  </span>
                ))}
            </nav>
            <div className="max-h-72 overflow-y-auto rounded-md border">
              <Load
                q={q}
                empty={
                  q.data?.entries.length === 0 && <p className="p-4 text-dim">{t('This folder is empty')}</p>
                }
              >
                <ul className="rows">
                  {q.data?.entries.map((e) => {
                    const f = join(path, e.name)
                    const parent = paths.some((x) => f.startsWith(`${x}/`))
                    return (
                      <li key={e.name} className="flex items-center gap-2.5 px-3 py-1.5">
                        <input
                          type="checkbox"
                          className="size-4 accent-(--ink)"
                          aria-label={t('Select {name}', { name: e.name })}
                          disabled={parent}
                          checked={parent || paths.includes(f)}
                          onChange={() =>
                            setPaths(
                              paths.includes(f)
                                ? paths.filter((x) => x !== f)
                                : [...paths.filter((x) => !x.startsWith(`${f}/`)), f],
                            )
                          }
                        />
                        {e.kind === 'dir' ? (
                          <Folder className="size-4 fill-current text-dim" />
                        ) : (
                          <File className="size-4 text-dim" />
                        )}
                        {e.kind === 'dir' ? (
                          <button
                            type="button"
                            className="flex-1 text-start hover:underline"
                            onClick={() => setPath(f)}
                          >
                            {e.name}
                          </button>
                        ) : (
                          <span className="flex-1">{e.name}</span>
                        )}
                        <span className="text-sm text-dim">{e.kind === 'dir' ? '' : bytes(e.size)}</span>
                      </li>
                    )
                  })}
                </ul>
              </Load>
            </div>
          </>
        )}
      </Form>
    </Dialog>
  )
}

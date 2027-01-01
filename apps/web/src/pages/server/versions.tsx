import { ChevronRight, Trash2 } from 'lucide-react'
import { AskButton } from '../../app/ask.tsx'
import { useLabel } from '../../app/assistant-words.ts'
import { UndoButton, useVersionName, type Version } from '../../app/versions.tsx'
import { api, refresh, useApi } from '../../lib/api.ts'
import { bytes, dateTime } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { refreshSoon, useLive } from '../../lib/live.ts'
import { Badge, confirm, EmptyState, IconButton, Load, PageHeader, useAction } from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'

export default function Versions() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/versions', at(s))
  useLive(`server:${s.id}`, (e) => {
    if (e.type === 'version') refreshSoon('/servers/{serverId}/versions')
  })
  const d = q.data
  const newest = d?.items.find((v) => !v.undone)?.id
  return (
    <>
      <PageHeader
        title={t('Versions')}
        description={t(
          'Before the assistant changes files or startup settings, the panel keeps how they were. Going back leaves worlds, player data, databases, uploads and logs as they are.',
        )}
      />
      <div className="panel">
        <Load
          q={q}
          empty={
            d?.items.length === 0 && (
              <EmptyState
                title={t('Nothing to undo yet')}
                hint={
                  d.limit
                    ? t('What the assistant changes on this server appears here.')
                    : t('An administrator turned versions off.')
                }
                action={<AskButton text={t('What could be better on this server?')}>{t('Ask')}</AskButton>}
              />
            )
          }
        >
          <ul className="rows">
            {d?.items.map((v) => (
              <Row key={v.id} v={v} newest={v.id === newest} />
            ))}
          </ul>
        </Load>
      </div>
      {!!d?.items.length && (
        <p className="mt-3 text-sm text-dim">
          {t('The newest {n} are kept. They take {size} of storage.', { n: d.limit, size: bytes(d.stored) })}
        </p>
      )}
    </>
  )
}
function Row({ v, newest }: { v: Version; newest: boolean }) {
  const s = useServer()
  const name = useVersionName(v)
  const remove = useAction(async () => {
    if (
      !(await confirm({
        title: t('Forget this version?'),
        body: t('The server stays as it is. You can no longer go back to before this.'),
        action: t('Forget'),
        danger: true,
      }))
    )
      return
    await api.delete('/servers/{serverId}/versions/{versionId}', {
      path: { serverId: s.id, versionId: v.id },
    })
    await refresh('/servers/{serverId}/versions')
  })
  return (
    <li className="flex flex-wrap items-start gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 basis-64">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          <span className="min-w-0 break-words">{name}</span>
          {v.undone && <Badge tone="off">{t('Undone')}</Badge>}
        </p>
        <p className="text-sm text-dim">
          {dateTime(v.createdAt)}
          {v.user && ` · ${v.user}`}
        </p>
        {v.steps.length > 1 && (
          <details className="group mt-1">
            <summary className="flex list-none items-center gap-1 text-sm text-dim hover:text-ink pointer-coarse:min-h-11">
              <ChevronRight className="size-3.5 flex-none transition-transform group-open:rotate-90 rtl:rotate-180" />
              {t('{n, plural, one {# change} other {# changes}}', { n: v.steps.length })}
            </summary>
            <ul className="mt-1 grid gap-0.5 ps-5 text-sm text-dim">
              {v.steps.map((x, i) => (
                <Change key={i} x={x} />
              ))}
            </ul>
          </details>
        )}
      </div>
      <div className="flex items-center gap-1">
        {s.can('server.backups.restore') && (
          <UndoButton server={s.id} version={v.id}>
            {newest ? t('Undo') : t('Go back to before this')}
          </UndoButton>
        )}
        {s.can('server.backups.delete') && (
          <IconButton
            label={t('Forget {name}', { name })}
            disabled={remove.busy}
            icon={<Trash2 className="size-4" />}
            onClick={() => void remove.run()}
          />
        )}
      </div>
    </li>
  )
}
function Change({ x }: { x: Version['steps'][number] }) {
  const label = useLabel(x)
  return (
    <li className="break-words">
      {label}
      {x.failed && ` (${t('Did not work')})`}
    </li>
  )
}

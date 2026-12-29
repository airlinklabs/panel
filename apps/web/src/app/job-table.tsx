import { useState } from 'react'
import { usePages } from '../lib/api.ts'
import { ago, dateTime } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { refreshSoon, useLive } from '../lib/live.ts'
import { codeText, EmptyState, Load, More, PageHeader, Segmented } from '../ui/core.tsx'
import { active, amount, type Job, JobStatus, jobTitle, showJob } from './jobs.tsx'
import { useMe } from './session.tsx'

export function JobTable({ title, all }: { title: string; all?: boolean }) {
  const me = useMe()
  const [now, setNow] = useState<'all' | 'active'>('all')
  const q = usePages('/jobs', {
    query: { limit: 50, ...(all ? { all: true } : {}), ...(now === 'active' ? { active: true } : {}) } as any,
  })
  useLive(`user:${me.id}`, (e) => {
    if (e.type === 'job') refreshSoon('/jobs')
  })
  return (
    <>
      <PageHeader
        title={title}
        actions={
          <Segmented
            label={t('Show')}
            value={now}
            onChange={setNow}
            options={[
              { value: 'all', label: t('All') },
              { value: 'active', label: t('Running') },
            ]}
          />
        }
      />
      <div className="panel">
        <Load
          q={q}
          rows={8}
          empty={
            !q.items.length && (
              <EmptyState
                title={t('No tasks')}
                hint={t('Backups, installations and other long work appear here.')}
              />
            )
          }
        >
          <ul className="rows">
            {(q.items as Job[]).map((j) => (
              <li key={j.id}>
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-start hover:bg-raise"
                  onClick={() => showJob(j.id)}
                >
                  <span className="min-w-0 flex-1 basis-60">
                    <span className="block truncate font-medium">{jobTitle(j)}</span>
                    {j.errorCode && (
                      <span className="block truncate text-sm text-dim">
                        {codeText(j.errorCode, { message: j.errorMessage ?? '' })}
                      </span>
                    )}
                  </span>
                  {active(j) && <span className="text-sm text-dim">{amount(j)}</span>}
                  <JobStatus job={j} />
                  <time className="w-28 text-end text-sm text-dim" title={dateTime(j.createdAt)}>
                    {ago(j.createdAt)}
                  </time>
                </button>
              </li>
            ))}
          </ul>
          <More q={q} />
        </Load>
      </div>
    </>
  )
}

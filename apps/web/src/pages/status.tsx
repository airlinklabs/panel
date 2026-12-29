import { useParams } from '@tanstack/react-router'
import { PoweredBy } from '../app/footer.tsx'
import { Markdown } from '../app/markdown.tsx'
import { useLook } from '../app/session.tsx'
import { type Result, useApi } from '../lib/api.ts'
import { date, dateTime, percent } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { Badge, clsx, EmptyState, Load, Note } from '../ui/core.tsx'

interface Data {
  name: string
  ok: boolean
  nodes: {
    name: string
    online: boolean
    maintenance: boolean
    days: { day: string; uptime: number | null }[] | null
  }[]
  announcements: { title: string; body: string; severity: string; startsAt: string }[]
}
const Page = ({ title, children }: { title: string; children: React.ReactNode }) => {
  const look = useLook()
  return (
    <main className="mx-auto grid w-full max-w-3xl gap-5 px-4 py-10">
      <header className="flex items-center gap-3">
        {look.branding.logoUrl && <img src={look.branding.logoUrl} alt="" className="h-8" />}
        <h1>{title}</h1>
      </header>
      {children}
      <p className="text-sm text-dim empty:hidden">
        <PoweredBy />
      </p>
    </main>
  )
}
export function Status() {
  const q = useApi('/status', {}, { refetchInterval: 60_000, retry: false })
  const d = q.data as Data | undefined
  document.title = t('Status')
  const off = (q.error as { code?: string } | null)?.code === 'not_found'
  return (
    <Page title={d ? t('Status of {name}', { name: d.name }) : t('Status')}>
      {off ? (
        <div className="panel">
          <EmptyState title={t('There is no public status page here')} />
        </div>
      ) : (
        <Load q={q}>
          {d && (
            <>
              <Note
                kind={d.ok ? 'ok' : 'bad'}
                title={d.ok ? t('Everything works') : t('Some things do not work')}
              >
                {t('Updated every minute.')}
              </Note>
              {d.announcements.map((a, i) => (
                <Note
                  key={i}
                  kind={
                    (
                      { success: 'ok', warning: 'warn', critical: 'bad' } as Record<
                        string,
                        'ok' | 'warn' | 'bad'
                      >
                    )[a.severity] ?? 'info'
                  }
                  title={a.title}
                >
                  <Markdown text={a.body} />
                  <p className="mt-1 text-sm text-dim">{dateTime(a.startsAt)}</p>
                </Note>
              ))}
              {d.nodes.length > 0 && (
                <ul className="panel rows">
                  {d.nodes.map((n, i) => {
                    const known = (n.days ?? []).filter((x) => x.uptime !== null)
                    const mean = known.length ? known.reduce((s, x) => s + x.uptime!, 0) / known.length : null
                    return (
                      <li key={i} className="px-4 py-3">
                        <div className="mb-2 flex items-center justify-between gap-3">
                          <span className="font-medium">{n.name}</span>
                          <Badge tone={n.maintenance ? 'warn' : n.online ? 'ok' : 'bad'}>
                            {n.maintenance ? t('Maintenance') : n.online ? t('Online') : t('Offline')}
                          </Badge>
                        </div>
                        <div
                          className="flex h-7 gap-px"
                          role="img"
                          aria-label={
                            mean === null
                              ? t('No data yet')
                              : t('{share} available in 90 days', { share: percent(mean, 2) })
                          }
                        >
                          {(n.days ?? []).map((x) => (
                            <span
                              key={x.day}
                              title={`${date(x.day)}: ${x.uptime === null ? t('no data') : percent(x.uptime, 2)}`}
                              className={clsx(
                                'flex-1 rounded-[1px]',
                                x.uptime === null
                                  ? 'bg-raise'
                                  : x.uptime >= 99.5
                                    ? 'bg-ok'
                                    : x.uptime >= 95
                                      ? 'bg-warn'
                                      : 'bg-bad',
                              )}
                            />
                          ))}
                        </div>
                        <div className="mt-1 flex justify-between text-xs text-dim">
                          <span>{t('90 days ago')}</span>
                          <span>{mean !== null && t('{share} available', { share: percent(mean, 2) })}</span>
                          <span>{t('today')}</span>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </>
          )}
        </Load>
      )}
    </Page>
  )
}
export function SharedLog() {
  const { token } = useParams({ strict: false }) as { token: string }
  const q = useApi('/shared/{token}', { path: { token } }, { retry: false })
  const d = q.data as Result<'/shared/{token}'> | undefined
  document.title = t('Shared log')
  // Colors are left out: the text is there to be read and searched.
  const text = d?.content.replaceAll(/\u001b\[[\d;?]*[A-Za-z]/g, '') ?? ''
  return (
    <main className="mx-auto grid w-full max-w-6xl gap-4 px-4 py-8">
      <h1>{t('Shared log')}</h1>
      {(q.error as { code?: string } | null)?.code === 'not_found' ? (
        <div className="panel">
          <EmptyState title={t('This log no longer exists')} />
        </div>
      ) : (
        <Load q={q}>
          {d && (
            <>
              <p className="text-dim">
                {t('Shared {date}, disappears {end}', {
                  date: dateTime(d.createdAt),
                  end: dateTime(d.expiresAt),
                })}{' '}
                ·{' '}
                <a
                  className="link"
                  download="log.txt"
                  href={URL.createObjectURL(new Blob([text], { type: 'text/plain' }))}
                >
                  {t('Download')}
                </a>
              </p>
              <pre className="overflow-x-auto rounded-md border bg-term p-4 font-mono text-[13px] leading-relaxed">
                {text.split('\n').map((l, i) => (
                  <div
                    key={i}
                    className={clsx(
                      'whitespace-pre-wrap break-words',
                      /\b(ERROR|SEVERE|FATAL|Exception)\b/.test(l)
                        ? 'text-bad'
                        : /\bWARN(ING)?\b/.test(l) && 'text-warn',
                    )}
                  >
                    {l || ' '}
                  </div>
                ))}
              </pre>
            </>
          )}
        </Load>
      )}
    </main>
  )
}

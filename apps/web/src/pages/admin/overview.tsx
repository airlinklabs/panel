import { Link } from '@tanstack/react-router'
import { BookOpen, ExternalLink, Heart } from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'
import { Brand } from '../../app/brands.tsx'
import { Slot } from '../../app/plugins.tsx'
import { stateText } from '../../app/servers.tsx'
import { useCan } from '../../app/session.tsx'
import { useApi } from '../../lib/api.ts'
import { bytes, number, percent } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { links } from '../../lib/links.ts'
import { Chart } from '../../ui/chart.tsx'
import {
  Badge,
  clsx,
  EmptyState,
  LinkButton,
  Load,
  Meter,
  Note,
  PageHeader,
  Panel,
  Segmented,
} from '../../ui/core.tsx'

const Stat = ({
  label,
  value,
  hint,
  to,
  bad,
}: {
  label: string
  value: ReactNode
  hint?: ReactNode
  to?: string
  bad?: boolean
}) => {
  const x = (
    <>
      <span className="text-sm text-dim">{label}</span>
      <span className={clsx('text-2xl font-semibold tabular-nums', bad && 'text-bad')}>{value}</span>
      {hint && <span className="text-sm text-dim">{hint}</span>}
    </>
  )
  const c = 'panel grid! content-start justify-start! justify-items-start! gap-0.5! px-4! py-3! text-start'
  return to ? (
    <LinkButton to={to} className={clsx(c, 'h-auto! whitespace-normal! font-normal!')}>
      {x}
    </LinkButton>
  ) : (
    <div className={c}>{x}</div>
  )
}
/** Help, code and funding of Airlink itself. */
function AirlinkLinks() {
  const l = [
    {
      href: links.discord,
      name: t('Discord server'),
      text: t('Get help from the Airlink team and other people'),
      icon: <Brand kind="discord" className="size-5 text-dim" />,
    },
    {
      href: links.docs,
      name: t('Documentation'),
      text: t('Guides for the panel and the nodes'),
      icon: <BookOpen aria-hidden className="size-5 text-dim" strokeWidth={1.75} />,
    },
    {
      href: links.github,
      name: 'GitHub',
      text: t('Source code, bug reports and ideas'),
      icon: <Brand kind="github" className="size-5 text-dim" />,
    },
    {
      href: links.funding,
      name: t('Support Airlink'),
      text: t('Donate on Ko-fi'),
      icon: <Heart aria-hidden className="size-5 fill-current text-dim" />,
    },
  ]
  return (
    <section className="mt-12">
      <h2 className="mb-3">{t('Help and links')}</h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {l.map((x) => (
          <li key={x.href}>
            <a
              href={x.href}
              target="_blank"
              rel="noreferrer"
              className="panel flex h-full items-center gap-3 px-3.5 py-3 transition-colors hover:border-ctl"
            >
              <span className="grid size-10 flex-none place-items-center rounded-lg bg-raise">{x.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{x.name}</span>
                <span className="block text-sm text-dim">{x.text}</span>
              </span>
              <ExternalLink aria-hidden className="size-4 flex-none text-dim" />
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}
export default function Overview() {
  const can = useCan()
  const q = useApi('/admin/overview', {}, { refetchInterval: 15_000 })
  const up = useApi('/admin/system/updates', can('admin.settings.manage') ? {} : null, {
    staleTime: 600_000,
  }).data
  const alerts =
    useApi('/admin/alerts', { query: { open: true } as any }, { refetchInterval: 30_000 }).data ?? []
  const d = q.data
  const cap = (label: string, c: { total: number; used: number; allocated: number }) => (
    <div>
      <div className="mb-1 flex justify-between gap-3">
        <span>{label}</span>
        <span className="text-dim">
          {t('{used} of {total}', { used: bytes(c.used), total: bytes(c.total) })}
        </span>
      </div>
      <Meter value={c.used} max={c.total} label={label} />
      <p className="mt-1 text-sm text-dim">
        {t('{amount} promised to servers ({share})', {
          amount: bytes(c.allocated),
          share: percent(c.total ? (c.allocated / c.total) * 100 : 0),
        })}
      </p>
    </div>
  )
  const total = d ? Object.values(d.servers as Record<string, number>).reduce((a, b) => a + b, 0) : 0
  return (
    <>
      <PageHeader
        title={t('Overview')}
        actions={<LinkButton to="/admin/analytics">{t('Analytics')}</LinkButton>}
      />
      <Load q={q} rows={6}>
        {d && (
          <div className="grid gap-5">
            {d.nodes.total === 0 && (
              <Note
                title={t('Add your first node')}
                actions={
                  can('admin.nodes.manage') && (
                    <LinkButton variant="primary" size="sm" to="/admin/nodes">
                      {t('Add node')}
                    </LinkButton>
                  )
                }
              >
                {t('A node is a machine that runs servers. It can be this one.')}
              </Note>
            )}
            {d.nodes.online < d.nodes.total && (
              <Note
                kind="bad"
                title={t('{n, plural, one {# node is} other {# nodes are}} offline', {
                  n: d.nodes.total - d.nodes.online,
                })}
                actions={
                  <LinkButton size="sm" to="/admin/nodes">
                    {t('Nodes')}
                  </LinkButton>
                }
              >
                {t('Servers there may still be running.')}
              </Note>
            )}
            {up?.available && (
              <Note
                title={t('Airlink {version} is available', { version: up.available.version })}
                actions={
                  <LinkButton size="sm" to="/admin/system">
                    {t('Read more')}
                  </LinkButton>
                }
              />
            )}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat
                to="/admin/servers"
                label={t('Servers')}
                value={number(total)}
                hint={t('{n} running', { n: (d.servers as Record<string, number>).running ?? 0 })}
              />
              <Stat
                to="/admin/nodes"
                label={t('Nodes online')}
                value={`${d.nodes.online}/${d.nodes.total}`}
                bad={d.nodes.online < d.nodes.total}
              />
              <Stat label={t('Players')} value={number(d.players)} />
              <Stat to="/admin/users" label={t('People')} value={number(d.users)} />
              <Stat
                to="/admin/alerts"
                label={t('Open alerts')}
                value={d.alerts.critical + d.alerts.warning + d.alerts.info}
                bad={d.alerts.critical > 0}
              />
              <Stat to="/admin/tickets" label={t('Open tickets')} value={d.openTickets} />
              <Stat to="/admin/jobs" label={t('Tasks running')} value={d.jobs.active} />
              <Stat to="/admin/jobs" label={t('Failed tasks today')} value={d.jobs.failed24h} />
            </div>
            <div className="grid gap-5 lg:grid-cols-2">
              <Panel title={t('Capacity')}>
                <div className="grid gap-5">
                  {cap(t('Memory'), d.capacity.memory)}
                  {cap(t('Disk'), d.capacity.disk)}
                </div>
              </Panel>
              <Panel
                title={t('Needs attention')}
                flush
                actions={
                  <LinkButton size="sm" to="/admin/alerts">
                    {t('All alerts')}
                  </LinkButton>
                }
              >
                {alerts.length ? (
                  <ul className="rows">
                    {alerts.slice(0, 6).map((a) => (
                      <li key={a.id} className="flex items-center gap-3 px-4 py-2.5">
                        <Badge
                          tone={
                            a.severity === 'critical' ? 'bad' : a.severity === 'warning' ? 'warn' : 'info'
                          }
                        >
                          {a.severity === 'critical'
                            ? t('Critical')
                            : a.severity === 'warning'
                              ? t('Warning')
                              : t('Note')}
                        </Badge>
                        <span className="min-w-0 flex-1 truncate">
                          {a.rule}: {a.subject.name}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState title={t('Everything is fine')} />
                )}
              </Panel>
            </div>
            {Object.keys(d.servers).length > 0 && (
              <Panel title={t('Servers by state')}>
                <ul className="flex flex-wrap gap-x-8 gap-y-2">
                  {Object.entries(d.servers as Record<string, number>)
                    .sort((a, b) => b[1] - a[1])
                    .map(([s, n]) => (
                      <li key={s}>
                        <span className="font-semibold tabular-nums">{number(n)}</span>{' '}
                        <span className="text-dim">{stateText(s)}</span>
                      </li>
                    ))}
                </ul>
              </Panel>
            )}
          </div>
        )}
      </Load>
      <AirlinkLinks />
      <Slot name="admin.overview" />
    </>
  )
}
interface Data {
  series: { at: string; cpu: number; mem: number; disk: number; players: number }[]
  growth: { day: string; users: number; servers: number }[]
  uptime: { id: string; name: string; uptime: number | null }[]
  top: { id: string; name: string; cpu: number; mem: number; disk: number; players: number }[]
  forecast: { id: string; name: string; perDay: number; daysLeft: number | null }[]
}
export function Analytics() {
  const [days, setDays] = useState<'7' | '30' | '90' | '365'>('30')
  const q = useApi('/admin/analytics', { query: { days: Number(days) } as any }, { keep: true })
  return (
    <>
      <PageHeader
        title={t('Analytics')}
        description={t('From this panel only. Nothing is sent anywhere.')}
        actions={
          <Segmented
            label={t('Period')}
            value={days}
            onChange={setDays}
            options={[
              { value: '7', label: t('7 days') },
              { value: '30', label: t('30 days') },
              { value: '90', label: t('90 days') },
              { value: '365', label: t('1 year') },
            ]}
          />
        }
      />
      <Load q={q} rows={8}>
        {!!q.data && <Charts d={q.data as unknown as Data} />}
      </Load>
    </>
  )
}
function Charts({ d }: { d: Data }) {
  const at = useMemo(() => d.series.map((x) => new Date(x.at).getTime() / 1000), [d])
  const days = useMemo(() => d.growth.map((x) => new Date(`${x.day}T12:00:00Z`).getTime() / 1000), [d])
  const s = (k: 'cpu' | 'mem' | 'disk' | 'players') => d.series.map((x) => x[k])
  return (
    <div className="grid gap-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel>
          <Chart
            label={t('CPU')}
            at={at}
            series={[{ label: t('CPU'), data: s('cpu') }]}
            format={(n) => percent(n)}
          />
        </Panel>
        <Panel>
          <Chart
            label={t('Memory')}
            at={at}
            steps="bytes"
            series={[{ label: t('Memory'), data: s('mem') }]}
            format={(n) => bytes(n)}
          />
        </Panel>
        <Panel>
          <Chart
            label={t('Disk')}
            at={at}
            steps="bytes"
            series={[{ label: t('Disk'), data: s('disk') }]}
            format={(n) => bytes(n)}
          />
        </Panel>
        <Panel>
          <Chart
            label={t('Players')}
            at={at}
            steps="whole"
            series={[{ label: t('Players'), data: s('players') }]}
            format={(n) => number(n)}
          />
        </Panel>
        <Panel>
          <Chart
            label={t('Growth')}
            at={days}
            steps="whole"
            series={[
              { label: t('People'), data: d.growth.map((x) => x.users) },
              { label: t('Servers'), data: d.growth.map((x) => x.servers) },
            ]}
            format={(n) => number(n)}
          />
        </Panel>
        <Panel title={t('Uptime and free disk')} flush>
          <ul className="rows">
            {d.uptime.map((u) => (
              <li key={u.id} className="flex justify-between gap-4 px-4 py-2.5">
                <span>
                  {u.name}
                  <span className="block text-sm text-dim">
                    {((x) =>
                      x?.daysLeft == null
                        ? t('Not enough data for a forecast')
                        : x.daysLeft > 365
                          ? t('Disk lasts more than a year')
                          : t('Disk is full in about {n, plural, one {# day} other {# days}}', {
                              n: Math.round(x.daysLeft),
                            }))(d.forecast.find((x) => x.id === u.id))}
                  </span>
                </span>
                <span className="tabular-nums">{u.uptime === null ? '–' : percent(u.uptime, 2)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      <Panel title={t('Busiest servers')} flush>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b text-start text-sm text-dim">
                <th className="px-4 py-2 text-start font-normal">{t('Server')}</th>
                <th className="px-4 py-2 text-end font-normal">{t('CPU')}</th>
                <th className="px-4 py-2 text-end font-normal">{t('Memory')}</th>
                <th className="px-4 py-2 text-end font-normal">{t('Disk')}</th>
              </tr>
            </thead>
            <tbody className="rows">
              {d.top.map((x) => (
                <tr key={x.id}>
                  <td className="px-4 py-2">
                    <Link className="font-medium hover:underline" to={`/servers/${x.id}`}>
                      {x.name}
                    </Link>
                  </td>
                  <td className="px-4 py-2 text-end tabular-nums">{percent(x.cpu)}</td>
                  <td className="px-4 py-2 text-end tabular-nums">{bytes(x.mem)}</td>
                  <td className="px-4 py-2 text-end tabular-nums">{bytes(x.disk)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  )
}

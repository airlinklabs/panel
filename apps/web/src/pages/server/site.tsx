import { ExternalLink, FolderOpen, Globe, Lock, RefreshCw, Rocket, Star, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { active, JobLog, JobStatus, showJob, useJob } from '../../app/jobs.tsx'
import { isOn } from '../../app/servers.tsx'
import {
  AddressFields,
  addressBody,
  emptyAddress,
  type SiteType,
  siteKinds,
  siteName,
} from '../../app/site.tsx'
import { api, type Result, refresh, useApi } from '../../lib/api.ts'
import { ago, bytes, percent } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import {
  Badge,
  Button,
  CopyButton,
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
  Meter,
  Note,
  PageHeader,
  Panel,
  Select,
  Tag,
  Textarea,
  Toggle,
  toast,
  useAction,
} from '../../ui/core.tsx'
import Console from './console.tsx'
import { at, useServer } from './context.tsx'

/** The first page of a server is its console, the one of a website its overview. */
export default function Home() {
  return useServer().kind === 'site' ? <Overview /> : <Console />
}
type Site = Result<'/servers/{serverId}/site'>
type Address = Result<'/servers/{serverId}/addresses'>['items'][number]
const reload = () =>
  refresh('/servers/{serverId}/site', '/servers/{serverId}/addresses', '/servers/{serverId}', '/servers')

function Overview() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/site', at(s))
  const git = useApi('/servers/{serverId}/git', s.can('server.git.read') ? at(s) : null).data?.link
  const d = q.data
  const [log, setLog] = useState(false)
  const [again, setAgain] = useState(0)
  const job = useJob(d?.job?.id, () => void reload())
  const busy = job ? active(job) : !!d?.job && active(d.job as { status: 'queued' })
  const failed = !busy && (job?.status ?? d?.job?.status) === 'failed'
  const publish = useAction(async () => {
    await api.post('/servers/{serverId}/site/publish', at(s))
    await reload()
  })
  const may = s.can('server.startup.update')
  const base = `/servers/${s.shortId}`
  const on = isOn(s.status)
  const u = s.usage
  return (
    <div className="grid gap-4">
      {d?.suggestion && !busy && may && (
        <Note
          kind="warn"
          title={t('These files look like {kind}', { kind: siteName(d.suggestion) })}
          actions={
            <Button size="sm" busy={publish.busy} onClick={() => publish.run()}>
              {t('Publish now')}
            </Button>
          }
        >
          {t('Publish the website, so it runs with the right software.')}
        </Note>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Panel
          title={t('Address')}
          actions={
            <>
              {s.site?.url && on && (
                <IconButton
                  label={t('Reload preview')}
                  icon={<RefreshCw className="size-4" />}
                  onClick={() => setAgain(again + 1)}
                />
              )}
              {s.can('server.network.read') && <LinkButton to={`${base}/domains`}>{t('Domains')}</LinkButton>}
            </>
          }
        >
          {s.site?.url && (
            <div className="mb-4 grid gap-2">
              <a
                href={s.site.url}
                target="_blank"
                rel="noreferrer"
                className="link flex min-w-0 items-center gap-2 text-lg font-semibold"
              >
                <span className="truncate">{s.site.host}</span>
                <ExternalLink aria-hidden className="size-4 flex-none" />
              </a>
              {s.site.url.startsWith('https:') && (
                <p className="flex items-center gap-1.5 text-sm text-dim">
                  <Lock aria-hidden className="size-4" />
                  {t('HTTPS. The certificate comes and renews by itself.')}
                </p>
              )}
            </div>
          )}
          <Preview url={s.site?.url ?? null} on={on} version={d ? `${d.publishedAt} ${again}` : null} />
        </Panel>
        <div className="grid gap-4">
          <Panel
            title={t('Published version')}
            actions={
              may && (
                <Button
                  variant="primary"
                  icon={<Rocket className="size-4" />}
                  busy={publish.busy || busy}
                  onClick={() => publish.run()}
                >
                  {t('Publish now')}
                </Button>
              )
            }
          >
            <Load q={q}>
              {d && (
                <div className="grid gap-3">
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Badge tone="off">{siteName(d.detected)}</Badge>
                    {busy && job ? (
                      <JobStatus job={job} />
                    ) : (
                      <span className="text-dim">
                        {d.publishedAt
                          ? t('Published {time}', { time: ago(d.publishedAt) })
                          : t('Not published yet')}
                      </span>
                    )}
                  </p>
                  {failed && (
                    <Note kind="bad" title={t('The last attempt failed')}>
                      {t('The version from before stays online. The log says what went wrong.')}
                    </Note>
                  )}
                  <p className="flex min-w-0 items-center gap-2 text-sm text-dim">
                    <FolderOpen aria-hidden className="size-4 flex-none" />
                    {git ? (
                      <span className="truncate font-mono">{git.url}</span>
                    ) : (
                      <span>
                        {t('From the uploaded files.')}{' '}
                        {d.detected === 'static' || d.detected === 'php' || d.detected === 'wordpress'
                          ? t('Changes are online at once.')
                          : t('Publish again after a change.')}
                      </span>
                    )}
                  </p>
                  {d.job && (
                    <div>
                      <Button size="sm" onClick={() => setLog(!log)}>
                        {log ? t('Hide log') : t('Show log')}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </Load>
          </Panel>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
            {(
              [
                [
                  'CPU',
                  on && u ? percent(u.cpu) : '–',
                  s.limits.cpu ? percent(s.limits.cpu) : '',
                  on ? (u?.cpu ?? 0) : 0,
                  s.limits.cpu || 100,
                ],
                [
                  t('Memory'),
                  on && u ? bytes(u.memory) : '–',
                  s.limits.memory ? bytes(s.limits.memory) : '',
                  on ? (u?.memory ?? 0) : 0,
                  s.limits.memory,
                ],
                [
                  t('Disk'),
                  u ? bytes(u.disk) : '–',
                  s.limits.disk ? bytes(s.limits.disk) : '',
                  u?.disk ?? 0,
                  s.limits.disk,
                ],
              ] as const
            ).map(([label, value, max, now, top]) => (
              <div key={label} className="panel min-w-0 px-4 py-3">
                <p className="text-sm text-dim">{label}</p>
                <p className="mb-2 truncate text-lg font-semibold">
                  {value}{' '}
                  {max && <span className="text-sm font-normal text-dim">{t('of {max}', { max })}</span>}
                </p>
                <Meter label={label} value={now} max={top} />
              </div>
            ))}
          </div>
        </div>
      </div>
      {(log || failed) && d?.job && <JobLog key={d.job.id} id={d.job.id} />}
    </div>
  )
}

const PAGE = [1280, 800] as const
/** The page as visitors see it on a computer, made smaller. It is only a picture: nothing in it can be clicked. */
function Preview({ url, on, version }: { url: string | null; on: boolean; version: string | null }) {
  const box = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0)
  useEffect(() => {
    const el = box.current!
    const o = new ResizeObserver(() => setScale(el.clientWidth / PAGE[0]))
    o.observe(el)
    return () => o.disconnect()
  }, [])
  const text = !url
    ? t('This website has no address yet, so nobody can open it.')
    : on
      ? null
      : t('The website is stopped.')
  return (
    <div
      ref={box}
      className="relative aspect-[8/5] overflow-hidden rounded-lg border bg-raise"
      aria-label={t('Preview')}
      role="group"
    >
      {text ? (
        <p className="grid h-full place-content-center px-6 text-center text-dim">{text}</p>
      ) : (
        <>
          {scale > 0 && version !== null && (
            <iframe
              key={`${url} ${version}`}
              src={url!}
              title={t('Preview')}
              sandbox="allow-scripts allow-same-origin"
              referrerPolicy="no-referrer"
              loading="lazy"
              tabIndex={-1}
              inert
              className="pointer-events-none absolute start-0 top-0 origin-top-left border-0 rtl:origin-top-right"
              // Pages that set no background are white in every browser.
              style={{ background: '#fff', width: PAGE[0], height: PAGE[1], transform: `scale(${scale})` }}
            />
          )}
          <a
            href={url!}
            target="_blank"
            rel="noreferrer"
            className="absolute inset-0"
            aria-label={t('Open the website')}
          />
        </>
      )}
    </div>
  )
}
const Record = ({ type, name, value }: { type: string; name: string; value: string }) => (
  <tr>
    <td className="py-1.5 pe-4 font-medium">{type}</td>
    <td className="py-1.5 pe-4 font-mono text-sm break-all">{name}</td>
    <td className="py-1.5 font-mono text-sm break-all">
      <span className="flex items-center gap-1">
        {value} <CopyButton text={value} />
      </span>
    </td>
  </tr>
)
export function Domains() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/addresses', at(s))
  const site = useApi('/servers/{serverId}/site', at(s)).data
  const [add, setAdd] = useState(false)
  const [help, setHelp] = useState<Address | null>(null)
  const manage = s.can('server.network.manage')
  const d = q.data
  const p = (a: Address) => ({ path: { serverId: s.id, addressId: a.id } })
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await reload()
  })
  const check = (a: Address) =>
    act.run(async () => {
      const r = await api.post('/servers/{serverId}/addresses/{addressId}/check', p(a))
      if (r.pointsHere) {
        toast(t('{name} leads here. Everything is fine.', { name: a.host }))
        setHelp(null)
      } else {
        toast(t('{name} does not lead here yet. Check the records.', { name: a.host }), { bad: true })
        if (!a.connected) setHelp({ ...a, verified: true, proof: null })
      }
    })
  return (
    <div className="grid gap-4">
      <PageHeader
        title={t('Domains')}
        description={t('Under these names the website can be opened. Each gets HTTPS by itself.')}
        actions={
          manage && (
            <Button variant="primary" disabled={!d || d.items.length >= d.limit} onClick={() => setAdd(true)}>
              {t('Add domain')}
            </Button>
          )
        }
      />
      <Panel flush>
        <Load
          q={q}
          empty={
            d &&
            !d.items.length && (
              <EmptyState
                title={t('No domain yet')}
                hint={t('Without a domain nobody can open the website.')}
              />
            )
          }
        >
          <ul className="rows">
            {d?.items.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                <Globe aria-hidden className="size-4 flex-none text-dim" />
                <span className="min-w-0 flex-1 truncate">
                  <a className="link font-medium" href={a.url} target="_blank" rel="noreferrer">
                    {a.host}
                  </a>
                </span>
                {a.main && <Tag>{t('main')}</Tag>}
                {!a.verified && <Badge tone="warn">{t('Waiting for DNS')}</Badge>}
                {manage && (
                  <>
                    {!a.verified && (
                      <Button size="sm" onClick={() => setHelp(a)}>
                        {t('Set up')}
                      </Button>
                    )}
                    <Menu
                      label={t('Actions for {name}', { name: a.host })}
                      items={[
                        a.verified && {
                          icon: <RefreshCw />,
                          label: t('Check DNS'),
                          onClick: () => void check(a),
                        },
                        !a.connected && {
                          icon: <Globe />,
                          label: t('Show DNS records'),
                          onClick: () => setHelp(a),
                        },
                        a.verified &&
                          !a.main && {
                            icon: <Star />,
                            label: t('Make it the main domain'),
                            onClick: () =>
                              void act.run(() =>
                                api.post('/servers/{serverId}/addresses/{addressId}/main', p(a)),
                              ),
                          },
                        {
                          icon: <Trash2 />,
                          label: t('Remove'),
                          danger: true,
                          onClick: async () => {
                            if (
                              await confirm({
                                title: t('Remove {name}?', { name: a.host }),
                                body: t('The website can no longer be opened under this name.'),
                                action: t('Remove'),
                                danger: true,
                              })
                            )
                              void act.run(() =>
                                api.delete('/servers/{serverId}/addresses/{addressId}', p(a)),
                              )
                          },
                        },
                      ]}
                    />
                  </>
                )}
              </li>
            ))}
          </ul>
        </Load>
      </Panel>
      {site && d && d.items.length > 1 && (
        <Toggle
          label={t('Send visitors to the main domain')}
          hint={t('Other names then only lead there. Search engines like that.')}
          checked={site.redirect}
          disabled={!s.can('server.startup.update') || act.busy}
          onChange={(redirect) =>
            void act.run(() => api.patch('/servers/{serverId}/site', { ...at(s), body: { redirect } }))
          }
        />
      )}
      {add && d && (
        <Add
          domains={d.domains}
          onClose={() => setAdd(false)}
          onAdded={(a) => {
            if (!a.connected) setHelp(a)
          }}
        />
      )}
      {help && d && (
        <Dialog
          open
          wide
          onClose={() => setHelp(null)}
          title={help.host}
          description={t(
            'Create these records where you bought the domain. It can take some minutes until they work.',
          )}
        >
          <div className="grid gap-4">
            <div className="overflow-x-auto">
              <table className="w-full text-start">
                <thead className="text-sm text-dim">
                  <tr>
                    {[t('Type'), t('Name'), t('Value')].map((x) => (
                      <th key={x} className="pb-1 text-start font-normal">
                        {x}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {d.target.ips.map((ip) => (
                    <Record key={ip} type={ip.includes(':') ? 'AAAA' : 'A'} name={help.host} value={ip} />
                  ))}
                  {!d.target.ips.length && <Record type="CNAME" name={help.host} value={d.target.host} />}
                  {help.proof && <Record type="TXT" name={help.proof.name} value={help.proof.value} />}
                </tbody>
              </table>
            </div>
            {help.proof && (
              <p className="text-sm text-dim">{t('The TXT record proves that the domain is yours.')}</p>
            )}
            <div className="flex justify-end">
              <Button variant="primary" busy={act.busy} onClick={() => check(help)}>
                {t('Check now')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
function Add({
  domains,
  onClose,
  onAdded,
}: {
  domains: { id: string; name: string }[]
  onClose: () => void
  onAdded: (a: Address) => void
}) {
  const s = useServer()
  const [a, setA] = useState(() => emptyAddress(domains))
  return (
    <Dialog open onClose={onClose} title={t('Add domain')}>
      <Form
        submit={t('Add')}
        cancel={onClose}
        onSubmit={async () => {
          const r = await api.post('/servers/{serverId}/addresses', { ...at(s), body: addressBody(a) })
          await reload()
          onClose()
          onAdded(r)
        }}
      >
        <AddressFields
          value={a}
          onChange={setA}
          domains={domains}
          hint={t('You see the DNS records in the next step.')}
        />
      </Form>
    </Dialog>
  )
}

/** On the settings page: how the files become a website. */
export function SiteSettings() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/site', at(s))
  const secret = useApi('/servers/{serverId}/site/env', s.can('server.startup.update') ? at(s) : null).data
  return (
    <Panel
      title={t('Website')}
      description={t('Works from the next time you publish. Empty fields are found out automatically.')}
    >
      <Load q={q}>{q.data && secret && <SiteForm key={s.id} d={q.data} env={secret.env} />}</Load>
    </Panel>
  )
}
function SiteForm({ d, env }: { d: Site; env: string }) {
  const s = useServer()
  const from = {
    type: d.type as SiteType,
    version: d.version,
    root: d.root,
    buildCommand: d.buildCommand,
    startCommand: d.startCommand,
    env,
  }
  const [f, setF] = useState(from)
  useEffect(() => setF(from), [JSON.stringify(from)])
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const type = f.type === 'auto' ? d.detected : f.type
  const versions = d.versions[type] ?? []
  const mono = 'font-mono text-sm'
  const again = useAction(async () => {
    const r = await api.post('/servers/{serverId}/site/publish', at(s))
    showJob(r.jobId)
    await reload()
  })
  return (
    <Form
      submit={t('Save')}
      disabled={JSON.stringify(f) === JSON.stringify(from)}
      onSubmit={async () => {
        await api.patch('/servers/{serverId}/site', { ...at(s), body: f })
        await refresh('/servers/{serverId}/site', '/servers/{serverId}/site/env')
        toast(t('Saved.'), { action: { label: t('Publish now'), run: () => void again.run() } })
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Kind of website')} name="type">
          <Select
            value={f.type}
            onChange={(e) => set({ type: e.target.value as SiteType, version: '' })}
            options={Object.entries(siteKinds())
              .filter(
                ([k]) => k === 'auto' || k === f.type || !d.allowed || d.allowed.includes(k as 'static'),
              )
              .map(([value, x]) => ({ value, label: x.name }))}
          />
        </Field>
        {versions.length > 0 && (
          <Field label={t('Version')} name="version">
            <Select
              value={f.version}
              onChange={(e) => set({ version: e.target.value })}
              options={versions.map((v, i) => ({ value: i ? v : '', label: v }))}
            />
          </Field>
        )}
        {type !== 'node' && type !== 'python' && (
          <Field
            label={t('Website folder')}
            name="root"
            hint={t('The folder with the finished pages, for example dist or public.')}
          >
            <Input className={mono} value={f.root} onChange={(e) => set({ root: e.target.value })} />
          </Field>
        )}
        {type !== 'static' && (
          <Field label={t('Build command')} name="buildCommand" optional>
            <Input
              className={mono}
              placeholder={type === 'build' || type === 'node' ? 'npm run build' : ''}
              value={f.buildCommand}
              onChange={(e) => set({ buildCommand: e.target.value })}
            />
          </Field>
        )}
        {(type === 'node' || type === 'python') && (
          <Field
            label={t('Start command')}
            name="startCommand"
            optional
            hint={t('The program has to listen on the port in PORT, which is 8080.')}
          >
            <Input
              className={mono}
              placeholder={type === 'node' ? 'npm run start' : 'python3 -m gunicorn app:app'}
              value={f.startCommand}
              onChange={(e) => set({ startCommand: e.target.value })}
            />
          </Field>
        )}
      </div>
      {type !== 'static' && (
        <Field
          label={t('Environment variables')}
          name="env"
          optional
          hint={t('One per line, like NAME=value. They are stored encrypted.')}
        >
          <Textarea
            rows={4}
            spellCheck={false}
            className={mono}
            value={f.env}
            onChange={(e) => set({ env: e.target.value })}
          />
        </Field>
      )}
    </Form>
  )
}

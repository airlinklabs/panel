import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { CircleAlert, Info, Trash2, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { NumberInput } from '../../app/inputs.tsx'
import { showJob } from '../../app/jobs.tsx'
import { oldPanels as kinds } from '../../app/old-panels.ts'
import { api, type Result, raw, refresh, useApi } from '../../lib/api.ts'
import { issueText } from '../../lib/egg-issues.ts'
import { dateTime, number } from '../../lib/format.ts'
import { msg, t } from '../../lib/i18n.ts'
import {
  Badge,
  Button,
  Checkbox,
  Code,
  clsx,
  codeText,
  confirm,
  Dialog,
  EmptyState,
  Field,
  Form,
  Input,
  Load,
  Menu,
  Note,
  PageHeader,
  Panel,
  PasswordInput,
  Segmented,
  Select,
  useAction,
} from '../../ui/core.tsx'

const States = ({ s }: { s: string }) => (
  <Badge
    tone={
      s === 'succeeded'
        ? 'ok'
        : s === 'failed'
          ? 'bad'
          : s === 'partial'
            ? 'warn'
            : s === 'running'
              ? 'info'
              : 'off'
    }
  >
    {(
      {
        succeeded: t('Done'),
        failed: t('Failed'),
        partial: t('Partly done'),
        running: t('Running'),
      } as Record<string, string>
    )[s] ?? t('Not started')}
  </Badge>
)
export default function Migrations() {
  const q = useApi('/admin/migrations')
  // The first sign-in links here with the panel that was chosen.
  const { connect = '' } = useSearch({ strict: false }) as { connect?: string }
  const [make, setMake] = useState(connect in kinds)
  const act = useAction(async (id: string) => {
    await api.delete('/admin/migrations/{migrationId}', { path: { migrationId: id } })
    await refresh('/admin/migrations')
  })
  return (
    <div>
      <PageHeader
        title={t('Move from another panel')}
        description={t(
          'Takes over accounts, eggs, servers, files, databases, schedules and backups. The old panel is only read.',
        )}
        actions={
          <Button variant="primary" onClick={() => setMake(true)}>
            {t('Connect a panel')}
          </Button>
        }
      />
      <div className="panel">
        <Load
          q={q}
          empty={
            q.data &&
            !q.data.length && (
              <EmptyState
                title={t('Nothing moved yet')}
                hint={t(
                  'Works with Pterodactyl, Pelican and Airlink V1. You see a full preview before anything changes.',
                )}
              />
            )
          }
        >
          <ul className="rows">
            {q.data?.map((m) => (
              <li key={m.id} className="flex items-center gap-4 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <Link className="font-medium hover:underline" to={`/admin/migrations/${m.id}`}>
                    {m.name}
                  </Link>
                  <span className="block text-sm text-dim">
                    {kinds[m.kind]} · {dateTime(m.createdAt)}
                  </span>
                </span>
                <States s={m.status} />
                <Menu
                  label={t('Actions for {name}', { name: m.name })}
                  items={[
                    {
                      label: t('Forget'),
                      danger: true,
                      icon: <Trash2 />,
                      disabled: m.status === 'running',
                      onClick: async () => {
                        if (
                          await confirm({
                            title: t('Forget {name}?', { name: m.name }),
                            body: t(
                              'Airlink deletes the login of the old database. Everything that was moved stays.',
                            ),
                            action: t('Forget'),
                            danger: true,
                          })
                        )
                          void act.run(m.id)
                      },
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        </Load>
      </div>
      {make && <Connect first={connect in kinds ? connect : 'pterodactyl'} onClose={() => setMake(false)} />}
    </div>
  )
}
function Connect({ first, onClose }: { first: string; onClose: () => void }) {
  const go = useNavigate()
  const [kind, setKind] = useState(first)
  const [type, setType] = useState<'mysql' | 'postgres' | 'sqlite'>('mysql')
  const [f, setF] = useState({
    name: '',
    host: '',
    port: 3306,
    user: '',
    password: '',
    database: 'panel',
    appKey: '',
  })
  const [file, setFile] = useState<File | null>(null)
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const v1 = kind === 'airlink-v1'
  const types = v1 ? (['sqlite'] as const) : (['mysql', 'postgres', 'sqlite'] as const)
  const db = v1 ? 'sqlite' : type
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={t('Connect a panel')}
      description={t('Airlink reads the database of the old panel and never writes to it.')}
    >
      <Form
        submit={t('Connect')}
        cancel={onClose}
        disabled={db === 'sqlite' && !file}
        onSubmit={async () => {
          const database =
            db === 'sqlite'
              ? {
                  type: 'sqlite' as const,
                  file: (
                    await raw<{ file: string }>('/admin/migrations/upload', {
                      method: 'POST',
                      body: file,
                      headers: { 'content-type': 'application/octet-stream' },
                    })
                  ).file,
                }
              : {
                  type: db,
                  host: f.host,
                  port: f.port,
                  user: f.user,
                  password: f.password,
                  database: f.database,
                }
          const r = await api.post('/admin/migrations', {
            body: {
              name: f.name || kinds[kind]!,
              source: { kind: kind as 'pelican', database, ...(f.appKey ? { appKey: f.appKey } : {}) },
            },
          })
          await refresh('/admin/migrations')
          void go({ to: `/admin/migrations/${r.id}` })
        }}
      >
        <Segmented
          label={t('Old panel')}
          value={kind}
          onChange={setKind}
          options={Object.entries(kinds).map(([value, label]) => ({ value, label }))}
        />
        {types.length > 1 && (
          <Field label={t('Database')}>
            <Select
              value={type}
              onChange={(e) => {
                const x = e.target.value as 'mysql'
                setType(x)
                set({ port: x === 'mysql' ? 3306 : 5432 })
              }}
              options={[
                { value: 'mysql', label: 'MariaDB / MySQL' },
                { value: 'postgres', label: 'PostgreSQL' },
                { value: 'sqlite', label: 'SQLite' },
              ]}
            />
          </Field>
        )}
        {db === 'sqlite' ? (
          <Field
            label={t('Copy of the database file')}
            hint={
              v1
                ? t('In the folder of Airlink V1: storage/dev.db or prisma/dev.db')
                : t('In the folder of the panel: database/database.sqlite')
            }
          >
            <input type="file" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-[1fr_110px]">
              <Field label={t('Host')} name="host" hint={t('DB_HOST in the .env file of the old panel')}>
                <Input required value={f.host} onChange={(e) => set({ host: e.target.value })} />
              </Field>
              <Field label={t('Port')}>
                <NumberInput min={1} max={65535} value={f.port} onChange={(port) => set({ port })} />
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={t('User')}>
                <Input
                  required
                  autoComplete="off"
                  value={f.user}
                  onChange={(e) => set({ user: e.target.value })}
                />
              </Field>
              <Field label={t('Password')}>
                <PasswordInput
                  autoComplete="off"
                  value={f.password}
                  onChange={(e) => set({ password: e.target.value })}
                />
              </Field>
              <Field label={t('Database')}>
                <Input required value={f.database} onChange={(e) => set({ database: e.target.value })} />
              </Field>
            </div>
            <Note>{t('A user that may only read is enough. In MySQL: GRANT SELECT ON panel.* TO …')}</Note>
          </>
        )}
        {!v1 && (
          <Field
            label="APP_KEY"
            optional
            hint={t(
              'From the .env file of the old panel. Without it, passwords of databases and two-step logins cannot be moved.',
            )}
          >
            <PasswordInput
              autoComplete="off"
              value={f.appKey}
              onChange={(e) => set({ appKey: e.target.value })}
            />
          </Field>
        )}
      </Form>
    </Dialog>
  )
}
const parts: Record<string, string> = {
  users: msg('People'),
  images: msg('Eggs'),
  servers: msg('Servers'),
  databases: msg('Databases'),
  schedules: msg('Schedules'),
  subusers: msg('Shared access'),
  backups: msg('Backups'),
}
const notes: Record<string, string> = {
  user_linked: msg('{email} exists here already and gets the old servers.'),
  username_taken: msg('The name {username} is taken. A number is added.'),
  user_without_password: msg('{username} has no password and needs a new one.'),
  image_note: msg('Egg {image}: {text}'),
  image_invalid: msg('The egg {image} cannot be read ({reason}). Its servers are skipped.'),
  node_offline: msg('The node {node} for {from} is offline.'),
  port_taken: msg('{server}: port {port} is already used here.'),
  server_without_port: msg('{server} has no port and gets none.'),
  files_missing: msg('{server}: the folder {path} does not exist on the node.'),
  import_not_allowed: msg(
    'The node {node} may not read {path}. Add the folder to “allowed_imports” in the configuration of the daemon.',
  ),
  external_id_taken: msg('{server}: the external ID {id} is taken and is left out.'),
  backup_missing: msg('{server}: the file of the backup {backup} is missing.'),
  backup_remote: msg('{server}: the backup {backup} is stored elsewhere and is not moved.'),
  schedule_invalid: msg('{server}: the schedule {schedule} cannot be converted.'),
  stop_servers_first: msg(
    'Stop the servers in the old panel first, so their files do not change while they are copied.',
  ),
  databases_stay: msg('Databases stay on their old host. Airlink takes over their management.'),
  app_key_missing: msg('Without the APP_KEY, passwords of databases and two-step logins are not moved.'),
  database_taken: msg(
    '{server}: the database {database} already belongs to another server here and is not moved.',
  ),
  api_keys_not_moved: msg('API keys are not moved. Create new ones.'),
  mounts_manual: msg('{count} mounts are not moved. Create them again if you need them.'),
}
const blockedText = (b: string) =>
  (
    ({
      not_selected: t('not chosen'),
      node_not_mapped: t('no node chosen'),
      image_invalid: t('egg cannot be read'),
      owner_missing: t('owner is missing'),
      server_exists: t('exists here already'),
      port_taken: t('port is taken'),
      import_not_allowed: t('node may not read its files'),
    }) as Record<string, string>
  )[b] ?? b
type Plan = Result<'/admin/migrations/{migrationId}/preview', 'post'>
interface Target {
  nodeId: string
  volumes: string
  backups: string
  ip: string | null
}
export function MigrationPage() {
  const { migration: id } = useParams({ strict: false }) as { migration: string }
  const p = { path: { migrationId: id } }
  const q = useApi('/admin/migrations/{migrationId}', p, { refetchInterval: 5000 })
  const nodes = useApi('/admin/nodes').data ?? []
  const [plan, setPlan] = useState<Plan | null>(null)
  const [map, setMap] = useState<Record<string, Target>>({})
  const [include, setInclude] = useState({
    files: true,
    backups: true,
    databases: true,
    schedules: true,
    passwords: true,
  })
  const [timezone, setTimezone] = useState('UTC')
  const [only, setOnly] = useState<string[] | null>(null)
  const m = q.data
  const body = () => ({ nodes: map, include, timezone, servers: only })
  const look = useAction(async () => {
    const r = await api.post('/admin/migrations/{migrationId}/preview', { ...p, body: body() })
    setPlan(r)
    if (!Object.keys(map).length)
      setMap(
        Object.fromEntries(
          r.nodes
            .filter(() => nodes.length === 1)
            .map((n) => [n.key, { nodeId: nodes[0]!.id, volumes: n.volumes, backups: n.backups, ip: null }]),
        ),
      )
  })
  const start = useAction(async () => {
    const r = await api.post('/admin/migrations/{migrationId}/start', { ...p, body: body() })
    await refresh('/admin/migrations')
    showJob(r.jobId)
  })
  if (!m) return <Load q={q}>{null}</Load>
  const report = m.report as
    | (Plan & {
        failed?: { server: string; step: string; code: string; message: string }[]
        finishedAt?: string
      })
    | null
  return (
    <div className="grid gap-5">
      <PageHeader
        title={m.name}
        description={kinds[m.kind]}
        actions={
          <>
            <States s={m.status} />
            {m.jobId && <Button onClick={() => showJob(m.jobId!)}>{t('Log')}</Button>}
          </>
        }
      />
      {report?.failed && (
        <Panel title={t('Report')} description={report.finishedAt && dateTime(report.finishedAt)}>
          {report.failed.length ? (
            <ul className="grid gap-1.5">
              {report.failed.map((f, i) => (
                <li key={i}>
                  <span className="font-medium">{f.server}</span>: {codeText(f.code)}{' '}
                  <span className="text-dim">{f.message}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t('Everything that could be moved was moved.')}</p>
          )}
          <Counts c={report.counts} />
          {m.status === 'partial' && (
            <p className="mt-3 text-dim">
              {t('You can start again. What was moved already is not moved twice.')}
            </p>
          )}
        </Panel>
      )}
      <Panel
        title={t('1. Look at the old panel')}
        actions={
          <Button
            variant={plan ? 'default' : 'primary'}
            busy={look.busy}
            disabled={m.status === 'running'}
            onClick={() => look.run()}
          >
            {plan ? t('Check again') : t('Create preview')}
          </Button>
        }
      >
        {!plan ? (
          <p className="text-dim">{t('Shows what would happen. Nothing changes.')}</p>
        ) : (
          <Counts c={plan.counts} />
        )}
      </Panel>
      {plan && (
        <>
          <Panel
            title={t('2. Choose nodes')}
            description={t(
              'Install the Airlink daemon next to the old one, or copy the folders to a new machine first.',
            )}
          >
            <div className="grid gap-4">
              {plan.nodes.map((n) => {
                const x = map[n.key]
                const set = (v: Partial<Target>) =>
                  setMap({
                    ...map,
                    [n.key]: { nodeId: '', volumes: n.volumes, backups: n.backups, ip: null, ...x, ...v },
                  })
                return (
                  <fieldset key={n.key} className="rounded-md border p-4">
                    <legend className="px-1 font-medium">
                      {n.name}{' '}
                      <span className="font-normal text-dim">
                        {n.address}, {t('{n, plural, one {# server} other {# servers}}', { n: n.servers })}
                      </span>
                    </legend>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label={t('New node')}>
                        <Select
                          value={x?.nodeId ?? ''}
                          onChange={(e) => {
                            if (e.target.value) set({ nodeId: e.target.value })
                            else {
                              const { [n.key]: _, ...r } = map
                              setMap(r)
                            }
                          }}
                          options={[
                            { value: '', label: t('Skip these servers') },
                            ...nodes.map((y) => ({ value: y.id, label: y.name })),
                          ]}
                        />
                      </Field>
                      {x && (
                        <>
                          <Field
                            label={t('New IP address')}
                            optional
                            hint={t('Only if it differs from the old one.')}
                          >
                            <Input value={x.ip ?? ''} onChange={(e) => set({ ip: e.target.value || null })} />
                          </Field>
                          <Field label={t('Folder with the servers')}>
                            <Input
                              className="font-mono text-sm"
                              value={x.volumes}
                              onChange={(e) => set({ volumes: e.target.value })}
                            />
                          </Field>
                          <Field label={t('Folder with the backups')}>
                            <Input
                              className="font-mono text-sm"
                              value={x.backups}
                              onChange={(e) => set({ backups: e.target.value })}
                            />
                          </Field>
                        </>
                      )}
                    </div>
                  </fieldset>
                )
              })}
            </div>
          </Panel>
          <Panel title={t('3. Choose what to move')}>
            <div className="grid gap-4">
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                {(
                  [
                    ['files', t('Files')],
                    ['backups', t('Backups')],
                    ['databases', t('Databases')],
                    ['schedules', t('Schedules')],
                    ['passwords', t('Passwords and two-step logins')],
                  ] as const
                ).map(([k, l]) => (
                  <Checkbox
                    key={k}
                    label={l}
                    checked={include[k]}
                    onChange={(e) => setInclude({ ...include, [k]: e.target.checked })}
                  />
                ))}
              </div>
              <Field label={t('Time zone of the old panel')} hint={t('APP_TIMEZONE, for its schedules')}>
                <Input className="w-60!" value={timezone} onChange={(e) => setTimezone(e.target.value)} />
              </Field>
              <div className="max-h-96 overflow-auto rounded-md border">
                <table className="w-full">
                  <thead className="sticky top-0 bg-panel text-sm text-dim">
                    <tr>
                      <th className="w-10 px-3 py-2">
                        <Checkbox
                          label={<span className="sr-only">{t('Select all')}</span>}
                          checked={only === null}
                          onChange={(e) => setOnly(e.target.checked ? null : [])}
                        />
                      </th>
                      {[t('Server'), t('Owner'), t('Files'), ''].map((h, i) => (
                        <th key={i} className="px-3 py-2 text-start font-normal">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="rows">
                    {plan.servers.map((s) => (
                      <tr key={s.key}>
                        <td className="px-3 py-1.5">
                          <Checkbox
                            label={<span className="sr-only">{s.name}</span>}
                            checked={only === null || only.includes(s.key)}
                            onChange={(e) => {
                              const now = only ?? plan.servers.map((y) => y.key)
                              const next = e.target.checked ? [...now, s.key] : now.filter((y) => y !== s.key)
                              setOnly(next.length === plan.servers.length ? null : next)
                            }}
                          />
                        </td>
                        <td className="px-3">{s.name}</td>
                        <td className="px-3">{s.owner}</td>
                        <td className="px-3">
                          {(
                            {
                              dir: t('found'),
                              missing: t('missing'),
                              not_allowed: t('not allowed'),
                            } as Record<string, string>
                          )[s.files] ?? '–'}
                        </td>
                        <td className={clsx('px-3 text-sm', s.blocked && 'text-warn')}>
                          {s.blocked ? blockedText(s.blocked) : t('will be moved')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </Panel>
          <Panel title={t('Notes')}>
            {plan.items.length ? (
              <ul className="grid max-h-80 gap-1.5 overflow-auto">
                {plan.items.map((i, k) => (
                  <li key={k} className="flex items-start gap-2">
                    {i.level === 'error' ? (
                      <CircleAlert aria-label={t('Error')} className="mt-0.5 size-4 flex-none text-bad" />
                    ) : i.level === 'warning' ? (
                      <TriangleAlert
                        aria-label={t('Warning')}
                        className="mt-0.5 size-4 flex-none text-warn"
                      />
                    ) : (
                      <Info aria-label={t('Notice')} className="mt-0.5 size-4 flex-none text-dim" />
                    )}
                    <span>
                      {t(
                        notes[i.code] ?? i.code,
                        i.code === 'image_note'
                          ? {
                              ...i.params,
                              text: issueText({
                                code: String(i.params.note),
                                at: '',
                                detail: String(i.params.detail ?? ''),
                              }),
                            }
                          : i.params,
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-dim">{t('No problems found.')}</p>
            )}
            {plan.items.some((i) => i.code === 'import_not_allowed') && (
              <div className="mt-3">
                <Code>{`allowed_imports = ["${plan.nodes[0]?.volumes}", "${plan.nodes[0]?.backups}"]`}</Code>
              </div>
            )}
          </Panel>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <span className="text-dim">{t('After a change above, check again to see its effect.')}</span>
            <Button
              variant="primary"
              busy={start.busy}
              disabled={m.status === 'running' || !Object.keys(map).length}
              onClick={async () => {
                if (
                  await confirm({
                    title: t('Start moving?'),
                    body: t(
                      'The old panel stays as it is. Servers are created here and stay off until you start them.',
                    ),
                    action: t('Start'),
                  })
                )
                  void start.run()
              }}
            >
              {t('Start moving')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
const Counts = ({ c }: { c: Plan['counts'] }) => (
  <div className="mt-2 overflow-x-auto">
    <table className="w-full">
      <thead className="text-sm text-dim">
        <tr>
          {['', t('Found'), t('New'), t('Already here'), t('Skipped')].map((h, i) => (
            <th key={i} className={clsx('py-1.5 font-normal', i ? 'px-3 text-end' : 'text-start')}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="rows">
        {Object.entries(c).map(([k, x]) => (
          <tr key={k}>
            <td className="py-1.5">{t(parts[k] ?? k)}</td>
            {[x.found, x.create, x.existing, x.skipped].map((n, i) => (
              <td key={i} className="px-3 text-end tabular-nums">
                {number(n)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
)

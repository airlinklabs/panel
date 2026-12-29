import { Cloud, Pencil, Server, Star, Trash2 } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Lines, NumberInput } from '../../app/inputs.tsx'
import { api, type Result, refresh, useApi } from '../../lib/api.ts'
import { bytes } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import {
  Button,
  Checkbox,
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
  PasswordInput,
  Segmented,
  Select,
  Tag,
  Textarea,
  Toggle,
  useAction,
} from '../../ui/core.tsx'

const Row = ({
  name,
  tags,
  detail,
  menu,
}: {
  name: string
  tags?: ReactNode
  detail: ReactNode
  menu: ReactNode
}) => (
  <li className="flex items-center gap-4 px-4 py-2.5">
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2 font-medium">
        {name}
        {tags}
      </div>
      <div className="truncate text-sm text-dim">{detail}</div>
    </div>
    {menu}
  </li>
)
const ask = (name: string, body: string) =>
  confirm({ title: t('Delete {name}?', { name }), body, action: t('Delete'), danger: true })

// ── Backup storage ────────────────────────────────────────────────────────────
type Target = Result<'/admin/backup-targets'>[number]
export function BackupTargets() {
  const q = useApi('/admin/backup-targets')
  const [edit, setEdit] = useState<Target | 's3' | 'sftp' | null>(null)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/backup-targets')
  })
  const p = (id: string) => ({ path: { targetId: id } })
  return (
    <div>
      <PageHeader
        title={t('Backup targets')}
        description={t('Where backups are kept. Files are encrypted on the node before they leave it.')}
        actions={
          <Menu
            trigger={<Button variant="primary">{t('Add storage')}</Button>}
            items={[
              { icon: <Cloud />, label: t('S3 or compatible'), onClick: () => setEdit('s3') },
              { icon: <Server />, label: 'SFTP', onClick: () => setEdit('sftp') },
            ]}
          />
        }
      />
      <div className="panel">
        <Load q={q}>
          <ul className="rows">
            {q.data?.map((x) => {
              const c = x.config as any
              return (
                <Row
                  key={x.id}
                  name={x.name}
                  tags={x.isDefault && <Tag>{t('default')}</Tag>}
                  detail={[
                    x.kind === 'local'
                      ? t('On each node')
                      : x.kind === 's3'
                        ? `${c.bucket} · ${c.endpoint}`
                        : `${c.username}@${c.host}:${c.port ?? 22}`,
                    t('{n, plural, one {# backup} other {# backups}}', { n: x.backups }),
                    bytes(x.size),
                  ].join(' · ')}
                  menu={
                    <Menu
                      label={t('Actions for {name}', { name: x.name })}
                      items={[
                        !x.isDefault && {
                          icon: <Star />,
                          label: t('Make default'),
                          onClick: () =>
                            void act.run(() =>
                              api.patch('/admin/backup-targets/{targetId}', {
                                ...p(x.id),
                                body: { isDefault: true },
                              }),
                            ),
                        },
                        { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(x) },
                        x.kind !== 'local' && {
                          label: t('Delete'),
                          danger: true,
                          icon: <Trash2 />,
                          disabled: x.backups > 0 || x.isDefault,
                          onClick: async () => {
                            if (await ask(x.name, t('The files in the storage are not touched.')))
                              void act.run(() => api.delete('/admin/backup-targets/{targetId}', p(x.id)))
                          },
                        },
                      ]}
                    />
                  }
                />
              )
            })}
          </ul>
        </Load>
      </div>
      {edit && <TargetForm x={edit} onClose={() => setEdit(null)} />}
    </div>
  )
}
function TargetForm({ x, onClose }: { x: Target | 's3' | 'sftp'; onClose: () => void }) {
  const old = typeof x === 'object' ? x : null
  const kind = old ? old.kind : (x as 's3')
  const [name, setName] = useState(old?.name ?? (kind === 's3' ? 'S3' : 'SFTP'))
  const [c, setC] = useState<Record<string, any>>(
    old
      ? { ...(old.config as object) }
      : kind === 's3'
        ? { endpoint: '', region: '', bucket: '', prefix: '', accessKey: '', secretKey: '', pathStyle: true }
        : { host: '', port: 22, username: '', password: '', path: '' },
  )
  const [byKey, setByKey] = useState(!!c.privateKey)
  const f = (k: string) => ({
    value: c[k] ?? '',
    onChange: (e: { target: { value: string } }) => setC({ ...c, [k]: e.target.value }),
  })
  const keep = old ? t('Empty keeps the current one.') : undefined
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={
        old
          ? t('Change {name}', { name: old.name })
          : kind === 's3'
            ? t('Add S3 storage')
            : t('Add SFTP storage')
      }
      description={
        kind === 'local' ? undefined : t('Airlink writes and reads a small test file before it saves.')
      }
    >
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          const config = Object.fromEntries(
            Object.entries(c).filter(
              ([k, v]) => v !== '' || (old && !['password', 'secretKey', 'privateKey'].includes(k)),
            ),
          )
          if (old)
            await api.patch('/admin/backup-targets/{targetId}', {
              path: { targetId: old.id },
              body: { name, ...(kind === 'local' ? {} : { config }) },
            })
          else await api.post('/admin/backup-targets', { body: { name, storage: { kind, config } as any } })
          await refresh('/admin/backup-targets')
          onClose()
        }}
      >
        <Field label={t('Name')} name="name">
          <Input required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {kind === 's3' && (
          <>
            <Field
              label={t('Address')}
              name="endpoint"
              hint={t('For example https://s3.eu-central-1.amazonaws.com')}
            >
              <Input type="url" required {...f('endpoint')} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={t('Bucket')} name="bucket">
                <Input required {...f('bucket')} />
              </Field>
              <Field label={t('Region')} name="region" optional>
                <Input {...f('region')} placeholder="us-east-1" />
              </Field>
              <Field label={t('Folder')} name="prefix" optional>
                <Input {...f('prefix')} />
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('Access key')} name="accessKey">
                <Input required autoComplete="off" {...f('accessKey')} />
              </Field>
              <Field label={t('Secret key')} name="secretKey" hint={keep}>
                <PasswordInput required={!old} autoComplete="off" {...f('secretKey')} />
              </Field>
            </div>
            <Checkbox
              label={t('Bucket name in the path')}
              hint={t('Most self-hosted services such as MinIO or Garage need this.')}
              checked={!!c.pathStyle}
              onChange={(e) => setC({ ...c, pathStyle: e.target.checked })}
            />
          </>
        )}
        {kind === 'sftp' && (
          <>
            <div className="grid gap-4 sm:grid-cols-[1fr_110px]">
              <Field label={t('Host')} name="host">
                <Input required {...f('host')} />
              </Field>
              <Field label={t('Port')}>
                <NumberInput
                  min={1}
                  max={65535}
                  value={c.port ?? 22}
                  onChange={(port) => setC({ ...c, port })}
                />
              </Field>
            </div>
            <Field label={t('User')} name="username">
              <Input required autoComplete="off" {...f('username')} />
            </Field>
            <Checkbox
              label={t('Sign in with a private key')}
              checked={byKey}
              onChange={(e) => {
                setByKey(e.target.checked)
                setC({ ...c, password: '', privateKey: '' })
              }}
            />
            {byKey ? (
              <Field label={t('Private key')} name="privateKey" hint={keep}>
                <Textarea rows={5} className="font-mono text-xs" spellCheck={false} {...f('privateKey')} />
              </Field>
            ) : (
              <Field label={t('Password')} name="password" hint={keep}>
                <PasswordInput autoComplete="off" {...f('password')} />
              </Field>
            )}
            <Field label={t('Folder')} name="path" optional>
              <Input {...f('path')} />
            </Field>
            <Field
              label={t('Host key')}
              name="hostKey"
              optional
              hint={t('Starts with SHA256:. Without it, Airlink trusts the key it sees first.')}
            >
              <Input className="font-mono text-sm" {...f('hostKey')} />
            </Field>
          </>
        )}
      </Form>
    </Dialog>
  )
}

// ── Database hosts ────────────────────────────────────────────────────────────
type Host = Result<'/admin/database-hosts'>[number]
const engines = [
  { value: 'mysql', label: 'MariaDB / MySQL' },
  { value: 'postgres', label: 'PostgreSQL' },
  { value: 'redis', label: 'Redis / Valkey' },
]
export function DatabaseHosts() {
  const q = useApi('/admin/database-hosts')
  const nodes = useApi('/admin/nodes').data ?? []
  const [edit, setEdit] = useState<Partial<Host> | null>(null)
  const act = useAction(async (id: string) => {
    await api.delete('/admin/database-hosts/{hostId}', { path: { hostId: id } })
    await refresh('/admin/database-hosts')
  })
  return (
    <div>
      <PageHeader
        title={t('Database hosts')}
        description={t('Servers can create databases on them.')}
        actions={
          <Button variant="primary" onClick={() => setEdit({})}>
            {t('Add host')}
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
                title={t('No database hosts')}
                hint={t('Connect MariaDB, MySQL, PostgreSQL, Redis or Valkey.')}
              />
            )
          }
        >
          <ul className="rows">
            {q.data?.map((x) => (
              <Row
                key={x.id}
                name={x.name}
                tags={<Tag>{engines.find((e) => e.value === x.engine)?.label}</Tag>}
                detail={[
                  `${x.host}:${x.port}`,
                  t('{n, plural, one {# database} other {# databases}}', { n: x.databases }) +
                    (x.maxDatabases ? ` / ${x.maxDatabases}` : ''),
                  nodes.find((n) => n.id === x.nodeId)?.name,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                menu={
                  <Menu
                    label={t('Actions for {name}', { name: x.name })}
                    items={[
                      { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(x) },
                      {
                        label: t('Delete'),
                        danger: true,
                        icon: <Trash2 />,
                        disabled: x.databases > 0,
                        onClick: async () => {
                          if (await ask(x.name, t('Airlink only forgets the host.'))) void act.run(x.id)
                        },
                      },
                    ]}
                  />
                }
              />
            ))}
          </ul>
        </Load>
      </div>
      {edit && <HostForm x={edit} nodes={nodes} onClose={() => setEdit(null)} />}
    </div>
  )
}
function HostForm({
  x,
  nodes,
  onClose,
}: {
  x: Partial<Host>
  nodes: Result<'/admin/nodes'>
  onClose: () => void
}) {
  const [f, setF] = useState({
    name: x.name ?? '',
    engine: x.engine ?? 'mysql',
    host: x.host ?? '',
    port: x.port ?? 3306,
    publicHost: x.publicHost ?? '',
    username: x.username ?? 'root',
    password: '',
    maxDatabases: x.maxDatabases ?? 0,
    nodeId: x.nodeId ?? '',
  })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={x.id ? t('Change {name}', { name: x.name! }) : t('Add database host')}
      description={t('The login must be allowed to create users and databases. Airlink tests it first.')}
    >
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          const { engine, password, ...r } = f
          const body = {
            ...r,
            publicHost: f.publicHost || null,
            nodeId: f.nodeId || null,
            maxDatabases: f.maxDatabases || null,
          }
          await (x.id
            ? api.patch('/admin/database-hosts/{hostId}', {
                path: { hostId: x.id },
                body: { ...body, ...(password ? { password } : {}) },
              })
            : api.post('/admin/database-hosts', { body: { ...body, engine, password } }))
          await refresh('/admin/database-hosts')
          onClose()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} name="name">
            <Input required autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t('Kind')}>
            <Select
              disabled={!!x.id}
              value={f.engine}
              onChange={(e) => {
                const engine = e.target.value as Host['engine']
                set({
                  engine,
                  port: { mysql: 3306, postgres: 5432, redis: 6379 }[engine],
                  username: { mysql: 'root', postgres: 'postgres', redis: 'default' }[engine],
                })
              }}
              options={engines}
            />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-[1fr_110px]">
          <Field label={t('Host')} name="host" hint={t('As the panel reaches it')}>
            <Input required value={f.host} onChange={(e) => set({ host: e.target.value })} />
          </Field>
          <Field label={t('Port')} name="port">
            <NumberInput min={1} max={65535} value={f.port} onChange={(port) => set({ port })} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('User')} name="username">
            <Input
              required
              autoComplete="off"
              value={f.username}
              onChange={(e) => set({ username: e.target.value })}
            />
          </Field>
          <Field
            label={t('Password')}
            name="password"
            hint={x.id ? t('Empty keeps the current one.') : undefined}
          >
            <PasswordInput
              required={!x.id}
              autoComplete="new-password"
              value={f.password}
              onChange={(e) => set({ password: e.target.value })}
            />
          </Field>
        </div>
        <Field
          label={t('Address for servers')}
          optional
          hint={t('If they reach the host under another address.')}
        >
          <Input value={f.publicHost} onChange={(e) => set({ publicHost: e.target.value })} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Most databases')} hint={t('0 means no limit.')}>
            <NumberInput min={0} value={f.maxDatabases} onChange={(maxDatabases) => set({ maxDatabases })} />
          </Field>
          <Field label={t('Only for servers on')}>
            <Select
              value={f.nodeId}
              onChange={(e) => set({ nodeId: e.target.value })}
              options={[
                { value: '', label: t('Every node') },
                ...nodes.map((n) => ({ value: n.id, label: n.name })),
              ]}
            />
          </Field>
        </div>
      </Form>
    </Dialog>
  )
}

// ── Domains ───────────────────────────────────────────────────────────────────
type Domain = Result<'/admin/domains'>[number]
export function Domains() {
  const q = useApi('/admin/domains')
  const [edit, setEdit] = useState<Partial<Domain> | null>(null)
  const act = useAction(async (id: string) => {
    await api.delete('/admin/domains/{domainId}', { path: { domainId: id } })
    await refresh('/admin/domains')
  })
  return (
    <div>
      <PageHeader
        title={t('Domains')}
        description={t(
          'Servers and websites can get names like shop.example.com. Airlink creates the DNS records.',
        )}
        actions={
          <Button variant="primary" onClick={() => setEdit({})}>
            {t('Connect domain')}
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
                title={t('No domains')}
                hint={t(
                  'Works with domains at Cloudflare, or for websites with a wildcard record at any provider.',
                )}
              />
            )
          }
        >
          <ul className="rows">
            {q.data?.map((x) => (
              <Row
                key={x.id}
                name={x.name}
                tags={!x.enabled && <Tag>{t('off')}</Tag>}
                detail={t('{n, plural, one {# name} other {# names}}', { n: x.names })}
                menu={
                  <Menu
                    label={t('Actions for {name}', { name: x.name })}
                    items={[
                      { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(x) },
                      {
                        label: t('Disconnect'),
                        danger: true,
                        icon: <Trash2 />,
                        onClick: async () => {
                          if (
                            await confirm({
                              title: t('Disconnect {name}?', { name: x.name }),
                              body: t(
                                '{n, plural, =0 {No server uses it.} one {# server loses its name.} other {# servers lose their names.}}',
                                { n: x.names },
                              ),
                              action: t('Disconnect'),
                              danger: true,
                              ...(x.names ? { typed: x.name } : {}),
                            })
                          )
                            void act.run(x.id)
                        },
                      },
                    ]}
                  />
                }
              />
            ))}
          </ul>
        </Load>
      </div>
      {edit && <DomainForm x={edit} onClose={() => setEdit(null)} />}
    </div>
  )
}
function DomainForm({ x, onClose }: { x: Partial<Domain>; onClose: () => void }) {
  const [f, setF] = useState({
    name: x.name ?? '',
    provider: (x.provider ?? 'cloudflare') as string,
    token: '',
    reserved: x.reserved ?? ['www', 'mail', 'panel', 'api', 'admin'],
    perServer: x.perServer ?? 1,
    enabled: x.enabled ?? true,
  })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  return (
    <Dialog open onClose={onClose} title={x.id ? x.name! : t('Connect domain')}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          const { name, token, provider, ...r } = f
          await (x.id
            ? api.patch('/admin/domains/{domainId}', {
                path: { domainId: x.id },
                body: { ...r, ...(token ? { token } : {}) },
              })
            : api.post('/admin/domains', { body: { ...r, name, token, provider: provider as any } }))
          await refresh('/admin/domains')
          onClose()
        }}
      >
        {!x.id && (
          <Field label={t('Domain')} name="name">
            <Input
              required
              autoFocus
              placeholder="play.example.com"
              value={f.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
        )}
        {!x.id && (
          <Segmented
            label={t('DNS')}
            value={f.provider}
            onChange={(provider) => set({ provider })}
            options={[
              { value: 'cloudflare', label: 'Cloudflare' },
              { value: 'manual', label: t('Wildcard record') },
            ]}
          />
        )}
        {f.provider === 'manual' ? (
          <Note>
            {t(
              'Only for websites. Create one record at your provider: *.{name} pointing to this panel. Then every name works at once.',
              { name: f.name || 'example.com' },
            )}
          </Note>
        ) : (
          <Field
            label={t('Cloudflare API token')}
            name="token"
            hint={
              x.id
                ? t('Empty keeps the current one.')
                : t('Needs the permission “Zone, DNS, Edit” for this domain.')
            }
          >
            <PasswordInput
              required={!x.id}
              autoComplete="off"
              value={f.token}
              onChange={(e) => set({ token: e.target.value })}
            />
          </Field>
        )}
        <Field label={t('Names per server')}>
          <NumberInput min={0} value={f.perServer} onChange={(perServer) => set({ perServer })} />
        </Field>
        <Field label={t('Names nobody can take')} hint={t('One per line')}>
          <Lines rows={4} value={f.reserved} onChange={(reserved) => set({ reserved })} />
        </Field>
        <Toggle
          label={t('People can create names')}
          checked={f.enabled}
          onChange={(enabled) => set({ enabled })}
        />
      </Form>
    </Dialog>
  )
}

// ── Mounts ────────────────────────────────────────────────────────────────────
type Mount = Result<'/admin/mounts'>[number]
export function Mounts() {
  const q = useApi('/admin/mounts')
  const [edit, setEdit] = useState<Partial<Mount> | null>(null)
  const act = useAction(async (id: string) => {
    await api.delete('/admin/mounts/{mountId}', { path: { mountId: id } })
    await refresh('/admin/mounts')
  })
  return (
    <div>
      <PageHeader
        title={t('Mounts')}
        description={t('Folders of a node that several servers can use, for example shared maps.')}
        actions={
          <Button variant="primary" onClick={() => setEdit({})}>
            {t('Add mount')}
          </Button>
        }
      />
      <div className="panel">
        <Load q={q} empty={q.data && !q.data.length && <EmptyState title={t('No mounts')} />}>
          <ul className="rows">
            {q.data?.map((x) => (
              <Row
                key={x.id}
                name={x.name}
                tags={x.readOnly ? <Tag>{t('read only')}</Tag> : undefined}
                detail={
                  <>
                    <code className="font-mono">
                      {x.source} → {x.target}
                    </code>{' '}
                    · {t('{n, plural, one {# server} other {# servers}}', { n: x.servers })}
                  </>
                }
                menu={
                  <Menu
                    label={t('Actions for {name}', { name: x.name })}
                    items={[
                      { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(x) },
                      {
                        label: t('Delete'),
                        danger: true,
                        icon: <Trash2 />,
                        onClick: async () => {
                          if (
                            await ask(
                              x.name,
                              t('Servers lose the folder at their next start. The files stay on the node.'),
                            )
                          )
                            void act.run(x.id)
                        },
                      },
                    ]}
                  />
                }
              />
            ))}
          </ul>
        </Load>
      </div>
      {edit && <MountForm x={edit} onClose={() => setEdit(null)} />}
    </div>
  )
}
function MountForm({ x, onClose }: { x: Partial<Mount>; onClose: () => void }) {
  const nodes = useApi('/admin/nodes').data ?? []
  const images = useApi('/admin/images').data ?? []
  const [f, setF] = useState({
    name: x.name ?? '',
    description: x.description ?? '',
    source: x.source ?? '',
    target: x.target ?? '',
    readOnly: x.readOnly ?? true,
    userMountable: x.userMountable ?? false,
    nodes: x.nodes ?? [],
    images: x.images ?? [],
  })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const pick = (k: 'nodes' | 'images', l: { id: string; name: string }[]) => (
    <div className="grid max-h-44 gap-1 overflow-y-auto">
      {l.map((i) => (
        <Checkbox
          key={i.id}
          label={i.name}
          checked={f[k].includes(i.id)}
          onChange={(e) => set({ [k]: e.target.checked ? [...f[k], i.id] : f[k].filter((y) => y !== i.id) })}
        />
      ))}
    </div>
  )
  return (
    <Dialog open wide onClose={onClose} title={x.id ? t('Change {name}', { name: x.name! }) : t('Add mount')}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          await (x.id
            ? api.put('/admin/mounts/{mountId}', { path: { mountId: x.id }, body: f })
            : api.post('/admin/mounts', { body: f }))
          await refresh('/admin/mounts')
          onClose()
        }}
      >
        <Note>
          {t(
            'The folder must also be listed as “allowed_mounts” in the configuration of the daemon. That way the panel alone cannot open the files of a node.',
          )}
        </Note>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} name="name">
            <Input required autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t('Description')} optional>
            <Input value={f.description} onChange={(e) => set({ description: e.target.value })} />
          </Field>
          <Field label={t('Folder on the node')} name="source">
            <Input
              required
              className="font-mono text-sm"
              placeholder="/srv/maps"
              value={f.source}
              onChange={(e) => set({ source: e.target.value })}
            />
          </Field>
          <Field label={t('Folder in the server')} name="target">
            <Input
              required
              className="font-mono text-sm"
              placeholder="/home/container/maps"
              value={f.target}
              onChange={(e) => set({ target: e.target.value })}
            />
          </Field>
        </div>
        <Checkbox
          label={t('Read only')}
          checked={f.readOnly}
          onChange={(e) => set({ readOnly: e.target.checked })}
        />
        <Checkbox
          label={t('Owners can turn it on themselves')}
          checked={f.userMountable}
          onChange={(e) => set({ userMountable: e.target.checked })}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <fieldset>
            <legend className="mb-1 font-medium">{t('Nodes')}</legend>
            <p className="mb-2 text-sm text-dim">{t('None chosen means all.')}</p>
            {pick('nodes', nodes)}
          </fieldset>
          <fieldset>
            <legend className="mb-1 font-medium">{t('Eggs')}</legend>
            <p className="mb-2 text-sm text-dim">{t('None chosen means all.')}</p>
            {pick('images', images)}
          </fieldset>
        </div>
      </Form>
    </Dialog>
  )
}

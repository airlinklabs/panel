import { useNavigate, useParams } from '@tanstack/react-router'
import { Ban, CircleCheck, Copy, Eye, KeyRound, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Avatar } from '../../app/avatar.tsx'
import { NumberInput, ServerPicker, SizeInput, type UserRow } from '../../app/inputs.tsx'
import { Permissions } from '../../app/permissions.tsx'
import { useCan, useMe } from '../../app/session.tsx'
import { api, type Result, refresh, useApi, usePages } from '../../lib/api.ts'
import { ago, dateTime } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { go as leave } from '../../lib/place.ts'
import {
  Badge,
  Button,
  Code,
  confirm,
  Definition,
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
  PasswordInput,
  Select,
  Sensitive,
  Tag,
  toast,
  useAction,
  useDebounced,
} from '../../ui/core.tsx'

type Quota = UserRow['quota']
const noQuota: Quota = { servers: 0, memory: 0, disk: 0, cpu: 0, backups: 0, databases: 0, allocations: 1 }
export function QuotaFields({ value: v, onChange }: { value: Quota; onChange: (q: Quota) => void }) {
  const n = (k: keyof Quota, l: string) => (
    <Field label={l}>
      <NumberInput min={0} value={v[k]} onChange={(x) => onChange({ ...v, [k]: x })} />
    </Field>
  )
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {n('servers', t('Servers'))}
      <Field label={t('Memory in total')}>
        <SizeInput value={v.memory} onChange={(memory) => onChange({ ...v, memory })} />
      </Field>
      <Field label={t('Disk in total')}>
        <SizeInput value={v.disk} onChange={(disk) => onChange({ ...v, disk })} />
      </Field>
      {n('cpu', t('CPU in percent'))}
      {n('backups', t('Backups per server'))}
      {n('databases', t('Databases per server'))}
      {n('allocations', t('Ports per server'))}
    </div>
  )
}
export function Users() {
  const can = useCan()
  const [search, setSearch] = useState('')
  const [role, setRole] = useState('')
  const roles = useApi('/admin/roles', can('admin.roles.read') ? {} : null).data ?? []
  const q = usePages('/admin/users', {
    query: { search: useDebounced(search), limit: 50, ...(role ? { roleId: role } : {}) } as any,
  })
  const l = q.items as UserRow[]
  const [make, setMake] = useState<'create' | 'invite' | null>(null)
  const manage = can('admin.users.manage')
  return (
    <>
      <PageHeader
        title={t('Users')}
        actions={
          manage && (
            <>
              <Button onClick={() => setMake('invite')}>{t('Invite')}</Button>
              <Button variant="primary" onClick={() => setMake('create')}>
                {t('Create user')}
              </Button>
            </>
          )
        }
      />
      <div className="mb-3 flex flex-wrap gap-3">
        <Input
          type="search"
          className="w-64! max-sm:w-full!"
          aria-label={t('Search')}
          placeholder={t('Name or email')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {roles.length > 0 && (
          <Select
            aria-label={t('Role')}
            className="w-44"
            value={role}
            onChange={(e) => setRole(e.target.value)}
            options={[
              { value: '', label: t('Every role') },
              ...roles.map((r) => ({ value: r.id, label: r.name })),
            ]}
          />
        )}
      </div>
      <div className="panel">
        <Load q={q} rows={8} empty={!l.length && <EmptyState title={t('Nobody found')} />}>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b text-sm text-dim">
                <tr>
                  {[t('Name'), t('Email'), t('Roles'), t('Servers'), t('Last seen')].map((x) => (
                    <th key={x} className="px-4 py-2 text-start font-normal">
                      {x}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="rows">
                {l.map((u) => (
                  <tr key={u.id}>
                    <td className="flex items-center gap-2 px-4 py-1.5">
                      <Avatar id={u.id} />
                      <LinkButton
                        variant="ghost"
                        size="sm"
                        className="px-1.5! font-medium!"
                        to={`/admin/users/${u.id}`}
                      >
                        {u.username}
                      </LinkButton>
                      {u.suspended && <Badge tone="bad">{t('Suspended')}</Badge>}
                    </td>
                    <td className="px-4">
                      <Sensitive>{u.email}</Sensitive>
                    </td>
                    <td className="px-4">
                      <span className="flex flex-wrap gap-1">
                        {u.roles.map((r, i) => (
                          <Tag key={i}>{r.name}</Tag>
                        ))}
                      </span>
                    </td>
                    <td className="px-4 tabular-nums">{u.servers}</td>
                    <td className="px-4 whitespace-nowrap text-dim">
                      {u.lastSeenAt ? ago(u.lastSeenAt) : t('never')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <More q={q} />
        </Load>
      </div>
      {make === 'create' && <Create onClose={() => setMake(null)} />}
      {make === 'invite' && <Invite roles={roles} onClose={() => setMake(null)} />}
    </>
  )
}
function Create({ onClose }: { onClose: () => void }) {
  const go = useNavigate()
  const [f, setF] = useState({ username: '', email: '', password: '', sendInvite: true })
  const [quota, setQuota] = useState(noQuota)
  const [link, setLink] = useState<{ id: string; url: string } | null>(null)
  if (link)
    return (
      <Dialog open onClose={onClose} title={t('Account created')}>
        <p className="mb-3">
          {t('Email is not set up, so send this link yourself. It lets the person choose a password.')}
        </p>
        <Code>{link.url}</Code>
        <Button className="mt-4" onClick={() => void go({ to: `/admin/users/${link.id}` })}>
          {t('Open account')}
        </Button>
      </Dialog>
    )
  return (
    <Dialog open wide onClose={onClose} title={t('Create user')}>
      <Form
        submit={t('Create')}
        cancel={onClose}
        onSubmit={async () => {
          const r = await api.post('/admin/users', {
            body: {
              username: f.username,
              email: f.email,
              ...(f.password ? { password: f.password } : {}),
              sendInvite: f.sendInvite,
              quota,
            },
          })
          await refresh('/admin/users')
          if (r.setPasswordLink) setLink({ id: r.id, url: r.setPasswordLink })
          else void go({ to: `/admin/users/${r.id}` })
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Username')} name="username">
            <Input
              required
              autoFocus
              autoComplete="off"
              value={f.username}
              onChange={(e) => setF({ ...f, username: e.target.value })}
            />
          </Field>
          <Field label={t('Email')} name="email">
            <Input
              type="email"
              required
              autoComplete="off"
              value={f.email}
              onChange={(e) => setF({ ...f, email: e.target.value })}
            />
          </Field>
        </div>
        <Field
          label={t('Password')}
          name="password"
          optional
          hint={t('Without one, the person chooses it through a link.')}
        >
          <PasswordInput
            autoComplete="new-password"
            value={f.password}
            onChange={(e) => setF({ ...f, password: e.target.value })}
          />
        </Field>
        <details>
          <summary className="text-dim">{t('What they may create themselves')}</summary>
          <div className="mt-3">
            <QuotaFields value={quota} onChange={setQuota} />
          </div>
        </details>
      </Form>
    </Dialog>
  )
}
function Invite({ roles, onClose }: { roles: Result<'/admin/roles'>; onClose: () => void }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState('')
  const [r, setR] = useState<{ link: string; mailed: boolean } | null>(null)
  if (r)
    return (
      <Dialog open onClose={onClose} title={t('Invitation created')}>
        <p className="mb-3">
          {r.mailed
            ? t('It was sent by email. You can also share this link:')
            : t('Email is not set up, so send this link yourself:')}
        </p>
        <Code>{r.link}</Code>
      </Dialog>
    )
  return (
    <Dialog open onClose={onClose} title={t('Invite someone')}>
      <Form
        submit={t('Invite')}
        cancel={onClose}
        onSubmit={async () =>
          setR(await api.post('/admin/users/invite', { body: { email, ...(role ? { roleId: role } : {}) } }))
        }
      >
        <Field label={t('Email')} name="email">
          <Input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        {roles.length > 0 && (
          <Field label={t('Role')} hint={t('Only for people who help to run this panel.')}>
            <Select
              value={role}
              onChange={(e) => setRole(e.target.value)}
              options={[
                { value: '', label: t('None') },
                ...roles.map((x) => ({ value: x.id, label: x.name })),
              ]}
            />
          </Field>
        )}
      </Form>
    </Dialog>
  )
}
export function UserPage() {
  const { user: id } = useParams({ strict: false }) as { user: string }
  const p = { path: { userId: id } }
  const q = useApi('/admin/users/{userId}', p)
  const me = useMe()
  const can = useCan()
  const go = useNavigate()
  const u = q.data
  const [edit, setEdit] = useState(false)
  const [suspend, setSuspend] = useState(false)
  const [roles, setRoles] = useState(false)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/users')
  })
  if (!u) return <Load q={q}>{null}</Load>
  const manage = can('admin.users.manage')
  const self = me.id === u.id
  return (
    <div>
      <PageHeader
        title={u.username}
        icon={<Avatar id={u.id} className="size-11" />}
        description={<Sensitive>{u.email}</Sensitive>}
        actions={
          <>
            {u.suspended && <Badge tone="bad">{t('Suspended')}</Badge>}
            {manage && <Button onClick={() => setEdit(true)}>{t('Change')}</Button>}
            {manage && !self && (
              <Menu
                items={[
                  can('admin.users.impersonate') && {
                    icon: <Eye />,
                    label: t('View the panel as {name}', { name: u.username }),
                    onClick: async () => {
                      if (
                        await confirm({
                          title: t('View the panel as {name}?', { name: u.username }),
                          body: t('Everything you do is recorded with your name.'),
                          action: t('Continue'),
                        })
                      )
                        void act.run(async () => {
                          await api.post('/admin/users/{userId}/impersonate', p)
                          leave('/')
                        })
                    },
                  },
                  u.twoFactor && {
                    icon: <KeyRound />,
                    label: t('Turn off two-step login'),
                    onClick: async () => {
                      if (
                        await confirm({
                          title: t('Turn off two-step login?'),
                          body: t('Only do this if you are sure who is asking.'),
                          action: t('Turn off'),
                          danger: true,
                        })
                      )
                        void act.run(() =>
                          api.patch('/admin/users/{userId}', { ...p, body: { disableTwoFactor: true } }),
                        )
                    },
                  },
                  u.suspended
                    ? {
                        icon: <CircleCheck />,
                        label: t('Lift suspension'),
                        onClick: () => void act.run(() => api.post('/admin/users/{userId}/unsuspend', p)),
                      }
                    : { icon: <Ban />, label: t('Suspend'), onClick: () => setSuspend(true) },
                  '-',
                  {
                    label: t('Delete account'),
                    danger: true,
                    icon: <Trash2 />,
                    disabled: u.servers > 0,
                    onClick: async () => {
                      if (
                        await confirm({
                          title: t('Delete {name}?', { name: u.username }),
                          body: t('This cannot be undone.'),
                          action: t('Delete'),
                          danger: true,
                          typed: u.username,
                        })
                      )
                        void act.run(async () => {
                          await api.delete('/admin/users/{userId}', p)
                          void go({ to: '/admin/users' })
                        })
                    },
                  },
                ]}
              />
            )}
          </>
        }
      />
      {u.suspended && (
        <div className="mb-4">
          <Note kind="bad" title={t('Suspended since {date}', { date: dateTime(u.suspended.at) })}>
            {u.suspended.reason || t('No reason given.')}
          </Note>
        </div>
      )}
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title={t('Account')}>
          <Definition
            items={[
              [t('Email'), <span key="e">{u.emailVerified ? t('confirmed') : t('not confirmed')}</span>],
              [t('Two-step login'), u.twoFactor ? t('On') : t('Off')],
              [t('Created'), dateTime(u.createdAt)],
              [t('Last seen'), u.lastSeenAt ? ago(u.lastSeenAt) : t('never')],
              [
                t('Servers'),
                <LinkButton
                  key="s"
                  size="sm"
                  variant="ghost"
                  className="-me-2"
                  to={`/admin/servers?owner=${u.id}`}
                >
                  {u.servers}
                </LinkButton>,
              ],
            ]}
          />
        </Panel>
        <Panel
          title={t('Roles')}
          description={t('What this person may do in the administration.')}
          actions={can('admin.roles.manage') && <Button onClick={() => setRoles(true)}>{t('Change')}</Button>}
        >
          {u.roles.length ? (
            <ul className="flex flex-wrap gap-2">
              {u.roles.map((r, i) => (
                <li key={i}>
                  <Tag>
                    {r.name}
                    {r.scopeType !== 'all' &&
                      ` (${{ node: t('one node'), location: t('one location'), server: t('one server') }[r.scopeType] ?? r.scopeType})`}
                  </Tag>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-dim">{t('None. This is a normal account.')}</p>
          )}
        </Panel>
        <Panel
          flush
          title={t('Signed in on')}
          actions={
            manage &&
            u.sessions.length > 0 && (
              <Button
                busy={act.busy}
                onClick={() => act.run(() => api.delete('/admin/users/{userId}/sessions', p))}
              >
                {t('Sign out everywhere')}
              </Button>
            )
          }
        >
          {u.sessions.length ? (
            <ul className="rows">
              {u.sessions.map((s) => (
                <li key={s.id} className="flex justify-between gap-4 px-4 py-2">
                  <span>
                    {s.device}
                    <span className="block text-sm text-dim">
                      <Sensitive>{s.ip ?? ''}</Sensitive>
                    </span>
                  </span>
                  <span className="text-sm text-dim">{ago(s.lastUsedAt)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-4 text-dim">{t('Nowhere')}</p>
          )}
        </Panel>
        <Panel title={t('More')}>
          <div className="flex flex-wrap gap-2">
            {can('admin.audit.read') && (
              <LinkButton to={`/admin/audit?actor=${u.id}`}>{t('Activity')}</LinkButton>
            )}
            {can('admin.tickets.read') && (
              <LinkButton to={`/admin/tickets?search=${encodeURIComponent(u.username)}`}>
                {t('Tickets')}
              </LinkButton>
            )}
          </div>
        </Panel>
      </div>
      {edit && <Edit u={u} onClose={() => setEdit(false)} />}
      {suspend && <Suspend u={u} onClose={() => setSuspend(false)} />}
      {roles && <UserRoles u={u} onClose={() => setRoles(false)} />}
    </div>
  )
}
type U = Result<'/admin/users/{userId}'>
function Edit({ u, onClose }: { u: U; onClose: () => void }) {
  const [f, setF] = useState({ username: u.username, email: u.email, password: '' })
  const [quota, setQuota] = useState(u.quota)
  return (
    <Dialog open wide onClose={onClose} title={t('Change {name}', { name: u.username })}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          await api.patch('/admin/users/{userId}', {
            path: { userId: u.id },
            body: {
              ...(f.username !== u.username ? { username: f.username } : {}),
              ...(f.email !== u.email ? { email: f.email } : {}),
              ...(f.password ? { password: f.password } : {}),
              quota,
            },
          })
          await refresh('/admin/users')
          toast(t('Saved.'))
          onClose()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Username')} name="username">
            <Input required value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />
          </Field>
          <Field label={t('Email')} name="email">
            <Input
              type="email"
              required
              value={f.email}
              onChange={(e) => setF({ ...f, email: e.target.value })}
            />
          </Field>
        </div>
        <Field
          label={t('New password')}
          name="password"
          optional
          hint={t('Signs the person out everywhere.')}
        >
          <PasswordInput
            autoComplete="new-password"
            value={f.password}
            onChange={(e) => setF({ ...f, password: e.target.value })}
          />
        </Field>
        <fieldset>
          <legend className="mb-1 font-medium">{t('What they may create themselves')}</legend>
          <p className="mb-3 text-sm text-dim">
            {t('0 servers means they cannot create any. For the rest, 0 means no limit.')}
          </p>
          <QuotaFields value={quota} onChange={setQuota} />
        </fieldset>
      </Form>
    </Dialog>
  )
}
function Suspend({ u, onClose }: { u: U; onClose: () => void }) {
  const [reason, setReason] = useState('')
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Suspend {name}', { name: u.username })}
      description={t('The person is signed out and cannot sign in. Their servers keep running.')}
    >
      <Form
        danger
        submit={t('Suspend')}
        cancel={onClose}
        onSubmit={async () => {
          await api.post('/admin/users/{userId}/suspend', { path: { userId: u.id }, body: { reason } })
          await refresh('/admin/users')
          onClose()
        }}
      >
        <Field label={t('Reason')} optional hint={t('The person can read it.')}>
          <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </Form>
    </Dialog>
  )
}
interface Grant {
  roleId: string
  scopeType: 'all' | 'node' | 'location' | 'server'
  scopeId: string | null
}
function UserRoles({ u, onClose }: { u: U; onClose: () => void }) {
  const all = useApi('/admin/roles').data ?? []
  const nodes = useApi('/admin/nodes').data ?? []
  const places = useApi('/admin/locations').data ?? []
  const [l, setL] = useState<Grant[]>(
    u.roles.map((r) => ({ roleId: r.id, scopeType: r.scopeType as 'all', scopeId: r.scopeId })),
  )
  const set = (i: number, p: Partial<Grant>) => setL(l.map((x, k) => (k === i ? { ...x, ...p } : x)))
  return (
    <Dialog open wide onClose={onClose} title={t('Roles of {name}', { name: u.username })}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        disabled={l.some((x) => x.scopeType !== 'all' && !x.scopeId)}
        onSubmit={async () => {
          await api.put('/admin/users/{userId}/roles', { path: { userId: u.id }, body: { roles: l } })
          await refresh('/admin/users', '/admin/roles')
          onClose()
        }}
      >
        {l.map((g, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <Select
              aria-label={t('Role')}
              className="w-44"
              value={g.roleId}
              onChange={(e) => set(i, { roleId: e.target.value })}
              options={all.map((r) => ({ value: r.id, label: r.name }))}
            />
            <Select
              aria-label={t('Where')}
              className="w-40"
              value={g.scopeType}
              onChange={(e) => set(i, { scopeType: e.target.value as 'all', scopeId: null })}
              options={[
                { value: 'all', label: t('Everywhere') },
                { value: 'location', label: t('Only a location') },
                { value: 'node', label: t('Only a node') },
                { value: 'server', label: t('Only a server') },
              ]}
            />
            {(g.scopeType === 'node' || g.scopeType === 'location') && (
              <Select
                aria-label={t('Which one')}
                className="w-44"
                value={g.scopeId ?? ''}
                onChange={(e) => set(i, { scopeId: e.target.value })}
                options={[
                  { value: '', label: t('Choose…') },
                  ...(g.scopeType === 'node' ? nodes : places).map((n) => ({ value: n.id, label: n.name })),
                ]}
              />
            )}
            {g.scopeType === 'server' && (
              <div className="w-56">
                <ServerPicker
                  all
                  value={g.scopeId ? { id: g.scopeId, name: g.scopeId.slice(0, 8) } : null}
                  onChange={(s) => set(i, { scopeId: s?.id ?? null })}
                />
              </div>
            )}
            <IconButton
              label={t('Remove')}
              icon={<Trash2 className="size-4" />}
              onClick={() => setL(l.filter((_, k) => k !== i))}
            />
          </div>
        ))}
        {!l.length && <p className="text-dim">{t('No roles')}</p>}
        <Button
          className="justify-self-start"
          disabled={!all.length}
          onClick={() => setL([...l, { roleId: all[0]!.id, scopeType: 'all', scopeId: null }])}
        >
          {t('Add role')}
        </Button>
      </Form>
    </Dialog>
  )
}

type Role = Result<'/admin/roles'>[number]
export function Roles() {
  const can = useCan()
  const q = useApi('/admin/roles')
  const [edit, setEdit] = useState<Partial<Role> | null>(null)
  const manage = can('admin.roles.manage')
  const act = useAction(async (id: string) => {
    await api.delete('/admin/roles/{roleId}', { path: { roleId: id } })
    await refresh('/admin/roles')
  })
  return (
    <div>
      <PageHeader
        title={t('Roles')}
        description={t(
          'For people who help to run this panel. Owners share single servers on the page of the server.',
        )}
        actions={
          manage && (
            <Button variant="primary" onClick={() => setEdit({ permissions: [] })}>
              {t('Create role')}
            </Button>
          )
        }
      />
      <div className="panel">
        <Load q={q}>
          <ul className="rows">
            {q.data?.map((r) => (
              <li key={r.id} className="flex items-center gap-4 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-medium">
                    {r.name}
                    {r.system && <Tag>{t('built in')}</Tag>}
                  </span>
                  <span className="text-sm text-dim">
                    {[
                      t('{n, plural, one {# person} other {# people}}', { n: r.users }),
                      r.system
                        ? t('may do everything')
                        : t('{n, plural, one {# permission} other {# permissions}}', {
                            n: r.permissions.length,
                          }),
                      r.description,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                {manage && !r.system && (
                  <Menu
                    label={t('Actions for {name}', { name: r.name })}
                    items={[
                      { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(r) },
                      {
                        icon: <Copy />,
                        label: t('Copy'),
                        onClick: () =>
                          setEdit({
                            name: `${r.name} 2`,
                            permissions: r.permissions,
                            description: r.description,
                          }),
                      },
                      {
                        label: t('Delete'),
                        danger: true,
                        icon: <Trash2 />,
                        onClick: async () => {
                          if (
                            await confirm({
                              title: t('Delete {name}?', { name: r.name }),
                              body: t(
                                '{n, plural, =0 {Nobody has it.} one {# person loses it.} other {# people lose it.}}',
                                { n: r.users },
                              ),
                              action: t('Delete'),
                              danger: true,
                            })
                          )
                            void act.run(r.id)
                        },
                      },
                    ]}
                  />
                )}
              </li>
            ))}
          </ul>
        </Load>
      </div>
      {edit && <RoleForm r={edit} onClose={() => setEdit(null)} />}
    </div>
  )
}
function RoleForm({ r, onClose }: { r: Partial<Role>; onClose: () => void }) {
  const { grantable } = useMe()
  const [name, setName] = useState(r.name ?? '')
  const [description, setDescription] = useState(r.description ?? '')
  const [permissions, setPermissions] = useState(r.permissions ?? [])
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={r.id ? t('Change {name}', { name: r.name! }) : t('Create role')}
    >
      <Form
        submit={t('Save')}
        cancel={onClose}
        disabled={!permissions.length}
        onSubmit={async () => {
          const body = { name, description, permissions }
          await (r.id
            ? api.patch('/admin/roles/{roleId}', { path: { roleId: r.id }, body })
            : api.post('/admin/roles', { body }))
          await refresh('/admin/roles')
          onClose()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} name="name">
            <Input required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('Description')} optional>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </div>
        <Permissions
          scope="both"
          value={permissions}
          onChange={setPermissions}
          allowed={(p) => grantable.includes(p)}
        />
      </Form>
    </Dialog>
  )
}

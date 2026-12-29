import { useNavigate, useParams } from '@tanstack/react-router'
import { Check, MessageSquareText, Paperclip, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Avatar } from '../app/avatar.tsx'
import { Markdown } from '../app/markdown.tsx'
import { Permissions, permissionName } from '../app/permissions.tsx'
import { useCan, useMe } from '../app/session.tsx'
import { pickFiles } from '../app/uploads.tsx'
import { api, type Item, type Result, refresh, useApi, usePages } from '../lib/api.ts'
import { ago, bytes, dateTime } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { refreshSoon, useLive } from '../lib/live.ts'
import { place } from '../lib/place.ts'
import {
  Badge,
  Button,
  Checkbox,
  clsx,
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
  Segmented,
  Select,
  Tag,
  Textarea,
  type Tone,
  toast,
  useAction,
  useDebounced,
} from '../ui/core.tsx'

type Row = Item<Result<'/tickets'>>
type Attachment = { name: string; mime: string; data: string; size: number }
const states = (): Record<string, [Tone, string]> => ({
  open: ['info', t('Open##state')],
  answered: ['ok', t('Answered')],
  waiting: ['warn', t('Waiting for support')],
  closed: ['off', t('Closed')],
})
const State = ({ s }: { s: string }) => {
  const [tone, x] = states()[s] ?? ['off', s]
  return <Badge tone={tone}>{x}</Badge>
}
const priorities = () => [
  { value: 'low', label: t('Low') },
  { value: 'normal', label: t('Normal') },
  { value: 'high', label: t('High') },
  { value: 'urgent', label: t('Urgent') },
]
const Priority = ({ p }: { p: string }) =>
  p === 'high' || p === 'urgent' ? <Tag>{priorities().find((x) => x.value === p)!.label}</Tag> : null
function List({ q, staff }: { q: ReturnType<typeof usePages<'/tickets'>>; staff?: boolean }) {
  return (
    <div className="panel">
      <Load
        q={q}
        rows={6}
        empty={
          !q.items.length && (
            <EmptyState
              title={t('No tickets')}
              hint={staff ? undefined : t('Write to support when something does not work.')}
            />
          )
        }
      >
        <ul className="rows">
          {(q.items as Row[]).map((x) => (
            <li key={x.id}>
              <LinkButton
                variant="ghost"
                to={`/tickets/${x.id}`}
                className="h-auto! w-full justify-start! gap-4! rounded-none! px-4! py-2.5! text-start"
              >
                <span className="w-12 flex-none text-sm text-dim">#{x.number}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-medium">
                    <span className="truncate">{x.subject}</span>
                    <Priority p={x.priority} />
                  </span>
                  <span className="block truncate text-sm font-normal text-dim">
                    {[
                      staff && x.user.username,
                      x.category?.name,
                      x.server?.name,
                      staff && x.assignee && t('assigned to {name}', { name: x.assignee.username }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <State s={x.status} />
                <span className="w-24 text-end text-sm font-normal text-dim max-sm:hidden">
                  {ago(x.updatedAt)}
                </span>
              </LinkButton>
            </li>
          ))}
        </ul>
        <More q={q} />
      </Load>
    </div>
  )
}
/** People who answer tickets see the ones of everybody here, and can switch to their own. */
export function Tickets() {
  const staff = useCan()('admin.tickets.read')
  const [own, setOwn] = useState(false)
  const tabs = staff && (
    <div className="mb-3">
      <Segmented
        label={t('Tickets')}
        value={own ? 'own' : 'all'}
        onChange={(v) => setOwn(v === 'own')}
        options={[
          { value: 'all', label: t('All tickets') },
          { value: 'own', label: t('Written by me') },
        ]}
      />
    </div>
  )
  return staff && !own ? <AdminTickets title={t('Support')} tabs={tabs} /> : <OwnTickets tabs={tabs} />
}
function OwnTickets({ tabs }: { tabs: ReactNode }) {
  const q = usePages('/tickets', { query: { limit: 30 } as any })
  const [make, setMake] = useState(false)
  return (
    <>
      <PageHeader
        title={t('Support')}
        actions={
          <Button variant="primary" onClick={() => setMake(true)}>
            {t('New ticket')}
          </Button>
        }
      />
      {tabs}
      <List q={q} />
      {make && <NewTicket onClose={() => setMake(false)} />}
    </>
  )
}
export function AdminTickets({ title, tabs }: { title?: string; tabs?: ReactNode }) {
  const can = useCan()
  const [status, setStatus] = useState('')
  const [who, setWho] = useState<'' | 'me' | 'none'>('')
  const [search, setSearch] = useState(() => new URLSearchParams(place.search).get('search') ?? '')
  const [setup, setSetup] = useState(false)
  const q = usePages('/tickets', {
    query: { scope: 'all', limit: 40, status, assignee: who, search: useDebounced(search) } as any,
  })
  return (
    <>
      <PageHeader
        title={title ?? t('Tickets')}
        actions={
          can('admin.tickets.manage') && (
            <Button onClick={() => setSetup(true)}>{t('Categories and replies')}</Button>
          )
        }
      />
      {tabs}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input
          type="search"
          className="w-60! max-sm:w-full!"
          aria-label={t('Search')}
          placeholder={t('Number, subject or person')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Select
          aria-label={t('Status')}
          className="w-48"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={[
            { value: '', label: t('Every status') },
            ...Object.entries(states()).map(([value, [, label]]) => ({ value, label })),
          ]}
        />
        <Segmented
          label={t('Assigned to')}
          value={who}
          onChange={setWho}
          options={[
            { value: '', label: t('All') },
            { value: 'me', label: t('Mine') },
            { value: 'none', label: t('Nobody') },
          ]}
        />
      </div>
      <List q={q} staff />
      {setup && <Setup onClose={() => setSetup(false)} />}
    </>
  )
}
function Setup({ onClose }: { onClose: () => void }) {
  const cats = useApi('/tickets/categories')
  const canned = useApi('/admin/tickets/replies')
  return (
    <Dialog open wide onClose={onClose} title={t('Categories and replies')}>
      <Load q={cats}>
        <Load q={canned}>
          {cats.data && canned.data && <SetupForm c={cats.data} r={canned.data} onClose={onClose} />}
        </Load>
      </Load>
    </Dialog>
  )
}
function SetupForm({
  c,
  r,
  onClose,
}: {
  c: Result<'/tickets/categories'>
  r: Result<'/admin/tickets/replies'>
  onClose: () => void
}) {
  const [cats, setCats] = useState(
    c.map((x) => ({ id: x.id as string | undefined, name: x.name, description: x.description })),
  )
  const [replies, setReplies] = useState(r.map((x) => ({ name: x.name, body: x.body })))
  const put = <T,>(l: T[], i: number, p: Partial<T>) => l.map((x, k) => (k === i ? { ...x, ...p } : x))
  return (
    <Form
      submit={t('Save')}
      cancel={onClose}
      onSubmit={async () => {
        await api.put('/admin/tickets/categories', {
          body: {
            categories: cats.map((x, position) => ({
              ...(x.id ? { id: x.id } : {}),
              name: x.name,
              description: x.description,
              position,
            })),
          },
        })
        await api.put('/admin/tickets/replies', { body: { replies } })
        await refresh('/tickets/categories', '/admin/tickets/replies')
        onClose()
      }}
    >
      <section className="grid gap-2">
        <h3>{t('Categories')}</h3>
        {cats.map((x, i) => (
          <div key={i} className="flex gap-2">
            <Input
              aria-label={t('Name')}
              required
              placeholder={t('Name')}
              value={x.name}
              onChange={(e) => setCats(put(cats, i, { name: e.target.value }))}
            />
            <Input
              aria-label={t('Description')}
              placeholder={t('Description')}
              value={x.description}
              onChange={(e) => setCats(put(cats, i, { description: e.target.value }))}
            />
            <IconButton
              label={t('Remove')}
              icon={<X className="size-4" />}
              onClick={() => setCats(cats.filter((_, k) => k !== i))}
            />
          </div>
        ))}
        <Button
          size="sm"
          className="justify-self-start"
          onClick={() => setCats([...cats, { id: undefined, name: '', description: '' }])}
        >
          {t('Add category')}
        </Button>
      </section>
      <section className="grid gap-2">
        <h3>{t('Saved replies')}</h3>
        {replies.map((x, i) => (
          <div key={i} className="flex items-start gap-2">
            <div className="grid flex-1 gap-2">
              <Input
                aria-label={t('Name')}
                required
                placeholder={t('Name')}
                value={x.name}
                onChange={(e) => setReplies(put(replies, i, { name: e.target.value }))}
              />
              <Textarea
                aria-label={t('Text')}
                required
                rows={3}
                value={x.body}
                onChange={(e) => setReplies(put(replies, i, { body: e.target.value }))}
              />
            </div>
            <IconButton
              label={t('Remove')}
              icon={<X className="size-4" />}
              onClick={() => setReplies(replies.filter((_, k) => k !== i))}
            />
          </div>
        ))}
        <Button
          size="sm"
          className="justify-self-start"
          onClick={() => setReplies([...replies, { name: '', body: '' }])}
        >
          {t('Add reply')}
        </Button>
      </section>
    </Form>
  )
}
async function attach(old: Attachment[]): Promise<Attachment[]> {
  const out = [...old]
  for (const { file: f } of await pickFiles(false)) {
    if (out.length >= 5) {
      toast(t('At most 5 files.'), { bad: true })
      break
    }
    if (f.size > 5 * 1024 * 1024) {
      toast(t('{name} is larger than 5 MiB.', { name: f.name }), { bad: true })
      continue
    }
    const url = await new Promise<string>((ok, no) => {
      const r = new FileReader()
      r.onload = () => ok(r.result as string)
      r.onerror = no
      r.readAsDataURL(f)
    })
    out.push({
      name: f.name,
      mime: f.type || 'application/octet-stream',
      data: url.slice(url.indexOf(',') + 1),
      size: f.size,
    })
  }
  return out
}
const Attached = ({ l, set }: { l: Attachment[]; set: (l: Attachment[]) => void }) => (
  <div className="flex flex-wrap items-center gap-2">
    <Button size="sm" icon={<Paperclip className="size-4" />} onClick={async () => set(await attach(l))}>
      {t('Attach files')}
    </Button>
    {l.map((x, i) => (
      <span key={i} className="inline-flex items-center gap-1 text-sm">
        {x.name}
        <IconButton
          size="sm"
          label={t('Remove {name}', { name: x.name })}
          icon={<X className="size-3.5" />}
          onClick={() => set(l.filter((_, k) => k !== i))}
        />
      </span>
    ))}
  </div>
)
const plain = (l: Attachment[]) => l.map(({ name, mime, data }) => ({ name, mime, data }))
function NewTicket({ onClose }: { onClose: () => void }) {
  const go = useNavigate()
  const cats = useApi('/tickets/categories').data ?? []
  const servers = useApi('/servers', { query: { limit: 100, kind: 'all' } as any }).data?.items ?? []
  const [f, setF] = useState({
    subject: '',
    body: '',
    categoryId: '',
    serverId: new URLSearchParams(place.search).get('server') ?? '',
    priority: 'normal',
  })
  const [l, setL] = useState<Attachment[]>([])
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  return (
    <Dialog open wide onClose={onClose} title={t('New ticket')}>
      <Form
        submit={t('Send')}
        cancel={onClose}
        onSubmit={async () => {
          const r = await api.post('/tickets', {
            body: {
              subject: f.subject,
              body: f.body,
              categoryId: f.categoryId || null,
              serverId: f.serverId || null,
              priority: f.priority as 'low',
              attachments: plain(l),
            },
          })
          await refresh('/tickets')
          onClose()
          void go({ to: `/tickets/${r.id}` })
        }}
      >
        <Field label={t('Subject')} name="subject">
          <Input
            autoFocus
            required
            minLength={3}
            maxLength={150}
            value={f.subject}
            onChange={(e) => set({ subject: e.target.value })}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-3">
          {cats.length > 0 && (
            <Field label={t('Category')}>
              <Select
                value={f.categoryId}
                onChange={(e) => set({ categoryId: e.target.value })}
                options={[
                  { value: '', label: t('Other') },
                  ...cats.map((c) => ({ value: c.id, label: c.name })),
                ]}
              />
            </Field>
          )}
          <Field label={t('Server')} optional>
            <Select
              value={f.serverId}
              onChange={(e) => set({ serverId: e.target.value })}
              options={[
                { value: '', label: t('None') },
                ...servers.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </Field>
          <Field label={t('Priority')}>
            <Select
              value={f.priority}
              onChange={(e) => set({ priority: e.target.value })}
              options={priorities()}
            />
          </Field>
        </div>
        <Field label={t('What happened?')} name="body" hint={t('Do not send passwords.')}>
          <Textarea
            required
            rows={8}
            maxLength={20_000}
            value={f.body}
            onChange={(e) => set({ body: e.target.value })}
          />
        </Field>
        <Attached l={l} set={setL} />
      </Form>
    </Dialog>
  )
}
export function TicketPage() {
  const { ticket: id } = useParams({ strict: false }) as { ticket: string }
  const me = useMe()
  const can = useCan()
  useLive(can('admin.tickets.read') ? 'admin' : null, (e) => {
    if (e.type === 'ticket') refreshSoon('/tickets')
  })
  const q = useApi('/tickets/{ticketId}', { path: { ticketId: id } }, { refetchInterval: 20_000 })
  const staff = can('admin.tickets.manage')
  const canned = useApi('/admin/tickets/replies', staff ? {} : null).data ?? []
  const people = useApi('/admin/tickets/staff', staff ? {} : null).data ?? []
  const cats = useApi('/tickets/categories', staff ? {} : null).data ?? []
  const [body, setBody] = useState('')
  const [internal, setInternal] = useState(false)
  const [files, setFiles] = useState<Attachment[]>([])
  const [access, setAccess] = useState(false)
  useLive(`user:${me.id}`, (e) => {
    if (e.type === 'notification') refreshSoon('/tickets/{ticketId}')
  })
  const patch = useAction(async (b: object) => {
    await api.patch('/tickets/{ticketId}', { path: { ticketId: id }, body: b as any })
    await refresh('/tickets')
  })
  const d = q.data
  const mine = d?.user.id === me.id
  return (
    <Load q={q}>
      {d && (
        <>
          <PageHeader
            title={`#${d.number} ${d.subject}`}
            actions={
              <Button
                busy={patch.busy}
                disabled={!mine && !staff}
                onClick={() => patch.run({ status: d.status === 'closed' ? 'open' : 'closed' })}
              >
                {d.status === 'closed' ? t('Open again') : t('Close ticket')}
              </Button>
            }
          />
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
            <div className="grid gap-3">
              {d.messages.map((m) => (
                <article
                  key={m.id}
                  className={clsx('panel p-4', m.internal && 'border-dashed! border-warn!')}
                >
                  <header className="mb-2 flex flex-wrap items-center gap-2">
                    {m.author && <Avatar id={m.author.id} className="size-7" />}
                    <span className="font-medium">{m.author?.username ?? t('Deleted account')}</span>
                    {m.staff && <Tag>{t('support')}</Tag>}
                    {m.internal && <Tag>{t('internal note')}</Tag>}
                    <time className="ms-auto text-sm text-dim">{dateTime(m.createdAt)}</time>
                  </header>
                  <Markdown text={m.body} />
                  {m.attachments.length > 0 && (
                    <ul className="mt-3 flex flex-wrap items-start gap-x-4 gap-y-3">
                      {m.attachments.map((a) => (
                        <li key={a.id}>
                          <LinkButton
                            size="sm"
                            href={`/api/v1/tickets/${id}/attachments/${a.id}`}
                            icon={<Paperclip className="size-3.5" />}
                          >
                            {a.name} ({bytes(a.size)})
                          </LinkButton>
                          {a.scan !== undefined && <FileCheck ticket={id} file={a} />}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
              {d.status === 'closed' ? (
                <p className="text-dim">{t('This ticket is closed.')}</p>
              ) : (
                (mine || staff) && (
                  <Form
                    className="panel p-4"
                    submit={internal ? t('Save note') : t('Reply')}
                    disabled={!body.trim()}
                    onSubmit={async () => {
                      await api.post('/tickets/{ticketId}/messages', {
                        path: { ticketId: id },
                        body: { body, internal, attachments: plain(files) },
                      })
                      setBody('')
                      setFiles([])
                      await refresh('/tickets')
                    }}
                  >
                    <Textarea
                      aria-label={t('Your reply')}
                      rows={5}
                      placeholder={internal ? t('Only support can read this') : t('Your reply')}
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                    />
                    <div className="flex flex-wrap items-center gap-3">
                      <Attached l={files} set={setFiles} />
                      {staff && canned.length > 0 && (
                        <Menu
                          trigger={<Button size="sm">{t('Saved replies')}</Button>}
                          items={canned.map((c) => ({
                            icon: <MessageSquareText />,
                            label: c.name,
                            onClick: () => setBody(body ? `${body}\n\n${c.body}` : c.body),
                          }))}
                        />
                      )}
                      {staff && !mine && (
                        <Checkbox
                          label={t('Internal note')}
                          checked={internal}
                          onChange={(e) => setInternal(e.target.checked)}
                        />
                      )}
                    </div>
                  </Form>
                )
              )}
            </div>
            <aside className="grid gap-4">
              <Panel>
                <div className="grid gap-3">
                  <State s={d.status} />
                  <p className="text-dim">{t('From {name}', { name: d.user.username })}</p>
                  {d.server &&
                    (mine ||
                    can('admin.servers.read') ||
                    d.grants.some((g) => g.serverId === d.server?.id) ? (
                      <LinkButton to={`/servers/${d.server.id}`}>{d.server.name}</LinkButton>
                    ) : (
                      <p>
                        {d.server.name}
                        <span className="block text-sm text-dim">{t('No access given yet')}</span>
                      </p>
                    ))}
                  {staff ? (
                    <>
                      <Field label={t('Priority')}>
                        <Select
                          value={d.priority}
                          onChange={(e) => void patch.run({ priority: e.target.value })}
                          options={priorities()}
                        />
                      </Field>
                      <Field label={t('Assigned to')}>
                        <Select
                          value={d.assignee?.id ?? ''}
                          onChange={(e) => void patch.run({ assigneeId: e.target.value || null })}
                          options={[
                            { value: '', label: t('Nobody') },
                            ...people.map((p) => ({ value: p.id, label: p.username })),
                          ]}
                        />
                      </Field>
                      <Field label={t('Category')}>
                        <Select
                          value={d.category?.id ?? ''}
                          onChange={(e) => void patch.run({ categoryId: e.target.value || null })}
                          options={[
                            { value: '', label: t('None') },
                            ...cats.map((c) => ({ value: c.id, label: c.name })),
                          ]}
                        />
                      </Field>
                    </>
                  ) : (
                    <>
                      <Priority p={d.priority} />
                      {d.category && <p>{d.category.name}</p>}
                    </>
                  )}
                </div>
              </Panel>
              {(mine || d.grants.length > 0) && (
                <Panel
                  title={t('Support access')}
                  description={
                    mine
                      ? t('Lets support open one of your servers for a while.')
                      : t('What {name} allows support to do.', { name: d.user.username })
                  }
                >
                  <div className="grid gap-2">
                    {d.grants.map((g) => (
                      <div key={g.id} className="grid gap-2 border-b pb-3 last:border-0">
                        <div>
                          <p className="font-medium">{g.server}</p>
                          <p className="text-sm text-dim">
                            {t('until {date}', { date: dateTime(g.expiresAt) })}
                          </p>
                        </div>
                        <Rights list={g.permissions} />
                        {!mine && (
                          <LinkButton to={`/servers/${g.serverId}`} variant="primary">
                            {t('Open server')}
                          </LinkButton>
                        )}
                        {mine && (
                          <Button
                            size="sm"
                            onClick={async () => {
                              await api
                                .delete('/tickets/{ticketId}/access/{grantId}', {
                                  path: { ticketId: id, grantId: g.id },
                                })
                                .catch((e) => toast(e.message, { bad: true }))
                              await refresh('/tickets/{ticketId}')
                            }}
                          >
                            {t('End')}
                          </Button>
                        )}
                      </div>
                    ))}
                    {mine && <Button onClick={() => setAccess(true)}>{t('Give access')}</Button>}
                  </div>
                </Panel>
              )}
            </aside>
          </div>
          {access && <Grant id={id} server={d.server?.id ?? ''} onClose={() => setAccess(false)} />}
        </>
      )}
    </Load>
  )
}
/** The rights of a grant by name. Long lists start short. */
function Rights({ list }: { list: string[] }) {
  const [all, setAll] = useState(false)
  const l = all ? list : list.slice(0, 6)
  return (
    <div>
      <ul className="grid gap-1 text-sm">
        {l.map((p) => (
          <li key={p} className="flex items-start gap-2">
            <Check className="mt-0.5 size-3.5 flex-none text-ok" />
            {permissionName(p)}
          </li>
        ))}
      </ul>
      {list.length > 6 && (
        <button
          type="button"
          className="mt-1 text-sm text-dim underline hover:text-ink"
          onClick={() => setAll(!all)}
        >
          {all ? t('Show less') : t('Show all {n} rights', { n: list.length })}
        </button>
      )}
    </div>
  )
}
type Checked = NonNullable<Result<'/tickets/{ticketId}'>['messages'][number]['attachments'][number]['scan']>
/** What the check for malware says about a file. Only support sees it. */
function FileCheck({
  ticket,
  file,
}: {
  ticket: string
  file: { id: string; name: string; scan?: Checked | null }
}) {
  const [open, setOpen] = useState(false)
  const run = useAction(async () => {
    await api.post('/tickets/{ticketId}/attachments/{attachmentId}/scan', {
      path: { ticketId: ticket, attachmentId: file.id },
    })
    await refresh('/tickets/{ticketId}')
  })
  const s = file.scan
  const vt = s?.virustotal
  const bad =
    !!s && (s.findings.some((f) => f.severity !== 'low' && f.severity !== 'medium') || !!vt?.malicious)
  const odd = !!s && (s.findings.length > 0 || s.partial || !!vt?.suspicious)
  return (
    <div className="mt-1">
      <button
        type="button"
        disabled={run.busy}
        className="flex items-center gap-1.5 text-sm hover:underline"
        onClick={() => (s ? setOpen(true) : void run.run())}
      >
        <Badge tone={run.busy ? 'info' : !s ? 'off' : bad ? 'bad' : odd ? 'warn' : 'ok'}>
          {run.busy
            ? t('Checking')
            : !s
              ? t('Check for malware')
              : bad
                ? t('Malware suspected')
                : odd
                  ? t('Look at this first')
                  : t('Nothing found')}
        </Badge>
      </button>
      {open && s && (
        <Dialog
          open
          onClose={() => setOpen(false)}
          title={file.name}
          description={t('Checked {date}', { date: dateTime(s.at) })}
        >
          <div className="grid gap-4">
            {s.findings.length > 0 ? (
              <ul className="grid gap-2">
                {s.findings.map((f, i) => (
                  <li key={i} className="rounded-lg border p-3">
                    <p className="flex items-center gap-2 font-medium">
                      {f.rule === 'program' ? t('Program for a computer') : f.rule.replaceAll('_', ' ')}
                      <Badge tone={f.severity === 'high' || f.severity === 'critical' ? 'bad' : 'warn'}>
                        {{ low: t('Low'), medium: t('Medium'), high: t('High'), critical: t('Critical') }[
                          f.severity
                        ] ?? f.severity}
                      </Badge>
                    </p>
                    <p className="font-mono text-sm wrap-anywhere text-dim">{f.match}</p>
                    {f.inner && <p className="text-sm wrap-anywhere text-dim">{f.inner}</p>}
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t('No known signs of malware. This is no guarantee.')}</p>
            )}
            {s.partial && (
              <Note kind="warn">
                {t(
                  'Not everything in this file could be checked, for example because it is locked or too large.',
                )}
              </Note>
            )}
            <p className="text-dim">
              {!vt
                ? t('VirusTotal was not asked. A key for it is set under Settings.')
                : !vt.known
                  ? t('VirusTotal does not know this file.')
                  : t('VirusTotal: {bad} programs call it malware, {odd} call it suspicious.', {
                      bad: vt.malicious ?? 0,
                      odd: vt.suspicious ?? 0,
                    })}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              {vt?.link && (
                <LinkButton href={vt.link} target="_blank">
                  VirusTotal
                </LinkButton>
              )}
              <Button busy={run.busy} onClick={() => void run.run()}>
                {t('Check again')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
function Grant({ id, server, onClose }: { id: string; server: string; onClose: () => void }) {
  const servers = useApi('/servers', { query: { limit: 100, kind: 'all' } as any }).data?.items ?? []
  const [serverId, setServer] = useState(server)
  const [permissions, setPerms] = useState([
    'server.activity.read',
    'server.console.read',
    'server.files.read',
    'server.startup.read',
  ])
  const [hours, setHours] = useState('24')
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={t('Give support access')}
      description={t('Everything they do is written to the activity log of the server.')}
    >
      <Form
        submit={t('Give access')}
        cancel={onClose}
        disabled={!permissions.length || !serverId}
        onSubmit={async () => {
          await api.post('/tickets/{ticketId}/access', {
            path: { ticketId: id },
            body: { serverId, permissions, hours: Number(hours) },
          })
          await refresh('/tickets/{ticketId}')
          onClose()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Server')}>
            <Select
              required
              value={serverId}
              onChange={(e) => setServer(e.target.value)}
              options={[
                { value: '', label: t('Choose one') },
                ...servers.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </Field>
          <Field label={t('For')}>
            <Select
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              options={[1, 24, 72, 168].map((h) => ({
                value: String(h),
                label:
                  h < 48
                    ? t('{n, plural, one {# hour} other {# hours}}', { n: h })
                    : t('{n, plural, one {# day} other {# days}}', { n: h / 24 }),
              }))}
            />
          </Field>
        </div>
        <Permissions scope="server" value={permissions} onChange={setPerms} />
      </Form>
    </Dialog>
  )
}

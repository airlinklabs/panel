import { useParams } from '@tanstack/react-router'
import { ArrowDown, ArrowUp, Download, KeyRound, Pencil, Plus, Trash2, Upload, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { showJob } from '../../app/jobs.tsx'
import { api, type Item, type Result, refresh, useApi } from '../../lib/api.ts'
import { bytes, number } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import {
  Button,
  Checkbox,
  Code,
  CopyButton,
  clsx,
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
  Note,
  PageHeader,
  Select,
  Sensitive,
  Tag,
  Textarea,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'

type Db = Item<Result<'/servers/{serverId}/databases'>>
const engines: Record<string, string> = {
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
  redis: 'Redis',
  mariadb: 'MariaDB',
}
export default function Databases() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/databases', at(s))
  const [open, setOpen] = useState<{ kind: 'new' | 'connect' | 'import' | 'hosts'; db?: Db } | null>(null)
  const d = q.data
  const manage = s.can('server.databases.manage')
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/servers/{serverId}/databases')
  })
  const create = manage && (
    <Button
      variant="primary"
      disabled={!d?.hosts.length || (d.limit > 0 ? d.items.length >= d.limit : true)}
      onClick={() => setOpen({ kind: 'new' })}
    >
      {t('Create database')}
    </Button>
  )
  return (
    <>
      <PageHeader
        title={t('Databases')}
        description={d ? t('{used} of {limit} used', { used: d.items.length, limit: d.limit }) : undefined}
        actions={create}
      />
      {d && !d.hosts.length && (
        <Note>{t('There is no database host yet. An administrator has to add one first.')}</Note>
      )}
      {d && d.hosts.length > 0 && d.limit === 0 && (
        <Note>{t('Databases are turned off for this server. An administrator can raise the limit.')}</Note>
      )}
      <div className="panel mt-3">
        <Load
          q={q}
          empty={
            d?.items.length === 0 && (
              <EmptyState
                title={t('No databases yet')}
                hint={t('Plugins such as LuckPerms can keep their data in one.')}
                action={create}
              />
            )
          }
        >
          <table className="table-list">
            <thead>
              <tr>
                <th>{t('Name')}</th>
                <th>{t('Type')}</th>
                <th>{t('Host')}</th>
                <th>{t('Size')}</th>
                <th>
                  <span className="sr-only">{t('Actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {d?.items.map((x) => (
                <tr key={x.id}>
                  <td className="font-medium">{x.name}</td>
                  <td data-label={t('Type')}>{engines[x.engine] ?? x.engine}</td>
                  <td data-label={t('Host')} className="font-mono text-sm">
                    <Sensitive copyable>{`${x.host}:${x.port}`}</Sensitive>
                  </td>
                  <td data-label={t('Size')}>{x.engine === 'redis' ? '–' : bytes(x.size)}</td>
                  <td>
                    <div className="flex justify-end gap-1">
                      {s.can('server.databases.credentials') && (
                        <Button size="sm" onClick={() => setOpen({ kind: 'connect', db: x })}>
                          {t('Connect')}
                        </Button>
                      )}
                      {x.engine !== 'redis' && s.can('server.databases.browse') && (
                        <LinkButton size="sm" to={`/servers/${s.shortId}/databases/${x.id}`}>
                          {t('Browse')}
                        </LinkButton>
                      )}
                      <Menu
                        label={t('Actions for {name}', { name: x.name })}
                        items={
                          manage
                            ? [
                                {
                                  label: t('New password'),
                                  icon: <KeyRound />,
                                  onClick: async () => {
                                    if (
                                      await confirm({
                                        title: t('Set a new password for {name}?', { name: x.name }),
                                        body: t(
                                          'Everything that uses the old one stops working until you update it.',
                                        ),
                                        action: t('Set password'),
                                      })
                                    )
                                      void act.run(async () => {
                                        await api.post('/servers/{serverId}/databases/{databaseId}/rotate', {
                                          path: { serverId: s.id, databaseId: x.id },
                                        })
                                        setOpen({ kind: 'connect', db: x })
                                      })
                                  },
                                },
                                x.engine === 'mysql' && {
                                  label: t('Allowed hosts'),
                                  icon: <Pencil />,
                                  onClick: () => setOpen({ kind: 'hosts', db: x }),
                                },
                                x.engine !== 'redis' && {
                                  label: t('Export'),
                                  icon: <Download />,
                                  onClick: () =>
                                    void act.run(async () => {
                                      const r = await api.post(
                                        '/servers/{serverId}/databases/{databaseId}/export',
                                        { path: { serverId: s.id, databaseId: x.id }, body: {} },
                                      )
                                      toast(t('The export is saved as {path}.', { path: r.path }))
                                      showJob(r.jobId)
                                    }),
                                },
                                x.engine !== 'redis' && {
                                  label: t('Import'),
                                  icon: <Upload />,
                                  onClick: () => setOpen({ kind: 'import', db: x }),
                                },
                                '-',
                                {
                                  label: t('Delete'),
                                  icon: <Trash2 />,
                                  danger: true,
                                  onClick: async () => {
                                    if (
                                      await confirm({
                                        title: t('Delete {name}?', { name: x.name }),
                                        body: t('All its data is lost. This cannot be undone.'),
                                        action: t('Delete'),
                                        danger: true,
                                        typed: x.name,
                                      })
                                    )
                                      void act.run(() =>
                                        api.delete('/servers/{serverId}/databases/{databaseId}', {
                                          path: { serverId: s.id, databaseId: x.id },
                                        }),
                                      )
                                  },
                                },
                              ]
                            : []
                        }
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Load>
      </div>
      {open?.kind === 'new' && d && <New hosts={d.hosts} onClose={() => setOpen(null)} />}
      {open?.kind === 'connect' && <Connect db={open.db!} onClose={() => setOpen(null)} />}
      {open?.kind === 'import' && <Import db={open.db!} onClose={() => setOpen(null)} />}
      {open?.kind === 'hosts' && <Hosts db={open.db!} onClose={() => setOpen(null)} />}
    </>
  )
}
function New({
  hosts,
  onClose,
}: {
  hosts: Result<'/servers/{serverId}/databases'>['hosts']
  onClose: () => void
}) {
  const s = useServer()
  const [name, setName] = useState('')
  const [host, setHost] = useState(hosts[0]?.id ?? '')
  const [allowed, setAllowed] = useState('%')
  const mysql = hosts.find((h) => h.id === host)?.engine === 'mysql'
  return (
    <Dialog open onClose={onClose} title={t('Create database')}>
      <Form
        submit={t('Create')}
        cancel={onClose}
        onSubmit={async () => {
          await api.post('/servers/{serverId}/databases', {
            ...at(s),
            body: { name, hostId: host, ...(mysql ? { allowedHosts: allowed } : {}) },
          })
          await refresh('/servers/{serverId}/databases')
          onClose()
        }}
      >
        <Field label={t('Name')} name="name" hint={t('A short prefix is added, so names never clash.')}>
          <Input
            autoFocus
            required
            pattern="[A-Za-z0-9_]{1,40}"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label={t('Host')}>
          <Select
            value={host}
            onChange={(e) => setHost(e.target.value)}
            options={hosts.map((h) => ({
              value: h.id,
              label: `${h.name} (${engines[h.engine] ?? h.engine})`,
            }))}
          />
        </Field>
        {mysql && (
          <Field
            label={t('Allowed hosts')}
            name="allowedHosts"
            hint={t('% allows every address. Use for example 10.0.0.% to limit it.')}
          >
            <Input required value={allowed} onChange={(e) => setAllowed(e.target.value)} />
          </Field>
        )}
      </Form>
    </Dialog>
  )
}
function Connect({ db, onClose }: { db: Db; onClose: () => void }) {
  const s = useServer()
  const q = useApi(
    '/servers/{serverId}/databases/{databaseId}/credentials',
    { path: { serverId: s.id, databaseId: db.id } },
    { staleTime: 0 },
  )
  const v = (x: string) => (
    <span className="flex items-center gap-1 font-mono text-sm">
      <Sensitive>{x}</Sensitive>
      <CopyButton text={x} />
    </span>
  )
  return (
    <Dialog open onClose={onClose} title={t('Connect to {name}', { name: db.name })}>
      <Load q={q}>
        {q.data && (
          <div className="grid gap-4">
            <Definition
              items={[
                [t('Host'), v(db.host)],
                [t('Port'), v(String(db.port))],
                [t('Database'), v(db.name)],
                [t('Username'), v(q.data.username)],
                [t('Password'), v(q.data.password)],
              ]}
            />
            <div>
              <p className="mb-1 text-sm text-dim">{t('Address for programs')}</p>
              <Code copyText={q.data.url}>{q.data.url.replace(q.data.password, '••••••')}</Code>
            </div>
            {db.engine === 'mysql' && (
              <div>
                <p className="mb-1 text-sm text-dim">JDBC</p>
                <Code>{`jdbc:mysql://${db.host}:${db.port}/${db.name}`}</Code>
              </div>
            )}
          </div>
        )}
      </Load>
    </Dialog>
  )
}
function Hosts({ db, onClose }: { db: Db; onClose: () => void }) {
  const s = useServer()
  const [v, setV] = useState(db.allowedHosts)
  return (
    <Dialog open onClose={onClose} title={t('Allowed hosts')}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          await api.patch('/servers/{serverId}/databases/{databaseId}', {
            path: { serverId: s.id, databaseId: db.id },
            body: { allowedHosts: v },
          })
          await refresh('/servers/{serverId}/databases')
          onClose()
        }}
      >
        <Field
          label={t('Allowed hosts')}
          name="allowedHosts"
          hint={t('% allows every address. Use for example 10.0.0.% to limit it.')}
        >
          <Input autoFocus required value={v} onChange={(e) => setV(e.target.value)} />
        </Field>
      </Form>
    </Dialog>
  )
}
function Import({ db, onClose }: { db: Db; onClose: () => void }) {
  const s = useServer()
  const [path, setPath] = useState('')
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Import into {name}', { name: db.name })}
      description={t(
        'Upload an .sql or .sql.gz file in the file manager first. Tables with the same name may be replaced by it.',
      )}
    >
      <Form
        submit={t('Import')}
        cancel={onClose}
        onSubmit={async () => {
          const r = await api.post('/servers/{serverId}/databases/{databaseId}/import', {
            path: { serverId: s.id, databaseId: db.id },
            body: { path },
          })
          onClose()
          showJob(r.jobId)
        }}
      >
        <Field label={t('File on the server')} name="path">
          <Input
            autoFocus
            required
            value={path}
            placeholder="dump.sql.gz"
            onChange={(e) => setPath(e.target.value)}
            className="font-mono"
          />
        </Field>
      </Form>
    </Dialog>
  )
}

type Rows = Result<'/servers/{serverId}/databases/{databaseId}/tables/{table}'>
type Cell = string | number | boolean | null
const show = (v: unknown): string =>
  v === null ? 'NULL' : typeof v === 'object' ? JSON.stringify(v) : String(v)
const ops = ['contains', 'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'null', 'notnull'] as const
interface Filter {
  column: string
  op: (typeof ops)[number]
  value: string
}
/** Tables, rows and a query box for one database. */
export function Browser() {
  const s = useServer()
  const { database } = useParams({ strict: false }) as { database: string }
  const path = { serverId: s.id, databaseId: database }
  const db = useApi('/servers/{serverId}/databases', at(s)).data?.items.find((d) => d.id === database)
  const tables = useApi('/servers/{serverId}/databases/{databaseId}/tables', { path })
  const [table, setTable] = useState('')
  const [sql, setSql] = useState(false)
  useEffect(() => {
    if (!table && tables.data?.[0]) setTable(tables.data[0].name)
  }, [tables.data])
  return (
    <>
      <PageHeader
        title={db?.name ?? t('Database')}
        actions={
          <>
            <LinkButton to={`/servers/${s.shortId}/databases`}>{t('All databases')}</LinkButton>
            <Button variant={sql ? 'primary' : 'default'} aria-pressed={sql} onClick={() => setSql(!sql)}>
              {t('Run a query')}
            </Button>
          </>
        }
      />
      <div className="grid gap-4 md:grid-cols-[210px_minmax(0,1fr)]">
        <nav aria-label={t('Tables')} className="max-h-[70dvh] overflow-y-auto max-md:hidden">
          <Load
            q={tables}
            empty={tables.data?.length === 0 && <p className="text-dim">{t('No tables yet')}</p>}
          >
            {tables.data?.map((x) => (
              <button
                key={x.name}
                type="button"
                aria-current={!sql && x.name === table ? 'true' : undefined}
                onClick={() => {
                  setTable(x.name)
                  setSql(false)
                }}
                className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-start text-dim hover:bg-raise hover:text-ink aria-[current]:bg-raise aria-[current]:text-ink"
              >
                <span className="min-w-0 flex-1 truncate">{x.name}</span>
                <span className="text-xs">{number(x.rows)}</span>
              </button>
            ))}
          </Load>
        </nav>
        <Select
          aria-label={t('Table')}
          className="md:hidden"
          value={table}
          onChange={(e) => {
            setTable(e.target.value)
            setSql(false)
          }}
          options={(tables.data ?? []).map((x) => ({ value: x.name, label: x.name }))}
        />
        <div className="min-w-0">
          {sql ? (
            <Query
              path={path}
              onChange={() => void refresh('/servers/{serverId}/databases/{databaseId}/tables')}
            />
          ) : (
            table && <Table key={table} path={path} table={table} />
          )}
        </div>
      </div>
    </>
  )
}
function Table({ path, table }: { path: { serverId: string; databaseId: string }; table: string }) {
  const [offset, setOffset] = useState(0)
  const [sort, setSort] = useState<{ by: string; desc: boolean } | null>(null)
  const [filter, setFilter] = useState<Filter[]>([])
  const [draft, setDraft] = useState<Filter[]>([])
  const [edit, setEdit] = useState<{ row: Cell[] | null } | null>(null)
  const limit = 50
  const q = useApi(
    '/servers/{serverId}/databases/{databaseId}/tables/{table}',
    {
      path: { ...path, table },
      query: {
        offset,
        limit,
        ...(sort ? { sort: sort.by, desc: sort.desc } : {}),
        ...(filter.length ? { filter: JSON.stringify(filter) } : {}),
      } as any,
    },
    { keep: true },
  )
  const d = q.data as Rows | undefined
  const manage = !!d?.schema.some((c) => c.key)
  const keyOf = (row: Cell[]) =>
    Object.fromEntries(d!.schema.filter((c) => c.key).map((c) => [c.name, row[d!.columns.indexOf(c.name)]!]))
  const del = useAction(async (row: Cell[]) => {
    if (
      !(await confirm({
        title: t('Delete this row?'),
        body: t('This cannot be undone.'),
        action: t('Delete'),
        danger: true,
      }))
    )
      return
    await api.post('/servers/{serverId}/databases/{databaseId}/tables/{table}/rows', {
      path: { ...path, table },
      body: { op: 'delete', key: keyOf(row) },
    })
    await refresh('/servers/{serverId}/databases/{databaseId}/tables')
  })
  const label = {
    contains: t('contains'),
    eq: '=',
    ne: '≠',
    gt: '>',
    gte: '≥',
    lt: '<',
    lte: '≤',
    null: t('is empty'),
    notnull: t('is not empty'),
  }
  return (
    <div className="grid gap-3">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          setOffset(0)
          setFilter(draft)
        }}
      >
        {draft.map((f, i) => {
          const put = (p: Partial<Filter>) => setDraft(draft.map((x, k) => (k === i ? { ...x, ...p } : x)))
          return (
            <span key={i} className="flex gap-1">
              <Select
                aria-label={t('Column')}
                className="w-36"
                value={f.column}
                onChange={(e) => put({ column: e.target.value })}
                options={(d?.columns ?? []).map((c) => ({ value: c, label: c }))}
              />
              <Select
                aria-label={t('Comparison')}
                className="w-28"
                value={f.op}
                onChange={(e) => put({ op: e.target.value as Filter['op'] })}
                options={ops.map((o) => ({ value: o, label: label[o] }))}
              />
              {!f.op.includes('null') && (
                <Input
                  aria-label={t('Value')}
                  className="w-36!"
                  value={f.value}
                  onChange={(e) => put({ value: e.target.value })}
                />
              )}
              <IconButton
                label={t('Remove filter')}
                icon={<X className="size-4" />}
                onClick={() => {
                  const n = draft.filter((_, k) => k !== i)
                  setDraft(n)
                  setFilter(n)
                }}
              />
            </span>
          )
        })}
        {draft.length > 0 && (
          <Button type="submit" variant="primary">
            {t('Apply')}
          </Button>
        )}
        <Button
          disabled={!d?.columns.length}
          onClick={() => setDraft([...draft, { column: d!.columns[0]!, op: 'contains', value: '' }])}
        >
          {t('Add filter')}
        </Button>
        <span className="ms-auto" />
        {d && (
          <Button icon={<Plus className="size-4" />} onClick={() => setEdit({ row: null })}>
            {t('Add row')}
          </Button>
        )}
      </form>
      {d && !manage && (
        <Note>{t('This table has no primary key, so its rows can only be read and added.')}</Note>
      )}
      <div className="panel overflow-hidden">
        <Load
          q={q}
          empty={
            d?.total === 0 && (
              <EmptyState title={filter.length ? t('No row matches') : t('This table is empty')} />
            )
          }
        >
          {d && (
            <Grid
              d={d}
              sort={sort}
              onSort={(by) =>
                setSort(sort?.by === by ? (sort.desc ? null : { by, desc: true }) : { by, desc: false })
              }
              {...(manage ? { onEdit: (row) => setEdit({ row }), onDelete: (row) => void del.run(row) } : {})}
            />
          )}
        </Load>
        {d && d.total > 0 && (
          <div className="flex items-center gap-2 border-t px-4 py-2 text-sm text-dim">
            <span className="me-auto">
              {t('{from} to {to} of {n}', {
                from: number(offset + 1),
                to: number(offset + d.rows.length),
                n: number(d.total),
              })}
            </span>
            <Button size="sm" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - limit))}>
              {t('Back')}
            </Button>
            <Button size="sm" disabled={offset + limit >= d.total} onClick={() => setOffset(offset + limit)}>
              {t('Next')}
            </Button>
          </div>
        )}
      </div>
      {edit && d && (
        <Row
          d={d}
          row={edit.row}
          onClose={() => setEdit(null)}
          save={async (values) => {
            await api.post('/servers/{serverId}/databases/{databaseId}/tables/{table}/rows', {
              path: { ...path, table },
              body: edit.row ? { op: 'update', key: keyOf(edit.row), values } : { op: 'insert', values },
            })
            await refresh('/servers/{serverId}/databases/{databaseId}/tables')
          }}
        />
      )}
    </div>
  )
}
function Grid({
  d,
  sort,
  onSort,
  onEdit,
  onDelete,
}: {
  d: { columns: string[]; rows: unknown[][] }
  sort?: { by: string; desc: boolean } | null
  onSort?: (c: string) => void
  onEdit?: (r: Cell[]) => void
  onDelete?: (r: Cell[]) => void
}) {
  return (
    <div tabIndex={0} role="region" aria-label={t('Rows')} className="max-h-[60dvh] overflow-auto">
      <table className="w-full border-collapse text-sm">
        <thead className="sticky top-0 z-1 bg-panel shadow-[0_1px_0_var(--line)]">
          <tr>
            {d.columns.map((c) => (
              <th key={c} className="px-3 py-2 text-start font-medium whitespace-nowrap">
                {onSort ? (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 hover:underline"
                    onClick={() => onSort(c)}
                  >
                    {c}
                    {sort?.by === c &&
                      (sort.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
                  </button>
                ) : (
                  c
                )}
              </th>
            ))}
            {onEdit && (
              <th>
                <span className="sr-only">{t('Actions')}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {d.rows.map((r, i) => (
            <tr key={i} className="border-t hover:bg-raise/60">
              {r.map((v, k) => (
                <td
                  key={k}
                  title={show(v).slice(0, 1000)}
                  className={clsx('max-w-72 truncate px-3 py-1.5 font-mono', v === null && 'text-dim italic')}
                >
                  {show(v).slice(0, 300)}
                </td>
              ))}
              {onEdit && (
                <td className="sticky end-0 bg-panel px-1">
                  <span className="flex">
                    <IconButton
                      size="sm"
                      label={t('Edit row')}
                      icon={<Pencil className="size-3.5" />}
                      onClick={() => onEdit(r as Cell[])}
                    />
                    <IconButton
                      size="sm"
                      label={t('Delete row')}
                      icon={<Trash2 className="size-3.5" />}
                      onClick={() => onDelete!(r as Cell[])}
                    />
                  </span>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
function Row({
  d,
  row,
  save,
  onClose,
}: {
  d: Rows
  row: Cell[] | null
  save: (v: Record<string, Cell>) => Promise<void>
  onClose: () => void
}) {
  const first = Object.fromEntries(
    d.schema.map((c) => {
      const v = row ? row[d.columns.indexOf(c.name)] : undefined
      return [c.name, v === undefined || v === null ? '' : show(v)]
    }),
  )
  const [v, setV] = useState<Record<string, string>>(first)
  const [nulls, setNulls] = useState<Set<string>>(
    new Set(
      d.schema.filter((c) => (row ? row[d.columns.indexOf(c.name)] === null : true)).map((c) => c.name),
    ),
  )
  const [touched, setTouched] = useState<Set<string>>(new Set())
  const put = (k: string, x: string) => {
    setV({ ...v, [k]: x })
    const n = new Set(nulls)
    n.delete(k)
    setNulls(n)
    setTouched(new Set([...touched, k]))
  }
  return (
    <Dialog open wide onClose={onClose} title={row ? t('Edit row') : t('Add row')}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          const out: Record<string, Cell> = {}
          for (const k of touched) out[k] = nulls.has(k) ? null : v[k]!
          await save(out)
          onClose()
        }}
      >
        {d.schema.map((c) => (
          <Field
            key={c.name}
            label={
              <>
                {c.name} <Tag>{c.type}</Tag>
                {c.key && (
                  <>
                    {' '}
                    <Tag>{t('key')}</Tag>
                  </>
                )}
              </>
            }
            hint={!row && c.default ? t('Default: {value}', { value: c.default }) : undefined}
          >
            <span className="flex items-center gap-3">
              {(v[c.name]?.length ?? 0) > 80 || /text|json/i.test(c.type) ? (
                <Textarea
                  className="font-mono text-sm"
                  placeholder={nulls.has(c.name) ? 'NULL' : ''}
                  value={v[c.name]}
                  onChange={(e) => put(c.name, e.target.value)}
                />
              ) : (
                <Input
                  className="font-mono"
                  placeholder={nulls.has(c.name) ? 'NULL' : ''}
                  value={v[c.name]}
                  onChange={(e) => put(c.name, e.target.value)}
                />
              )}
              {c.nullable && (
                <Checkbox
                  label="NULL"
                  checked={nulls.has(c.name)}
                  onChange={(e) => {
                    const n = new Set(nulls)
                    if (e.target.checked) {
                      n.add(c.name)
                      setV({ ...v, [c.name]: '' })
                    } else n.delete(c.name)
                    setNulls(n)
                    setTouched(new Set([...touched, c.name]))
                  }}
                />
              )}
            </span>
          </Field>
        ))}
      </Form>
    </Dialog>
  )
}
function Query({ path, onChange }: { path: { serverId: string; databaseId: string }; onChange: () => void }) {
  const [sql, setSql] = useState('')
  const [write, setWrite] = useState(false)
  const [r, setR] = useState<Result<'/servers/{serverId}/databases/{databaseId}/query', 'post'> | null>(null)
  const run = async () => {
    setR(
      await api.post('/servers/{serverId}/databases/{databaseId}/query', {
        path,
        body: { sql, readOnly: !write },
      }),
    )
    if (write) onChange()
  }
  return (
    <div className="grid gap-3">
      <Form submit={t('Run')} onSubmit={run}>
        <Field label={t('SQL statement')}>
          <Textarea
            autoFocus
            rows={6}
            spellCheck={false}
            className="font-mono text-sm"
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
            }}
            placeholder="select * from users limit 50"
          />
        </Field>
        <Checkbox
          label={t('Allow changes')}
          hint={t('Off: the database refuses everything that would change data.')}
          checked={write}
          onChange={(e) => setWrite(e.target.checked)}
        />
      </Form>
      {r && (
        <>
          <p className="text-sm text-dim">
            {r.columns.length
              ? t('{n, plural, one {# row} other {# rows}} in {ms} ms', { n: r.rows.length, ms: r.ms })
              : t('{n, plural, one {# row} other {# rows}} changed in {ms} ms', {
                  n: r.affected ?? 0,
                  ms: r.ms,
                })}
            {r.truncated && ` ${t('Only the first rows are shown.')}`}
          </p>
          {r.columns.length > 0 && (
            <div className="panel overflow-hidden">
              <Grid d={r as any} />
            </div>
          )}
        </>
      )}
    </div>
  )
}

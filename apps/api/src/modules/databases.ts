import { changeOf, featureLimits } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit, diff } from '../core/audit.ts'
import { decrypt, encrypt, randomToken, uuidv7 } from '../core/crypto.ts'
import { conflict, invalid, isForeignKey, isUnique, notFound } from '../core/errors.ts'
import { iso, router } from '../core/http.ts'
import { defineCron, defineJob, enqueue, JobError } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import type { Actor } from '../core/policy.ts'
import { admin, type Engine, type Host, ident, open } from '../core/sql.ts'
import { db } from '../db/index.ts'
import { onPurge } from './servers.ts'

const hostOf = (h: {
  id: string
  engine: string
  host: string
  port: number
  admin_user: string
  admin_password_enc: string
}): Host => ({
  engine: h.engine as Engine,
  host: h.host,
  port: h.port,
  user: h.admin_user,
  password: decrypt(h.admin_password_enc, `database_hosts:admin_password_enc:${h.id}`),
})
const secret = (d: { id: string; password_enc: string }) =>
  decrypt(d.password_enc, `databases:password_enc:${d.id}`)
const loaded = () =>
  db
    .selectFrom('databases as d')
    .innerJoin('database_hosts as h', 'h.id', 'd.host_id')
    .selectAll('d')
    .select([
      'h.engine',
      'h.host',
      'h.port',
      'h.public_host',
      'h.admin_user',
      'h.admin_password_enc',
      'h.name as host_name',
    ])
const load = async (serverId: string, id: string) =>
  (await loaded().where('d.server_id', '=', serverId).where('d.id', '=', id).executeTakeFirst()) ??
  (() => {
    throw notFound('database')
  })()
type Loaded = Awaited<ReturnType<typeof load>>
const adminOf = (d: Loaded) => admin(hostOf({ ...d, id: d.host_id }))
/** The browser works with the server's own account, never with the administrator's. */
const session = (d: Loaded, readOnly: boolean) => {
  if (d.engine === 'redis') throw invalid('not_supported_for_redis')
  return open(
    {
      engine: d.engine as Engine,
      host: d.host,
      port: d.port,
      user: d.username,
      password: secret(d),
      database: d.name,
    },
    readOnly,
  )
}

export async function dropDatabase(d: Loaded) {
  const a = await adminOf(d)
  try {
    await a.drop(d.name, d.username, d.allowed_hosts)
  } finally {
    a.close()
  }
  await db.deleteFrom('databases').where('id', '=', d.id).execute()
}
onPurge(async (id) => {
  for (const d of await loaded().where('d.server_id', '=', id).execute()) await dropDatabase(d)
})
defineCron('database-sizes', '*/15 * * * *', async () => {
  for (const h of await db
    .selectFrom('database_hosts')
    .selectAll()
    .where('engine', '!=', 'redis')
    .execute()) {
    try {
      const a = await admin(hostOf(h))
      try {
        for (const d of await db
          .selectFrom('databases')
          .select(['id', 'name'])
          .where('host_id', '=', h.id)
          .execute())
          await db
            .updateTable('databases')
            .set({ size: (await a.size(d.name)) ?? 0 })
            .where('id', '=', d.id)
            .execute()
      } finally {
        a.close()
      }
    } catch (err) {
      log.warn({ err, host: h.name }, 'database sizes could not be read')
    }
  }
})

const dump = {
  mysql: {
    image: 'docker.io/library/mariadb:11',
    shell: 'bash',
    export:
      'mariadb-dump --single-transaction --routines --triggers --no-tablespaces -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" "$DB_NAME"',
    import: 'mariadb -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" "$DB_NAME"',
    env: (p: string) => ({ MYSQL_PWD: p }),
  },
  postgres: {
    image: 'docker.io/library/postgres:18-alpine',
    shell: 'sh',
    export: 'pg_dump --no-owner --no-privileges -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" "$DB_NAME"',
    import: 'psql -v ON_ERROR_STOP=1 -q -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" "$DB_NAME"',
    env: (p: string) => ({ PGPASSWORD: p }),
  },
}
for (const op of ['export', 'import'] as const)
  defineJob(`database.${op}`, {
    where: 'node',
    async build(job) {
      const i = job.input as { databaseId: string; path: string }
      const d = await load(job.server_id!, i.databaseId)
      if (d.engine === 'redis') throw new JobError('not_supported_for_redis')
      const e = dump[d.engine as 'mysql']
      // The path arrives as a variable, so it can never become part of the script.
      const script =
        op === 'export'
          ? `set -eo pipefail\necho "Exporting $DB_NAME"\n${e.export} | gzip > "/mnt/server/$FILE"\nls -lh "/mnt/server/$FILE" | awk '{print $5}'\n`
          : `set -eo pipefail\necho "Importing into $DB_NAME"\ncase "$FILE" in *.gz) gunzip -c "/mnt/server/$FILE";; *) cat "/mnt/server/$FILE";; esac | ${e.import}\n`
      return {
        case: 'script',
        value: {
          image: e.image,
          shell: e.shell,
          script,
          output: op === 'export' ? i.path : '',
          env: {
            FILE: i.path,
            DB_HOST: d.host,
            DB_PORT: String(d.port),
            DB_USER: d.username,
            DB_NAME: d.name,
            ...e.env(secret(d)),
          },
        },
      } as any
    },
  })

export async function createDatabase(
  actor: Actor,
  s: { id: string; short_id: string; node_id: string; feature_limits: unknown },
  b: { name: string; hostId?: string; allowedHosts: string },
) {
  const id = uuidv7()
  const host = await db
    .selectFrom('database_hosts')
    .selectAll('database_hosts')
    .select((e) =>
      e
        .selectFrom('databases')
        .select((x) => x.fn.countAll<number>().as('n'))
        .whereRef('host_id', '=', 'database_hosts.id')
        .as('n'),
    )
    .$if(!!b.hostId, (q) => q.where('id', '=', b.hostId!))
    .orderBy(sql`(node_id = ${s.node_id}) desc nulls last`)
    .orderBy('name')
    .execute()
  const h = host.find((x) => x.max_databases === null || Number(x.n) < x.max_databases)
  if (!h) throw conflict('no_database_host')
  const name = `s${s.short_id}_${b.name}`
  const username = `u${s.short_id}_${randomToken(6)
    .replace(/[^a-zA-Z0-9]/g, 'x')
    .toLowerCase()}`
  const password = randomToken(24)
  await db.transaction().execute(async (trx) => {
    await sql`select 1 from servers where id = ${s.id} for update`.execute(trx)
    const n = await trx
      .selectFrom('databases')
      .select((e) => e.fn.countAll<number>().as('n'))
      .where('server_id', '=', s.id)
      .executeTakeFirstOrThrow()
    const limit = featureLimits.parse(s.feature_limits).databases
    if (Number(n.n) >= limit) throw conflict('database_limit', { limit })
    await trx
      .insertInto('databases')
      .values({
        id,
        server_id: s.id,
        host_id: h.id,
        name,
        username,
        password_enc: encrypt(password, `databases:password_enc:${id}`),
        allowed_hosts: b.allowedHosts,
      })
      .execute()
      .catch((e) => {
        throw isUnique(e) ? conflict('name_taken') : e
      })
    const a = await admin(hostOf(h))
    try {
      await a.create(name, username, password, b.allowedHosts)
    } catch (e) {
      await a.drop(name, username, b.allowedHosts).catch(() => {})
      throw e
    } finally {
      a.close()
    }
    await audit(
      actor,
      {
        action: 'server.database.create',
        targetType: 'database',
        targetId: id,
        serverId: s.id,
        changes: { name, host: h.name },
      },
      trx,
    )
  })
  return { id }
}

/** The login of the first MySQL database of a server. */
export async function databaseLogin(serverId: string) {
  const l = await db
    .selectFrom('databases as d')
    .innerJoin('database_hosts as h', 'h.id', 'd.host_id')
    .select('d.id')
    .where('d.server_id', '=', serverId)
    .where('h.engine', '=', 'mysql')
    .orderBy('d.id')
    .executeTakeFirst()
  if (!l) return null
  const d = await load(serverId, l.id)
  return { host: d.host, port: d.port, name: d.name, username: d.username, password: secret(d) }
}

const allowed = z
  .string()
  .regex(/^[\w.%:/-]{1,60}$/)
  .default('%')
export default function databases(app: FastifyInstance) {
  const route = router(app, '/servers/:serverId/databases', 'Databases')
  const view = z.object({
    id: z.string(),
    name: z.string(),
    username: z.string(),
    engine: z.string(),
    hostName: z.string(),
    host: z.string(),
    port: z.number(),
    allowedHosts: z.string(),
    size: z.number(),
    createdAt: iso,
  })
  route('GET /', {
    summary: 'List databases',
    policy: { server: 'server.databases.read' },
    response: z.object({
      items: z.array(view),
      limit: z.number(),
      hosts: z.array(z.object({ id: z.string(), name: z.string(), engine: z.string() })),
    }),
    handler: async ({ access }) => ({
      items: (await loaded().where('d.server_id', '=', access.server.id).orderBy('d.name').execute()).map(
        (d) => ({
          id: d.id,
          name: d.name,
          username: d.username,
          engine: d.engine,
          hostName: d.host_name,
          host: d.public_host || d.host,
          port: d.port,
          allowedHosts: d.allowed_hosts,
          size: d.size,
          createdAt: d.created_at,
        }),
      ),
      limit: featureLimits.parse(access.server.feature_limits).databases,
      hosts: await db.selectFrom('database_hosts').select(['id', 'name', 'engine']).orderBy('name').execute(),
    }),
  })
  route('POST /', {
    summary: 'Create a database',
    policy: { server: 'server.databases.manage' },
    status: 201,
    rate: 20,
    body: z.object({
      name: z.string().regex(/^[A-Za-z0-9_]{1,40}$/),
      hostId: z.uuid().optional(),
      allowedHosts: allowed,
    }),
    response: z.object({ id: z.string() }),
    handler: ({ actor, access, body }) => createDatabase(actor, access.server, body),
  })
  route('GET /:databaseId/credentials', {
    summary: 'Show the password',
    policy: { server: 'server.databases.credentials' },
    secret: true,
    response: z.object({ username: z.string(), password: z.string(), url: z.string() }),
    handler: async ({ access, params }) => {
      const d = await load(access.server.id, (params as any).databaseId)
      const password = secret(d)
      const at = `${d.public_host || d.host}:${d.port}`
      return {
        username: d.username,
        password,
        url:
          d.engine === 'redis'
            ? `redis://${d.username}:${password}@${at}/0`
            : `${d.engine === 'mysql' ? 'mysql' : 'postgresql'}://${d.username}:${password}@${at}/${d.name}`,
      }
    },
  })
  route('POST /:databaseId/rotate', {
    summary: 'Set a new random password',
    policy: { server: 'server.databases.manage' },
    secret: true,
    response: z.object({ password: z.string() }),
    handler: async ({ actor, access, params }) => {
      const d = await load(access.server.id, (params as any).databaseId)
      const password = randomToken(24)
      const a = await adminOf(d)
      try {
        await a.rotate(d.name, d.username, password, d.allowed_hosts)
      } finally {
        a.close()
      }
      await db
        .updateTable('databases')
        .set({ password_enc: encrypt(password, `databases:password_enc:${d.id}`) })
        .where('id', '=', d.id)
        .execute()
      await audit(actor, {
        action: 'server.database.rotate',
        targetType: 'database',
        targetId: d.id,
        serverId: access.server.id,
        changes: { name: d.name },
      })
      return { password }
    },
  })
  route('PATCH /:databaseId', {
    summary: 'Change the hosts that may connect (MySQL only)',
    policy: { server: 'server.databases.manage' },
    body: z.object({ allowedHosts: allowed }),
    handler: async ({ actor, access, params, body }) => {
      const d = await load(access.server.id, (params as any).databaseId)
      if (d.engine !== 'mysql') throw invalid('not_supported_for_engine', { engine: d.engine })
      if (d.allowed_hosts === body.allowedHosts) return
      const a = await adminOf(d)
      try {
        await a.hosts(d.username, d.allowed_hosts, body.allowedHosts)
      } finally {
        a.close()
      }
      await db
        .updateTable('databases')
        .set({ allowed_hosts: body.allowedHosts })
        .where('id', '=', d.id)
        .execute()
      await audit(actor, {
        action: 'server.database.update',
        targetType: 'database',
        targetId: d.id,
        serverId: access.server.id,
        changes: diff({ allowedHosts: d.allowed_hosts }, body),
      })
    },
  })
  route('DELETE /:databaseId', {
    summary: 'Delete a database and its data',
    policy: { server: 'server.databases.manage' },
    handler: async ({ actor, access, params }) => {
      const d = await load(access.server.id, (params as any).databaseId)
      await dropDatabase(d)
      await audit(actor, {
        action: 'server.database.delete',
        targetType: 'database',
        targetId: d.id,
        serverId: access.server.id,
        changes: { name: d.name },
      })
    },
  })
  const file = z
    .string()
    .min(1)
    .max(1000)
    .refine((p) => !p.split('/').includes('..') && !/[\0\r\n]/.test(p))
  route('POST /:databaseId/export', {
    summary: 'Export to a compressed SQL file on the server',
    policy: { server: 'server.databases.credentials' },
    status: 202,
    body: z.object({ path: file.optional() }),
    response: z.object({ jobId: z.string(), path: z.string() }),
    handler: async ({ actor, access, params, body }) => {
      const d = await load(access.server.id, (params as any).databaseId)
      if (!access.permissions.has('server.files.write'))
        throw invalid('permission_missing', { permission: 'server.files.write' })
      const path =
        body.path ?? `${d.name}-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.sql.gz`
      const jobId = await enqueue({
        type: 'database.export',
        actorId: actor.userId,
        serverId: access.server.id,
        nodeId: access.server.node_id,
        input: { databaseId: d.id, path, label: d.name },
        concurrencyKey: `script:${access.server.id}`,
      })
      await audit(actor, {
        action: 'server.database.export',
        targetType: 'database',
        targetId: d.id,
        serverId: access.server.id,
        changes: { path },
      })
      return { jobId, path }
    },
  })
  route('POST /:databaseId/import', {
    summary: 'Import an SQL file from the server',
    policy: { server: 'server.databases.manage' },
    status: 202,
    body: z.object({ path: file }),
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access, params, body }) => {
      const d = await load(access.server.id, (params as any).databaseId)
      if (!access.permissions.has('server.files.read'))
        throw invalid('permission_missing', { permission: 'server.files.read' })
      const jobId = await enqueue({
        type: 'database.import',
        actorId: actor.userId,
        serverId: access.server.id,
        nodeId: access.server.node_id,
        input: { databaseId: d.id, path: body.path, label: d.name },
        concurrencyKey: `script:${access.server.id}`,
      })
      await audit(actor, {
        action: 'server.database.import',
        targetType: 'database',
        targetId: d.id,
        serverId: access.server.id,
        changes: { path: body.path },
      })
      return { jobId }
    },
  })

  // ── Browser ─────────────────────────────────────────────────────────────
  const result = z.object({
    columns: z.array(z.string()),
    rows: z.array(z.array(z.any())),
    affected: z.number().nullable(),
    truncated: z.boolean(),
    ms: z.number(),
  })
  const col = z.object({
    name: z.string(),
    type: z.string(),
    nullable: z.boolean(),
    key: z.boolean(),
    default: z.string().nullable(),
  })
  async function using<T>(
    d: Loaded,
    readOnly: boolean,
    f: (s: Awaited<ReturnType<typeof open>>, q: (n: string) => string, e: Engine) => Promise<T>,
  ) {
    const s = await session(d, readOnly)
    try {
      return await f(s, (n) => ident(d.engine as Engine, n), d.engine as Engine)
    } finally {
      s.close()
    }
  }
  const columns = async (s: Awaited<ReturnType<typeof open>>, e: Engine, table: string) => {
    const r =
      e === 'mysql'
        ? await s.run(
            "select column_name, column_type, is_nullable = 'YES', column_key = 'PRI', column_default from information_schema.columns where table_schema = database() and table_name = ? order by ordinal_position",
            [table],
          )
        : await s.run(
            'select a.attname, format_type(a.atttypid, a.atttypmod), not a.attnotnull, coalesce(i.indisprimary, false), pg_get_expr(d.adbin, d.adrelid) from pg_attribute a left join pg_index i on i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey) left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum where a.attrelid = to_regclass($1) and a.attnum > 0 and not a.attisdropped order by a.attnum',
            [`"${table.replaceAll('"', '""')}"`],
          )
    if (!r.rows.length) throw notFound('table')
    const yes = (v: unknown) => v === 1 || v === '1' || v === 't' || v === true || v === 'true'
    return r.rows.map((x) => ({
      name: String(x[0]),
      type: String(x[1]),
      nullable: yes(x[2]),
      key: yes(x[3]),
      default: x[4] === null ? null : String(x[4]),
    }))
  }
  route('GET /:databaseId/tables', {
    summary: 'Tables with sizes',
    policy: { server: 'server.databases.browse' },
    response: z.array(z.object({ name: z.string(), rows: z.number(), size: z.number(), view: z.boolean() })),
    handler: async ({ access, params }) =>
      using(await load(access.server.id, (params as any).databaseId), true, async (s, _q, e) => {
        const r = await s.run(
          e === 'mysql'
            ? "select table_name, coalesce(table_rows, 0), coalesce(data_length + index_length, 0), table_type = 'VIEW' from information_schema.tables where table_schema = database() order by table_name"
            : "select c.relname, greatest(c.reltuples, 0)::bigint, pg_total_relation_size(c.oid), c.relkind in ('v','m') from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','p','v','m') order by 1",
          [],
          5000,
        )
        return r.rows.map((x) => ({
          name: String(x[0]),
          rows: Number(x[1]),
          size: Number(x[2]),
          view: ['1', 't', 'true'].includes(String(x[3])),
        }))
      }),
  })
  const ops = {
    eq: '=',
    ne: '<>',
    gt: '>',
    lt: '<',
    gte: '>=',
    lte: '<=',
    contains: 'like',
    null: 'is null',
    notnull: 'is not null',
  } as const
  const filter = z
    .array(
      z.object({
        column: z.string().max(128),
        op: z.enum(Object.keys(ops) as [keyof typeof ops]),
        value: z.string().max(2000).default(''),
      }),
    )
    .max(20)
  route('GET /:databaseId/tables/:table', {
    summary: 'Rows of a table',
    policy: { server: 'server.databases.browse' },
    query: z.object({
      offset: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(500).default(100),
      sort: z.string().max(128).optional(),
      desc: z.stringbool().default(false),
      filter: z.string().max(20_000).optional(),
    }),
    response: result.extend({ schema: z.array(col), total: z.number() }),
    handler: async ({ access, params, query: q }) =>
      using(await load(access.server.id, (params as any).databaseId), true, async (s, id, e) => {
        const table = decodeURIComponent((params as any).table)
        const schema = await columns(s, e, table)
        const known = (n: string) => {
          if (!schema.some((c) => c.name === n)) throw invalid('unknown_column', { column: n })
          return id(n)
        }
        let f: z.output<typeof filter>
        try {
          f = filter.parse(JSON.parse(q.filter ?? '[]'))
        } catch {
          throw invalid('invalid_filter')
        }
        const values: unknown[] = []
        const bind = (v: unknown) => {
          values.push(v)
          return e === 'mysql' ? '?' : `$${values.length}`
        }
        const text = (c: string) => (e === 'mysql' ? `cast(${c} as char)` : `${c}::text`)
        const where = f
          .map((x) => {
            const c = known(x.column)
            return x.op === 'null' || x.op === 'notnull'
              ? `${c} ${ops[x.op]}`
              : x.op === 'contains'
                ? `${text(c)} ${e === 'mysql' ? 'like' : 'ilike'} ${bind(`%${x.value.replace(/[\\%_]/g, '\\$&')}%`)}`
                : `${c} ${ops[x.op]} ${bind(x.value)}`
          })
          .join(' and ')
        const from = `from ${id(table)}${where ? ` where ${where}` : ''}`
        const total = await s.run(`select count(*) ${from}`, values)
        // A stable order keeps rows from appearing twice while paging.
        const order = [
          ...(q.sort ? [`${known(q.sort)} ${q.desc ? 'desc' : 'asc'}`] : []),
          ...schema.filter((c) => c.key && c.name !== q.sort).map((c) => id(c.name)),
        ]
        const rows = await s.run(
          `select * ${from}${order.length ? ` order by ${order.join(', ')}` : ''} limit ${q.limit} offset ${q.offset}`,
          values,
        )
        return { ...rows, schema, total: Number(total.rows[0]![0]) }
      }),
  })
  const cell = z.union([z.string().max(1_000_000), z.number(), z.boolean(), z.null()])
  const row = z.record(z.string().max(128), cell)
  route('POST /:databaseId/tables/:table/rows', {
    summary: 'Insert, change or delete one row',
    policy: { server: 'server.databases.manage' },
    bodyLimit: 4_000_000,
    body: z.discriminatedUnion('op', [
      z.object({ op: z.literal('insert'), values: row }),
      z.object({ op: z.literal('update'), key: row, values: row }),
      z.object({ op: z.literal('delete'), key: row }),
    ]),
    handler: async ({ actor, access, params, body: b }) => {
      const d = await load(access.server.id, (params as any).databaseId)
      const table = decodeURIComponent((params as any).table)
      await using(d, false, async (s, id, e) => {
        const schema = await columns(s, e, table)
        const known = (n: string) => {
          if (!schema.some((c) => c.name === n)) throw invalid('unknown_column', { column: n })
          return id(n)
        }
        const values: unknown[] = []
        const bind = (v: unknown) => {
          values.push(v)
          return e === 'mysql' ? '?' : `$${values.length}`
        }
        const pk = schema.filter((c) => c.key).map((c) => c.name)
        const where = () => {
          if (!pk.length) throw invalid('table_without_key')
          const key = (b as { key: Record<string, unknown> }).key
          if (pk.some((k) => key[k] === undefined || key[k] === null))
            throw invalid('key_required', { columns: pk })
          return pk.map((k) => `${id(k)} = ${bind(key[k])}`).join(' and ')
        }
        if (b.op === 'insert') {
          const c = Object.keys(b.values)
          await s.run(
            c.length
              ? `insert into ${id(table)} (${c.map(known).join(', ')}) values (${c.map((k) => bind(b.values[k])).join(', ')})`
              : e === 'mysql'
                ? `insert into ${id(table)} () values ()`
                : `insert into ${id(table)} default values`,
            values,
          )
          return
        }
        if (b.op === 'update') {
          const c = Object.keys(b.values)
          if (!c.length) return
          const set = c.map((k) => `${known(k)} = ${bind(b.values[k])}`).join(', ')
          const r = await s.run(`update ${id(table)} set ${set} where ${where()}`, values)
          if (r.affected === 0 && e !== 'mysql') throw notFound('row')
          return
        }
        const r = await s.run(`delete from ${id(table)} where ${where()}`, values)
        if (r.affected === 0) throw notFound('row')
      })
      await audit(actor, {
        action: `server.database.row_${b.op}`,
        targetType: 'database',
        targetId: d.id,
        serverId: access.server.id,
        changes: {
          table,
          key: 'key' in b ? b.key : undefined,
          columns: 'values' in b ? Object.keys(b.values) : undefined,
        },
      })
    },
  })
  route('POST /:databaseId/query', {
    summary: 'Run one SQL statement, read-only unless stated otherwise',
    policy: { server: 'server.databases.browse' },
    rate: 60,
    body: z.object({ sql: z.string().min(1).max(100_000), readOnly: z.boolean().default(true) }),
    response: result,
    handler: async ({ actor, access, params, body }) => {
      if (!body.readOnly && !access.permissions.has('server.databases.manage')) throw invalid('read_only')
      const d = await load(access.server.id, (params as any).databaseId)
      const r = await using(d, body.readOnly, (s) => s.run(body.sql.trim().replace(/;\s*$/, '')))
      if (!body.readOnly)
        await audit(actor, {
          action: 'server.database.query',
          targetType: 'database',
          targetId: d.id,
          serverId: access.server.id,
          changes: { sql: body.sql.slice(0, 2000) },
        })
      return r
    },
  })

  // ── Hosts ───────────────────────────────────────────────────────────────
  const adm = router(app, '/admin/database-hosts', 'Databases')
  const hostBody = z.object({
    name: z.string().trim().min(1).max(60),
    engine: z.enum(['mysql', 'postgres', 'redis']),
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535),
    publicHost: z.string().max(253).nullable().default(null),
    username: z.string().max(100),
    password: z.string().max(500),
    maxDatabases: z.number().int().min(1).nullable().default(null),
    nodeId: z.uuid().nullable().default(null),
  })
  const test = async (h: Host) => {
    const a = await admin(h)
    try {
      await a.check()
    } finally {
      a.close()
    }
  }
  adm('GET /', {
    summary: 'List database hosts',
    policy: { admin: 'admin.databases.manage' },
    response: z.array(hostBody.omit({ password: true }).extend({ id: z.string(), databases: z.number() })),
    handler: async () =>
      (
        await db
          .selectFrom('database_hosts as h')
          .selectAll('h')
          .select((e) =>
            e
              .selectFrom('databases')
              .select((x) => x.fn.countAll<number>().as('n'))
              .whereRef('host_id', '=', 'h.id')
              .as('n'),
          )
          .orderBy('name')
          .execute()
      ).map((h) => ({
        id: h.id,
        name: h.name,
        engine: h.engine as Engine,
        host: h.host,
        port: h.port,
        publicHost: h.public_host,
        username: h.admin_user,
        maxDatabases: h.max_databases,
        nodeId: h.node_id,
        databases: Number(h.n),
      })),
  })
  adm('POST /', {
    summary: 'Add a database host. The login is tested first.',
    policy: { admin: 'admin.databases.manage', elevated: true },
    status: 201,
    body: hostBody,
    response: z.object({ id: z.string() }),
    handler: async ({ actor, body: b }) => {
      await test({ engine: b.engine, host: b.host, port: b.port, user: b.username, password: b.password })
      const id = uuidv7()
      await db
        .insertInto('database_hosts')
        .values({
          id,
          name: b.name,
          engine: b.engine,
          host: b.host,
          port: b.port,
          public_host: b.publicHost,
          admin_user: b.username,
          admin_password_enc: encrypt(b.password, `database_hosts:admin_password_enc:${id}`),
          max_databases: b.maxDatabases,
          node_id: b.nodeId,
        })
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, {
        action: 'database_host.create',
        targetType: 'database_host',
        targetId: id,
        changes: { name: b.name, engine: b.engine, host: b.host },
      })
      return { id }
    },
  })
  adm('PATCH /:hostId', {
    summary: 'Change a database host',
    policy: { admin: 'admin.databases.manage', elevated: true },
    body: changeOf(hostBody.omit({ engine: true })),
    handler: async ({ actor, params, body: b }) => {
      const h = await db
        .selectFrom('database_hosts')
        .selectAll()
        .where('id', '=', (params as any).hostId)
        .executeTakeFirst()
      if (!h) throw notFound('database_host')
      const cur = hostOf(h)
      if (b.host || b.port || b.username || b.password)
        await test({
          ...cur,
          host: b.host ?? cur.host,
          port: b.port ?? cur.port,
          user: b.username ?? cur.user,
          password: b.password || cur.password,
        })
      await db
        .updateTable('database_hosts')
        .set({
          id: h.id,
          name: b.name,
          host: b.host,
          port: b.port,
          public_host: b.publicHost,
          admin_user: b.username,
          max_databases: b.maxDatabases,
          node_id: b.nodeId,
          ...(b.password
            ? { admin_password_enc: encrypt(b.password, `database_hosts:admin_password_enc:${h.id}`) }
            : {}),
        })
        .where('id', '=', h.id)
        .execute()
        .catch((e) => {
          throw isUnique(e) ? conflict('name_taken') : e
        })
      await audit(actor, {
        action: 'database_host.update',
        targetType: 'database_host',
        targetId: h.id,
        changes: { name: b.name, host: b.host, port: b.port, passwordChanged: !!b.password },
      })
    },
  })
  adm('DELETE /:hostId', {
    summary: 'Remove an unused database host',
    policy: { admin: 'admin.databases.manage', elevated: true },
    handler: async ({ actor, params }) => {
      await db
        .deleteFrom('database_hosts')
        .where('id', '=', (params as any).hostId)
        .execute()
        .catch((e) => {
          throw isForeignKey(e) ? conflict('host_in_use') : e
        })
      await audit(actor, {
        action: 'database_host.delete',
        targetType: 'database_host',
        targetId: (params as any).hostId,
      })
    },
  })
}

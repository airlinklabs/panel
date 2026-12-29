import mysql from 'mysql2'
import pg from 'pg'
import Cursor from 'pg-cursor'
import { createClient } from 'redis'
import { ApiError, invalid } from './errors.ts'

export type Engine = 'mysql' | 'postgres' | 'redis'
export interface Host {
  engine: Engine
  host: string
  port: number
  user: string
  password: string
  database?: string
}
export interface Result {
  columns: string[]
  rows: unknown[][]
  affected: number | null
  truncated: boolean
  ms: number
}
export interface Session {
  run(text: string, values?: unknown[], max?: number): Promise<Result>
  close(): void
}

const failed = (e: unknown) =>
  new ApiError(422, 'database_error', { message: String((e as Error).message ?? e).slice(0, 2000) })
const plain = (v: unknown): unknown =>
  typeof v === 'bigint'
    ? v.toString()
    : v instanceof Date
      ? v.toISOString()
      : Buffer.isBuffer(v)
        ? `0x${v.subarray(0, 512).toString('hex')}`
        : v && typeof v === 'object'
          ? JSON.stringify(v)
          : v

/** One connection. Results are cut off while they stream in, so a huge table cannot exhaust the panel. */
export async function open(h: Host, readOnly = false): Promise<Session> {
  const wrap = (
    f: (text: string, values: unknown[], max: number) => Promise<Omit<Result, 'ms'>>,
    close: () => void,
  ): Session => ({
    close,
    async run(text, values = [], max = 1000) {
      const t = performance.now()
      try {
        return { ...(await f(text, values, max)), ms: Math.round(performance.now() - t) }
      } catch (e) {
        throw failed(e)
      }
    },
  })
  if (h.engine === 'mysql') {
    const c = mysql.createConnection({
      host: h.host,
      port: h.port,
      user: h.user,
      password: h.password,
      database: h.database,
      connectTimeout: 8000,
      supportBigNumbers: true,
      bigNumberStrings: true,
      dateStrings: true,
      multipleStatements: false,
      rowsAsArray: true,
      enableKeepAlive: true,
    })
    c.on('error', () => {})
    const q = (text: string) =>
      new Promise<void>((ok, no) => c.query(text, (e: unknown) => (e ? no(e) : ok())))
    try {
      await new Promise<void>((ok, no) => c.connect((e) => (e ? no(e) : ok())))
      await q('set session max_execution_time = 20000').catch(() => q('set session max_statement_time = 20'))
      // The session is read-only too: statements such as CREATE end the transaction first and would run outside of it.
      if (readOnly) {
        await q('set session transaction read only')
        await q('start transaction read only')
      }
    } catch (e) {
      c.destroy()
      throw new ApiError(502, 'database_unreachable', { message: (e as Error).message })
    }
    return wrap(
      (text, values, max) =>
        new Promise((ok, no) => {
          const rows: unknown[][] = []
          let columns: string[] = []
          let affected: number | null = null
          const query = c.query(text, values as any[])
          const kill = setTimeout(() => {
            c.destroy()
            no(new Error('The query ran for more than 25 seconds.'))
          }, 25_000)
          query
            .on('error', (e: Error) => {
              clearTimeout(kill)
              no(e)
            })
            .on('fields', (f: any[]) => {
              columns = (f ?? []).map((x) => x.name)
            })
            .on('result', (r: any) => {
              if (!Array.isArray(r)) {
                affected = r.affectedRows ?? null
                return
              }
              if (rows.length < max) return void rows.push(r.map(plain))
              clearTimeout(kill)
              c.destroy()
              ok({ columns, rows, affected: null, truncated: true })
            })
            .on('end', () => {
              clearTimeout(kill)
              ok({ columns, rows, affected, truncated: false })
            })
        }),
      () => c.destroy(),
    )
  }
  const c = new pg.Client({
    host: h.host,
    port: h.port,
    user: h.user,
    password: h.password,
    database: h.database ?? 'postgres',
    connectionTimeoutMillis: 8000,
    statement_timeout: 20_000,
    types: { getTypeParser: () => (v: any) => v } as any,
  })
  c.on('error', () => {})
  try {
    await c.connect()
    if (readOnly) await c.query('begin read only')
  } catch (e) {
    void c.end().catch(() => {})
    throw new ApiError(502, 'database_unreachable', { message: (e as Error).message })
  }
  return wrap(
    async (text, values, max) => {
      const cur = c.query(new Cursor(text, values as any[], { rowMode: 'array' } as any)) as any
      const [rows, res] = await new Promise<[unknown[][], any]>((ok, no) =>
        cur.read(max + 1, (e: Error, r: unknown[][], x: any) => (e ? no(e) : ok([r, x]))),
      )
      await cur.close().catch(() => {})
      return {
        columns: (res?.fields ?? []).map((f: any) => f.name),
        rows: rows.slice(0, max).map((r) => r.map(plain)),
        affected: res?.fields?.length ? null : (res?.rowCount ?? null),
        truncated: rows.length > max,
      }
    },
    () => void c.end().catch(() => {}),
  )
}
export async function redis(h: Host) {
  const c = createClient({
    username: h.user || undefined,
    password: h.password || undefined,
    socket: { host: h.host, port: h.port, connectTimeout: 8000, reconnectStrategy: false },
  })
  c.on('error', () => {})
  try {
    await c.connect()
  } catch (e) {
    throw new ApiError(502, 'database_unreachable', { message: (e as Error).message })
  }
  return c
}
/** Identifiers cannot be bound as parameters, so they are quoted by the rules of the engine. */
export const ident = (e: Engine, name: string) => {
  if (!name || name.includes('\0') || name.length > 128) throw invalid('invalid_identifier')
  return e === 'mysql' ? `\`${name.replaceAll('`', '``')}\`` : `"${name.replaceAll('"', '""')}"`
}
export const literal = (e: Engine, v: string) =>
  e === 'mysql' ? `'${v.replace(/[\\']/g, '\\$&')}'` : `'${v.replaceAll("'", "''")}'`

const NAME = /^[A-Za-z0-9_]+$/
const need = (...n: string[]) => {
  for (const x of n) if (!NAME.test(x)) throw invalid('invalid_identifier')
}
/** What a host must be able to do for servers. Names are generated by the panel and checked here again. */
export async function admin(h: Host) {
  if (h.engine === 'redis') {
    const r = await redis(h)
    const x = async (...a: string[]) => {
      try {
        return await r.sendCommand(a)
      } catch (e) {
        throw failed(e)
      }
    }
    const save = () => r.sendCommand(['ACL', 'SAVE']).catch(() => {})
    return {
      close: () => void r.close().catch(() => {}),
      check: async () => void (await x('ACL', 'WHOAMI')),
      async create(db: string, user: string, pass: string) {
        need(db, user)
        await x(
          'ACL',
          'SETUSER',
          user,
          'reset',
          'on',
          `>${pass}`,
          `~${db}:*`,
          `&${db}:*`,
          '+@all',
          '-@admin',
          '-@dangerous',
          '+keys',
          '+info',
          '-flushall',
          '-flushdb',
          '-swapdb',
        )
        await save()
      },
      async rotate(_db: string, user: string, pass: string) {
        need(user)
        await x('ACL', 'SETUSER', user, 'resetpass', `>${pass}`)
        await save()
      },
      async hosts() {},
      async drop(db: string, user: string) {
        need(db, user)
        await x('ACL', 'DELUSER', user)
        await save()
        let cur = '0'
        do {
          const [next, keys] = (await x('SCAN', cur, 'MATCH', `${db}:*`, 'COUNT', '500')) as unknown as [
            string,
            string[],
          ]
          if (keys.length) await x('UNLINK', ...keys)
          cur = String(next)
        } while (cur !== '0')
      },
      async size() {
        return null
      },
    }
  }
  const s = await open(h)
  const run = (t: string, v?: unknown[]) => s.run(t, v)
  if (h.engine === 'mysql') {
    const who = (u: string, from: string) => {
      if (!/^[\w.%:/-]{1,60}$/.test(from)) throw invalid('invalid_allowed_hosts')
      return `'${u}'@'${from}'`
    }
    return {
      close: s.close,
      check: async () => void (await run('select 1')),
      async create(db: string, user: string, pass: string, from: string) {
        need(db, user)
        await run(`create database \`${db}\` character set utf8mb4`)
        await run(`create user ${who(user, from)} identified by ${literal('mysql', pass)}`)
        await run(`grant all privileges on \`${db.replaceAll('_', '\\_')}\`.* to ${who(user, from)}`)
      },
      async rotate(_db: string, user: string, pass: string, from: string) {
        need(user)
        await run(`alter user ${who(user, from)} identified by ${literal('mysql', pass)}`)
      },
      async hosts(user: string, from: string, to: string) {
        need(user)
        await run(`rename user ${who(user, from)} to ${who(user, to)}`)
      },
      async drop(db: string, user: string, from: string) {
        need(db, user)
        await run(`drop database if exists \`${db}\``)
        await run(`drop user if exists ${who(user, from)}`)
      },
      async size(db: string) {
        const r = await run(
          'select coalesce(sum(data_length + index_length), 0) from information_schema.tables where table_schema = ?',
          [db],
        )
        return Number(r.rows[0]![0])
      },
    }
  }
  return {
    close: s.close,
    check: async () => void (await run('select 1')),
    async create(db: string, user: string, pass: string) {
      need(db, user)
      await run(
        `create role "${user}" login nosuperuser nocreatedb nocreaterole password ${literal('postgres', pass)}`,
      )
      await run(`grant "${user}" to current_user`).catch(() => {})
      await run(`create database "${db}" owner "${user}"`)
      await run(`revoke all on database "${db}" from public`)
    },
    async rotate(_db: string, user: string, pass: string) {
      need(user)
      await run(`alter role "${user}" password ${literal('postgres', pass)}`)
    },
    async hosts() {},
    async drop(db: string, user: string) {
      need(db, user)
      await run(`drop database if exists "${db}" with (force)`)
      await run(`drop role if exists "${user}"`)
    },
    async size(db: string) {
      const r = await run('select pg_database_size($1)', [db])
      return Number(r.rows[0]![0])
    },
  }
}

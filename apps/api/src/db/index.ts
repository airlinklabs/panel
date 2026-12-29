import { Kysely, PostgresDialect, type Transaction } from 'kysely'
import pg from 'pg'
import { config } from '../core/config.ts'
import type { DB } from '../gen/db.ts'

// int8 values here are byte counts, counters and generations, all below 2^53.
pg.types.setTypeParser(20, Number)

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 20,
  // Compiling a query takes longer than running any of ours.
  onConnect: async (c) => void (await c.query('set jit = off')),
})
pool.on('error', (err) => console.error('database connection lost:', err.message))
pool.on('connect', (c) => c.on('error', () => {}))
export const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) })
export type Db = Kysely<DB> | Transaction<DB>
export type { DB }

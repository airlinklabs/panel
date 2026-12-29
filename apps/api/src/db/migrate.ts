import { readdirSync, readFileSync } from 'node:fs'
import { runMigrations } from 'graphile-worker'
import pg from 'pg'
import { config } from '../core/config.ts'

const dir = new URL(process.env.AIRLINK_BUNDLED ? './migrations/' : '../../migrations/', import.meta.url)

export async function migrate(url = config.databaseUrl): Promise<string[]> {
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  const applied: string[] = []
  try {
    await c.query('select pg_advisory_lock(727274)')
    await c.query(
      'create table if not exists _migrations (name text primary key, at timestamptz not null default now())',
    )
    const done = new Set((await c.query('select name from _migrations')).rows.map((r) => r.name))
    for (const name of readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      if (done.has(name)) continue
      await c.query('begin')
      try {
        await c.query(readFileSync(new URL(name, dir), 'utf8'))
        await c.query('insert into _migrations (name) values ($1)', [name])
        await c.query('commit')
      } catch (e) {
        await c.query('rollback')
        throw new Error(`Migration ${name} failed: ${(e as Error).message}`, { cause: e })
      }
      applied.push(name)
    }
  } finally {
    await c.end()
  }
  await runMigrations({ connectionString: url })
  return applied
}
if (import.meta.main) {
  const a = await migrate()
  console.log(a.length ? `Applied ${a.join(', ')}` : 'Database is up to date')
}

import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from 'pg'

/** Every run gets its own empty database and data folder, so tests never touch a real panel. */
export default async function setup() {
  const base = new URL(
    process.env.TEST_DATABASE_URL ??
      process.env.DATABASE_URL ??
      'postgres://airlink:airlink@127.0.0.1:5432/airlink',
  )
  const name = `airlink_test_${randomBytes(4).toString('hex')}`
  const admin = new Client({ connectionString: base.href })
  await admin.connect()
  await admin.query(`create database ${name}`)
  const dir = mkdtempSync(join(tmpdir(), 'airlink-test-'))
  writeFileSync(join(dir, 'master.key'), `k1:${randomBytes(32).toString('base64')}\n`)
  const url = new URL(base)
  url.pathname = `/${name}`
  Object.assign(process.env, {
    DATABASE_URL: url.href,
    AIRLINK_DATA: dir,
    AIRLINK_MASTER_KEY_FILE: join(dir, 'master.key'),
    AIRLINK_LOG: 'error',
    AIRLINK_URL: 'http://localhost:5173',
    AIRLINK_WEB: join(dir, 'web'),
  })
  const { migrate } = await import('../src/db/migrate.ts')
  await migrate()
  const { pool } = await import('../src/db/index.ts').catch(() => ({ pool: null }))
  await pool?.end()
  return async () => {
    await admin.query(`drop database if exists ${name} with (force)`)
    await admin.end()
    rmSync(dir, { recursive: true, force: true })
  }
}

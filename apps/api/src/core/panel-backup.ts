import { spawn } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip } from 'node:zlib'
import tar from 'tar-stream'
import { config, version } from './config.ts'
import { derivedKey, keyFingerprint } from './crypto.ts'

/**
 * A backup of the panel is one file: database, extensions and a manifest, packed and encrypted with a key derived from
 * the master key. The master key itself is never inside, so a stolen backup is worthless and a lost key cannot be replaced.
 *
 * Layout: "ALBK1\n", key fingerprint, "\n", 12 bytes IV, AES-256-GCM(gzip(tar)), 16 bytes tag.
 */
const MAGIC = 'ALBK1\n'
export const backupDir = () => resolve(config.dataDir, 'panel-backups')
export const NAME = /^airlink-panel-\d{8}-\d{6}\.albk$/
/** Only what cannot be recreated. */
const folders = ['extensions']

/** The password goes through the environment, because other users can read the arguments of a process. */
function pg(tool: string, args: string[], url = config.databaseUrl) {
  const u = new URL(url)
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    PGHOST: decodeURIComponent(u.hostname) || u.searchParams.get('host') || undefined,
    PGPORT: u.port || undefined,
    PGUSER: decodeURIComponent(u.username) || undefined,
    PGPASSWORD: decodeURIComponent(u.password) || undefined,
    PGDATABASE: u.pathname.slice(1),
    PGSSLMODE: u.searchParams.get('sslmode') ?? undefined,
  }
  const p = spawn(tool, args, { env, stdio: ['ignore', 'ignore', 'pipe'] })
  let err = ''
  p.stderr.on('data', (d) => {
    err = (err + d).slice(-4000)
  })
  return new Promise<void>((ok, no) => {
    p.on('error', (e) =>
      no(
        new Error(
          (e as NodeJS.ErrnoException).code === 'ENOENT'
            ? `${tool} is not installed. Install the PostgreSQL client tools.`
            : e.message,
        ),
      ),
    )
    p.on('close', (c) => (c === 0 ? ok() : no(new Error(`${tool} failed: ${err.trim()}`))))
  })
}
async function* walk(dir: string, base = ''): AsyncGenerator<string> {
  if (!existsSync(join(dir, base))) return
  for (const e of await readdir(join(dir, base), { withFileTypes: true })) {
    const p = base ? `${base}/${e.name}` : e.name
    if (e.isDirectory()) yield* walk(dir, p)
    else if (e.isFile()) yield p
  }
}

export async function createPanelBackup(): Promise<{ name: string; path: string; size: number }> {
  await mkdir(backupDir(), { recursive: true, mode: 0o700 })
  const name = `airlink-panel-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}.albk`
  const tmp = await mkdtemp(join(backupDir(), '.tmp-'))
  try {
    const dump = join(tmp, 'db.dump')
    await pg('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--file', dump])
    const pack = tar.pack()
    const add = async (path: string, as: string) => {
      const e = pack.entry({ name: as, size: (await stat(path)).size, mode: 0o600 })
      await pipeline(createReadStream(path), e)
    }
    const fill = (async () => {
      pack.entry(
        { name: 'manifest.json' },
        JSON.stringify({
          format: 1,
          version,
          createdAt: new Date().toISOString(),
          url: config.url.origin,
          key: keyFingerprint(),
        }),
      )
      await add(dump, 'db.dump')
      for (const f of folders)
        for await (const p of walk(resolve(config.dataDir, f)))
          await add(resolve(config.dataDir, f, p), `data/${f}/${p}`)
      pack.finalize()
    })()
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', derivedKey('panel-backup')!, iv)
    const out = join(tmp, 'out')
    await writeFile(out, Buffer.concat([Buffer.from(`${MAGIC}${keyFingerprint()}\n`), iv]), { mode: 0o600 })
    await Promise.all([fill, pipeline(pack, createGzip(), cipher, createWriteStream(out, { flags: 'a' }))])
    await writeFile(out, cipher.getAuthTag(), { flag: 'a' })
    const path = join(backupDir(), name)
    await rename(out, path)
    return { name, path, size: (await stat(path)).size }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

export async function readHeader(path: string) {
  const f = await open(path)
  try {
    const { buffer } = await f.read(Buffer.alloc(200), 0, 200, 0)
    const text = buffer.toString('latin1')
    const end = text.indexOf('\n', MAGIC.length)
    if (!text.startsWith(MAGIC) || end < 0) throw new Error('This is not an Airlink panel backup.')
    return {
      fingerprint: text.slice(MAGIC.length, end),
      iv: Buffer.from(buffer.subarray(end + 1, end + 13)),
      start: end + 13,
      size: (await f.stat()).size,
    }
  } finally {
    await f.close()
  }
}
/** Decrypts and unpacks into a folder. The caller may only use it after this returned, because the seal is checked last. */
export async function unpackPanelBackup(path: string, to: string) {
  const h = await readHeader(path)
  const key = derivedKey('panel-backup', h.fingerprint)
  if (!key)
    throw new Error(
      `This backup needs the master key ${h.fingerprint}. The current key is ${keyFingerprint()}. Put the old key file in place first: ${config.masterKeyFile}`,
    )
  const f = await open(path)
  const tag = (await f.read(Buffer.alloc(16), 0, 16, h.size - 16).finally(() => f.close())).buffer
  const d = createDecipheriv('aes-256-gcm', key, h.iv).setAuthTag(tag)
  const packed = join(to, 'packed')
  await pipeline(
    createReadStream(path, { start: h.start, end: h.size - 17 }),
    d,
    createWriteStream(packed, { mode: 0o600 }),
  ).catch(() => {
    throw new Error('The backup is damaged.')
  })
  const x = tar.extract()
  x.on('entry', (e, stream, next) => {
    const target = resolve(to, 'content', e.name)
    if (!target.startsWith(`${resolve(to, 'content')}/`) || e.type !== 'file') {
      stream.resume()
      return next(new Error('The backup contains an unsafe path.'))
    }
    void mkdir(resolve(target, '..'), { recursive: true })
      .then(() => pipeline(stream, createWriteStream(target, { mode: 0o600 })))
      .then(() => next(), next)
  })
  await pipeline(createReadStream(packed), createGunzip(), x)
  await rm(packed)
  return JSON.parse(await readFile(join(to, 'content', 'manifest.json'), 'utf8')) as {
    version: string
    createdAt: string
    url: string
  }
}
/** Replaces the database and the extensions. The panel has to be stopped. */
export async function restorePanelBackup(path: string) {
  await mkdir(backupDir(), { recursive: true, mode: 0o700 })
  const tmp = await mkdtemp(join(backupDir(), '.tmp-'))
  try {
    const manifest = await unpackPanelBackup(path, tmp)
    const { Client } = (await import('pg')).default
    const c = new Client({ connectionString: config.databaseUrl })
    await c.connect()
    try {
      const { rows } = await c.query(
        `select nspname from pg_namespace where nspname in ('public', 'graphile_worker') or nspname like 'plugin\\_%'`,
      )
      for (const r of rows) await c.query(`drop schema "${r.nspname}" cascade`)
      await c.query('create schema public')
    } finally {
      await c.end()
    }
    await pg('pg_restore', [
      '--no-owner',
      '--no-privileges',
      '--exit-on-error',
      '--dbname',
      new URL(config.databaseUrl).pathname.slice(1),
      ...(await listWithoutPublic(join(tmp, 'content', 'db.dump'), tmp)),
      join(tmp, 'content', 'db.dump'),
    ])
    for (const f of folders) {
      const now = resolve(config.dataDir, f)
      const from = join(tmp, 'content', 'data', f)
      await rm(now, { recursive: true, force: true })
      if (existsSync(from)) await rename(from, now)
    }
    return manifest
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
/** Extensions of PostgreSQL that the role may not comment on or recreate would stop the restore. */
async function listWithoutPublic(dump: string, tmp: string): Promise<string[]> {
  const list = await new Promise<string>((ok, no) => {
    const p = spawn('pg_restore', ['--list', dump])
    let o = ''
    p.stdout.on('data', (d) => {
      o += d
    })
    p.on('error', no)
    p.on('close', () => ok(o))
  })
  const file = join(tmp, 'list')
  await writeFile(
    file,
    list
      .split('\n')
      .filter((l) => !/ SCHEMA - public | COMMENT - (EXTENSION|SCHEMA)/.test(l))
      .join('\n'),
  )
  return ['--use-list', file]
}

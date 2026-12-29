import { existsSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

/** Administration without the web interface. The `airlink` command calls this for everything that needs the database. */
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    email: { type: 'string' },
    username: { type: 'string' },
    out: { type: 'string' },
    ports: { type: 'string' },
    address: { type: 'string' },
    yes: { type: 'boolean' },
    json: { type: 'boolean' },
  },
})
const [cmd, ...args] = positionals
const { config, version } = await import('./core/config.ts')
const usage = `Airlink ${version}
  first-admin [--email E] [--json]    create the first administrator with a password for the first login
  setup-link                          one-time link to create the first administrator
  admin create --email E --username N create an administrator and print a link to choose a password
  admin reset <user>                  print a link to choose a new password
  admin disable-2fa <user>            remove the second factor of an account
  admin grant <user>                  make an account an administrator
  node add NAME [--address IP] [--ports 25565-25664]
                                      create a node and print its one-time token
  safe-mode on|off                    start without plugins and themes
  backup [--out FILE]                 save database and extensions, encrypted with the master key
  restore FILE --yes                  replace database and extensions with a backup (stop the panel first)
  key                                 show which master key is in use
  migrate                             bring the database to this version
  check                               test database, key and nodes`
const say = (t: string) => console.log(t)
const fail = (t: string): never => {
  console.error(t)
  process.exit(1)
}

async function run() {
  if (cmd === 'safe-mode') {
    const f = join(config.dataDir, 'safe-mode')
    if (args[0] === 'on') writeFileSync(f, '')
    else if (args[0] === 'off') await rm(f, { force: true })
    else return say(existsSync(f) ? 'on' : 'off')
    return say(`Safe mode is ${args[0]}. Restart the panel to apply it.`)
  }
  if (cmd === 'migrate') {
    const { migrate } = await import('./db/migrate.ts')
    const a = await migrate()
    return say(a.length ? `Applied ${a.join(', ')}` : 'The database is up to date.')
  }
  if (cmd === 'key') {
    const { keyFingerprint } = await import('./core/crypto.ts')
    return say(`${keyFingerprint()}  ${resolve(config.masterKeyFile)}`)
  }
  if (cmd === 'backup') {
    const { createPanelBackup } = await import('./core/panel-backup.ts')
    const { copyFile } = await import('node:fs/promises')
    const b = await createPanelBackup()
    if (values.out) {
      await copyFile(b.path, values.out)
      await rm(b.path)
    }
    const { keyFingerprint } = await import('./core/crypto.ts')
    say(resolve(values.out ?? b.path))
    if (!values.json)
      console.error(
        `Keep the master key ${keyFingerprint()} somewhere else too: ${resolve(config.masterKeyFile)}\nWithout it nobody can read this backup.`,
      )
    return
  }
  if (cmd === 'restore') {
    if (!args[0] || !existsSync(args[0])) fail('Name the backup file.')
    if (!values.yes) fail('This replaces the current database. Run it again with --yes.')
    const { restorePanelBackup } = await import('./core/panel-backup.ts')
    const m = await restorePanelBackup(args[0]!)
    const { migrate } = await import('./db/migrate.ts')
    await migrate()
    return say(`Restored the backup of ${m.createdAt} (version ${m.version}).`)
  }
  if (!['setup-link', 'first-admin', 'admin', 'node', 'check'].includes(cmd ?? '')) return say(usage)
  const { db, pool } = await import('./db/index.ts')
  try {
    const { issueToken } = await import('./core/auth.ts')
    const { audit } = await import('./core/audit.ts')
    const auth = await import('./modules/auth.ts')
    const find = async (q: string | undefined) =>
      (await db
        .selectFrom('users')
        .selectAll()
        .where((e) => e.or([e('email', '=', q ?? ''), e('username', '=', q ?? '')]))
        .executeTakeFirst()) ?? fail(`There is no account ${q ?? ''}.`)
    const link = async (id: string) =>
      say(
        `${new URL(`/reset?token=${await issueToken('password.reset', id, 60)}`, config.url)}\nThe link works once, for one hour.`,
      )
    if (cmd === 'setup-link') {
      if (!(await auth.setupRequired())) fail('Airlink is already set up. Use: airlink admin create')
      return say(String(new URL(`/setup?token=${await issueToken('setup', null, 1440)}`, config.url)))
    }
    if (cmd === 'first-admin') {
      if (!(await auth.setupRequired())) fail('Airlink is already set up. Use: airlink admin create')
      const { randomInt } = await import('node:crypto')
      // Read from a screen and typed by hand, so without letters that look alike. 20 of them are about 98 bits.
      const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
      const password = Array.from({ length: 4 }, () =>
        Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join(''),
      ).join('-')
      const email = values.email || 'admin@airlink.invalid'
      if (!auth.email.safeParse(email).success) fail(`${email} is not an email address.`)
      const username = values.username || 'admin'
      const id = await auth.createUser({
        email,
        username,
        password,
        verified: true,
        mustChangePassword: true,
      })
      await auth.grantAdministrator(id)
      await audit(null, { action: 'cli.admin.create', targetType: 'user', targetId: id })
      return say(
        values.json ? JSON.stringify({ username, password }) : `Username: ${username}\nPassword: ${password}`,
      )
    }
    if (cmd === 'check') {
      const { rows } = await pool.query(
        'select count(*)::int as servers, (select count(*)::int from nodes) as nodes, (select count(*)::int from nodes where status = $1) as online from servers where deleted_at is null',
        ['online'],
      )
      return say(JSON.stringify({ version, database: true, ...rows[0] }))
    }
    if (cmd === 'node') {
      if (args[0] !== 'add' || !args[1]) fail('Use: node add NAME [--address IP] [--ports 25565-25664]')
      const { addNode } = await import('./modules/nodes.ts')
      const n = await addNode(args[1]!, values.address ?? null, values.ports)
      await audit(null, {
        action: 'node.create',
        targetType: 'node',
        targetId: n.id,
        changes: { name: args[1] },
      })
      return say(values.json ? JSON.stringify(n) : n.token)
    }
    if (args[0] === 'create') {
      if (!values.email || !values.username) fail('Use --email and --username.')
      const id = await auth.createUser({ email: values.email!, username: values.username!, verified: true })
      await auth.grantAdministrator(id)
      await audit(null, { action: 'cli.admin.create', targetType: 'user', targetId: id })
      return await link(id)
    }
    const u = (await find(args[1]))!
    if (args[0] === 'reset') {
      await audit(null, { action: 'cli.admin.reset', targetType: 'user', targetId: u.id })
      return await link(u.id)
    }
    if (args[0] === 'grant') {
      await auth.grantAdministrator(u.id)
      await audit(null, { action: 'cli.admin.grant', targetType: 'user', targetId: u.id })
      return say(`${u.username} is an administrator now.`)
    }
    if (args[0] === 'disable-2fa') {
      for (const t of ['totp_secrets', 'webauthn_credentials', 'recovery_codes'] as const)
        await db.deleteFrom(t).where('user_id', '=', u.id).execute()
      await audit(null, { action: 'cli.admin.disable_2fa', targetType: 'user', targetId: u.id })
      return say(`The second factor of ${u.username} was removed.`)
    }
    say(usage)
  } finally {
    await pool.end()
  }
}
await run().catch((e) => fail((e as Error).message))
process.exit(0)

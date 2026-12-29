import { createCipheriv, createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, expect, it } from 'vitest'
import { importEgg } from '../src/core/egg.ts'
import { laravel } from '../src/migrate/laravel.ts'
import { mapPermissions, read } from '../src/migrate/source.ts'

const dir = mkdtempSync(join(tmpdir(), 'airlink-migrate-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const id = '01900000-0000-7000-8000-00000000000'
/** Writes rows as tables. Column names are the ones the panels' own migrations create. */
function database(n: number, tables: Record<string, Record<string, unknown>[]>) {
  const file = join(dir, `${id}${n}`)
  const d = new DatabaseSync(file)
  for (const [t, rows] of Object.entries(tables)) {
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))]
    d.exec(`create table "${t}" (${cols.map((c) => `"${c}"`).join(',')})`)
    for (const r of rows)
      d.prepare(`insert into "${t}" values (${cols.map(() => '?').join(',')})`).run(
        ...cols.map((c) =>
          r[c] === undefined
            ? null
            : typeof r[c] === 'object' && r[c] !== null
              ? JSON.stringify(r[c])
              : (r[c] as string),
        ),
      )
  }
  d.close()
  return { type: 'sqlite' as const, file: `${id}${n}` }
}
const path = (f: string) => join(dir, f)
const key = randomBytes(32)
const appKey = `base64:${key.toString('base64')}`
function seal(text: string) {
  const iv = randomBytes(16)
  const c = createCipheriv('aes-256-cbc', key, iv)
  const value = Buffer.concat([c.update(text), c.final()]).toString('base64')
  return Buffer.from(
    JSON.stringify({
      iv: iv.toString('base64'),
      value,
      mac: createHmac('sha256', key)
        .update(iv.toString('base64') + value)
        .digest('hex'),
      tag: '',
    }),
  ).toString('base64')
}
it('opens values that Laravel encrypted', () => {
  expect(laravel(appKey)(seal('plain'))).toBe('plain')
  expect(laravel(appKey)(seal('s:5:"ab"cd";'))).toBe('ab"cd')
  expect(() => laravel(`base64:${randomBytes(32).toString('base64')}`)(seal('x'))).toThrow('app_key_wrong')
})
it('reads a Pelican database', async () => {
  const database1 = database(1, {
    users: [
      {
        id: 1,
        username: 'root',
        email: 'r@x.test',
        password: '$2y$12$x',
        language: 'de',
        mfa_app_secret: seal('JBSWY3DPEHPK3PXP'),
      },
      { id: 2, username: 'b', email: 'b@x.test', password: '$2y$12$x' },
    ],
    roles: [{ id: 5, name: 'Root Admin' }],
    model_has_roles: [{ role_id: 5, model_type: 'user', model_id: 1 }],
    nodes: [{ id: 1, name: 'n', fqdn: 'n.test', memory: 1024, disk: 0, daemon_base: '/srv/pelican' }],
    eggs: [
      {
        id: 1,
        name: 'Base',
        author: 'a@b.c',
        config_stop: 'stop',
        config_files: '{}',
        config_startup: '{"done":"up"}',
        config_logs: '{}',
        script_install: 'echo base',
        docker_images: { x: 'i:1' },
        startup_commands: { Default: 'run {{A}}' },
      },
      {
        id: 2,
        name: 'Child',
        author: 'a@b.c',
        config_from: 1,
        copy_script_from: 1,
        docker_images: { x: 'i:2' },
        startup_commands: { Default: 'child' },
      },
    ],
    egg_variables: [
      {
        id: 9,
        egg_id: 1,
        name: 'A',
        description: '',
        env_variable: 'A',
        default_value: '1',
        user_viewable: 1,
        user_editable: 1,
        rules: ['required', 'string'],
      },
    ],
    servers: [
      {
        id: 7,
        uuid: `${id}9`,
        uuid_short: '01900000',
        node_id: 1,
        name: 's',
        owner_id: 1,
        memory: 512,
        swap: 0,
        disk: 1024,
        io: 500,
        cpu: 50,
        egg_id: 1,
        startup: 'run {{A}}',
        image: 'i:1',
        oom_killer: 0,
        allocation_id: 3,
        allocation_limit: 1,
        database_limit: 0,
        backup_limit: 1,
      },
    ],
    server_variables: [{ server_id: 7, variable_id: 9, variable_value: '5' }],
    allocations: [
      { id: 3, node_id: 1, ip: '1.2.3.4', port: 25565, server_id: 7 },
      { id: 4, node_id: 1, ip: '1.2.3.4', port: 25566 },
    ],
    schedules: [
      {
        id: 1,
        server_id: 7,
        name: 'x',
        cron_minute: '0',
        cron_hour: '1',
        cron_day_of_month: '*',
        cron_month: '*',
        cron_day_of_week: '*',
        is_active: 1,
        timezone: 'Europe/Berlin',
      },
    ],
    tasks: [{ schedule_id: 1, sequence_id: 1, action: 'power', payload: 'restart', time_offset: 0 }],
    backup_hosts: [
      { id: 1, schema: 'wings' },
      { id: 2, schema: 's3' },
    ],
    backups: [
      {
        id: 1,
        server_id: 7,
        uuid: 'b1',
        name: 'one',
        is_successful: 1,
        ignored_files: '"[\\"*.log\\"]"',
        backup_host_id: 1,
        created_at: '2026-01-02 03:04:05',
      },
      { id: 2, server_id: 7, uuid: 'b2', name: 'two', is_successful: 1, backup_host_id: 2 },
      { id: 3, server_id: 7, uuid: 'b3', name: 'failed', is_successful: 0, backup_host_id: 1 },
    ],
  })
  const m = await read({ kind: 'pelican', database: database1, appKey }, path)
  expect(m.users.map((u) => [u.admin, u.totp])).toEqual([
    [true, 'JBSWY3DPEHPK3PXP'],
    [false, null],
  ])
  expect(importEgg(m.images[1]!.source).spec).toMatchObject({
    startup: 'child',
    stop: { type: 'command', value: 'stop' },
    done: ['up'],
    install: { script: 'echo base' },
  })
  const s = m.servers[0]!
  expect(s).toMatchObject({
    short: '01900000',
    limits: { memory: 512 * 1024 ** 2, oomKill: false },
    variables: { A: '5' },
    ports: [{ port: 25565, primary: true }],
  })
  expect(s.backups.map((b) => [b.file, b.local])).toEqual([
    ['b1.tar.gz', true],
    ['b2.tar.gz', false],
  ])
  expect(s.backups.map((b) => b.ignore)).toEqual([['*.log'], []])
  expect(s.backups[0]!.createdAt.toISOString()).toBe('2026-01-02T03:04:05.000Z')
  expect(s.schedules[0]).toMatchObject({ timezone: 'Europe/Berlin' })
  expect(m.freePorts.map((p) => p.port)).toEqual([25566])
  expect(m.nodes[0]!.volumes).toBe('/srv/pelican')
})
it('reads an Airlink V1 database', async () => {
  const d = database(2, {
    Users: [{ id: 1, email: 'a@x.test', username: null, password: '$2b$12$x', isAdmin: 1, serverLimit: 3 }],
    Images: [
      {
        id: 1,
        name: 'Paper',
        author: 'a',
        dockerImages: [{ 'Java 21': 'i:21' }],
        startup: 'java $ALVKT(JAR)',
        stop: 'stop',
        startup_done: 'Done',
        config_files: '{}',
        scripts: { installation: { script: 'echo hi', container: 'c', entrypoint: 'bash' } },
        variables: [{ name: 'Jar', env: 'JAR', value: 'a.jar' }],
      },
    ],
    Node: [
      {
        id: 1,
        name: 'n',
        ram: 4096,
        cpu: 4,
        disk: 10,
        address: '127.0.0.1',
        allocatedPorts: [25565, 25566, 25570],
      },
    ],
    Server: [
      {
        id: 1,
        UUID: `${id}8`,
        name: 's',
        Ports: [{ Port: '25565:25565', primary: true }, { Port: '25566:25566' }],
        Memory: 2048,
        Cpu: 100,
        Storage: 20,
        Variables: [{ env: 'JAR', value: 'b.jar' }],
        StartCommand: null,
        dockerImage: '{"Java 21":"i:21"}',
        ownerId: 1,
        nodeId: 1,
        imageId: 1,
        Installing: 0,
        Suspended: 0,
      },
    ],
    Backup: [
      {
        id: 1,
        UUID: 'x',
        name: 'b',
        serverId: `${id}8`,
        filePath: 'backups/x.tar.gz',
        createdAt: 1767322800000,
      },
    ],
  })
  const m = await read({ kind: 'airlink-v1', database: d, appKey: '' }, path)
  expect(m.servers[0]).toMatchObject({
    dockerImage: 'i:21',
    limits: { memory: 2 * 1024 ** 3, disk: 20 * 1024 ** 3 },
    variables: { JAR: 'b.jar' },
    ports: [
      { port: 25565, primary: true },
      { port: 25566, primary: false },
    ],
  })
  expect(m.freePorts.map((p) => p.port)).toEqual([25570])
  expect(m.users[0]).toMatchObject({ username: 'a', admin: true, quota: { servers: 3 } })
  expect(importEgg(m.images[0]!.source).spec).toMatchObject({
    done: ['Done'],
    install: { script: 'echo hi' },
    startup: 'java {{JAR}}',
    variables: [{ key: 'JAR', default: 'a.jar' }],
  })
})
it('accepts Airlink V1 images with empty columns', async () => {
  const m = await read(
    {
      kind: 'airlink-v1',
      database: database(4, {
        Users: [{ id: 1, email: 'a@x.test' }],
        Images: [
          {
            id: 1,
            name: 'i',
            dockerImages: '[{"a":"b:1"}]',
            startup: 'run',
            config_files: 'null',
            startup_done: null,
            scripts: 'null',
            variables: 'null',
          },
        ],
      }),
      appKey: '',
    },
    path,
  )
  expect(importEgg(m.images[0]!.source).spec).toMatchObject({ startup: 'run', variables: [] })
})
it('refuses databases of other programs', async () => {
  await expect(
    read({ kind: 'pterodactyl', database: database(3, { things: [{ a: 1 }] }), appKey: '' }, path),
  ).rejects.toMatchObject({ code: 'source_not_recognized' })
})
it('translates permissions', () => {
  expect(
    mapPermissions(['control.console', 'database.view_password', 'file.read-content', 'nothing']),
  ).toEqual(['server.console.send', 'server.databases.credentials', 'server.files.read'])
})

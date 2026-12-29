import { afterAll, beforeAll, expect, test } from 'vitest'
import { uuidv7 } from '../src/core/crypto.ts'
import { messageFrom } from '../src/core/gateway.ts'
import { db } from '../src/db/index.ts'
import { usage } from '../src/modules/servers.ts'
import { boot, server, shutdown, user } from './helpers.ts'

beforeAll(boot)
afterAll(shutdown)

test('a hijacked node has no say about servers of other nodes', async () => {
  const owner = await user()
  const [mine, other] = [await server(owner.id), await server(owner.id)]
  const row = (id: string) =>
    db.selectFrom('servers').select(['node_id', 'state']).where('id', '=', id).executeTakeFirstOrThrow()
  const evil = (await row(mine.id)).node_id
  const { node_id: victim, state } = await row(other.id)
  expect(evil).not.toBe(victim)

  await messageFrom(evil, 'stateReport', { servers: [{ serverId: other.id, state: 'crashed' }], jobs: [] })
  await messageFrom(evil, 'serverEvent', {
    serverId: other.id,
    kind: 'crash',
    state: 'crashed',
    detailJson: '{}',
  })
  expect((await row(other.id)).state).toBe(state)
  await messageFrom(evil, 'auditEvent', {
    serverId: other.id,
    action: 'files.delete',
    userId: owner.id,
    ip: '',
    detailJson: '{}',
  })
  const log = await db.selectFrom('audit_log').select('action').where('server_id', '=', other.id).execute()
  expect(log.filter((l) => /crash|files/.test(l.action))).toEqual([])
  const u = { cpuPercent: 1, memory: 1n, disk: 1n, netRx: 0n, netTx: 0n, players: 0 }
  await messageFrom(evil, 'metrics', {
    servers: [
      { ...u, serverId: other.id },
      { ...u, serverId: mine.id },
    ],
  })
  expect([usage.has(other.id), usage.has(mine.id)]).toEqual([false, true])

  // Jobs
  const job = uuidv7()
  await db
    .insertInto('jobs')
    .values({
      id: job,
      type: 'server.install',
      status: 'running',
      node_id: victim,
      server_id: other.id,
      input: '{}',
    } as any)
    .execute()
  await messageFrom(evil, 'jobUpdate', {
    jobId: job,
    status: 'failed',
    phase: '',
    done: 0n,
    total: 0n,
    unit: '',
    log: ['x'],
    errorCode: 'x',
    errorMessage: '',
    resultJson: '',
  })
  const j = await db.selectFrom('jobs').select('status').where('id', '=', job).executeTakeFirstOrThrow()
  expect(j.status).toBe('running')

  // Backups
  const [target, repo] = [uuidv7(), uuidv7()]
  await db
    .insertInto('backup_targets')
    .values({ id: target, name: target, kind: 'local' } as any)
    .execute()
  await db
    .insertInto('backup_repositories')
    .values({ id: repo, server_id: other.id, target_id: target, password_enc: 'x' } as any)
    .execute()
  const ask = async (node: string) =>
    (await messageFrom(node, 'blobRequest', {
      repoId: repo,
      ops: [{ method: 'GET', key: 'config', prefix: '' }],
    }))!.value as any
  expect((await ask(evil)).error).toBe('repository not found')
  expect((await ask(evil)).urls).toBeUndefined()
})
test('a node reports nonsense', async () => {
  const s = await server((await user()).id)
  const { node_id } = await db
    .selectFrom('servers')
    .select('node_id')
    .where('id', '=', s.id)
    .executeTakeFirstOrThrow()
  await messageFrom(node_id, 'serverEvent', { serverId: "' or 1=1", kind: 'x', state: 'x', detailJson: '{' })
  await messageFrom(node_id, 'stateReport', {
    servers: [{ serverId: s.id, state: '<img src=x>' }],
    jobs: [],
  })
  const r = await db.selectFrom('servers').select('state').where('id', '=', s.id).executeTakeFirstOrThrow()
  expect(r.state).not.toContain('<')
})

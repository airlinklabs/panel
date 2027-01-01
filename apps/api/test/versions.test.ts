import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { uuidv7 } from '../src/core/crypto.ts'
import { boot, db, server, shutdown, subuser, user } from './helpers.ts'

vi.mock('../src/core/gateway.ts', async (actual) => ({
  ...(await actual<typeof import('../src/core/gateway.ts')>()),
  isOnline: () => true,
}))
beforeAll(boot)
afterAll(shutdown)

/** A kept version whose startup settings differ from the ones of now. */
async function version(id: string, settings: object = {}) {
  const now = await db.selectFrom('servers').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
  const target = uuidv7()
  const repo = uuidv7()
  const backup = uuidv7()
  const v = uuidv7()
  await db
    .insertInto('backup_targets')
    .values({ id: target, name: `t-${target}`, kind: 'local' })
    .execute()
  await db
    .insertInto('backup_repositories')
    .values({ id: repo, server_id: id, target_id: target, password_enc: 'x' })
    .execute()
  await db
    .insertInto('backups')
    .values({
      id: backup,
      server_id: id,
      repository_id: repo,
      name: 'version',
      version: true,
      status: 'ready',
      snapshot_id: 'abc',
    })
    .execute()
  await db
    .insertInto('server_versions')
    .values({
      id: v,
      server_id: id,
      backup_id: backup,
      kind: 'assistant',
      settings: JSON.stringify({
        command: now.startup,
        dockerImage: now.docker_image,
        variables: {},
        ...settings,
      }),
      steps: JSON.stringify([{ tool: 'write_file', input: { path: 'a.txt' } }]),
    })
    .execute()
  return { v, backup }
}

test('versions are no backups, and going back needs the rights for it', async () => {
  const owner = await user()
  const guest = await user()
  const s = await server(owner.id)
  const { v, backup } = await version(s.id)
  const base = `/servers/${s.id}`
  expect((await owner.call('GET', `${base}/backups`)).body.items).toEqual([])
  for (const [method, path] of [
    ['GET', '/download'],
    ['GET', '/files'],
    ['POST', '/restore'],
    ['DELETE', ''],
  ] as const)
    expect((await owner.call(method, `${base}/backups/${backup}${path}`, {})).status, path).toBe(404)
  expect((await owner.call('GET', `${base}/versions`)).body.items).toMatchObject([
    { id: v, kind: 'assistant', undone: false, steps: [{ tool: 'write_file', failed: false }] },
  ])

  expect((await guest.call('GET', `${base}/versions`)).status).toBe(404)
  await subuser(s.id, guest.id, ['server.backups.read'])
  expect((await guest.call('GET', `${base}/versions`)).body.items).toHaveLength(1)
  expect((await guest.call('POST', `${base}/versions/${v}/restore`)).status).toBe(403)
  expect((await guest.call('DELETE', `${base}/versions/${v}`)).status).toBe(403)
  // A version of another server cannot be named
  const other = await server(owner.id)
  expect((await owner.call('POST', `/servers/${other.id}/versions/${v}/restore`)).status).toBe(404)
  const r = await owner.call('POST', `${base}/versions/${v}/restore`)
  expect(r.status, r.text).toBe(202)
  expect((await owner.call('POST', `${base}/versions/${v}/restore`)).body.code).toBe('backup_running')
})
test('changed variables only go back for people who may change them', async () => {
  const owner = await user()
  const guest = await user()
  const s = await server(owner.id)
  const image = await db
    .selectFrom('image_versions')
    .innerJoin('servers', 'servers.image_version_id', 'image_versions.id')
    .select(['image_versions.id', 'normalized'])
    .where('servers.id', '=', s.id)
    .executeTakeFirstOrThrow()
  const variable = (key: string, editable: boolean) => ({
    key,
    name: key,
    description: '',
    default: 'now',
    viewable: true,
    editable,
    rules: [],
  })
  await db
    .updateTable('image_versions')
    .set({
      normalized: JSON.stringify({
        ...(image.normalized as object),
        variables: [variable('OPEN', true), variable('LOCKED', false)],
      }),
    })
    .where('id', '=', image.id)
    .execute()
  const { v } = await version(s.id, { variables: { OPEN: 'before' } })
  await subuser(s.id, guest.id, ['server.backups.read', 'server.backups.restore'])
  const r = await guest.call('POST', `/servers/${s.id}/versions/${v}/restore`)
  expect(r.status).toBe(403)
  expect(r.body.params.permission).toBe('server.startup.update')
  // The start command and locked variables belong to administrators, so for others they stay and need no right
  const b = await version(s.id, { command: 'other', variables: { LOCKED: 'before' } })
  const back = () => guest.call('POST', `/servers/${s.id}/versions/${b.v}/restore`)
  // Where users may change the start command, it goes back too and needs the right
  await db.updateTable('servers').set({ startup_editable: true }).where('id', '=', s.id).execute()
  expect((await back()).status).toBe(403)
  await db.updateTable('servers').set({ startup_editable: false }).where('id', '=', s.id).execute()
  expect((await back()).status).toBe(202)
})

import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { uuidv7 } from '../src/core/crypto.ts'
import { ApiError } from '../src/core/errors.ts'
import { dispatch } from '../src/core/jobs.ts'
import { db } from '../src/db/index.ts'
import { boot, shutdown, user } from './helpers.ts'

const { own, sha, next } = vi.hoisted(() => ({
  own: '3.0.0-beta.1.10.gaaaaaaaaa',
  sha: 'b'.repeat(40),
  next: '3.0.0-beta.1.13.gbbbbbbbbb',
}))

/** A panel that was built from source, and GitHub as it answers when only the daemon has new code. */
const urls: string[] = []
vi.mock('../src/core/config.ts', async (original) => {
  const m = await original<typeof import('../src/core/config.ts')>()
  return { ...m, version: '3.0.0-beta.1.70.gccccccccc', commit: 'ccccccccc', daemonVersion: own }
})
vi.mock('../src/core/net.ts', async (original) => ({
  ...(await original<object>()),
  safeFetch: async (url: string) => {
    urls.push(url)
    const c = (id: string) => ({
      sha: id,
      commit: { message: 'x', committer: { date: '2026-12-29T10:00:00Z' } },
    })
    const body = url.includes('/panel/commits/')
      ? c('c'.repeat(40))
      : url.includes('/daemon/commits/')
        ? c(sha)
        : url.includes('/daemon/compare/')
          ? { status: 'ahead', ahead_by: 3 }
          : '# Changelog\n\n## [Unreleased]\n\n- x\n\n## [3.0.0-beta.1]\n'
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    return { status: 200, body: Buffer.from(text), text: () => text, json: () => JSON.parse(text) }
  },
}))
/** Nodes whose updater answers as told: the state it ends with, or an error for the request itself. */
const ends = new Map<string, 'succeeded' | 'rolled_back' | 'node_offline'>()
const asked: string[] = []
const states = new Map<string, string>()
vi.mock('../src/core/gateway.ts', async (original) => ({
  ...(await original<object>()),
  command: async (id: string, body: { case: string; value: { version: string } }) => {
    if (body.case === 'diagnose')
      return [
        { check: 'disk', ok: true, detail: '' },
        { check: 'update', ok: true, detail: states.get(id) ?? '' },
      ]
    const end = ends.get(id)!
    if (end === 'node_offline') throw new ApiError(503, end)
    asked.push(id)
    const v = body.value.version
    states.set(id, `${v} running: `)
    setTimeout(async () => {
      if (end === 'succeeded')
        await db.updateTable('nodes').set({ version: v }).where('id', '=', id).execute()
      states.set(id, `${v} ${end}: ${end === 'succeeded' ? '' : 'It did not start'}`)
    }, 30)
  },
}))
const { checkReleases, inWindow, rollout, updateNodes, updateState } = await import(
  '../src/modules/system.ts'
)
const { codeVersion } = await import('../src/core/release.ts')

async function node(name: string, end: 'succeeded' | 'rolled_back' | 'node_offline', version = own) {
  const id = uuidv7()
  await db
    .insertInto('nodes')
    .values({ id, name: `${name}-${id}`, status: 'online', version })
    .execute()
  ends.set(id, end)
  return id
}
const jobs = () =>
  db.selectFrom('jobs').selectAll().where('type', '=', 'nodes.update').orderBy('id').execute()
async function run() {
  await updateNodes()
  const j = (await jobs()).at(-1)
  if (j?.status === 'queued') await dispatch(j.id)
  return (await jobs()).at(-1)
}

beforeAll(async () => {
  await boot()
  rollout.poll = 10
  // The hours of the settings always fit, whenever the tests run.
  await db
    .insertInto('settings')
    .values({ key: 'updates', value: JSON.stringify({ auto: true, windowStart: 0, windowHours: 24 }) } as any)
    .execute()
  await checkReleases()
})
afterAll(shutdown)
beforeEach(async () => {
  await db.deleteFrom('jobs').where('type', '=', 'nodes.update').execute()
  // Other tests share the database.
  await db.updateTable('nodes').set({ status: 'offline' }).execute()
  for (const m of [ends, states]) m.clear()
  asked.length = 0
})

test('versions of the code are named like the installer names them', () => {
  expect(codeVersion('## [Unreleased]\n## [3.0.0-beta.1]\n', 13, sha)).toBe(next)
  expect(codeVersion('## [3.0.0]\n## [2.0.0]\n', 5, sha)).toBe('3.0.1-dev.5.gbbbbbbbbb')
  expect(() => codeVersion('nothing', 1, sha)).toThrow()
})
test('the hours may go past midnight', () => {
  const s = { windowStart: 23, windowHours: 3 }
  expect([22, 23, 0, 1, 2].map((h) => inWindow(s, h))).toEqual([false, true, true, true, false])
})
test('a damaged report of a node is ignored', () => {
  expect(updateState([{ check: 'update', detail: `${next} failed: a: b\nc` }])).toEqual({
    to: next,
    state: 'failed',
    message: 'a: b\nc',
  })
  for (const bad of [null, {}, [null], [{ check: 'update', detail: 5 }]]) expect(updateState(bad)).toBeNull()
})
test('new code of the daemon alone updates the nodes, one after another', async () => {
  const ids = [await node('a', 'succeeded'), await node('b', 'node_offline'), await node('c', 'succeeded')]
  ids.push(await node('d', 'succeeded', next))
  const admin = await user('owner')
  const r = await admin.call('GET', '/admin/system/updates')
  expect(r.body.available).toBeNull()
  expect(ids.map((id) => r.body.nodes.find((n: any) => n.id === id).outdated)).toEqual([
    true,
    true,
    true,
    false,
  ])
  const j = await run()
  expect(j).toMatchObject({ status: 'succeeded', result: { updated: 2 } })
  expect(asked).toEqual([ids[0], ids[2]])
  // The node that was offline does not start the task again and again in the same night.
  await updateNodes()
  expect(await jobs()).toHaveLength(1)
  expect(urls.some((u) => u.includes('/daemon/compare/aaaaaaaaa...'))).toBe(true)
})
test('a node that fails stops the others and is not tried again by itself', async () => {
  const admin = await user('owner')
  const [bad] = [await node('a', 'rolled_back'), await node('b', 'succeeded')]
  const j = await run()
  expect(j).toMatchObject({ status: 'failed', error_code: 'node_update_failed' })
  expect(j!.error_message).toContain('It did not start')
  expect(asked).toEqual([bad])
  const n = await db.selectFrom('notifications').select('kind').where('user_id', '=', admin.id).execute()
  expect(n.map((x) => x.kind)).toContain('node.update.failed')
  await updateNodes()
  expect(await jobs()).toHaveLength(1)

  // Somebody fixed it and runs the task again. The old result must not count.
  ends.set(bad, 'succeeded')
  await db.updateTable('jobs').set({ status: 'queued' }).where('id', '=', j!.id).execute()
  await dispatch(j!.id)
  expect((await jobs())[0]!.status).toBe('succeeded')
  expect(asked).toHaveLength(3)
})
test('a restart of the panel does not count as a failure', async () => {
  await node('a', 'succeeded')
  await updateNodes()
  await db.updateTable('jobs').set({ status: 'failed', error_code: 'interrupted' }).execute()
  await updateNodes()
  expect(await jobs()).toHaveLength(2)
})

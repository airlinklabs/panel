import { afterAll, beforeAll, expect, test } from 'vitest'
import { config } from '../src/core/config.ts'
import { uuidv7 } from '../src/core/crypto.ts'
import { db } from '../src/db/index.ts'
import { allowPreview } from '../src/modules/domains.ts'
import { addAddress } from '../src/modules/sites/addresses.ts'
import { publish } from '../src/modules/sites/index.ts'
import { detectSite, publishScript } from '../src/modules/sites/publish.ts'
import { app, boot, server, shutdown, user } from './helpers.ts'

beforeAll(boot)
afterAll(shutdown)

const pkg = (o: object) => JSON.stringify(o)
test.each([
  [['index.html', 'style.css'], null, 'static'],
  [['package.json', 'src'], pkg({ devDependencies: { vite: '8' }, dependencies: { react: '19' } }), 'build'],
  [['package.json'], pkg({ dependencies: { next: '16', react: '19' } }), 'node'],
  [['package.json', 'server.js'], pkg({ dependencies: { express: '5' } }), 'node'],
  [['package.json'], 'not json', 'static'],
  [['index.php'], null, 'php'],
  [['artisan', 'composer.json', 'package.json'], pkg({ devDependencies: { vite: '8' } }), 'php'],
  [['wp-load.php', 'index.php'], null, 'wordpress'],
  [['requirements.txt', 'app.py'], null, 'python'],
  [[], null, 'static'],
])('%j is recognized', (files, json, type) => {
  expect(detectSite(files, json)).toBe(type)
})
test('no value of a user is written into the script', () => {
  expect(publishScript).not.toMatch(/\{\{|undefined/)
})

let n = 0
/** A website without its first publishing, which would need a real node. */
async function site(ownerId: string) {
  const s = await server(ownerId)
  await db
    .updateTable('servers')
    .set({
      is_site: true,
      feature_limits: JSON.stringify({ databases: 0, backups: 0, allocations: 0, subdomains: 5 }),
    })
    .where('id', '=', s.id)
    .execute()
  await db.insertInto('sites').values({ server_id: s.id, type: 'static', detected: 'static' }).execute()
  return s.id
}
const host = () => `site${process.pid}x${++n}.example`

test('only administrators create websites', async () => {
  const [u, a] = [await user(), await user('owner')]
  expect((await u.call('GET', '/admin/sites/options')).status).toBe(403)
  expect(
    (
      await u.call('POST', '/admin/sites', {
        name: 'Mine',
        type: 'static',
        limits: { memory: 1 << 30, disk: 1 << 30, cpu: 0 },
      })
    ).status,
  ).toBe(403)
  expect((await a.call('GET', '/admin/sites/options')).status).toBe(200)
})
test('websites and servers are listed apart', async () => {
  const u = await user()
  const [plain, web] = [(await server(u.id)).id, await site(u.id)]
  const ids = async (kind: string) =>
    (await u.call('GET', `/servers${kind}`)).body.items.map((x: { id: string }) => x.id).sort()
  expect(await ids('')).toEqual([plain])
  expect(await ids('?kind=site')).toEqual([web])
  expect(await ids('?kind=all')).toEqual([plain, web].sort())
})
test('a server is not a website', async () => {
  const u = await user()
  const s = await server(u.id)
  expect((await u.call('GET', `/servers/${s.id}/site`)).status).toBe(404)
  expect((await u.call('POST', `/servers/${s.id}/addresses`, { host: host() })).status).toBe(404)
})
test('a domain works only after its owner proved it', async () => {
  const u = await user()
  const s = await site(u.id)
  const name = host()
  const allowed = async () =>
    (await app.inject({ url: `/api/tls-allowed?domain=${name}` })).statusCode === 200
  const r = await u.call('POST', `/servers/${s}/addresses`, { host: name })
  expect(r.body).toMatchObject({ verified: false, proof: { name: `_airlink.${name}` } })
  expect(await allowed()).toBe(false)
  // Somebody who only enters a name cannot keep others from using it.
  const a = await user('owner')
  const own = await site(a.id)
  expect((await a.call('POST', `/servers/${own}/addresses`, { host: name })).body.verified).toBe(true)
  expect(await allowed()).toBe(true)
  expect((await u.call('POST', `/servers/${s}/addresses`, { host: name })).body.code).toBe('name_taken')
})
test('nobody reaches the website or the variables of others', async () => {
  const [u, other] = [await user(), await user()]
  const s = await site(u.id)
  expect((await u.call('PATCH', `/servers/${s}/site`, { env: 'KEY=secret\n# note' })).status).toBeLessThan(
    300,
  )
  expect((await u.call('GET', `/servers/${s}/site/env`)).body.env).toContain('KEY=secret')
  const row = await db
    .selectFrom('sites')
    .select('env_enc')
    .where('server_id', '=', s)
    .executeTakeFirstOrThrow()
  expect(String(row.env_enc)).not.toContain('secret')
  for (const p of ['site', 'site/env', 'addresses'])
    expect((await other.call('GET', `/servers/${s}/${p}`)).status).toBe(404)
  expect((await u.call('PATCH', `/servers/${s}/site`, { env: 'PORT=1' })).body.code).toBe('reserved_env')
  expect((await u.call('PATCH', `/servers/${s}/site`, { env: 'no value' })).body.code).toBe('invalid_env')
})

test('only the panel may show a website in a frame that forbids frames', () => {
  const origin = config.url.origin
  const after = (h: Record<string, string | string[]>) => {
    allowPreview(h)
    return h
  }
  expect(after({ 'x-frame-options': 'DENY' })).toEqual({
    'content-security-policy': [`frame-ancestors ${origin}`],
  })
  expect(after({ 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': "default-src 'self'" })).toEqual(
    {
      'content-security-policy': ["default-src 'self'", `frame-ancestors 'self' ${origin}`],
    },
  )
  expect(after({ 'content-security-policy': "img-src *; frame-ancestors 'none'; a b" })).toEqual({
    'content-security-policy': [`img-src *; frame-ancestors ${origin}; a b`],
  })
  expect(after({ server: 'x' })).toEqual({ server: 'x' })
})
test('examples of automations fit the egg', async () => {
  const u = await user()
  const list = async (id: string) =>
    (await u.call('GET', `/servers/${id}/automations/templates`)).body as { id: string; graph: any }[]
  const s = await server(u.id)
  const web = await list(await site(u.id))
  expect(web.map((x) => x.id)).not.toContain('welcome')
  expect(JSON.stringify(web)).not.toContain('player')
  const v = await db
    .selectFrom('image_versions')
    .selectAll()
    .where('image_id', '=', s.image)
    .executeTakeFirstOrThrow()
  const set = (query: string) =>
    db
      .updateTable('image_versions')
      .set({ normalized: JSON.stringify({ ...(v.normalized as object), query }) })
      .where('id', '=', v.id)
      .execute()
  await set('minecraft')
  expect((await list(s.id)).map((x) => x.id)).toContain('welcome')
  await set((v.normalized as any).query)
})

test('a website stays with the kinds that are allowed for it', async () => {
  const u = await user()
  const s = await site(u.id)
  await db
    .updateTable('servers')
    .set({ feature_limits: JSON.stringify({ subdomains: 1, siteTypes: ['static', 'php'] }) })
    .where('id', '=', s)
    .execute()
  const change = (body: object) => u.call('PATCH', `/servers/${s}/site`, body)
  expect((await u.call('GET', `/servers/${s}/site`)).body.allowed).toEqual(['static', 'php'])
  expect((await change({ type: 'node' })).body.code).toBe('site_type_not_allowed')
  expect((await change({ type: 'php' })).status).toBeLessThan(300)
  // "Automatic" finds out what the files are, so publishing asks again.
  await db.updateTable('sites').set({ type: 'node' }).where('server_id', '=', s).execute()
  const job = { server_id: s } as Parameters<typeof publish>[0]
  await expect(publish(job, new AbortController().signal, async () => {})).rejects.toMatchObject({
    code: 'site_type_not_allowed',
  })
})
test('an owner who chooses the address does not get reserved names', async () => {
  const domain = uuidv7()
  const name = host()
  await db
    .insertInto('dns_domains')
    .values({
      id: domain,
      name,
      provider: 'manual',
      zone_id: '',
      token_enc: '',
      enabled: true,
      reserved: ['admin*'],
    } as any)
    .execute()
  const s = await site((await user()).id)
  await expect(addAddress(s, { name: 'admin1', domainId: domain }, false)).rejects.toMatchObject({
    code: 'name_reserved',
  })
})

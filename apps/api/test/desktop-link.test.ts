import { afterAll, beforeAll, expect, test } from 'vitest'
import { randomToken, sha256 } from '../src/core/crypto.ts'
import { db } from '../src/db/index.ts'
import { boot, client, server, shutdown, user } from './helpers.ts'

beforeAll(boot)
afterAll(shutdown)
const guest = client()
async function ask() {
  const secret = randomToken()
  const r = await guest('POST', '/desktop/links', {
    device: 'laptop\u202e',
    challenge: sha256(secret).toString('hex'),
  })
  expect(r.status).toBe(200)
  const claim = (s = secret) => guest('POST', '/desktop/links/claim', { id: r.body.id, secret: s })
  return { code: r.body.code as string, claim, at: `/desktop/links/${r.body.code}` }
}

test('the app gets a key once, after somebody agreed', async () => {
  const me = await user()
  const mine = await server(me.id)
  const other = await server((await user()).id)
  const l = await ask()
  expect((await l.claim()).body).toEqual({ state: 'pending' })
  expect((await guest('GET', l.at)).status).toBe(401)
  expect((await guest('POST', `${l.at}/approve`)).status).toBe(401)
  const seen = (await me.call('GET', l.at.toLowerCase())).body
  expect(seen).toMatchObject({ code: l.code, device: 'laptop ', here: true })
  expect((await me.call('POST', `${l.at}/approve`)).status).toBeLessThan(300)
  // Somebody else cannot take it over, and the code alone is worth nothing.
  expect((await me.call('POST', `${l.at}/approve`)).status).toBe(404)
  expect((await l.claim('wrong')).status).toBe(401)
  const got = (await l.claim()).body
  expect(got).toMatchObject({ state: 'ready', user: me.name, panel: 'Airlink', ca: null })
  expect((await l.claim()).status).toBe(401)
  const app = client({ authorization: `Bearer ${got.key}` })
  expect((await app('GET', `/servers/${mine.id}`)).status).toBe(200)
  expect((await app('GET', `/servers/${other.id}`)).status).toBe(404)
  // The key cannot let in further devices or change the server.
  const next = await ask()
  expect((await app('POST', `${next.at}/approve`)).status).toBe(403)
  expect((await app('DELETE', `/servers/${mine.id}`)).status).toBe(403)
  // The app signs itself out.
  expect((await app('DELETE', `/account/api-keys/${got.keyId}`)).status).toBeLessThan(300)
  expect((await app('GET', '/servers')).status).toBe(401)
})
test('it needs a confirmed login and ends when declined', async () => {
  const me = await user()
  const l = await ask()
  await db.updateTable('sessions').set({ elevated_until: null }).where('user_id', '=', me.id).execute()
  expect((await me.call('POST', `${l.at}/approve`)).body.code).toBe('elevation_required')
  expect((await me.call('POST', `${l.at}/deny`)).status).toBeLessThan(300)
  expect((await l.claim()).status).toBe(401)
  expect((await me.call('GET', l.at)).status).toBe(404)
})
test('a suspended account gives no key', async () => {
  const me = await user()
  const l = await ask()
  await me.call('POST', `${l.at}/approve`)
  await db.updateTable('users').set({ suspended_at: new Date() }).where('id', '=', me.id).execute()
  expect((await l.claim()).status).toBe(401)
})

test('a link of the panel connects the app once', async () => {
  const me = await user()
  const mine = await server(me.id)
  const { url } = (await me.call('POST', '/desktop/connect')).body
  const ticket = /^airlink:\/\/[^/]+\/connect\/([\w-]{20,100})$/.exec(url)![1]!
  // It is no ticket for a file, and trying does not use it up.
  expect((await guest('POST', '/desktop/open', { ticket })).status).toBe(401)
  const claim = () => guest('POST', '/desktop/connect/claim', { ticket, device: 'laptop' })
  const got = (await claim()).body
  expect(got).toMatchObject({ user: me.name, ca: null })
  expect((await claim()).status).toBe(401)
  const app = client({ authorization: `Bearer ${got.key}` })
  expect((await app('GET', `/servers/${mine.id}`)).status).toBe(200)
  expect((await app('POST', '/desktop/connect')).status).toBe(403)
  await db.updateTable('sessions').set({ elevated_until: null }).where('user_id', '=', me.id).execute()
  expect((await me.call('POST', '/desktop/connect')).body.code).toBe('elevation_required')
})
test('the app opens a file of a link with its own key', async () => {
  const me = await user()
  const mine = await server(me.id)
  const { url } = (await me.call('POST', `/servers/${mine.id}/desktop/edit`, { path: 'a.txt' })).body
  const body = { ticket: url.split('/').at(-1), keyless: true }
  expect((await guest('POST', '/desktop/open', body)).body).toMatchObject({
    key: '',
    serverId: mine.id,
    kind: 'edit',
    path: 'a.txt',
  })
  expect((await guest('POST', '/desktop/open', body)).status).toBe(401)
  expect(await db.selectFrom('api_keys').select('id').where('user_id', '=', me.id).execute()).toEqual([])
})

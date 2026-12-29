import { TOTP } from 'otpauth'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { cookieName } from '../src/core/auth.ts'
import { encrypt, uuidv7 } from '../src/core/crypto.ts'
import { db } from '../src/db/index.ts'
import { app, boot, server, shutdown, user } from './helpers.ts'

/** The Discord account that is signed in there. */
let discordId = ''
vi.mock('../src/core/net.ts', async (original) => ({
  ...(await original<typeof import('../src/core/net.ts')>()),
  safeFetch: async () => ({ status: 200, json: () => ({ id: discordId, username: 'friend' }) }),
}))
const secret = 'JBSWY3DPEHPK3PXP'
let providerId: string
beforeAll(async () => {
  await boot()
  const r = await (await user('owner')).call('POST', '/admin/identity-providers', {
    slug: 'confirm-discord',
    kind: 'discord',
    name: 'Discord',
    clientId: '123',
    clientSecret: 'secret',
  })
  providerId = r.body.id
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(JSON.stringify({ access_token: 'person', token_type: 'Bearer' }), {
        headers: { 'content-type': 'application/json' },
      }),
  )
})
afterAll(async () => {
  vi.unstubAllGlobals()
  await db.deleteFrom('identity_providers').where('id', '=', providerId).execute()
  await shutdown()
})

type Person = Awaited<ReturnType<typeof user>>
let me: Person
const link = (userId: string, subject: string) =>
  db
    .insertInto('identities')
    .values({ id: uuidv7(), user_id: userId, provider_id: providerId, subject })
    .execute()
const authenticator = (userId: string) =>
  db
    .insertInto('totp_secrets')
    .values({
      user_id: userId,
      secret_enc: encrypt(secret, `totp_secrets:secret_enc:${userId}`),
      confirmed_at: new Date(),
    } as any)
    .execute()
/** Somebody who only signs in with Discord, some time after the login. */
beforeEach(async () => {
  me = await user()
  discordId = `d-${me.id}`
  await link(me.id, discordId)
  await db.updateTable('sessions').set({ elevated_until: null }).where('user_id', '=', me.id).execute()
})
const session = (p: Person) => `${cookieName}=${p.token}`
const start = (cookie: string, query = '?elevate=true') =>
  app.inject({ url: `/api/v1/auth/oidc/confirm-discord/start${query}`, headers: { cookie } })
type Started = Awaited<ReturnType<typeof start>>
const back = async (s: Started, cookie: string) => {
  const state = new URL(String(s.headers.location)).searchParams.get('state')
  const r = await app.inject({
    url: `/api/v1/auth/oidc/confirm-discord/callback?code=c&state=${state}`,
    headers: { cookie: `${String(s.headers['set-cookie']).split(';')[0]}; ${cookie}` },
  })
  return String(r.headers.location)
}
const elevated = async (p = me) => (await p.call('GET', '/account')).body.elevated

test('without a password or authenticator, Discord confirms deleting a server', async () => {
  const s = await server(me.id)
  const account = (await me.call('GET', '/account')).body
  expect(account).toMatchObject({ hasPassword: false, totp: false, passkeys: 0 })
  expect(account.confirmWith).toEqual([{ slug: 'confirm-discord', name: 'Discord', kind: 'discord' }])
  expect((await me.call('DELETE', `/servers/${s.id}`, {})).body.code).toBe('elevation_required')
  const begin = await start(session(me))
  // Discord must ask again instead of answering at once
  expect(new URL(String(begin.headers.location)).searchParams.get('prompt')).toBe('consent')
  expect(await back(begin, session(me))).toBe('/confirmed')
  expect(await elevated()).toBe(true)
  expect((await me.call('DELETE', `/servers/${s.id}`, {})).body?.code).not.toBe('elevation_required')
})
test('another Discord account does not count, also if it belongs to somebody here', async () => {
  const other = await user()
  await link(other.id, `d-${other.id}`)
  for (discordId of ['stranger', `d-${other.id}`]) {
    expect(await back(await start(session(me)), session(me))).toBe('/confirmed?error=identity_mismatch')
    expect(await elevated()).toBe(false)
  }
})
test('only the session that asked is confirmed', async () => {
  const begin = await start(session(me))
  const other = await user()
  await db.updateTable('sessions').set({ elevated_until: null }).where('user_id', '=', other.id).execute()
  expect(await back(begin, session(other))).toBe('/confirmed?error=confirm_failed')
  expect([await elevated(), await elevated(other)]).toEqual([false, false])
  expect(await back(await start(session(me)), '')).toBe('/confirmed?error=confirm_failed')
  expect((await start('')).headers.location).toBe('/confirmed?error=confirm_failed')
})
test('with an authenticator only the code counts', async () => {
  const begin = await start(session(me))
  await authenticator(me.id)
  // Also when it was set up while the person was at Discord
  expect(await back(begin, session(me))).toBe('/confirmed?error=confirm_failed')
  expect((await start(session(me))).headers.location).toBe('/confirmed?error=confirm_failed')
  expect((await me.call('GET', '/account')).body).toMatchObject({ totp: true, confirmWith: [] })
  expect(await elevated()).toBe(false)
  expect((await me.call('POST', '/auth/elevate', { code: '000000' })).status).toBe(401)
  const code = new TOTP({ secret }).generate()
  expect((await me.call('POST', '/auth/elevate', { code })).status).toBe(204)
  expect(await elevated()).toBe(true)
})
test('not while viewing as somebody else', async () => {
  const admin = await user('owner')
  await db.updateTable('sessions').set({ impersonator_id: admin.id }).where('user_id', '=', me.id).execute()
  expect((await start(session(me))).headers.location).toBe('/confirmed?error=confirm_failed')
})
test('a login with Discord asks for a code only if there is an authenticator', async () => {
  expect(await back(await start('', ''), '')).toBe('/')
  await authenticator(me.id)
  expect(await back(await start('', ''), '')).toMatch(/^\/login\?challenge=.+/)
})
test('choosing a first password asks who it is', async () => {
  const body = { newPassword: 'a long new password' }
  expect((await me.call('POST', '/account/password', body)).body.code).toBe('elevation_required')
  await back(await start(session(me)), session(me))
  expect((await me.call('POST', '/account/password', body)).status).toBe(204)
})

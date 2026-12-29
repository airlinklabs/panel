import { afterAll, beforeAll, expect, test } from 'vitest'
import { cookieName } from '../src/core/auth.ts'
import { hashPassword } from '../src/core/crypto.ts'
import { db } from '../src/db/index.ts'
import { app, boot, client, server, shutdown, subuser, user } from './helpers.ts'

beforeAll(boot)
afterAll(shutdown)
const roles = (userId: string) =>
  db.selectFrom('user_roles').select('role_id').where('user_id', '=', userId).execute()

test('nobody hands out rights that they do not have', async () => {
  const weak = await user([
    'admin.roles.manage',
    'admin.roles.read',
    'admin.users.manage',
    'admin.users.read',
  ])
  const owner = await user('owner')
  const made = await weak.call('POST', '/admin/roles', { name: 'x', permissions: ['admin.nodes.manage'] })
  expect([made.status, made.body.code]).toEqual([403, 'cannot_grant'])
  // Not through an existing role, not for somebody else and not for themselves
  const [strong] = await roles(owner.id)
  const friend = await user()
  for (const id of [friend.id, weak.id]) {
    const r = await weak.call('PUT', `/admin/users/${id}/roles`, {
      roles: [{ roleId: strong!.role_id, scopeType: 'all', scopeId: null }],
    })
    expect(r.status).toBe(403)
  }
  expect(await roles(friend.id)).toEqual([])
  // Taking over the account of someone stronger would be the same.
  expect((await weak.call('PATCH', `/admin/users/${owner.id}`, { email: 'evil@example.com' })).status).toBe(
    403,
  )
  expect((await weak.call('DELETE', `/admin/users/${owner.id}`)).status).toBe(403)
})
test('someone who may invite cannot give more than they have', async () => {
  const [owner, helper] = [await user(), await user()]
  const s = await server(owner.id)
  await subuser(s.id, helper.id, ['server.users.manage', 'server.users.read', 'server.console.read'])
  const invite = (permissions: string[]) =>
    helper.call('POST', `/servers/${s.id}/users`, { email: 'new@example.com', permissions })
  expect((await invite(['server.files.write'])).status).toBe(403)
  expect((await invite(['server.console.read'])).status).toBe(201)
  const [me] = await db.selectFrom('subusers').select('id').where('user_id', '=', helper.id).execute()
  const more = await helper.call('PATCH', `/servers/${s.id}/users/${me!.id}`, {
    permissions: ['server.console.read', 'server.files.write'],
  })
  expect(more.status).toBe(403)
})
test('access of a helper ends on time', async () => {
  const [owner, helper] = [await user(), await user()]
  const s = await server(owner.id)
  await subuser(s.id, helper.id, ['server.console.read'])
  expect((await helper.call('GET', `/servers/${s.id}`)).status).toBe(200)
  await db
    .updateTable('subusers')
    .set({ expires_at: new Date(Date.now() - 1000) })
    .where('user_id', '=', helper.id)
    .execute()
  expect((await helper.call('GET', `/servers/${s.id}`)).status).toBe(404)
})
test('guessing passwords is slowed down, and wrong names look like wrong passwords', async () => {
  const u = await user()
  await db
    .updateTable('users')
    .set({ password_hash: await hashPassword('the right password') })
    .where('id', '=', u.id)
    .execute()
  const login = (login: string, password: string) =>
    client({})('POST', '/auth/login', { login, password }).then((r) => [r.status, r.body.code])
  expect(await login(u.name, 'wrong password')).toEqual(await login('nobody-has-this-name', 'wrong password'))
  let last: unknown[] = []
  for (let i = 0; i < 12; i++) last = await login(u.name, 'wrong password')
  expect(last).toEqual([429, 'too_many_attempts'])
  // Even the right password has to wait.
  expect((await login(u.name, 'the right password'))[0]).toBe(429)
})

test('live connections from other websites are refused', async () => {
  const u = await user()
  const cookie = `${cookieName}=${u.token}`
  const url = (await app.listen({ host: '127.0.0.1', port: 0 })).replace('http', 'ws')
  const open = (origin: string) =>
    new Promise((ok) => {
      const ws = new WebSocket(`${url}/api/v1/events`, { headers: { cookie, origin } } as any)
      ws.onopen = () => {
        ws.close()
        ok('open')
      }
      ws.onerror = () => ok('refused')
    })
  expect(await open('http://localhost:5173')).toBe('open')
  expect(await open('https://evil.example')).toBe('refused')
})
test('viewing as someone else changes nothing about the account and is recorded', async () => {
  const [admin, u] = [await user('owner'), await user()]
  const r = await app.inject({
    method: 'POST',
    url: `/api/v1/admin/users/${u.id}/impersonate`,
    headers: { cookie: `${cookieName}=${admin.token}`, origin: 'http://localhost:5173' },
  })
  const cookie = String(r.headers['set-cookie']).split(';')[0]!
  const as = client({ cookie })
  expect((await as('GET', '/account')).body.id).toBe(u.id)
  expect((await as('POST', '/auth/elevate', { password: 'x' })).status).not.toBe(200)
  for (const [method, path, body] of [
    ['POST', '/account/password', { newPassword: 'a new long password' }],
    ['POST', '/account/api-keys', { name: 'x', scopes: ['server.console.read'] }],
    ['POST', '/account/ssh-keys', { name: 'x', publicKey: 'ssh-ed25519 AAAA' }],
    ['POST', '/account/totp', {}],
  ] as const) {
    const x = await as(method, path, body)
    expect([path, x.status]).toEqual([path, 403])
  }
  const log = await db
    .selectFrom('audit_log')
    .select('actor_id')
    .where('action', '=', 'user.impersonate')
    .execute()
  expect(log.map((l) => l.actor_id)).toContain(admin.id)
})

import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { hashPassword } from '../src/core/crypto.ts'
import { db } from '../src/db/index.ts'
import { boot, shutdown, user } from './helpers.ts'

beforeAll(boot)
afterAll(shutdown)

test('nothing works with the password of the installer except changing it', async () => {
  const u = await user('owner')
  const first = 'abcde-fghjk-mnpqr-stuvw'
  await db
    .updateTable('users')
    .set({ password_hash: await hashPassword(first), must_change_password: true })
    .where('id', '=', u.id)
    .execute()
  expect((await u.call('GET', '/account')).body.passwordChangeRequired).toBe(true)
  for (const [method, path, body] of [
    ['GET', '/admin/users'],
    ['GET', '/servers'],
    ['PATCH', '/account', { username: 'other' }],
    ['POST', '/account/api-keys', { name: 'x', scopes: ['servers:read'] }],
    ['POST', '/auth/elevate', { password: first }],
  ] as const) {
    const r = await u.call(method, path, body)
    expect([r.status, r.body.code], `${method} ${path}`).toEqual([403, 'password_change_required'])
  }
  const change = (currentPassword: string, newPassword: string) =>
    u.call('POST', '/account/password', { currentPassword, newPassword })
  expect((await change('wrong-password', 'my-own-password')).status).toBe(401)
  expect((await change(first, first)).body.code).toBe('password_unchanged')
  expect((await change(first, 'my-own-password')).status).toBe(204)
  expect((await u.call('GET', '/account')).body.passwordChangeRequired).toBe(false)
  expect((await u.call('GET', '/admin/users')).status).toBe(200)
})
test('the installer cannot add an administrator to a panel that has accounts', async () => {
  await user()
  expect(() =>
    execFileSync(process.execPath, ['src/cli.ts', 'first-admin'], { stdio: 'pipe', env: process.env }),
  ).toThrow(/already set up/)
})

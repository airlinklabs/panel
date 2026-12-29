import { afterAll, beforeAll, expect, test } from 'vitest'
import { encrypt, uuidv7 } from '../src/core/crypto.ts'
import { db } from '../src/db/index.ts'
import { boot, client, shutdown, user } from './helpers.ts'

beforeAll(boot)
afterAll(shutdown)
const guest = client()
const make = async (body: object = {}) => {
  const [shop, buyer] = [await user(['admin.users.impersonate']), await user()]
  const r = await shop.call('POST', `/admin/users/${buyer.id}/login-link`, body)
  return { shop, buyer, r, token: r.body.url && new URL(r.body.url).searchParams.get('token') }
}

test('a link signs in once and leads only into this panel', async () => {
  const { r, token } = await make({ path: '/servers/1a2b3c4d' })
  expect(r.status).toBe(200)
  expect(new URL(r.body.url).searchParams.get('next')).toBe('/servers/1a2b3c4d')
  expect((await guest('POST', '/auth/link', { token })).body.status).toBe('ok')
  expect((await guest('POST', '/auth/link', { token })).body.code).toBe('invalid_or_expired_token')
  for (const path of ['//evil.example', 'https://evil.example', '/\\evil.example', 'x'])
    expect((await make({ path })).r.status, path).toBe(422)
})
test('a link that is too old does not work', async () => {
  const { buyer, token } = await make()
  await db
    .updateTable('one_time_tokens')
    .set({ expires_at: new Date(Date.now() - 1000) })
    .where('subject_id', '=', buyer.id)
    .execute()
  expect((await guest('POST', '/auth/link', { token })).status).toBe(400)
})
test('the second factor is still asked for', async () => {
  const { buyer, token } = await make()
  await db
    .insertInto('totp_secrets')
    .values({
      user_id: buyer.id,
      secret_enc: encrypt('JBSWY3DPEHPK3PXP', `totp_secrets:secret_enc:${buyer.id}`),
      confirmed_at: new Date(),
    } as any)
    .execute()
  expect((await guest('POST', '/auth/link', { token })).body.status).toBe('two_factor')
})
test('not for administrators, suspended accounts or people without the right', async () => {
  const { shop, buyer, token } = await make()
  for (const admin of [await user('owner'), await user(['admin.nodes.read'])])
    expect((await shop.call('POST', `/admin/users/${admin.id}/login-link`, {})).body.code).toBe(
      'admin_account',
    )
  expect((await buyer.call('POST', `/admin/users/${shop.id}/login-link`, {})).status).toBe(403)
  await db.updateTable('users').set({ suspended_at: new Date() }).where('id', '=', buyer.id).execute()
  expect((await guest('POST', '/auth/link', { token })).body.code).toBe('account_suspended')
  expect((await shop.call('POST', `/admin/users/${buyer.id}/login-link`, {})).body.code).toBe(
    'account_suspended',
  )
  // A link for somebody who became an administrator in the meantime.
  const next = await make()
  const role = uuidv7()
  await db
    .insertInto('roles')
    .values({ id: role, name: role, permissions: ['admin.nodes.read'] })
    .execute()
  await db
    .insertInto('user_roles')
    .values({ id: uuidv7(), user_id: next.buyer.id, role_id: role, scope_type: 'all', scope_id: null } as any)
    .execute()
  expect((await guest('POST', '/auth/link', { token: next.token })).body.code).toBe('admin_account')
})

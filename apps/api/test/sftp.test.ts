import { afterAll, beforeAll, expect, test } from 'vitest'
import { hashPassword } from '../src/core/crypto.ts'
import { db } from '../src/db/index.ts'
import { boot, server, shutdown, user } from './helpers.ts'

beforeAll(boot)
afterAll(shutdown)

test('SFTP takes its own password, never the one of the account', async () => {
  const { sftpLogin } = await import('../src/modules/people.ts')
  const [a, stranger] = [await user(), await user()]
  const s = await server(a.id)
  const { short_id, node_id } = await db
    .selectFrom('servers')
    .select(['short_id', 'node_id'])
    .where('id', '=', s.id)
    .executeTakeFirstOrThrow()
  await db
    .updateTable('users')
    .set({ password_hash: await hashPassword('account-password') })
    .where('id', 'in', [a.id, stranger.id])
    .execute()
  const { password } = (await a.call('POST', `/servers/${s.id}/sftp/password`)).body
  const login = async (name: string, password: string, node = node_id) =>
    (await sftpLogin(node, { ip: '192.0.2.1', username: `${name}.${short_id}`, password, publicKey: '' }))
      .value.ok
  expect(await login(a.name, 'account-password')).toBe(false)
  expect(await login(a.name, password)).toBe(true)
  expect(await login(stranger.name, 'account-password')).toBe(false)
  // Another node asks for a server that it does not have.
  expect(
    await login(
      a.name,
      password,
      (await db.selectFrom('nodes').select('id').where('id', '!=', node_id).executeTakeFirst())?.id ?? s.id,
    ),
  ).toBe(false)
})

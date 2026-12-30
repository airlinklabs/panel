import { afterAll, beforeAll, expect, it } from 'vitest'
import { boot, server, shutdown, subuser, user } from './helpers.ts'

type U = Awaited<ReturnType<typeof user>>
let admin: U, owner: U, dev: U, viewer: U, srv: Awaited<ReturnType<typeof server>>
beforeAll(async () => {
  await boot()
  admin = await user('owner')
  owner = await user()
  dev = await user()
  viewer = await user()
  srv = await server(owner.id)
  await subuser(srv.id, dev.id, ['server.startup.read', 'server.startup.update'])
  await subuser(srv.id, viewer.id, ['server.startup.read'])
})
afterAll(shutdown)

const change = async (u: U, command: string) =>
  (await u.call('PATCH', `/servers/${srv.id}/startup`, { command })).status
const allow = async (u: U, startupEditable: boolean) =>
  (await u.call('PATCH', `/admin/servers/${srv.id}/build`, { startupEditable })).status
const seen = async (u: U) => (await u.call('GET', `/servers/${srv.id}/startup`)).body

it('keeps the start command from users until an administrator allows it', async () => {
  expect((await seen(owner)).commandEditable).toBe(false)
  expect((await seen(admin)).commandEditable).toBe(false)
  expect([await change(owner, 'mine'), await change(dev, 'mine')]).toEqual([403, 403])
  // Sending the command that is set already changes nothing, so it is no reason to refuse the rest.
  expect(await change(owner, 'run {{PORT}}')).toBe(204)
  expect(await allow(owner, true)).toBe(403)
  expect((await seen(owner)).command).toBe('run {{PORT}}')

  expect(await allow(admin, true)).toBe(204)
  expect((await seen(owner)).commandEditable).toBe(true)
  expect([await change(owner, 'one'), await change(dev, 'two')]).toEqual([204, 204])
  expect(await change(viewer, 'three')).toBe(403)
  expect((await seen(owner)).command).toBe('two')

  expect(await allow(admin, false)).toBe(204)
  expect(await change(owner, 'four')).toBe(403)
  expect((await admin.call('PATCH', `/admin/servers/${srv.id}/build`, { startup: 'five' })).status).toBe(204)
  expect((await seen(owner)).command).toBe('five')
})
it('leaves the choice alone when something else is changed', async () => {
  await allow(admin, true)
  await admin.call('PATCH', `/admin/servers/${srv.id}/build`, { name: 'Other name' })
  expect((await seen(owner)).commandEditable).toBe(true)
})

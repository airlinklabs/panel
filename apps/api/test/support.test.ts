import { afterAll, beforeAll, expect, it } from 'vitest'
import { boot, client, server, shutdown, user } from './helpers.ts'

type U = Awaited<ReturnType<typeof user>>
let staff: U, a: U, b: U, srv: Awaited<ReturnType<typeof server>>
beforeAll(async () => {
  await boot()
  staff = await user('owner')
  a = await user()
  b = await user()
  srv = await server(a.id)
})
afterAll(shutdown)

it('runs a ticket from opening to closing', async () => {
  await staff.call('PUT', '/admin/tickets/categories', { categories: [{ name: 'Billing' }] })
  const cat = (await a.call('GET', '/tickets/categories')).body[0]
  const t = await a.call('POST', '/tickets', {
    subject: 'Help me',
    body: 'It broke',
    categoryId: cat.id,
    serverId: srv.id,
    attachments: [{ name: 'log.txt', mime: 'text/plain', data: Buffer.from('hi').toString('base64') }],
  })
  expect(t.status).toBe(201)
  const id = t.body.id
  expect((await b.call('GET', `/tickets/${id}`)).status).toBe(404)
  expect(
    (await b.call('POST', '/tickets', { subject: 'Not mine', body: 'x', serverId: srv.id })).status,
  ).toBe(404)
  expect(
    (await staff.call('POST', `/tickets/${id}/messages`, { body: 'Secret note', internal: true })).status,
  ).toBe(201)
  expect((await staff.call('POST', `/tickets/${id}/messages`, { body: 'Try this' })).status).toBe(201)
  const seen = (await a.call('GET', `/tickets/${id}`)).body
  expect(seen.status).toBe('answered')
  expect(seen.messages.map((m: any) => m.body)).toEqual(['It broke', 'Try this'])
  expect((await staff.call('GET', `/tickets/${id}`)).body.messages).toHaveLength(3)
  const file = seen.messages[0].attachments[0]
  const dl = await a.call('GET', `/tickets/${id}/attachments/${file.id}`)
  expect([dl.status, dl.text]).toEqual([200, 'hi'])
  expect((await b.call('GET', `/tickets/${id}/attachments/${file.id}`)).status).toBe(404)
  expect((await a.call('PATCH', `/tickets/${id}`, { priority: 'urgent' })).status).toBe(403)
  expect(
    (await staff.call('PATCH', `/tickets/${id}`, { priority: 'urgent', assigneeId: staff.id })).status,
  ).toBe(204)
  expect((await staff.call('GET', '/tickets?scope=all&assignee=me')).body.items).toHaveLength(1)
  expect((await a.call('PATCH', `/tickets/${id}`, { status: 'closed' })).status).toBe(204)
})
it('lets the customer lend access to a server and take it back', async () => {
  const helper = await user(['admin.tickets.read', 'admin.tickets.manage'])
  const id = (await a.call('POST', '/tickets', { subject: 'Look at my server', body: 'x' })).body.id
  await staff.call('PATCH', `/tickets/${id}`, { assigneeId: helper.id })
  expect((await helper.call('GET', `/servers/${srv.id}`)).status).toBe(404)
  const g = await a.call('POST', `/tickets/${id}/access`, {
    serverId: srv.id,
    permissions: ['server.console.read'],
  })
  expect(g.status).toBe(201)
  const s = await helper.call('GET', `/servers/${srv.id}`)
  expect([s.status, s.body.permissions]).toEqual([200, ['server.console.read']])
  expect((await helper.call('GET', `/servers/${srv.id}/startup`)).status).toBe(403)
  await a.call('DELETE', `/tickets/${id}/access/${g.body.id}`)
  expect((await helper.call('GET', `/servers/${srv.id}`)).status).toBe(404)
})
it('shows announcements to their audience only', async () => {
  for (const [title, audience] of [
    ['all', { type: 'all' }],
    ['a', { type: 'users', ids: [a.id] }],
    ['node', { type: 'nodes', ids: [srv.node] }],
    ['admins', { type: 'admins' }],
  ] as const)
    expect(
      (await staff.call('POST', '/admin/announcements', { title, audience, public: title === 'all' })).status,
    ).toBe(201)
  await staff.call('POST', '/admin/announcements', {
    title: 'later',
    startsAt: new Date(Date.now() + 1e6).toISOString(),
  })
  const titles = async (u: U) => (await u.call('GET', '/announcements')).body.map((x: any) => x.title).sort()
  expect(await titles(a)).toEqual(['a', 'all', 'node'])
  expect(await titles(b)).toEqual(['all'])
  const id = (await b.call('GET', '/announcements')).body[0].id
  await b.call('POST', `/announcements/${id}/dismiss`)
  expect(await titles(b)).toEqual([])
  expect(await titles(staff)).toEqual(['admins', 'all'])
})
it('publishes a status page only when switched on', async () => {
  expect((await client()('GET', '/status')).status).toBe(404)
  expect((await staff.call('PATCH', '/admin/settings/statuspage', { enabled: true })).status).toBeLessThan(
    300,
  )
  const r = await client()('GET', '/status')
  expect(r.status).toBe(200)
  expect(r.body.announcements.map((x: any) => x.title)).toEqual(['all'])
  expect(r.text).not.toContain(srv.id)
})
it('keeps folders and favorites per user', async () => {
  const f = await a.call('POST', '/account/folders', { name: 'Games' })
  expect(f.status).toBe(201)
  expect(
    (await a.call('PATCH', `/servers/${srv.id}/prefs`, { folderId: f.body.id, favorite: true })).status,
  ).toBe(200)
  const s = (await a.call('GET', '/servers')).body.items[0]
  expect(JSON.stringify(s)).toContain(f.body.id)
  expect((await b.call('PATCH', `/account/folders/${f.body.id}`, { name: 'Stolen' })).status).toBe(404)
  expect(
    (
      await a.call('POST', '/servers/power', {
        serverIds: [srv.id, '01900000-0000-7000-8000-000000000000'],
        action: 'start',
      })
    ).body.map((r: any) => r.ok),
  ).toEqual([false, false])
})

it('shows the footer about Airlink until an administrator turns it off', async () => {
  const footer = async () => {
    const [config, look] = [await a.call('GET', '/auth/config'), await a.call('GET', '/appearance')]
    return [config.body.branding.footer, look.body.branding.footer]
  }
  expect(await footer()).toEqual([true, true])
  expect((await a.call('PATCH', '/admin/settings/branding', { footer: false })).status).toBe(403)
  expect((await staff.call('PATCH', '/admin/settings/branding', { footer: false })).status).toBeLessThan(300)
  expect(await footer()).toEqual([false, false])
})

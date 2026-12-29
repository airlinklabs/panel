import { afterAll, beforeAll, expect, test } from 'vitest'
import { routes } from '../src/core/http.ts'
import { defs, routeTools } from '../src/modules/mcp-tools.ts'
import { boot, client, server, shutdown, user } from './helpers.ts'

beforeAll(boot)
afterAll(shutdown)

const connect = async (u: Awaited<ReturnType<typeof user>>, scopes: string[], mcp = true) => {
  const k = await u.call('POST', '/account/api-keys', { name: 'ai', scopes, mcp })
  const c = client({ authorization: `Bearer ${k.body.key}` })
  const rpc = async (method: string, params: object = {}) =>
    c('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { origin: '' })
  const tool = async (name: string, args: object) =>
    (await rpc('tools/call', { name, arguments: args })).body.result as {
      isError: boolean
      content: { text: string }[]
    }
  return { rpc, tool, names: async () => (await rpc('tools/list')).body.result.tools.map((t: any) => t.name) }
}
test('an AI client reads by default and only sees what its key allows', async () => {
  const u = await user()
  const s = await server(u.id)
  expect((await (await connect(u, ['server.files.read'], false)).rpc('tools/list')).status).toBe(403)
  const c = await connect(u, ['server.files.read'])
  const names: string[] = await c.names()
  expect(names).toContain('read_file')
  for (const n of ['write_file', 'delete_files', 'send_command', 'stop_server', 'restore_backup'])
    expect(names).not.toContain(n)
  expect((await c.tool('delete_files', { server: s.id, paths: ['x'] })).isError).toBe(true)
  // Servers of other people do not exist
  const other = await server((await user()).id)
  const r = await c.tool('list_files', { server: other.id, path: '' })
  expect([r.isError, r.content[0]!.text]).toEqual([true, expect.stringContaining('404')])
})
test('a person decides about destructive actions', async () => {
  const [u, stranger] = [await user(), await user()]
  const s = await server(u.id)
  const c = await connect(u, ['server.files.read', 'server.files.delete', 'server.power.stop'])
  const asked = await c.tool('stop_server', { server: s.id })
  expect(asked.content[0]!.text).toMatch(/approv/i)
  const [p] = (await u.call('GET', '/account/approvals')).body
  expect(p.tool).toBe('stop_server')
  expect((await stranger.call('POST', `/account/approvals/${p.id}/approve`)).status).toBe(404)
  // The client cannot approve its own request
  const own = await c.rpc('tools/call', { name: 'check_approval', arguments: { approval: p.id } })
  expect(own.body.result.content[0].text).toContain('waiting')
  expect((await u.call('POST', `/account/approvals/${p.id}/deny`)).status).toBe(200)
  const after = await c.tool('check_approval', { approval: p.id })
  expect([after.isError, after.content[0]!.text]).toEqual([true, expect.stringContaining('denied')])
})
test('every tool fits its route and says which right it needs', () => {
  const tools = routeTools()
  for (const [name, [spec, d]] of Object.entries(defs)) {
    const [method, path] = spec.split(' ') as [string, string]
    const r = routes.find(
      (r) => r.method === method && r.url === `/api/v1${path.replace(':section', 'general')}`,
    )!
    expect('public' in r.policy || ('noApiKey' in r.policy && r.policy.noApiKey), name).toBe(false)
    // A route for any account has no right of its own, so the tool has to name one.
    if ('user' in r.policy) expect(d.scope, name).toMatch(/^admin\./)
    const known = Object.keys((r.query as any)?.shape ?? {})
    for (const k of [...Object.keys(d.query ?? {}), ...Object.keys(d.fixed ?? {})])
      expect(known, name).toContain(k)
    const fields = Object.keys(tools[name]!.input.shape)
    for (const k of fields) expect(k, name).not.toMatch(/password|secret|token|twoFactor|roles/i)
  }
})
test('administrators get tools for the panel, other people do not', async () => {
  const [boss, u] = [await user('owner'), await user()]
  const s = await server(u.id)
  expect(await (await connect(u, ['server.files.read'])).names()).not.toContain('list_users')
  const c = await connect(boss, ['admin.users.manage', 'admin.servers.manage', 'admin.overview.read'])
  const names = await c.names()
  for (const n of ['list_users', 'suspend_user', 'change_server', 'get_overview', 'list_jobs'])
    expect(names).toContain(n)
  for (const n of ['delete_vm', 'list_nodes', 'change_settings', 'read_ticket'])
    expect(names).not.toContain(n)
  for (const n of ['get_overview', 'list_jobs']) expect((await c.tool(n, {})).isError, n).toBe(false)
  const found = await c.tool('list_users', { search: u.name })
  expect(found.content[0]!.text).toContain(u.id)
  // A typing error must not reach the person who approves.
  expect((await c.tool('suspend_user', { user: u.id, reasn: 'x' })).isError).toBe(true)

  const asked = await c.tool('change_server', { server: s.id, name: 'Renamed', ownerId: boss.id })
  expect(asked.content[0]!.text).toMatch(/approv/i)
  const [p] = (await boss.call('GET', '/account/approvals')).body
  expect(p.input).toEqual({ server: s.id, name: 'Renamed', ownerId: boss.id })
  expect(Object.keys(p.names).sort()).toEqual([s.id, boss.id].sort())
  const before = await boss.call('GET', `/servers/${s.id}`)
  expect(before.body.name).not.toBe('Renamed')
  expect((await boss.call('POST', `/account/approvals/${p.id}/approve`)).body).toEqual({
    ok: true,
    message: null,
  })
  expect((await boss.call('GET', `/servers/${s.id}`)).body.name).toBe('Renamed')
})
test('settings change only in the sections that are open to AI clients', async () => {
  const boss = await user('owner')
  const c = await connect(boss, ['admin.settings.manage'])
  expect((await c.tool('get_settings', {})).isError).toBe(false)
  expect((await c.tool('change_settings', { section: 'security', values: {} })).isError).toBe(true)
  await c.tool('change_settings', { section: 'general', values: { name: 'By an AI' } })
  const [p] = (await boss.call('GET', '/account/approvals')).body
  expect((await boss.call('POST', `/account/approvals/${p.id}/approve`)).body.ok).toBe(true)
  expect((await boss.call('GET', '/admin/settings')).body.groups.general.name).toBe('By an AI')
  // Other tests share this database.
  await boss.call('PATCH', '/admin/settings/general', { name: 'Airlink' })
})
test('administrators change how many requests are allowed', async () => {
  const boss = await user('owner')
  const c = await connect(boss, ['server.files.read'])
  const { mcp } = (await boss.call('GET', '/admin/settings')).body.groups.limits
  const set = (body: object) => boss.call('PATCH', '/admin/settings/limits', body)
  // Nobody can lock everyone out of the panel with a typing error.
  expect((await set({ signedIn: 1 })).status).toBe(422)
  try {
    expect((await set({ mcp: 10 })).status).toBe(200)
    for (let i = 0; i < 10; i++) expect((await c.rpc('ping')).status).toBe(200)
    expect((await c.rpc('ping')).status).toBe(429)
    await set({ mcp: 50 })
    expect((await c.rpc('ping')).status).toBe(200)
  } finally {
    await set({ mcp })
  }
})

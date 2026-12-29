import { afterAll, beforeAll, expect, test } from 'vitest'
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

import { beforeEach, expect, test } from 'vitest'
import { findPage, type Plugin, pluginPath, reserve } from '../src/lib/plugin-path.ts'

const page = (path: string, scope: Plugin['pages'][number]['scope']) => ({ path, scope })
const free: Plugin = {
  id: 'dev.airlink.free-hosting',
  slots: ['server.top'],
  pages: [page('start', 'public'), page('server', 'user'), page('manage', 'admin'), page('stats', 'admin')],
}
const make = (id: string, scope: 'admin' | 'user' | 'server' = 'admin'): Plugin => ({
  id,
  slots: [],
  pages: [page('main', scope)],
})
beforeEach(() =>
  reserve(['/admin/users/$user', '/servers/$server/files', '/tickets', '/admin/backup-targets']),
)

test('addresses are short, and every one leads back to its page', () => {
  const list = [free]
  expect(pluginPath(list, free, 'admin', 'manage')).toBe('/admin/free-hosting')
  expect(pluginPath(list, free, 'admin', 'stats')).toBe('/admin/free-hosting/stats')
  expect(pluginPath(list, free, 'user', 'server')).toBe('/free-hosting')
  expect(pluginPath(list, free, 'public', 'start')).toBe('/p/free-hosting')
  expect(findPage(list, 'admin', 'free-hosting')).toMatchObject({ page: 'manage' })
  expect(findPage(list, 'admin', 'free-hosting', 'stats')).toMatchObject({ page: 'stats' })
  expect(findPage(list, 'admin', 'free-hosting', 'nothing')).toBeNull()
  expect(findPage(list, 'admin', 'nothing')).toBeNull()
})
test('old links find the page, also under the wrong part of the panel', () => {
  expect(findPage([free], 'admin', free.id, 'manage')).toMatchObject({ area: 'admin', page: 'manage' })
  expect(findPage([free], 'user', free.id, 'manage')).toMatchObject({ area: 'admin', page: 'manage' })
  expect(findPage([free], 'public', free.id, 'start')).toMatchObject({ area: 'public', page: 'start' })
})
test('the panel keeps its own addresses', () => {
  for (const [id, area, at] of [
    ['com.example.users', 'admin', '/admin/com-example-users'],
    ['com.example.tickets', 'user', '/com-example-tickets'],
    ['com.example.api', 'user', '/com-example-api'],
    ['com.example.files', 'server', '/servers/abc/com-example-files'],
    ['backup.targets', 'admin', '/admin/targets'],
  ] as const) {
    const p = make(id, area)
    expect(pluginPath([p], p, area, 'main', 'abc')).toBe(at)
    expect(findPage([p], area, at.split('/').at(-1)!)?.plugin).toBe(p)
  }
})
test('two plugins with the same name both get a longer one', () => {
  const list = [make('com.one.shop'), make('com.two.shop'), make('com.three.shop', 'user')]
  expect(list.slice(0, 2).map((p) => pluginPath(list, p, 'admin', 'main'))).toEqual([
    '/admin/com-one-shop',
    '/admin/com-two-shop',
  ])
  expect(findPage(list, 'admin', 'shop')).toBeNull()
  expect(findPage(list, 'admin', 'com-two-shop')?.plugin).toBe(list[1])
  // A plugin without a page there does not matter.
  expect(pluginPath(list, list[2]!, 'user', 'main')).toBe('/shop')
})
test('the tab of a server and its pages stay apart', () => {
  const p: Plugin = { id: 'dev.airlink.notes', slots: ['server.tab'], pages: [page('old', 'server')] }
  expect(pluginPath([p], p, 'server', undefined, 'abc')).toBe('/servers/abc/notes')
  expect(pluginPath([p], p, 'server', 'old', 'abc')).toBe('/servers/abc/notes/old')
  expect(findPage([p], 'server', 'notes')).toMatchObject({ page: undefined })
  expect(findPage([p], 'server', 'notes', 'old')).toMatchObject({ page: 'old' })
})

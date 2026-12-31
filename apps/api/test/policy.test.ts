import { allAdminPermissions, allServerPermissions } from '@airlink/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type RouteInfo, routes } from '../src/core/http.ts'
import { boot, client, server, shutdown, subuser, user } from './helpers.ts'

let owner: Awaited<ReturnType<typeof user>>, nobody: typeof owner, srv: Awaited<ReturnType<typeof server>>
beforeAll(async () => {
  await boot()
  owner = await user('owner')
  nobody = await user()
  srv = await server(owner.id)
})
afterAll(shutdown)

const id = '01900000-0000-7000-8000-000000000000'
const fill = (r: RouteInfo) =>
  r.url
    .replace(':serverId', srv.id)
    .replace(/:(\w+)/g, (_, n) => (n === 'kind' ? 'plugin' : n === 'decision' ? 'deny' : id))
    .replace('*', 'x')
const mine = () => routes.filter((r) => r.url.startsWith('/api/v1') && !r.url.includes('/plugins/'))
/** Codes that mean: the request was stopped before it did anything. */
const stopped = [401, 403, 404]

describe('authorization matrix', () => {
  it('covers every route', () => {
    expect(mine().length).toBeGreaterThan(300)
    for (const r of routes) expect(r.policy, r.url).toBeTypeOf('object')
  })
  it('describes itself with the address of the panel', async () => {
    const { body } = await client()('GET', '/openapi.json')
    const [first] = Object.keys(body.paths)
    expect(body.servers).toMatchObject([{ url: 'http://localhost:5173' }])
    expect(first).toMatch(/^\/api\/v1\//)
  })
  it('asks for a login everywhere except on public routes', async () => {
    const wrong: string[] = []
    for (const r of mine().filter((r) => !('public' in r.policy))) {
      const x = await client()(r.method, fill(r), r.method === 'GET' ? undefined : {})
      if (x.status !== 401 && x.status !== 422) wrong.push(`${r.method} ${r.url} ${x.status}`)
    }
    expect(wrong).toEqual([])
  })
  it('gives a reason for every public route', () => {
    for (const r of routes) if ('public' in r.policy) expect(r.policy.public.length, r.url).toBeGreaterThan(5)
  })
  it('hides servers from strangers', async () => {
    const wrong: string[] = []
    for (const r of mine().filter((r) => 'server' in r.policy)) {
      const x = await nobody.call(r.method, fill(r), r.method === 'GET' ? undefined : {})
      if (x.status !== 404 && x.status !== 422) wrong.push(`${r.method} ${r.url} ${x.status}`)
    }
    expect(wrong).toEqual([])
  })
  it('keeps administration from normal users', async () => {
    const wrong: string[] = []
    for (const r of mine().filter((r) => 'admin' in r.policy)) {
      const x = await nobody.call(r.method, fill(r), r.method === 'GET' ? undefined : {})
      if (x.status !== 403 && x.status !== 422) wrong.push(`${r.method} ${r.url} ${x.status}`)
    }
    expect(wrong).toEqual([])
  })
  it('refuses a subuser who holds every permission except the one needed', async () => {
    const wrong: string[] = []
    const { expandPermissions } = await import('@airlink/schemas')
    for (const p of allServerPermissions) {
      const list = mine().filter((r) => 'server' in r.policy && r.policy.server === p)
      if (!list.length) continue
      const u = await user()
      await subuser(
        srv.id,
        u.id,
        allServerPermissions.filter((x) => !expandPermissions([x]).includes(p)),
      )
      for (const r of list) {
        const x = await u.call(r.method, fill(r), r.method === 'GET' ? undefined : {})
        if (x.status !== 403 && x.status !== 422) wrong.push(`${r.method} ${r.url} ${x.status}`)
      }
    }
    expect(wrong).toEqual([])
  })
  it('refuses a role that holds every admin permission except the one needed', async () => {
    const wrong: string[] = []
    const { expandPermissions } = await import('@airlink/schemas')
    for (const p of allAdminPermissions) {
      const list = mine().filter((r) => 'admin' in r.policy && r.policy.admin === p)
      if (!list.length) continue
      const u = await user(allAdminPermissions.filter((x) => !expandPermissions([x]).includes(p)))
      for (const r of list) {
        const x = await u.call(r.method, fill(r), r.method === 'GET' ? undefined : {})
        if (x.status !== 403 && x.status !== 422) wrong.push(`${r.method} ${r.url} ${x.status}`)
      }
    }
    expect(wrong).toEqual([])
  })
  it('limits API keys to their scopes', async () => {
    const k = await owner.call('POST', '/account/api-keys', { name: 'k', scopes: ['server.console.read'] })
    expect(k.status).toBe(201)
    const key = client({ authorization: `Bearer ${k.body.key}` })
    expect((await key('GET', `/servers/${srv.id}`)).status).toBe(200)
    const wrong: string[] = []
    for (const r of mine().filter(
      (r) =>
        ('server' in r.policy && r.policy.server !== true && r.policy.server !== 'server.console.read') ||
        'admin' in r.policy,
    )) {
      const x = await key(r.method, fill(r), r.method === 'GET' ? undefined : {})
      if (!stopped.includes(x.status) && x.status !== 422) wrong.push(`${r.method} ${r.url} ${x.status}`)
    }
    expect(wrong).toEqual([])
  })
  it('validates input before it looks at data, and never answers 500', async () => {
    const wrong: string[] = []
    for (const r of mine().filter(
      (r) => !/session|logout|impersonat|\/account(\/|$)/.test(r.url) || r.method === 'GET',
    )) {
      if (r.method === 'DELETE' && r.url.endsWith(':serverId')) continue
      const x = await owner.call(r.method, fill(r), r.method === 'GET' ? undefined : { nonsense: true })
      if (x.status === 500) wrong.push(`${r.method} ${r.url}`)
    }
    expect(wrong).toEqual([])
  })
  it('refuses requests from other websites', async () => {
    expect(
      (await owner.call('PATCH', '/account', { locale: 'de' }, { origin: 'https://evil.example' })).body.code,
    ).toBe('bad_origin')
  })
})

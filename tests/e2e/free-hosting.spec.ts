import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { request as http } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { api, dialog, echoEgg, origin, unique, until, watch } from './lib.ts'
import { problems } from './look.ts'

const ID = 'dev.airlink.free-hosting'
const own = `/plugins/${ID}`
const password = 'correct-horse-battery'
/** Asks the panel for a website by its name, as a visitor's browser would. */
const visit = (host: string) =>
  new Promise<number>((ok) => {
    const u = new URL(origin)
    http({ host: u.hostname, port: u.port, path: '/', headers: { host } }, (r) => ok(r.resume().statusCode!))
      .on('error', () => ok(0))
      .end()
  })

const long = 'Donaudampfschifffahrtsgesellschaftskapitaensmuetze'
/** Machines need a node with KVM, so the pages get made up ones. */
async function withMachines(p: Page) {
  const list = (['on', 'waiting', 'off'] as const).map((place, i) => ({
    id: `0190f7a0-0000-7000-8000-00000000000${i}`,
    username: `${long.slice(0, 32)}${i}`,
    name: `${long}-${i}`,
    place,
    expired: i === 2,
    created_at: new Date().toISOString(),
  }))
  const images = [
    { id: list[0]!.id, name: 'Ubuntu 26.04 LTS', kind: 'cloud', minDisk: 0, username: 'ubuntu' },
    { id: list[1]!.id, name: long, kind: 'iso', minDisk: 2 ** 40, username: '' },
  ]
  const change = (path: string, fn: (d: any) => object) =>
    p.route(`**/api/v1${own}${path}`, async (r) => {
      if (r.request().method() !== 'GET') return r.continue()
      const a = await r.fetch()
      const d = await a.json()
      await r.fulfill({ response: a, json: { ...d, ...fn(d) } })
    })
  const info = {
    open: true,
    vcpus: 2,
    memory: 2 ** 31,
    disk: 2 ** 34,
    forwards: 3,
    backups: 1,
    images,
    perUser: 4,
    maxHours: 24,
    days: 30,
    free: 0,
    waiting: 1,
  }
  await change('/admin/vms', (d) => ({
    config: {
      ...d.config,
      nodes: { [list[1]!.id]: { share: 30, pool: list[0]!.id, networks: [list[0]!.id] } },
    },
    list,
    images,
    hosts: [1, 2].map((n) => ({
      id: list[n]!.id,
      name: `node-${n}.${long}.example.com`,
      online: true,
      memory: 2 ** 37,
      pools: [{ id: list[0]!.id, name: long }],
      networks: [{ id: list[0]!.id, name: long, nat: true, cidr: '2001:db8:1234:5678:9abc:def0:1234:0/112' }],
    })),
  }))
  await change('/public', () => ({ vms: info }))
  await change('/mine', (d) => ({
    info: { ...d.info, vms: info },
    vms: list.map((v, i) => ({
      ...v,
      image: images[0]!.name,
      status: i ? 'offline' : 'running',
      host: '203.0.113.7',
      position: 1,
      waiting: 1,
      stopsAt: i ? null : new Date(Date.now() + 9e5).toISOString(),
      stopped: i === 2 ? 'time' : null,
      blocked: false,
      until: new Date(Date.now() + 1e8).toISOString(),
    })),
  }))
}
/** Every tab has to fit from a small phone to a desktop, and pass the automated part of WCAG 2.2 AA. */
async function fits(p: Page, path: string) {
  const bad: string[] = []
  await withMachines(p)
  await p.goto(path)
  await expect(p.getByRole('main')).toBeVisible()
  const tabs = p.getByRole('tab')
  if (!path.startsWith('/p/')) await expect(tabs.first()).toBeVisible()
  const n = await tabs.count()
  for (let i = 0; i < Math.max(1, n); i++) {
    if (n) await tabs.nth(i).click()
    await p.waitForTimeout(400)
    const name = `${path} ${n ? await tabs.nth(i).textContent() : ''}`
    for (const width of [320, 375, 768, 1024, 1440]) {
      await p.setViewportSize({ width, height: 800 })
      await p.emulateMedia({ colorScheme: width < 700 ? 'light' : 'dark' })
      await p.waitForTimeout(150)
      if (process.env.SHOTS)
        await p.screenshot({
          path: `${process.env.SHOTS}/${name.replace(/\W+/g, '-')}-${width}.png`,
          fullPage: true,
        })
      if (n) await expect(tabs.nth(i)).toBeInViewport({ ratio: 0.99 })
      bad.push(...(await problems(p, `${name} at ${width}`)))
    }
  }
  await p.unrouteAll({ behavior: 'ignoreErrors' })
  return bad
}

test('free websites and machines next to free servers', async ({ page: p, browser }) => {
  test.setTimeout(300_000)
  const w = watch(p)
  const call = api(p)
  const file = join(tmpdir(), `${unique('free')}.tgz`)
  execFileSync(process.execPath, [
    '../packages/extension-cli/airlink-ext.mjs',
    'pack',
    '../examples/plugins/free-hosting',
    '--out',
    file,
  ])
  const up = await p.request.post('/api/v1/admin/extensions/upload', {
    headers: { origin, 'content-type': 'application/octet-stream' },
    data: readFileSync(file),
  })
  expect(up.status()).toBe(201)
  const { permissions } = JSON.parse(readFileSync('../examples/plugins/free-hosting/airlink.json', 'utf8'))
  await call('POST', `/admin/extensions/plugins/${ID}/enable`, { permissions })
  const zone = `${unique('free')}.example.com`
  await call('POST', '/admin/domains', { name: zone, provider: 'manual', reserved: ['admin*'] })
  const domainId = (await call('GET', '/admin/domains')).find((d: any) => d.name === zone).id
  await call('PUT', `${own}/admin/config`, { images: [await echoEgg(call)], memory: 128 })

  // What administrators set
  // Old links still work.
  await p.goto(`/admin/x/${ID}/manage`)
  await expect(p).toHaveURL(/\/admin\/free-hosting$/)
  // Every other page can be opened from there, and back and forward work.
  const side = p.getByRole('navigation', { name: 'Main navigation' })
  for (const [name, at] of [
    ['Users', '/admin/users'],
    ['Nodes', '/admin/nodes'],
    ['Dashboard', '/'],
    ['Account', '/account'],
  ] as const)
    for (const from of ['/admin/free-hosting', '/free-hosting']) {
      await side.locator(`a[href="${from}"]`).click()
      await expect(p).toHaveURL(from)
      await expect(p.getByRole('main')).toContainText(/free/i)
      await side.getByRole('link', { name, exact: true }).click()
      await expect(p).toHaveURL(at)
      await expect(p.getByRole('main').getByRole('tab', { name: 'Websites' })).toHaveCount(0)
      await p.goBack()
      await expect(p).toHaveURL(from)
      await p.goForward()
      await expect(p).toHaveURL(at)
    }
  await p.goto('/admin/free-hosting')
  await p.getByRole('tab', { name: 'Websites' }).click()
  await p.getByRole('switch', { name: 'Offer free websites' }).click()
  await p.getByRole('checkbox', { name: 'PHP', exact: true }).uncheck()
  await p.getByLabel('Storage in MB').fill('512')
  await p.getByRole('button', { name: 'Save', exact: true }).click()
  await until(call, `${own}/admin/sites`, (x) => x.config.open && x.config.disk === 512)
  const { config } = await call('PUT', `${own}/admin/sites/config`, { domainId }).then(() =>
    call('GET', `${own}/admin/sites`),
  )
  expect(config.types).toEqual(['static', 'build', 'wordpress'])
  await p.getByRole('tab', { name: 'Virtual machines' }).click()
  await expect(p.getByRole('main')).toContainText('No node runs virtual machines yet')

  // What people do
  const tag = unique('fan')
  const u = await call('POST', '/admin/users', { email: `${tag}@example.com`, username: tag, password })
  const c = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const f = await c.newPage()
  await f.goto('/login')
  await f.fill('input[autocomplete^=username]', tag)
  await f.fill('input[type=password]', password)
  await f.click('button[type=submit]')
  await f.waitForURL('**/')
  const mine = api(f)
  await f.goto(`/x/${ID}/server`)
  await expect(f).toHaveURL(/\d\/free-hosting$/)
  await expect(f.getByRole('tab', { name: 'Virtual machines' })).toHaveCount(0)
  await f.getByRole('tab', { name: 'Websites' }).click()
  await f.getByLabel('Name', { exact: true }).fill('My page')
  await f.getByLabel('Address').fill('admin1')
  await f.getByRole('button', { name: 'Create website' }).click()
  // Reserved names stay reserved, and a second try works.
  await expect(f.getByRole('main')).toContainText(/reserved/i)
  await f.getByLabel('Address').fill('blog')
  await f.getByRole('button', { name: 'Create website' }).click()
  await expect(f.getByRole('main')).toContainText(`blog.${zone}`)
  const site = (await until(mine, `${own}/mine`, (x) => x.sites[0]?.status === 'running')).sites[0]
  await expect.poll(() => visit(`blog.${zone}`)).toBeLessThan(500)
  const s = await mine('GET', `/servers/${site.id}`)
  expect(s.limits).toMatchObject({ memory: 256 * 1024 ** 2, disk: 512 * 1024 ** 2 })
  expect((await mine('GET', `/servers/${site.id}/site`)).allowed).toEqual(['static', 'build', 'wordpress'])
  await expect(mine('PATCH', `/servers/${site.id}/site`, { type: 'php' })).rejects.toThrow(
    'site_type_not_allowed',
  )
  await expect(mine('POST', `${own}/sites`, { name: 'More', address: 'more' })).rejects.toThrow(
    'as many free',
  )
  // Another person does not reach it.
  await expect(call('POST', `${own}/sites/${site.id}/renew`)).rejects.toThrow('409')

  expect([
    ...(await fits(p, '/admin/free-hosting')),
    ...(await fits(f, '/free-hosting')),
    ...(await fits(f, '/p/free-hosting')),
  ]).toEqual([])

  // What is allowed also counts for websites that exist.
  await call('PUT', `${own}/admin/sites/config`, { types: ['static'], off: ['git'] })
  expect((await mine('GET', `/servers/${site.id}/site`)).allowed).toEqual(['static'])

  await f.goto(`/x/${ID}/server`)
  await f.getByRole('tab', { name: 'Websites' }).click()
  await f.getByRole('button', { name: 'Delete' }).click()
  await dialog(f).getByRole('textbox').fill('My page')
  await dialog(f).getByRole('button', { name: 'Delete' }).click()
  await f.getByRole('button', { name: 'Restore' }).click()
  await until(mine, `${own}/mine`, (x) => x.sites.length === 1)

  // The servers from before work as they did.
  await mine('POST', `${own}/mine`, { name: 'Game', image: await echoEgg(call), variables: {} })
  const game = (await until(mine, `${own}/mine`, (x) => x.servers[0]?.status === 'offline')).servers[0]
  await mine('POST', `${own}/mine/${game.id}/start`)
  await until(mine, `${own}/mine`, (x) => x.servers[0].status === 'running')

  for (const x of [game.id, site.id]) await call('DELETE', `/servers/${x}`)
  await c.close()
  await call('DELETE', `/admin/users/${u.id}`).catch(() => {})
  await call('DELETE', `/admin/extensions/plugins/${ID}`)
  w.check()
})

import { expect, type Page, test } from '@playwright/test'
import { look, pages, server } from '../e2e/look.ts'

const minecraft = ['/players', '/content', '/software', '/config', '/worlds', '/performance']
function errors(p: Page) {
  const l: string[] = []
  p.on('pageerror', (e) => l.push(e.message))
  p.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()) && !m.text().includes('GL Driver Message')) l.push(m.text())
  })
  return l
}
async function open(p: Page, name = 'Survival') {
  await p.getByRole('link', { name }).first().click()
  await p.waitForURL(/\/servers\/\w+/)
  return new URL(p.url()).pathname
}
test.describe.configure({ mode: 'parallel' })
for (const as of ['admin', 'user'] as const)
  for (const size of ['desktop', 'phone'] as const)
    // In halves: a tab that loads all pages in a row needs gigabytes of memory.
    for (const part of ['pages 1', 'pages 2', 'server'] as const) {
      test(`${as} ${size} ${part}`, async ({ page: p }) => {
        await p.setViewportSize(size === 'phone' ? { width: 375, height: 750 } : { width: 1280, height: 800 })
        if (size === 'phone') await p.emulateMedia({ colorScheme: 'light' })
        const l = errors(p)
        const bad: string[] = []
        await p.goto(`/?as=${as}`)
        if (part !== 'server') {
          const l = pages.filter((x) => as === 'admin' || !x.startsWith('/admin'))
          const half = Math.ceil(l.length / 2)
          for (const x of part === 'pages 1' ? l.slice(0, half) : l.slice(half))
            bad.push(...(await look(p, x)))
        } else {
          const base = await open(p, as === 'admin' ? 'Skyblock' : 'Survival')
          for (const x of [...server, ...minecraft]) bad.push(...(await look(p, base + x)))
        }
        expect([...bad, ...new Set(l)]).toEqual([])
      })
    }
test('console, files and backups react', async ({ page: p }) => {
  const l = errors(p)
  await p.goto('/?as=user')
  const base = await open(p)
  const log = p.getByRole('log')
  await expect(log).toContainText('INFO')
  await p.getByRole('combobox', { name: 'Command' }).fill('list')
  await p.keyboard.press('Enter')
  await expect(log).toContainText('players online')
  await p.goto(`${base}/backups`)
  await p.getByRole('button', { name: 'Create backup' }).click()
  await p
    .getByRole('dialog')
    .last()
    .getByRole('button', { name: /Create|Back up/ })
    .click()
  await expect(p.getByText('Running').or(p.getByText('Uploading')).first()).toBeVisible()
  expect(l).toEqual([])
})
test('no button leads to a dead end', async ({ page: p }) => {
  const l = errors(p)
  await p.goto('/admin/nodes?as=admin')
  await p.getByRole('button', { name: 'Restore', exact: true }).click()
  const d = p.getByRole('dialog')
  await expect(d.getByRole('checkbox').first()).toBeVisible()
  await d.getByRole('button', { name: 'Cancel' }).click()
  await p.goto('/account')
  const file = p.waitForEvent('download')
  await p.getByRole('button', { name: 'Download' }).last().click()
  expect((await file).suggestedFilename()).toContain('airlink-')
  expect(l).toEqual([])
})
test('a customer creates a server', async ({ page: p }) => {
  const l = errors(p)
  await p.goto('/servers/new?as=user')
  await p.getByRole('radiogroup', { name: 'What should run?' }).getByRole('radio').first().click()
  await p.getByRole('textbox', { name: 'Name' }).fill('My first server')
  await p.getByRole('button', { name: 'Create server' }).click()
  await expect(p.getByRole('heading', { name: 'My first server' })).toBeVisible()
  expect(l).toEqual([])
})
test('machines are managed from the list, like servers', async ({ page: p }) => {
  const l = errors(p)
  await p.goto('/admin/vms?as=admin')
  const row = p.getByRole('row', { name: /Website/ })
  const act = async (name: string) => {
    await row.getByRole('button', { name: 'Actions for Website' }).click()
    await p.getByRole('menuitem', { name }).click()
  }
  await expect(p.getByRole('radio', { name: 'Mine' })).toHaveCount(0)
  await act('Edit')
  const main = p.getByRole('main')
  await expect(p.getByRole('heading', { name: 'Website', exact: true })).toBeVisible()
  await main.getByLabel('vCPUs').fill('3')
  await main.getByRole('button', { name: 'Save' }).click()
  await expect(p.getByText(/^Saved/).first()).toBeVisible()
  await expect(main.getByLabel('vCPUs')).toHaveValue('3')
  await main.getByRole('link', { name: 'Machines' }).click()
  const dialog = p.getByRole('dialog')
  await act('Suspend')
  await dialog.getByRole('button', { name: 'Suspend' }).click()
  await expect(row.getByText('Suspended')).toBeVisible()
  await act('Lift suspension')
  await expect(row.getByText('Suspended')).toBeHidden()
  // Its own page is the one of a customer, also for administrators.
  await act('Open user page')
  await expect(p).toHaveURL(/\/vms\//)
  await expect(p.getByText('Address inside the node')).toHaveCount(0)
  await main.getByRole('link', { name: 'System', exact: true }).click()
  await expect(p.getByRole('button', { name: 'Enlarge' })).toHaveCount(0)
  await main.getByRole('link', { name: 'Admin', exact: true }).click()
  await expect(p).toHaveURL(/\/admin\/vms\//)
  await expect(p.getByRole('button', { name: 'Enlarge' }).first()).toBeVisible()
  expect(l).toEqual([])
})
test('old addresses lead to the new pages, and every tab is marked', async ({ page: p }) => {
  const l = errors(p)
  for (const [from, to] of [
    ['/admin/settings/login', '/admin/security'],
    ['/admin/settings/scanner', '/admin/radar'],
    ['/admin/settings/minecraft', '/admin/settings/servers'],
    ['/admin/virtualization/clusters', '/admin/virtualization'],
    ['/admin/mounts', '/admin/mounts'],
  ] as const) {
    await p.goto(`${from}?as=admin`)
    await expect(p).toHaveURL((u) => u.pathname === to)
    await expect(p.getByRole('main').locator('nav a[aria-current=page]')).toHaveCount(1)
  }
  expect(l).toEqual([])
})

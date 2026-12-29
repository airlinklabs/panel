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
    for (const part of ['pages', 'server'] as const) {
      test(`${as} ${size} ${part}`, async ({ page: p }) => {
        await p.setViewportSize(size === 'phone' ? { width: 375, height: 750 } : { width: 1280, height: 800 })
        if (size === 'phone') await p.emulateMedia({ colorScheme: 'light' })
        const l = errors(p)
        const bad: string[] = []
        await p.goto(`/?as=${as}`)
        if (part === 'pages')
          for (const x of pages) {
            if (as === 'admin' || !x.startsWith('/admin')) bad.push(...(await look(p, x)))
          }
        else {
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
  const dialog = p.getByRole('dialog')
  await expect(dialog.getByLabel('Name', { exact: true }).first()).toHaveValue('Website')
  await dialog.getByLabel('vCPUs').fill('3')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await act('Edit')
  await expect(dialog.getByLabel('vCPUs')).toHaveValue('3')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await act('Suspend')
  await dialog.getByRole('button', { name: 'Suspend' }).click()
  await expect(row.getByText('Suspended')).toBeVisible()
  await act('Lift suspension')
  await expect(row.getByText('Suspended')).toBeHidden()
  await row.getByRole('link', { name: 'Website' }).click()
  await p.getByRole('link', { name: 'Settings' }).last().click()
  await expect(p.getByRole('button', { name: 'Delete' })).toHaveCount(0)
  await p.getByRole('link', { name: 'Limits and owner' }).click()
  await expect(dialog.getByText('Edit Website')).toBeVisible()
  expect(l).toEqual([])
})

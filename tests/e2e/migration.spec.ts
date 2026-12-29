import { expect, test } from '@playwright/test'
import { api, dialog, watch } from './lib.ts'

// E2E_PTERODACTYL="host,port,user,password,database,APP_KEY" points to a copy of a Pterodactyl or Pelican database.
const source = process.env.E2E_PTERODACTYL?.split(',') as
  | [string, string, string, string, string, string]
  | undefined
test('move a whole Pterodactyl panel', async ({ page: p }) => {
  test.skip(!source, 'needs E2E_PTERODACTYL')
  test.setTimeout(200_000)
  const [host, port, user, password, database, key] = source!
  const w = watch(p)
  await p.goto('/admin/migrations')
  await p.getByRole('button', { name: 'Connect a panel' }).click()
  const d = dialog(p)
  await d.getByLabel('Host').fill(host)
  await d.getByLabel('Port').fill(port)
  await d.getByLabel('User').fill(user)
  await d.getByLabel('Password', { exact: true }).fill(password)
  await d.getByRole('textbox', { name: 'Database' }).fill(database)
  await d.getByLabel('APP_KEY').fill(key)
  await d.getByRole('button', { name: 'Connect' }).click()
  await p.waitForURL(/migrations\/.+/, { timeout: 20_000 })
  await p.getByRole('button', { name: 'Create preview' }).click()
  await expect(p.getByText('2. Choose nodes')).toBeVisible()
  const node = (await api(p)('GET', '/admin/nodes')).find((n: any) => n.status === 'online')
  await p.getByLabel('New node').first().selectOption({ label: node.name })
  await p
    .getByLabel('Folder with the servers')
    .first()
    .fill(process.env.E2E_VOLUMES ?? '/tmp/ptero/volumes')
  await p
    .getByLabel('Folder with the backups')
    .first()
    .fill(process.env.E2E_BACKUPS ?? '/tmp/ptero/backups')
  await p.getByRole('button', { name: 'Check again' }).click()
  await expect(p.getByText('will be moved').first()).toBeVisible()
  await p.screenshot({ path: '../.dev/migration-preview.png', fullPage: true })
  await p.getByRole('button', { name: 'Start moving' }).click()
  await dialog(p).getByRole('button', { name: 'Start' }).click()
  await expect(dialog(p).getByText('Done', { exact: true }).first()).toBeVisible({ timeout: 150_000 })
  await dialog(p).getByRole('button', { name: 'Close' }).last().click()
  await expect(p.getByText('Everything that could be moved was moved.')).toBeVisible()
  await p.screenshot({ path: '../.dev/migration-report.png', fullPage: true })
  w.check()
})

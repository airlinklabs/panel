import { chromium, expect, type FullConfig } from '@playwright/test'
import { api, echoEgg, origin } from './lib.ts'

export default async function setup(c: FullConfig) {
  const { baseURL, storageState, launchOptions, ignoreHTTPSErrors } = c.projects[0]!.use
  const b = await chromium.launch(launchOptions)
  const p = await b.newPage({ baseURL, ignoreHTTPSErrors: !!ignoreHTTPSErrors })
  if (process.env.E2E_SETUP) {
    await p.goto(process.env.E2E_SETUP)
    await p.getByLabel('Email').fill('admin@example.com')
    await p.getByLabel('Username').fill(process.env.E2E_USER ?? 'admin')
    await p.getByLabel('Password', { exact: true }).fill(process.env.E2E_PASSWORD ?? 'correct-horse-battery')
    await p.locator('button[type=submit]').click()
    await p.waitForURL((u) => !u.pathname.startsWith('/setup'))
    await p.context().clearCookies()
  }
  if (process.env.E2E_FIRST) {
    await p.goto('/admin/nodes')
    await p.fill('input[autocomplete^=username]', 'admin')
    await p.fill('input[type=password]', process.env.E2E_FIRST)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/login.png` })
    await p.click('button[type=submit]')
    await p.waitForURL('**/welcome')
    // Other pages lead back here until the password is changed.
    await p.goto('/account')
    await p.waitForURL('**/welcome')
    await p.getByLabel('Password from the installer').fill(process.env.E2E_FIRST)
    await p.getByLabel('New password').fill('correct-horse-battery')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/welcome.png` })
    await p.getByRole('button', { name: 'Save password' }).click()
    // Then the account and the question about an old panel.
    await expect(p.getByLabel('Username')).toHaveValue('admin')
    await p.getByRole('button', { name: 'Continue' }).click()
    await expect(p.getByRole('link', { name: 'Move from Pelican' })).toBeVisible()
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/old-panel.png` })
    await p.getByRole('link', { name: 'No, start fresh' }).click()
    await p.waitForURL('**/admin')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/home.png` })
    await p.context().clearCookies()
  }
  await p.goto('/login')
  await p.fill('input[autocomplete^=username]', process.env.E2E_USER ?? 'admin')
  await p.fill('input[type=password]', process.env.E2E_PASSWORD ?? 'correct-horse-battery')
  await p.click('button[type=submit]')
  await p.waitForURL('**/')
  // Sensitive actions ask for the password again. The tests confirm once here.
  await p.request.post('/api/v1/auth/elevate', {
    data: { password: process.env.E2E_PASSWORD ?? 'correct-horse-battery' },
    headers: { origin },
  })
  await echoEgg(api(p))
  // The status page is off by default. The tests look at it.
  if (process.env.E2E_SETUP || process.env.E2E_FIRST)
    await api(p)('PATCH', '/admin/settings/statuspage', { enabled: true })
  // Deleted servers keep their ports for a while, so there must be enough for a few runs.
  const [node] = await api(p)('GET', '/admin/nodes')
  if (node.ports.total - node.ports.used < 20) {
    const first = 42_000 + Math.floor(Math.random() * 180) * 100
    await api(p)('POST', `/admin/nodes/${node.id}/allocations`, {
      ip: '0.0.0.0',
      ports: `${first}-${first + 49}`,
    })
  }
  await p.context().storageState({ path: storageState as string })
  await b.close()
}

import { createHash } from 'node:crypto'
import { type BrowserContext, expect, type Page, test } from '@playwright/test'
import { TOTP } from 'otpauth'
import { api, dialog, origin, unique, watch } from './lib.ts'

test.describe.configure({ mode: 'serial' })
const user = { username: unique('mia').replaceAll('-', '_'), email: '', password: 'a-long-test-password' }
user.email = `${user.username}@example.com`
const next = 'another-long-password'
let secret = ''
let codes: string[] = []
let ctx: BrowserContext
let p: Page
const login = async (p: Page, password: string) => {
  await p.goto('/login')
  await p.fill('input[autocomplete^=username]', user.username)
  await p.fill('input[type=password]', password)
  await p.click('button[type=submit]')
}

test('an administrator invites someone, who creates an account', async ({ page: admin, browser }) => {
  const w = watch(admin)
  await admin.goto('/admin/users')
  await admin
    .getByRole('button', { name: 'Invite', exact: true })
    .or(admin.getByRole('button', { name: 'Invite someone' }))
    .first()
    .click()
  await dialog(admin).getByLabel('Email').fill(user.email)
  await dialog(admin).getByRole('button', { name: 'Invite' }).click()
  const url = (
    await dialog(admin)
      .getByText(/\/invite/)
      .first()
      .innerText()
  ).trim()
  w.check()
  ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: origin })
  // The system file dialog cannot be controlled from here, the classic one can.
  await ctx.addInitScript(() => {
    delete (window as any).showOpenFilePicker
  })
  p = await ctx.newPage()
  await p.goto(url)
  await p.getByLabel('Username').fill(user.username)
  await p.getByLabel('Password', { exact: true }).fill(user.password)
  await p.click('button[type=submit]')
  await p.waitForURL(`${origin}/`)
  await expect(p.getByText(user.username).first()).toBeVisible()
})

test('profile, password and appearance', async () => {
  const w = watch(p)
  await p.goto('/account')
  await p
    .getByRole('radio', { name: 'Light', exact: true })
    .or(p.getByRole('button', { name: 'Light', exact: true }))
    .first()
    .click()
  await expect(p.locator('html')).toHaveAttribute('data-theme', 'light')
  await p.goto('/account/security')
  await p.getByLabel('Current password').fill(user.password)
  await p.getByLabel('New password').fill(next)
  await p.getByRole('button', { name: 'Change password' }).click()
  await expect(p.getByText('Password changed.').first()).toBeVisible()
  w.check()
})

test('second factor with an app', async () => {
  await p.goto('/account/security')
  await p.getByRole('button', { name: 'Set up' }).click()
  const ask = dialog(p).getByLabel('Password', { exact: true })
  await expect(ask.or(dialog(p).getByLabel('Code from the app'))).toBeVisible()
  if (await ask.isVisible()) {
    await ask.fill(next)
    await dialog(p).locator('button[type=submit]').click()
  }
  await expect(dialog(p).getByRole('img', { name: 'QR code' })).toBeVisible()
  secret = (await dialog(p).locator('code').first().innerText()).trim()
  const code = () => new TOTP({ secret }).generate()
  await dialog(p).getByLabel('Code from the app').fill(code())
  await dialog(p).getByRole('button', { name: 'Turn on' }).click()
  await expect(dialog(p).getByText('Your recovery codes')).toBeVisible()
  codes = (await dialog(p).locator('code').first().innerText())
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  expect(codes.length).toBeGreaterThan(5)
  await dialog(p).getByRole('button', { name: 'I saved them' }).click()
  await ctx.clearCookies()
  await login(p, next)
  await p.locator('input[autocomplete=one-time-code]').fill('000000')
  await p.click('button[type=submit]')
  await expect(p.getByRole('alert').first()).toBeVisible()
  await p.locator('input[autocomplete=one-time-code]').fill(codes[0]!)
  await p.click('button[type=submit]')
  await p.waitForURL(`${origin}/`)
  await ctx.clearCookies()
  await login(p, next)
  await p.locator('input[autocomplete=one-time-code]').fill(codes[0]!)
  await p.click('button[type=submit]')
  await expect(p.getByRole('alert').first()).toBeVisible()
  await p.locator('input[autocomplete=one-time-code]').fill(codes[1]!)
  await p.click('button[type=submit]')
  await p.waitForURL(`${origin}/`)
})

test('passkey', async () => {
  const cdp = await ctx.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  await p.goto('/account/security')
  await p.getByRole('button', { name: 'Add passkey' }).click()
  const ask = dialog(p).getByLabel('Password', { exact: true })
  const remove = p.getByRole('button', { name: /^Remove / })
  await expect(ask.or(remove).first()).toBeVisible()
  if (await ask.isVisible()) {
    await ask.fill(next)
    const c = dialog(p).locator('input[autocomplete=one-time-code]')
    if (await c.isVisible()) await c.fill(codes[2]!)
    await dialog(p).locator('button[type=submit]').click()
  }
  await expect(remove.first()).toBeVisible()
  await ctx.clearCookies()
  await p.goto('/login')
  await p.getByRole('button', { name: /passkey/i }).click()
  await p.waitForURL(`${origin}/`)
})

test('keys', async () => {
  const w = watch(p)
  await p.goto('/account/keys')
  await p.getByRole('button', { name: 'Create key' }).click()
  await dialog(p).getByLabel('Name', { exact: true }).fill('My script')
  await dialog(p).getByRole('checkbox').first().check()
  await dialog(p).getByRole('button', { name: 'Create' }).click()
  await expect(dialog(p).getByText('Your new key')).toBeVisible()
  const key = (await dialog(p).locator('code').first().innerText()).trim()
  await dialog(p).getByRole('button', { name: 'Done' }).click()
  await expect(p.getByText('My script')).toBeVisible()
  expect(
    (await fetch(`${origin}/api/v1/servers`, { headers: { authorization: `Bearer ${key}` } })).status,
  ).toBeLessThan(404)
  w.check()
})

test('ticket with a file, answered by support', async ({ page: admin }) => {
  const w = watch(p)
  await p.goto('/tickets')
  await p.getByRole('button', { name: 'New ticket' }).click()
  const subject = unique('No start')
  await dialog(p).getByLabel('Subject').fill(subject)
  await dialog(p).getByLabel('What happened?').fill('It **stops** after a minute.')
  const pick = p.waitForEvent('filechooser')
  await dialog(p).getByRole('button', { name: 'Attach files' }).click()
  await (await pick).setFiles({ name: 'log.txt', mimeType: 'text/plain', buffer: Buffer.from('error here') })
  await dialog(p).getByRole('button', { name: 'Send' }).click()
  await p.waitForURL(/\/tickets\/.+/)
  await expect(p.locator('strong', { hasText: 'stops' })).toBeVisible()
  await expect(p.getByText('log.txt')).toBeVisible()
  await admin.goto('/admin/tickets')
  await admin.getByText(subject).click()
  await admin.getByLabel('Your reply').fill('Please send the whole log.')
  await admin.getByRole('button', { name: 'Reply', exact: true }).click()
  // The other side sees the answer without reloading.
  await expect(p.getByText('Please send the whole log.')).toBeVisible()
  await admin.getByRole('button', { name: 'Close ticket' }).click()
  await expect(p.getByText('This ticket is closed.')).toBeVisible()
  w.check()
})

test('an administrator looks at an account and suspends it', async ({ page: admin }) => {
  const u = (await api(admin)('GET', `/admin/users?search=${user.username}`)).items[0]
  await admin.goto(`/admin/users/${u.id}`)
  await admin
    .getByRole('heading', { name: user.username })
    .locator('xpath=ancestor::*[.//button][1]')
    .getByRole('button')
    .last()
    .click()
  await admin.getByRole('menuitem', { name: 'Suspend' }).click()
  await dialog(admin).getByLabel('Reason').fill('Test')
  await dialog(admin).getByRole('button', { name: 'Suspend' }).click()
  await expect.poll(async () => (await p.request.get('/api/v1/account')).status()).toBe(401)
  await ctx.close()
  await api(admin)('DELETE', `/admin/users/${u.id}`)
})

test('signing in leads back to the address with everything behind it, and an app gets its key', async ({
  browser,
}) => {
  const fresh = await browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: origin })
  const p = await fresh.newPage()
  const secret = 'secret of the app'
  const challenge = createHash('sha256').update(secret).digest('hex')
  const { id, code } = await api(p)('POST', '/desktop/links', { device: 'Laptop', challenge })
  await p.goto(`/connect-app?code=${code}`)
  await p.fill('input[autocomplete^=username]', 'admin')
  await p.fill('input[type=password]', process.env.E2E_PASSWORD ?? 'correct-horse-battery')
  await p.click('button[type=submit]')
  await expect(p.getByText(code)).toBeVisible()
  await expect(p.getByText('Laptop')).toBeVisible()
  await p.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(p.getByRole('heading', { name: 'Connected' }).or(p.getByRole('dialog'))).toBeVisible()
  if (await dialog(p).isVisible()) {
    await dialog(p)
      .locator('input[type=password]')
      .fill(process.env.E2E_PASSWORD ?? 'correct-horse-battery')
    await p.keyboard.press('Enter')
  }
  await expect(p.getByRole('heading', { name: 'Connected' })).toBeVisible()
  const claim = await api(p)('POST', '/desktop/links/claim', { id, secret })
  expect(claim).toMatchObject({ state: 'ready', user: 'admin' })
  await api(p)('DELETE', `/account/api-keys/${claim.keyId}`)
  await fresh.close()
})

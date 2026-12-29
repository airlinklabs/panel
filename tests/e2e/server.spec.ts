import { expect, test } from '@playwright/test'
import { api, dialog, echoServer, origin, unique, watch } from './lib.ts'

test('create a server, use the console and delete it', async ({ page: p }) => {
  const w = watch(p)
  const name = unique('created')
  await p.goto('/admin/servers/new')
  await p.getByRole('radio', { name: /E2E echo/ }).click()
  await p.getByLabel('Name', { exact: true }).fill(name)
  await p.getByRole('button', { name: 'Create server' }).click()
  await p.waitForURL(/\/servers\/[^/]+$/)
  await dialog(p).getByRole('button', { name: 'Close' }).click()
  await expect(p.locator('main').getByText('Running', { exact: true }).first()).toBeVisible({
    timeout: 60_000,
  })
  const log = p.getByRole('log')
  await expect(log).toContainText('Ready to hi')
  await p.getByRole('combobox', { name: 'Command' }).fill('hello there')
  await p.keyboard.press('Enter')
  await expect(log).toContainText('got hello there')
  await p.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(p.locator('main').getByText('Offline', { exact: true }).first()).toBeVisible()
  // Only administrators create servers here, so its own page cannot delete it.
  await p.goto(`${p.url()}/settings`)
  await expect(p.getByLabel('Name', { exact: true })).toHaveValue(name)
  await expect(p.getByRole('button', { name: 'Delete server' })).toHaveCount(0)
  await p.getByRole('link', { name: 'Admin', exact: true }).click()
  await p.getByRole('button', { name: `Actions for ${name}` }).click()
  await p.getByRole('menuitem', { name: 'Delete' }).click()
  await dialog(p).getByRole('textbox').fill(name)
  await dialog(p)
    .getByRole('button', { name: /Delete/ })
    .click()
  await p.waitForURL('**/admin/servers')
  await p.getByRole('button', { name: 'Deleted' }).click()
  await expect(dialog(p).getByText(name)).toBeVisible()
  w.check()
})

test.describe('one server', () => {
  let id = ''
  let base = ''
  test.beforeAll(async ({ browser }) => {
    const p = await browser.newPage()
    const s = await echoServer(api(p), unique('shared'))
    id = s.id
    base = `/servers/${s.shortId}`
    await p.close()
  })
  test.afterAll(async ({ browser }) => {
    if (!id) return
    const p = await browser.newPage()
    await api(p)('DELETE', `/servers/${id}`)
    await p.close()
  })

  test('back up and restore', async ({ page: p }) => {
    const call = api(p)
    await p.goto(`${base}/backups`)
    await p
      .getByRole('button', { name: /Create backup|Back up/ })
      .first()
      .click()
    await dialog(p).getByLabel('Name').fill('First')
    await dialog(p)
      .getByRole('button', { name: /Create|Back up/ })
      .last()
      .click()
    await expect
      .poll(
        async () =>
          (await call('GET', `/servers/${id}/backups`)).items?.[0]?.status ??
          (await call('GET', `/servers/${id}/backups`))[0]?.status,
        { timeout: 40_000 },
      )
      .toBe('ready')
    await p.request.fetch(`/api/v1/servers/${id}/files/content?path=new.txt`, {
      method: 'PUT',
      data: 'after',
      headers: { origin, 'content-type': 'text/plain' },
    })
    await p.goto(`${base}/backups`)
    await p.getByRole('row', { name: /First/ }).getByRole('button', { name: 'Restore' }).click()
    await dialog(p)
      .getByRole('button', { name: /Restore/ })
      .click()
    await expect
      .poll(
        async () => (await p.request.fetch(`/api/v1/servers/${id}/files/content?path=new.txt`)).status(),
        { timeout: 40_000 },
      )
      .toBe(404)
    await expect.poll(async () => (await call('GET', `/servers/${id}`)).status).toBe('running')
  })

  test('automation', async ({ page: p }) => {
    const w = watch(p)
    await p.goto(`${base}/automations`)
    await p
      .getByRole('link', { name: 'New automation' })
      .or(p.getByRole('button', { name: 'New automation' }))
      .first()
      .click()
    await p.getByLabel('Name', { exact: true }).fill('Say hello')
    await p.getByRole('button', { name: /Add action|Add step/ }).click()
    await p.getByRole('menuitem', { name: 'Send a command' }).click()
    await p
      .getByLabel(/Command/)
      .last()
      .fill('from automation')
    await p.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(p.getByText('Say hello').first()).toBeVisible()
    await p.goto(`${base}/automations`)
    await p.getByRole('link', { name: 'Say hello' }).click()
    await p.getByRole('button', { name: 'Test now' }).click()
    await p.goto(base)
    await expect(p.getByRole('log')).toContainText('got from automation')
    w.check()
  })

  test('share with someone, rename and see it in the activity', async ({ page: p }) => {
    const w = watch(p)
    await p.goto(`${base}/users`)
    await p
      .getByRole('button', { name: /Invite|Add/ })
      .first()
      .click()
    await dialog(p)
      .getByLabel(/Email/)
      .fill(`${unique('friend')}@example.com`)
    await dialog(p)
      .getByRole('button', { name: /Invite|Add/ })
      .last()
      .click()
    await expect(p.getByText(/friend-/).first()).toBeVisible()
    if (
      await p
        .getByRole('dialog')
        .isVisible()
        .catch(() => false)
    )
      await p.keyboard.press('Escape')
    await p.goto(`${base}/settings`)
    const name = unique('renamed')
    await p.getByLabel('Name', { exact: true }).fill(name)
    await p.getByRole('button', { name: 'Save', exact: true }).first().click()
    await expect(p.getByText(name).first()).toBeVisible()
    await p.goto(`${base}/activity`)
    await expect(p.getByText('Server changed').first()).toBeVisible()
    w.check()
  })

  test('SFTP password and webhook', async ({ page: p }) => {
    const w = watch(p)
    await p.goto(`${base}/settings`)
    await p.getByRole('button', { name: 'New password' }).click()
    await dialog(p).getByRole('button', { name: 'Create' }).click()
    await expect(p.getByText('Your SFTP password.')).toBeVisible()
    await p.getByRole('button', { name: 'Add webhook' }).click()
    await dialog(p).getByLabel('Name', { exact: true }).fill('Mine')
    await dialog(p).getByLabel('Address').fill('https://example.com/hook')
    await dialog(p).getByRole('checkbox').first().check()
    await dialog(p).getByRole('button', { name: 'Save' }).click()
    await expect(dialog(p).getByText('Signing secret')).toBeVisible()
    await dialog(p).getByRole('button', { name: 'Close' }).click()
    await p.getByRole('button', { name: 'Actions for Mine' }).click()
    await p.getByRole('menuitem', { name: 'Delete' }).click()
    await dialog(p).getByRole('button', { name: 'Delete' }).click()
    await expect(p.getByText('No webhooks')).toBeVisible()
    w.check()
  })

  test('database with a table', async ({ page: p }) => {
    const hosts = await api(p)('GET', '/admin/database-hosts')
    test.skip(!hosts.some((h: any) => h.engine === 'mysql'), 'needs a MySQL host')
    const w = watch(p)
    await p.goto(`${base}/databases`)
    await p
      .getByRole('button', { name: /Create database|New database/ })
      .first()
      .click()
    await dialog(p).getByLabel(/Name/).first().fill('shop')
    await dialog(p)
      .getByRole('button', { name: /Create/ })
      .click()
    await expect(p.getByText(/shop/).first()).toBeVisible()
    const l = await api(p)('GET', `/servers/${id}/databases`)
    const db = (l.items ?? l)[0]
    await api(p)('POST', `/servers/${id}/databases/${db.id}/query`, {
      readOnly: false,
      sql: 'create table fruit (id int primary key, name varchar(20))',
    })
    await api(p)('POST', `/servers/${id}/databases/${db.id}/query`, {
      readOnly: false,
      sql: "insert into fruit values (1, 'cherry')",
    })
    // MariaDB ends the transaction before such a statement, so the session itself has to be read-only.
    await expect(
      api(p)('POST', `/servers/${id}/databases/${db.id}/query`, { sql: 'create table sneaky (a int)' }),
    ).rejects.toThrow('READ ONLY')
    await p.goto(`${base}/databases`)
    await p.getByRole('link', { name: 'Browse' }).first().click()
    await p.getByText('fruit').first().click()
    await expect(p.getByText('cherry').first()).toBeVisible()
    w.check()
  })
})

import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { api, dialog, spec, unique, watch } from './lib.ts'

const more = async (p: Page, row: string | RegExp, item: string | RegExp) => {
  await p
    .getByRole('row')
    .or(p.getByRole('listitem'))
    .filter({ hasText: row })
    .last()
    .getByRole('button')
    .last()
    .click()
  await p.getByRole('menuitem', { name: item }).click()
}
const yes = async (p: Page, name: string | RegExp) => dialog(p).getByRole('button', { name }).last().click()

test('ports of a node', async ({ page: p }) => {
  const w = watch(p)
  const n = (await api(p)('GET', '/admin/nodes')).find((x: any) => x.status === 'online')
  await p.goto(`/admin/nodes/${n.id}/network`)
  await p.getByRole('button', { name: 'Add ports' }).first().click()
  await dialog(p).getByLabel('Ports').fill('41000-41002')
  await yes(p, 'Add')
  await expect(dialog(p)).toBeHidden()
  const l = await api(p)('GET', `/admin/nodes/${n.id}/allocations?limit=200`)
  const ids = (l.items ?? l).filter((a: any) => a.port >= 41000 && a.port <= 41002).map((a: any) => a.id)
  expect(ids).toHaveLength(3)
  await api(p)('DELETE', `/admin/nodes/${n.id}/allocations`, { ids })
  w.check()
})
test('import, edit and delete an egg', async ({ page: p }) => {
  const w = watch(p)
  const name = unique('Imported')
  await p.goto('/admin/images')
  await p.getByRole('button', { name: 'Import', exact: true }).click()
  await dialog(p)
    .getByLabel('Egg as JSON or YAML')
    .fill(
      JSON.stringify({
        meta: { version: 'PTDL_v2' },
        name,
        author: 'a@example.com',
        description: 'x',
        features: null,
        docker_images: { Alpine: 'alpine:3.21' },
        file_denylist: [],
        startup: 'sh run.sh {{WORLD}}',
        config: { files: '{}', startup: '{"done":"Ready"}', logs: '{}', stop: '^C' },
        scripts: { installation: { script: 'echo hi', container: 'alpine:3.21', entrypoint: 'sh' } },
        variables: [
          {
            name: 'World',
            description: '',
            env_variable: 'WORLD',
            default_value: 'w',
            user_viewable: true,
            user_editable: true,
            rules: 'required|string|max:20',
          },
        ],
      }),
    )
  await yes(p, /Continue|Check|Import/)
  await expect(dialog(p).getByText('1 setting, 1 runtime')).toBeVisible()
  await yes(p, 'Import')
  await expect(p.getByRole('dialog')).toHaveCount(0)
  const id = (await api(p)('GET', '/admin/images')).find((x: any) => x.name === name).id
  await p.goto(`/admin/images/${id}`)
  await p.getByLabel('Description').first().fill('Changed here')
  await p.getByRole('button', { name: /^Save/ }).first().click()
  if (
    await p
      .getByRole('dialog')
      .isVisible()
      .catch(() => false)
  )
    await yes(p, /Save/)
  await expect
    .poll(async () => JSON.stringify(await api(p)('GET', `/admin/images/${id}`)))
    .toContain('Changed here')
  await api(p)('DELETE', `/admin/images/${id}`)
  w.check()
})
test('role and user', async ({ page: p }) => {
  const w = watch(p)
  const role = unique('Helper')
  await p.goto('/admin/roles')
  await p
    .getByRole('button', { name: /New role|Create role|Add role/ })
    .first()
    .click()
  const box = (await p
    .getByRole('dialog')
    .isVisible()
    .catch(() => false))
    ? dialog(p)
    : p.locator('main')
  await box.getByLabel('Name', { exact: true }).fill(role)
  await box.getByRole('checkbox').first().check()
  await box.getByRole('button', { name: 'Save' }).click()
  await expect(p.getByText(role).first()).toBeVisible()
  const name = unique('u').replace('-', '_')
  await p.goto('/admin/users')
  await p.getByRole('button', { name: 'Create user' }).first().click()
  await dialog(p).getByLabel('Username').fill(name)
  await dialog(p).getByLabel('Email').fill(`${name}@example.com`)
  await yes(p, 'Create')
  await expect(dialog(p).getByText('Account created').or(p.getByText(name).first()).first()).toBeVisible()
  const u = (await api(p)('GET', `/admin/users?search=${name}`)).items[0]
  await p.goto(`/admin/users/${u.id}`)
  await p.getByRole('button', { name: 'Change', exact: true }).last().click()
  await dialog(p).getByRole('button', { name: 'Add role' }).click()
  await dialog(p).getByLabel('Role', { exact: true }).selectOption({ label: role })
  await yes(p, 'Save')
  await expect
    .poll(async () => JSON.stringify((await api(p)('GET', `/admin/users/${u.id}`)).roles))
    .toContain(role)
  await api(p)('DELETE', `/admin/users/${u.id}`)
  const r = (await api(p)('GET', '/admin/roles')).find((x: any) => x.name === role)
  await api(p)('DELETE', `/admin/roles/${r.id}`)
  w.check()
})
test('settings are saved', async ({ page: p }) => {
  const w = watch(p)
  await p.goto('/admin/settings')
  const name = p.getByLabel('Name of the panel')
  const old = await name.inputValue()
  await name.fill('Test panel')
  await p.getByRole('button', { name: 'Save' }).first().click()
  await expect(p.getByText('Test panel').first()).toBeVisible()
  await name.fill(old)
  await p.getByRole('button', { name: 'Save' }).first().click()
  await expect.poll(async () => JSON.stringify(await api(p)('GET', '/auth/config'))).toContain(old)
  w.check()
})
test('the footer about Airlink can be turned off', async ({ page: p }) => {
  const w = watch(p)
  await p.goto('/admin/settings/look')
  const footer = p.getByText('This panel runs on Airlink', { exact: false })
  const toggle = p.getByLabel('Show a footer about Airlink')
  await expect(footer).toBeVisible()
  for (const visible of [false, true]) {
    await toggle.click()
    await p.getByRole('button', { name: 'Save' }).first().click()
    await expect(footer).toBeVisible({ visible })
  }
  w.check()
})
test('the panel can have its own favicon', async ({ page: p }) => {
  const w = watch(p)
  await p.goto('/admin/settings/look')
  const icon = p.locator('link[rel=icon]')
  const pick = p.getByRole('button', { name: 'Change favicon' })
  await expect(icon).toHaveAttribute('href', '/icon.svg')
  await pick.click()
  const chooser = p.waitForEvent('filechooser')
  await p.getByRole('menuitem', { name: 'Choose an image' }).click()
  await (await chooser).setFiles({
    name: 'icon.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="red"/></svg>',
    ),
  })
  await expect(pick.locator('img')).toHaveAttribute('src', /\/pictures\//)
  await p.getByRole('button', { name: 'Save' }).first().click()
  await expect(icon).toHaveAttribute('href', /\/pictures\//)
  await p.reload()
  await expect(icon).toHaveAttribute('href', /\/pictures\//)
  expect((await p.request.get((await icon.getAttribute('href'))!)).headers()['content-type']).toBe(
    'image/png',
  )
  await pick.click()
  await p.getByRole('menuitem', { name: 'Remove' }).click()
  await p.getByRole('button', { name: 'Save' }).first().click()
  await expect(icon).toHaveAttribute('href', '/icon.svg')
  w.check()
})
test('webhooks are signed', async ({ page: p }) => {
  let got: { head: string; body: string } | undefined
  const srv = createServer((q, r) => {
    let b = ''
    q.on('data', (d) => {
      b += d
    })
    q.on('end', () => {
      got = { head: String(q.headers['airlink-signature'] ?? ''), body: b }
      r.end('ok')
    })
  }).listen(0, '127.0.0.1')
  await new Promise((r) => srv.once('listening', r))
  const name = unique('hook')
  await p.goto('/admin/webhooks')
  await p
    .getByRole('button', { name: /Add webhook|New webhook|Create webhook/ })
    .first()
    .click()
  await dialog(p).getByLabel('Name', { exact: true }).fill(name)
  await dialog(p)
    .getByLabel('Address')
    .fill(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/x`)
  const all = dialog(p).getByRole('checkbox').first()
  if (!(await all.isChecked())) await all.check()
  await yes(p, 'Save')
  await expect(dialog(p).getByText('Signing secret')).toBeVisible()
  const secret = (await dialog(p).locator('code').first().innerText()).trim()
  await dialog(p).getByRole('button', { name: 'Close' }).click()
  await more(p, name, 'Send a test')
  await expect.poll(() => got?.body).toContain('"event":"test"')
  const [time, mac] = got!.head.split(',').map((x) => x.split('=')[1]!)
  expect(createHmac('sha256', secret).update(`${time}.${got!.body}`).digest('hex')).toBe(mac)
  srv.close()
  const h = (await api(p)('GET', '/admin/webhooks')).items.find((x: any) => x.name === name)
  if (h) await api(p)('DELETE', `/admin/webhooks/${h.id}`)
})
test('announcement reaches everyone', async ({ page: p }) => {
  const w = watch(p)
  const title = unique('Maintenance')
  await p.goto('/admin/announcements')
  await p.getByRole('button', { name: 'Write announcement' }).click()
  await dialog(p).getByLabel('Title').fill(title)
  await dialog(p).getByLabel('Text').fill('Tonight at **eight**.')
  await dialog(p).locator('button[type=submit]').click()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  await p.goto('/')
  await expect(p.getByText(title)).toBeVisible()
  const a = (await api(p)('GET', '/admin/announcements')).find((x: any) => x.title === title)
  await api(p)('DELETE', `/admin/announcements/${a.id}`)
  w.check()
})
test('template, mount and alert rule', async ({ page: p }) => {
  const w = watch(p)
  const name = unique('Thing')
  await p.goto('/admin/templates')
  await p
    .getByRole('button', { name: /New template|Add template|Create template/ })
    .first()
    .click()
  await dialog(p).getByLabel('Name', { exact: true }).fill(name)
  await dialog(p).getByLabel('Egg').selectOption({ label: spec.name })
  await yes(p, 'Save')
  await expect(p.getByText(name).first()).toBeVisible()
  await p.goto('/admin/mounts')
  await p.getByRole('button', { name: /mount/i }).first().click()
  await dialog(p).getByLabel('Name', { exact: true }).fill(name)
  await dialog(p).getByLabel('Folder on the node').fill('/srv/airlink-shared')
  await dialog(p).getByLabel('Folder in the server').fill('/shared')
  await yes(p, 'Save')
  await expect(p.getByText(name).first()).toBeVisible()
  await p.goto('/admin/alerts')
  await p.getByRole('button', { name: 'Rules' }).click()
  await dialog(p).getByRole('button', { name: 'New rule' }).click()
  await dialog(p).getByLabel('Name', { exact: true }).fill(name)
  await yes(p, 'Save')
  await expect(p.getByText(name).first()).toBeVisible()
  for (const [list, path] of [
    ['/server-templates', '/admin/server-templates'],
    ['/admin/mounts', '/admin/mounts'],
    ['/admin/alert-rules', '/admin/alert-rules'],
  ] as const) {
    const l = await api(p)('GET', list)
    const x = (l.items ?? l).find((x: any) => x.name === name)
    await api(p)('DELETE', `${path}/${x.id}`)
  }
  w.check()
})
test('install, preview and remove a theme', async ({ page: p, browser }) => {
  const w = watch(p)
  const file = join(tmpdir(), `${unique('harbor')}.tgz`)
  execFileSync(process.execPath, [
    '../packages/extension-cli/airlink-ext.mjs',
    'pack',
    '../examples/themes/harbor',
    '--out',
    file,
  ])
  await p.goto('/admin/extensions')
  await p.locator('input[type=file]').setInputFiles(file)
  const row = p.getByRole('listitem').filter({ hasText: 'Harbor' })
  await row.getByRole('button', { name: 'Preview' }).click()
  const end = p.getByRole('button', { name: 'End preview' })
  await expect(end).toBeVisible()
  const c = await browser.newPage()
  await c.goto('/')
  await expect(c.getByRole('heading').first()).toBeVisible()
  await expect(c.getByRole('button', { name: 'End preview' })).toHaveCount(0)
  await c.close()
  await end.click()
  await expect(end).toHaveCount(0)
  await row.getByRole('button', { name: 'Actions for Harbor' }).click()
  await p.getByRole('menuitem', { name: 'Remove' }).click()
  await yes(p, 'Remove')
  await expect(row).toHaveCount(0)
  w.check()
})

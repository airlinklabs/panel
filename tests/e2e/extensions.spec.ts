import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { blocks, root, run } from './docs.ts'
import { api, dialog, echoServer, menu, origin, unique, until, watch } from './lib.ts'

// Plugins and themes appear for everybody, so these tests run after all others.
test('a plugin with a setting, a page and a part on the node', async ({ page: p }) => {
  test.setTimeout(120_000)
  test.skip(!existsSync('../examples/plugins/notes/dist/ext.wasm'), 'build examples/plugins/notes first')
  const w = watch(p)
  const file = join(tmpdir(), `${unique('notes')}.tgz`)
  execFileSync(process.execPath, [
    '../packages/extension-cli/airlink-ext.mjs',
    'pack',
    '../examples/plugins/notes',
    '--out',
    file,
  ])
  await p.goto('/admin/extensions')
  const call = api(p)
  const s = await echoServer(call, unique('plug'))
  await p.locator('input[type=file]').setInputFiles(file)
  const row = p.getByRole('listitem').filter({ hasText: 'Notes' })
  await dialog(p).getByRole('button', { name: 'Allow and turn on' }).click()
  await until(call, '/admin/extensions', (x) => x.items.find((i: any) => i.name === 'Notes')?.enabled)
  await menu(p, 'Actions for Notes', 'Settings')
  await dialog(p).getByLabel('Notes per server').fill('1')
  await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  // Wide enough that no tab moves into the menu.
  await p.setViewportSize({ width: 2200, height: 900 })
  await p.goto(`/servers/${s.shortId}`)
  await p.getByRole('link', { name: 'Notes' }).first().click()
  await expect(p.getByRole('main')).toContainText(/note/i)
  await expect(p).toHaveURL(/\/servers\/[^/]+\/notes$/)
  // It also opens from its address, and the one from before leads there.
  await p.reload()
  await expect(p.getByRole('main')).toContainText(/note/i)
  await p.goto(`/servers/${s.shortId}/plugin/dev.airlink.notes/`)
  await expect(p).toHaveURL(/\/servers\/[^/]+\/notes$/)
  await p.goto('/admin/extensions')
  await menu(p, 'Actions for Notes', 'Remove')
  await dialog(p).getByRole('button', { name: 'Remove' }).click()
  await expect(row).toHaveCount(0)
  await call('DELETE', `/servers/${s.id}`)
  w.check()
})

test('plugins, themes and the store', async ({ page: p }) => {
  const dir = mkdtempSync(join(tmpdir(), 'airlink-docs-'))
  const tool = join(root, 'packages/extension-cli/airlink-ext.mjs')
  const local = (s: string) =>
    s.replaceAll('packages/extension-cli/airlink-ext.mjs', tool).replaceAll('../', `${dir}/`)
  const init = [...blocks('plugins', 'bash'), ...blocks('themes', 'bash')]
    .join('\n')
    .split('\n')
    .filter((l) => l.includes(' init '))
  expect(init).toHaveLength(2)
  run(local(init.join('\n')), {})
  // The manifests and the code on the pages belong together, so they have to build and install.
  for (const [name, page, file, lang] of [
    ['hello', 'plugins', 'server.ts', 'ts'],
    ['sea', 'themes', 'theme.tsx', 'tsx'],
  ] as const) {
    const m = JSON.parse(blocks(page, 'json')[0]!)
    if (name === 'sea') Object.assign(m.theme, { components: 'ui/theme.js', replaces: ['EmptyState'] })
    if (name === 'hello') delete m.migrations
    writeFileSync(join(dir, name, 'airlink.json'), JSON.stringify(m))
    writeFileSync(join(dir, name, 'src', file), blocks(page, lang)[0]!)
  }
  run(`mkdir ${dir}/registry\n${local(blocks('store', 'bash').join('\n'))}`, {})
  run(local('node packages/extension-cli/airlink-ext.mjs pack ../sea --out ../registry/sea.tgz'), {})
  expect(readdirSync(join(dir, 'registry')).sort()).toEqual([
    'com.example.hello-1.0.0.tgz',
    'index.json',
    'index.json.sig',
    'sea.tgz',
  ])
  // The starter plugin in every place where plugins can appear.
  const places = {
    'dashboard.top': '/',
    'dashboard.card': '/',
    'admin.overview': '/admin',
    'account.section': '/account',
    'server.overview': '/servers/ID',
    'server.console.toolbar': '/servers/ID',
    'server.settings': '/servers/ID/settings',
    'server.files.toolbar': '/servers/ID/files',
    'server.tab': '/servers/ID',
  }
  const f = join(dir, 'hello/airlink.json')
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), slots: Object.keys(places) }))
  const ui = join(dir, 'hello/src/ui.tsx')
  writeFileSync(
    ui,
    readFileSync(ui, 'utf8')
      .replace("'GET', '/hello'", "'GET', `/servers/${server?.id}/hello`")
      .replace(
        '{ pluginId }: { pluginId: string }',
        '{ pluginId, server }: { pluginId: string; server?: { id: string } }',
      )
      .replace('<p>{text}</p>', '<p>Hello from {pluginId} {text}</p>')
      .replace(
        "{ 'server.overview': { component: Hello } }",
        `Object.fromEntries(${JSON.stringify(Object.keys(places))}.map((x) => [x, { label: 'Hello tab', component: Hello }]))`,
      ),
  )
  await p.goto('/')
  const call = api(p)
  const server = await echoServer(call, unique('places'))
  const { key, id } = await call('POST', '/account/api-keys', {
    name: unique('docs'),
    scopes: ['admin.extensions.manage', 'admin.servers.read'],
  })
  await p.setViewportSize({ width: 2200, height: 900 })
  for (const [page, installed] of [
    ['plugins', 'com.example.hello 1.0.0'],
    ['themes', 'com.example.sea 1.0.0'],
  ] as const) {
    const line = blocks(page, 'bash')
      .join('\n')
      .split('\n')
      .find((l) => l.includes(' dev '))!
    const dev = spawn(
      'bash',
      ['-c', `exec env ${local(line).replace('alk_…', key).replace('https://panel.example.com', origin)}`],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let out = ''
    for (const x of [dev.stdout, dev.stderr]) x.on('data', (d) => (out += d))
    await expect.poll(() => out, { timeout: 20_000 }).toMatch(/Installed|refused|Error/)
    dev.kill()
    expect(out).toContain(`Installed ${installed}`)
    if (page === 'plugins') {
      await p.goto('/admin/extensions')
      await p.getByRole('switch', { name: 'Hello is on' }).click()
      await dialog(p).getByRole('button', { name: 'Allow and turn on' }).click()
      await expect(p.getByRole('dialog')).toHaveCount(0)
      for (const [place, path] of Object.entries(places)) {
        await p.goto(path.replace('ID', server.shortId))
        if (place === 'server.tab') await p.getByRole('link', { name: 'Hello tab' }).click()
        await expect(p.getByText('Hello from com.example.hello').first(), place).toBeVisible()
        if (place.startsWith('server.')) await expect(p.getByText(/Hi, \w+/).first(), place).toBeVisible()
        // Both places of these pages have to be there.
        const here = Object.values(places).filter((x) => x === path).length
        if (here === 2) await expect(p.getByText('Hello from com.example.hello')).toHaveCount(2)
      }
    }
  }
  await call('DELETE', '/admin/extensions/plugins/com.example.hello')
  await call('DELETE', '/admin/extensions/themes/com.example.sea')
  await call('DELETE', `/account/api-keys/${id}`)
})

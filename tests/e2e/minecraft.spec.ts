import { execFileSync } from 'node:child_process'
import { connect } from 'node:net'
import { expect, type Page, test } from '@playwright/test'
import { api, dialog, menu, origin, unique, watch } from './lib.ts'

/** Id of a Paper server that may be changed. Installing one takes minutes, so it is not created here. */
const id = process.env.E2E_PAPER ?? ''
test.skip(!id, 'set E2E_PAPER to the id of a Paper server')
let base = ''
test.beforeAll(async ({ browser }) => {
  const p = await browser.newPage()
  base = `/servers/${(await api(p)('GET', `/servers/${id}`)).shortId}`
  await p.close()
})

const state = async (p: Page, action: string, want: string) => {
  await api(p)('POST', `/servers/${id}/power/${action}`)
  await expect
    .poll(async () => (await api(p)('GET', `/servers/${id}`)).status, { timeout: 60_000 })
    .toBe(want)
}

test('whitelist a player while the server is off', async ({ page: p }) => {
  const w = watch(p)
  await state(p, 'stop', 'offline')
  await p.goto(`${base}/players`)
  await p
    .getByRole('button', { name: 'Whitelist' })
    .or(p.getByRole('radio', { name: 'Whitelist' }))
    .or(p.getByRole('tab', { name: 'Whitelist' }))
    .first()
    .click()
  await p.getByRole('button', { name: /^Add/ }).first().click()
  await dialog(p).getByLabel(/name/i).fill('jeb_')
  await dialog(p).getByRole('button', { name: 'Add' }).click()
  await expect(p.locator('main').getByText('jeb_').first()).toBeVisible()
  await p
    .getByRole('button', { name: /(Remove|Actions for) jeb_/ })
    .first()
    .click()
  await p.getByRole('menuitem', { name: 'Remove from whitelist' }).click()
  await expect(p.locator('main').getByText('jeb_')).toHaveCount(0)
  await state(p, 'start', 'running')
  w.check()
})
test('change a setting', async ({ page: p }) => {
  const w = watch(p)
  await p.goto(`${base}/config`)
  await p
    .getByLabel('Search settings')
    .or(p.getByPlaceholder('Search settings'))
    .first()
    .fill('view distance')
  const field = p.getByRole('spinbutton').first()
  const old = await field.inputValue()
  await field.fill(old === '9' ? '10' : '9')
  await p.getByRole('button', { name: /^Save/ }).last().click()
  await expect
    .poll(async () => {
      const r = await p.request.get(`/api/v1/servers/${id}/files/content?path=server.properties`)
      return await r.text()
    })
    .toContain(`view-distance=${old === '9' ? '10' : '9'}`)
  w.check()
})
test('find, install and remove a plugin', async ({ page: p }) => {
  const w = watch(p)
  await p.goto(`${base}/content`)
  await p
    .getByRole('button', { name: 'Find new' })
    .or(p.getByRole('radio', { name: 'Find new' }))
    .or(p.getByRole('tab', { name: 'Find new' }))
    .first()
    .click()
  await p
    .getByLabel('Search', { exact: true })
    .or(p.getByPlaceholder(/Search/))
    .last()
    .fill('chunky')
  const hit = p.getByText('Chunky', { exact: true }).first()
  await expect(hit).toBeVisible({ timeout: 20_000 })
  await p.getByRole('listitem').filter({ has: hit }).getByRole('button', { name: 'Install' }).click()
  await dialog(p)
    .getByRole('button', { name: /^Install/ })
    .last()
    .click()
  await expect
    .poll(async () => JSON.stringify(await api(p)('GET', `/servers/${id}/minecraft/content`)).toLowerCase(), {
      timeout: 40_000,
    })
    .toContain('chunky')
  await p.goto(`${base}/content`)
  await p
    .getByRole('button', { name: /Actions for Chunky/ })
    .first()
    .click()
  await p.getByRole('menuitem', { name: /Remove/ }).click()
  await dialog(p)
    .getByRole('button', { name: /Remove/ })
    .click()
  await expect
    .poll(async () => JSON.stringify(await api(p)('GET', `/servers/${id}/minecraft/content`)).toLowerCase(), {
      timeout: 40_000,
    })
    .not.toContain('chunky')
  w.check()
})
test('player list, worlds and performance open', async ({ page: p }) => {
  const w = watch(p)
  for (const x of ['players', 'software', 'content', 'worlds', 'config', 'performance']) {
    await p.goto(`${base}/${x}`)
    await expect(
      p
        .getByRole('heading', { level: 2 })
        .or(p.getByRole('heading', { level: 1 }))
        .first(),
    ).toBeVisible()
    await p.waitForLoadState('networkidle').catch(() => {})
  }
  w.check()
})

/** A zip file with the given files. */
const zip = (files: Record<string, string>) =>
  execFileSync(
    'python3',
    [
      '-c',
      'import io,json,sys,zipfile\nb=io.BytesIO()\nz=zipfile.ZipFile(b,"w")\nfor k,v in json.load(sys.stdin).items(): z.writestr(k,v)\nz.close()\nsys.stdout.buffer.write(b.getvalue())',
    ],
    { input: JSON.stringify(files) },
  )
test('create, use, reset, import and delete a world', async ({ page: p }) => {
  test.setTimeout(300_000)
  const w = watch(p)
  await state(p, 'stop', 'offline')
  const worlds = () => api(p)('GET', `/servers/${id}/minecraft/worlds`)
  const old = (await worlds()).find((x: any) => x.active).name
  const [a, b] = [unique('flat').replace('-', '_'), unique('copy').replace('-', '_')]
  const row = (n: string) => p.getByRole('listitem').filter({ hasText: new RegExp(`^${n}`) })
  await p.goto(`${base}/worlds`)
  await p.getByRole('button', { name: 'New world' }).click()
  await dialog(p).getByLabel('Name', { exact: true }).fill(a)
  await dialog(p).getByLabel('Seed').fill('12345')
  await dialog(p).getByLabel('Type').selectOption('Flat')
  await dialog(p).getByRole('button', { name: 'Create' }).click()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  await state(p, 'start', 'running')
  await state(p, 'stop', 'offline')
  await p.reload()
  await expect(row(a)).toContainText('In use')
  await expect(row(a)).toContainText('12345')
  await expect(row(old)).not.toContainText('In use')

  // An uploaded world often has a name that the game does not like.
  const call = api(p)
  const up = `${b} (1)`
  await call('POST', `/servers/${id}/files/mkdir`, { path: `${b}-in` })
  const { jobId } = await call('POST', `/servers/${id}/files/jobs/copy`, {
    root: '',
    paths: [a],
    target: `${b}-in`,
  })
  await expect
    .poll(async () => (await call('GET', `/jobs/${jobId}`)).status, { timeout: 30_000 })
    .toBe('succeeded')
  await call('POST', `/servers/${id}/files/move`, { items: [{ from: `${b}-in/${a}`, to: up }] })
  await call('POST', `/servers/${id}/files/delete`, { paths: [`${b}-in`] })
  await p.getByRole('button', { name: 'Use an uploaded world' }).click()
  await dialog(p).getByLabel('Folder').selectOption(up)
  await dialog(p).getByLabel('Name', { exact: true }).fill(b)
  await dialog(p).getByLabel('Use it from now on').uncheck()
  await dialog(p).getByRole('button', { name: 'Import' }).click()
  await expect(row(b)).toContainText('12345')
  await p.goto(`${base}/worlds`)
  await menu(p, `Actions for ${a}`, 'Start from the beginning')
  await dialog(p).getByRole('button', { name: 'Reset' }).click()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  await state(p, 'start', 'running')
  await state(p, 'stop', 'offline')
  expect((await worlds()).find((x: any) => x.name === a).seed).toBe('12345')

  await p.reload()
  await menu(p, `Actions for ${old}`, 'Use this world')
  await expect(row(old)).toContainText('In use')
  await menu(p, `Actions for ${a}`, 'Delete')
  await dialog(p).getByRole('button', { name: 'Delete' }).click()
  await expect(row(a)).toHaveCount(0)
  await menu(p, `Actions for ${b}`, 'Delete')
  await dialog(p).getByRole('button', { name: 'Delete' }).click()
  await expect(row(b)).toHaveCount(0)
  w.check()
})
test('merge resource packs and offer the result to players', async ({ page: p }) => {
  test.setTimeout(120_000)
  const w = watch(p)
  const [one, two] = [unique('one'), unique('two')]
  const meta = JSON.stringify({ pack: { pack_format: 46, description: 'x' } })
  const put = async (name: string, files: Record<string, string>) => {
    const r = await p.request.put(`/api/v1/servers/${id}/files/content?path=/resourcepacks/${name}.zip`, {
      data: zip({ 'pack.mcmeta': meta, ...files }),
      headers: { origin, 'content-type': 'application/octet-stream' },
    })
    expect(r.ok(), await r.text()).toBe(true)
  }
  await api(p)('POST', `/servers/${id}/files/mkdir`, { path: 'resourcepacks' }).catch(() => {})
  await put(one, {
    'assets/minecraft/lang/en_us.json': '{"a":"1"}',
    'assets/minecraft/textures/x.png': 'one',
  })
  await put(two, {
    'assets/minecraft/lang/en_us.json': '{"b":"2"}',
    'assets/minecraft/textures/x.png': 'two',
  })
  await p.goto(`${base}/worlds`)
  await p
    .getByRole('radio', { name: 'Resource packs' })
    .or(p.getByRole('tab', { name: 'Resource packs' }))
    .or(p.getByRole('button', { name: 'Resource packs' }))
    .first()
    .click()
  await p.getByRole('button', { name: 'Add or merge' }).click()
  await dialog(p).getByLabel(`${one}.zip`).check()
  await dialog(p).getByLabel(`${two}.zip`).check()
  const name = unique('Merged')
  await dialog(p).getByLabel('Name').fill(name)
  await dialog(p).getByRole('button', { name: 'Check' }).click()
  await expect(dialog(p).getByText(/1 conflict/)).toBeVisible()
  await dialog(p).getByLabel('Which pack wins for assets/minecraft/textures/x.png').selectOption(`${two}.zip`)
  await dialog(p).getByRole('button', { name: 'Create pack' }).click()
  const row = p.getByRole('listitem').filter({ hasText: name })
  await expect(row).toBeVisible()
  await row.getByRole('button').last().click()
  await p.getByRole('menuitem', { name: 'Offer to players' }).click()
  await dialog(p).getByRole('button').last().click()
  await expect(row).toContainText('In use')
  const packs = await api(p)('GET', `/servers/${id}/minecraft/resourcepacks`)
  // What players download is what the server announces.
  const got = await p.request.get(packs.current.url)
  expect(got.headers()['content-type'], packs.current.url).toContain('zip')
  const file = await got.body()
  const inside = JSON.parse(
    execFileSync(
      'python3',
      [
        '-c',
        'import hashlib,io,json,sys,zipfile\nd=sys.stdin.buffer.read()\nz=zipfile.ZipFile(io.BytesIO(d))\nprint(json.dumps({"sha1":hashlib.sha1(d).hexdigest(),"lang":json.loads(z.read("assets/minecraft/lang/en_us.json")),"x":z.read("assets/minecraft/textures/x.png").decode()}))',
      ],
      { input: file, encoding: 'utf8' },
    ),
  )
  expect(inside).toEqual({ sha1: packs.current.sha1, lang: { a: '1', b: '2' }, x: 'two' })
  await row.getByRole('button').last().click()
  await p.getByRole('menuitem', { name: 'Stop offering it' }).click()
  await expect(row).not.toContainText('In use')
  await row.getByRole('button').last().click()
  await p.getByRole('menuitem', { name: 'Delete' }).click()
  await dialog(p).getByRole('button', { name: 'Delete' }).click()
  await expect(row).toHaveCount(0)
  await api(p)('POST', `/servers/${id}/files/delete`, {
    paths: [`resourcepacks/${one}.zip`, `resourcepacks/${two}.zip`],
  })
  w.check()
})
test('only a person can accept the EULA', async ({ page: p, playwright }) => {
  await p.goto('/')
  const key = await api(p)('POST', '/account/api-keys', {
    name: unique('eula'),
    scopes: ['server.view', 'server.files.write'],
  })
  const c = await playwright.request.newContext({
    baseURL: origin,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { authorization: `Bearer ${key.key}` },
  })
  expect((await c.get(`/api/v1/servers/${id}`)).status()).toBe(200)
  const r = await c.post(`/api/v1/servers/${id}/minecraft/eula`, { data: { accept: true } })
  expect(r.status()).toBe(403)
  expect((await r.json()).code).toBe('session_required')
  await api(p)('DELETE', `/account/api-keys/${key.id}`)
})
/** Sends what a Minecraft client sends: a greeting with the wish to see the status (1) or to join (2). */
const greet = (host: string, port: number, next: 1 | 2) =>
  new Promise<string>((done, no) => {
    const h = Buffer.from(host)
    const pack = (b: Buffer) => Buffer.concat([Buffer.from([b.length]), b])
    const c = connect({ host, port }, () => {
      const hello = Buffer.concat([
        Buffer.from([0, 0x80, 0x06, h.length]),
        h,
        Buffer.from([port >> 8, port & 255, next]),
      ])
      c.write(Buffer.concat([pack(hello), next === 1 ? Buffer.from([1, 0]) : Buffer.alloc(0)]))
    })
    c.setTimeout(5000, () => c.destroy(new Error('timeout')))
    c.once('data', (d) => {
      done(d.toString())
      c.destroy()
    })
    c.once('error', no)
  })
test('fall asleep when empty and wake up when someone joins', async ({ page: p }) => {
  test.setTimeout(300_000)
  const w = watch(p)
  await p.goto('/')
  const call = api(p)
  const now = async () => (await call('GET', `/servers/${id}`)).status
  await call('PATCH', `/servers/${id}`, { sleep: { enabled: true, minutes: 1 } })
  try {
    if ((await now()) !== 'running') await state(p, 'start', 'running')
    await expect.poll(now, { timeout: 150_000, intervals: [3000] }).toBe('sleeping')
    await p.goto(base)
    await expect(p.getByText('Sleeping').first()).toBeVisible()
    const { address } = await call('GET', `/servers/${id}`)
    const host = process.env.E2E_MC_HOST ?? address.host ?? address.ip
    await expect
      .poll(() => greet(host, address.port, 1).catch(() => ''), { timeout: 20_000 })
      .toContain('asleep')
    // Looking at the server list does not wake it.
    expect(await now()).toBe('sleeping')
    expect(await greet(host, address.port, 2)).toContain('starting')
    await expect.poll(now, { timeout: 90_000 }).toBe('running')
    await expect
      .poll(() => greet(host, address.port, 1).catch(() => ''), { timeout: 30_000 })
      .not.toMatch(/asleep|^$/)
  } finally {
    await call('PATCH', `/servers/${id}`, { sleep: { enabled: false, minutes: 15 } })
  }
  w.check()
})

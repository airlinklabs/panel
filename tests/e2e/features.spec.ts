import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { api, dialog, echoEgg, echoServer, origin, unique, until, watch } from './lib.ts'

test.describe.configure({ mode: 'parallel' })
/** Players connect from outside, so the test does it from a container and not from the node itself. */
const reach = (host: string, port: number) => {
  try {
    return execFileSync(
      'docker',
      ['run', '--rm', 'alpine:3.21', 'sh', '-c', `echo hello | nc -w 3 ${host} ${port}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 },
    ).trim()
  } catch {
    return ''
  }
}

test('firewall rules apply at once', async ({ page: p }) => {
  test.setTimeout(120_000)
  const w = watch(p)
  await p.goto('/')
  const call = api(p)
  // Only the first daemon on a machine manages the firewall.
  const s = await echoServer(call, unique('wall'), false, 'stack-1')
  await call(
    'PUT',
    `/servers/${s.id}/files/content?path=/run.sh`,
    Buffer.from(
      'nc -lk -p $SERVER_PORT -e echo welcome &\necho Ready to go\nwhile read l; do [ "$l" = quit ] && exit 0; done\n',
    ),
  )
  await call('POST', '/servers/power', { serverIds: [s.id], action: 'start' })
  const d = await until(call, `/servers/${s.id}`, (x) => x.status === 'running')
  const { host, port } = d.address
  await expect.poll(() => reach(host, port), { timeout: 30_000 }).toBe('welcome')
  await p.goto(`/servers/${s.shortId}/network`)
  await p.getByRole('button', { name: 'Add rule' }).click()
  await p.getByLabel('Address or network').fill('0.0.0.0/0')
  await p.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(p.getByText('The rules are active now.')).toBeVisible()
  expect(reach(host, port)).toBe('')
  // A rule above it lets the network of the containers in again.
  await p.getByRole('button', { name: 'Add rule' }).click()
  await p.getByLabel('Address or network').last().fill('172.16.0.0/12')
  await p.getByLabel('Action').last().selectOption('allow')
  await p.getByRole('button', { name: 'Move up' }).last().click()
  await p.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => reach(host, port), { timeout: 15_000 }).toBe('welcome')
  await p.goto('/')
  await call('DELETE', `/servers/${s.id}`)
  w.check()
})

test('import schedules from Pterodactyl', async ({ page: p }) => {
  const w = watch(p)
  await p.goto('/')
  const call = api(p)
  const s = await echoServer(call, unique('plan'))
  await p.goto(`/servers/${s.shortId}/automations`)
  await p.getByRole('button', { name: 'Import schedules' }).click()
  await dialog(p)
    .getByLabel('JSON')
    .fill(
      JSON.stringify({
        name: 'Nightly',
        cron_minute: '0',
        cron_hour: '4',
        cron_day_of_month: '*',
        cron_month: '*',
        cron_day_of_week: '*',
        is_active: true,
        only_when_online: false,
        tasks: [
          {
            sequence_id: 1,
            action: 'command',
            payload: 'say bye',
            time_offset: 0,
            continue_on_failure: false,
          },
          {
            sequence_id: 2,
            action: 'power',
            payload: 'restart',
            time_offset: 60,
            continue_on_failure: false,
          },
        ],
      }),
    )
  await dialog(p).getByRole('button', { name: 'Import', exact: true }).click()
  await expect(p.getByText('1 schedule imported.')).toBeVisible()
  await p.getByRole('link', { name: 'Nightly', exact: true }).click()
  await expect(p.getByLabel(/Command/).first()).toHaveValue('say bye')
  await p.goto('/')
  await call('DELETE', `/servers/${s.id}`)
  w.check()
})

test('deploy from a private repository with an SSH key', async ({ page: p }) => {
  test.setTimeout(150_000)
  const w = watch(p)
  await p.goto('/')
  const call = api(p)
  const s = await echoServer(call, unique('git'))
  const { host } = (await call('GET', `/servers/${s.id}`)).address
  const box = unique('airlink-git')
  const port = process.env.E2E_GIT_PORT
  const docker = (...a: string[]) => execFileSync('docker', a, { encoding: 'utf8' })
  const inside = (x: string) => docker('exec', box, 'sh', '-ec', x)
  const deploy = async () => {
    await p.getByRole('button', { name: 'Deploy now' }).click()
    const jobs = await until(call, `/servers/${s.id}/git/deploys`, (x) => {
      const d = x.items[0]
      return d && !seen.has(d.id) && ['succeeded', 'failed'].includes(d.status)
    })
    seen.add(jobs.items[0].id)
    await p.keyboard.press('Escape')
    await expect(p.getByRole('dialog')).toHaveCount(0)
    return jobs.items[0]
  }
  const seen = new Set<string>()
  const read = async (f: string) =>
    (await p.request.get(`/api/v1/servers/${s.id}/files/content?path=${f}`)).text()
  docker(
    'run',
    '-d',
    '--name',
    box,
    '-p',
    `${host}:${port}:22`,
    '--entrypoint',
    'sleep',
    'alpine/git:latest',
    '600',
  )
  try {
    inside(`umask 077; ssh-keygen -A >/dev/null; ssh-keygen -q -t ed25519 -N '' -f /key; mkdir -p /root/.ssh; cp /key.pub /root/.ssh/authorized_keys
      passwd -u root 2>/dev/null || sed -i 's/^root:[^:]*:/root:*:/' /etc/shadow; /usr/sbin/sshd
      git init -q -b live /repo; cd /repo; git config user.email a@example.com; git config user.name A
      mkdir site; echo one > site/page.txt; echo x > other.txt; git add .; git commit -qm First`)
    await p.goto(`/servers/${s.shortId}/git`)
    await p.getByRole('button', { name: 'Connect repository' }).click()
    await dialog(p).getByLabel('Address of the repository').fill(`ssh://root@${host}:${port}/repo`)
    await dialog(p)
      .getByLabel(/Only this folder/)
      .fill('site')
    await dialog(p)
      .getByLabel(/Goes to/)
      .fill('web')
    await dialog(p).getByText('Private repository').click()
    await dialog(p).getByLabel('Access token or private SSH key').fill(inside('cat /key'))
    await dialog(p).getByLabel('Create a backup first').uncheck()
    await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
    const first = await deploy()
    const why = first.jobId ? await call('GET', `/jobs/${first.jobId}`) : null
    expect(first, JSON.stringify(why)).toMatchObject({ status: 'succeeded', message: 'First' })
    expect(await read('/web/page.txt')).toBe('one\n')
    // A file that someone changed on the server wins, until the setting says otherwise.
    await call('PUT', `/servers/${s.id}/files/content?path=/web/page.txt`, Buffer.from('mine'))
    inside('cd /repo; echo two > site/page.txt; echo new > site/new.txt; git add .; git commit -qm Second')
    expect(await deploy()).toMatchObject({ status: 'succeeded', message: 'Second' })
    expect([await read('/web/page.txt'), await read('/web/new.txt')]).toEqual(['mine', 'new\n'])
    // Another machine that answers at the same address does not get the files or the key.
    inside(
      `rm /etc/ssh/ssh_host_*; ssh-keygen -A >/dev/null; kill $(cat /run/sshd.pid); sleep 0.5; /usr/sbin/sshd`,
    )
    expect((await deploy()).status).toBe('failed')
    await p.reload()
    await p.getByRole('button', { name: 'Settings' }).last().click()
    await dialog(p).getByRole('button', { name: 'Disconnect' }).click()
    await dialog(p).getByRole('button', { name: 'Disconnect' }).last().click()
    await expect(p.getByText('No repository is connected')).toBeVisible()
  } finally {
    docker('rm', '-f', box)
  }
  await p.goto('/')
  await call('DELETE', `/servers/${s.id}`)
  w.check()
})

test('test an egg, publish a change and move servers to it', async ({ page: p }) => {
  test.setTimeout(150_000)
  const w = watch(p)
  await p.goto('/')
  const call = api(p)
  const base = await call('GET', `/admin/images/${await echoEgg(call)}`)
  const name = unique('Egg')
  const egg = await call('POST', '/admin/images', { spec: { ...base.spec, name } })
  const s = await call('POST', '/admin/servers', {
    name: unique('egg'),
    imageId: egg.id,
    limits: { memory: 128 * 1024 ** 2, disk: 1024 ** 3, cpu: 0 },
    featureLimits: { databases: 0, backups: 0, allocations: 1, subdomains: 0 },
  })
  await until(call, `/servers/${s.id}`, (x) => x.status === 'offline')
  await p.goto(`/admin/images/${egg.id}`)
  await p.getByRole('button', { name: 'Test', exact: true }).click()
  await dialog(p).getByRole('button', { name: 'Start test' }).click()
  const jobs = await until(call, '/jobs?limit=50', (x) =>
    x.items.some((j: any) => j.type === 'image.test' && ['succeeded', 'failed'].includes(j.status)),
  )
  expect(jobs.items.find((j: any) => j.type === 'image.test').status).toBe('succeeded')
  await p.goto(`/admin/images/${egg.id}`)
  await p
    .getByLabel(/Description/)
    .first()
    .fill('Changed')
  await p.getByRole('button', { name: 'Save', exact: true }).click()
  await p.getByRole('button', { name: 'Choose servers' }).click()
  await dialog(p).getByRole('button', { name: 'Move to version 2' }).click()
  await expect(p.getByText('1 server updated.')).toBeVisible()
  await p.goto('/admin')
  await call('DELETE', `/servers/${s.id}`)
  w.check()
})

test('support opens a server only while it is allowed', async ({ page: p, browser }) => {
  const w = watch(p)
  await p.goto('/')
  const admin = api(p)
  const s = await echoServer(admin, unique('help'))
  const tag = unique('owner')
  const password = 'a-long-password-for-tests'
  const u = await admin('POST', '/admin/users', { email: `${tag}@example.com`, username: tag, password })
  await admin('POST', `/servers/${s.id}/transfer-ownership`, { username: tag, keepAccess: false })
  const roles = await admin('GET', '/admin/roles')
  const helper = unique('helper')
  const role = await admin('POST', '/admin/roles', {
    name: helper,
    permissions: ['admin.tickets.read', 'admin.tickets.manage'],
  })
  expect(roles.length).toBeGreaterThan(0)
  const h = await admin('POST', '/admin/users', {
    email: `${helper}@example.com`,
    username: helper,
    password,
  })
  await admin('PUT', `/admin/users/${h.id}/roles`, {
    roles: [{ roleId: role.id, scopeType: 'all', scopeId: null }],
  })
  const enter = async (login: string) => {
    const c = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const q = await c.newPage()
    await q.goto('/login')
    await q.locator('input[autocomplete^=username]').fill(login)
    await q.locator('input[type=password]').fill(password)
    await q.locator('button[type=submit]').click()
    await q.waitForURL((x) => !x.pathname.startsWith('/login'))
    return q
  }
  const [owner, staff] = [await enter(tag), await enter(helper)]
  const ticket = await api(owner)('POST', '/tickets', { subject: 'Lag', body: 'Please look', serverId: s.id })
  await expect(api(staff)('GET', `/servers/${s.id}`)).rejects.toThrow('404')
  await owner.goto(`/tickets/${ticket.id}`)
  await owner.getByRole('button', { name: 'Give access' }).click()
  await dialog(owner).getByRole('button', { name: 'Give access' }).click()
  await expect(owner.getByRole('button', { name: 'End', exact: true })).toBeVisible()
  await staff.goto(`/servers/${s.shortId}`)
  await expect(staff.getByRole('log')).toContainText('Ready to')
  expect(await api(staff)('POST', '/servers/power', { serverIds: [s.id], action: 'stop' })).toEqual([
    { id: s.id, ok: false, code: 'forbidden' },
  ])
  await owner.getByRole('button', { name: 'End', exact: true }).click()
  await expect(owner.getByRole('button', { name: 'End', exact: true })).toBeHidden()
  await expect(api(staff)('GET', `/servers/${s.id}`)).rejects.toThrow('404')
  await admin('DELETE', `/servers/${s.id}`)
  for (const x of [u.id, h.id]) await admin('DELETE', `/admin/users/${x}`)
  await admin('DELETE', `/admin/roles/${role.id}`)
  w.check()
})

test('a shared folder appears in the server', async ({ page: p }) => {
  const dir = process.env.E2E_SHARED
  test.skip(!dir, 'needs E2E_SHARED, a folder in allowed_mounts of every node')
  const w = watch(p)
  await p.goto('/')
  const call = api(p)
  const s = await echoServer(call, unique('mount'))
  const name = unique('Shared')
  const m = await call('POST', '/admin/mounts', {
    name,
    source: dir,
    target: '/shared',
    readOnly: true,
    userMountable: true,
  })
  await p.goto(`/servers/${s.shortId}/settings`)
  await p
    .getByRole('switch', { name: new RegExp(name) })
    .or(p.getByLabel(new RegExp(name)))
    .first()
    .click()
  await until(call, `/servers/${s.id}/mounts`, (x) => x.find((y: any) => y.id === m.id)?.mounted)
  await call(
    'PUT',
    `/servers/${s.id}/files/content?path=/run.sh`,
    Buffer.from(
      'echo Ready to $(cat /shared/note); touch /shared/x 2>/dev/null || echo cannot write\nwhile read l; do [ "$l" = quit ] && exit 0; done\n',
    ),
  )
  await call('POST', '/servers/power', { serverIds: [s.id], action: 'restart' })
  await p.goto(`/servers/${s.shortId}`)
  await expect(p.getByRole('log')).toContainText('Ready to share')
  await expect(p.getByRole('log')).toContainText('cannot write')
  await call('DELETE', `/servers/${s.id}`)
  await call('DELETE', `/admin/mounts/${m.id}`)
  w.check()
})

test('metrics for Prometheus', async ({ page: p }) => {
  expect((await p.request.get('/metrics', { headers: { authorization: 'Bearer wrong' } })).status()).toBe(
    process.env.AIRLINK_METRICS_TOKEN ? 401 : 404,
  )
  test.skip(!process.env.AIRLINK_METRICS_TOKEN, 'needs AIRLINK_METRICS_TOKEN')
  const r = await p.request.get('/metrics', {
    headers: { authorization: `Bearer ${process.env.AIRLINK_METRICS_TOKEN}` },
  })
  const text = await r.text()
  expect(text).toMatch(/^airlink_node_up\{node="stack-1"\} 1$/m)
  for (const l of text.trim().split('\n'))
    expect(l).toMatch(/^(# (HELP|TYPE) |[a-z_]+(\{.*\})? -?[\d.e+-]+$)/)
})

// The commands in the billing guide of the documentation, in the same order.
test('a shop sells a server through the API', async ({ page: p, playwright, browser }) => {
  test.setTimeout(120_000)
  await p.goto('/')
  const { key, id: keyId } = await api(p)('POST', '/account/api-keys', {
    name: unique('shop'),
    scopes: [
      'admin.users.manage',
      'admin.users.impersonate',
      'admin.servers.create',
      'admin.servers.manage',
      'admin.servers.delete',
      'admin.images.read',
      'server.power.start',
    ],
  })
  const shop = await playwright.request.newContext({
    baseURL: origin,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { authorization: `Bearer ${key}` },
  })
  const ask = async (method: string, path: string, data?: unknown, headers = {}) => {
    const r = await shop.fetch(`/api/v1${path}`, { method, headers, ...(data === undefined ? {} : { data }) })
    return { status: r.status(), body: await r.json().catch(() => null) }
  }
  const name = unique('buyer')
  const u = await ask('POST', '/admin/users', { email: `${name}@example.com`, username: name })
  expect(u.status, JSON.stringify(u.body)).toBe(201)
  const imageId = await echoEgg(api(p))
  const order = {
    name: `${name} server`,
    ownerId: u.body.id,
    imageId,
    externalId: `order-${name}`,
    start: true,
    limits: { memory: 128 * 1024 ** 2, disk: 1024 ** 3, cpu: 0 },
  }
  // A repeated order with the same key does not create a second server.
  const once = { 'idempotency-key': `order-${name}` }
  const s = await ask('POST', '/admin/servers', order, once)
  expect(s.status, JSON.stringify(s.body)).toBe(201)
  expect((await ask('POST', '/admin/servers', order, once)).body.id).toBe(s.body.id)
  const find = async () => (await ask('GET', `/servers?scope=all&externalId=order-${name}`)).body.items
  await expect.poll(async () => (await find())[0]?.status, { timeout: 60_000 }).toBe('running')
  expect(await find()).toHaveLength(1)

  const link = await ask('POST', `/admin/users/${u.body.id}/login-link`, {
    path: `/servers/${(await find())[0].shortId}`,
  })
  expect(link.status, JSON.stringify(link.body)).toBe(200)
  const c = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const q = await c.newPage()
  await q.goto(link.body.url)
  await expect(q).toHaveURL(new RegExp(`/servers/${(await find())[0].shortId}`))
  await expect(q.getByRole('heading', { name: order.name })).toBeVisible()
  expect((await api(q)('GET', '/account')).username).toBe(name)
  // The link works once, and never for an administrator.
  const d = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const again = await d.newPage()
  await again.goto(link.body.url)
  await expect(again.getByText(/no longer valid|expired|used/i)).toBeVisible()
  const me = await api(p)('GET', '/account')
  const refused = await ask('POST', `/admin/users/${me.id}/login-link`, {})
  expect([refused.status, refused.body.code]).toEqual([403, 'admin_account'])

  expect((await ask('POST', `/admin/servers/${s.body.id}/suspend`, { reason: 'Unpaid' })).status).toBe(204)
  await expect.poll(async () => (await find())[0].status).toBe('suspended')
  expect((await ask('POST', `/admin/servers/${s.body.id}/unsuspend`)).status).toBe(204)
  expect(
    (
      await ask('PATCH', `/admin/servers/${s.body.id}/build`, {
        limits: { memory: 256 * 1024 ** 2, disk: 2 * 1024 ** 3 },
      })
    ).status,
  ).toBeLessThan(300)
  expect((await ask('DELETE', `/servers/${s.body.id}`)).status).toBeLessThan(300)
  expect(await find()).toEqual([])
  await api(p)('DELETE', `/account/api-keys/${keyId}`)
  for (const x of [c, d]) await x.close()
})

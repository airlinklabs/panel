import { execFileSync } from 'node:child_process'
import { expect, type Page, test } from '@playwright/test'
import { api, dialog, echoServer, menu, unique, watch } from './lib.ts'

// Whole nodes go away here, so nothing else may run at the same time:
//   NODES=1 WITH_SERVICES=1 tests/stack.sh e2e/nodes.spec.ts
test.skip(!process.env.NODES, 'needs NODES=1')
test.describe.configure({ mode: 'serial' })
const docker = (...a: string[]) => execFileSync('docker', a, { encoding: 'utf8' }).trim()
const container = (id: string) => docker('ps', '-q', '--no-trunc', '--filter', `label=airlink.server=${id}`)
const status = (p: Page, id: string) =>
  expect.poll(async () => (await api(p)('GET', `/servers/${id}`)).status, { timeout: 60_000 })
const online = (p: Page) =>
  expect.poll(
    async () => (await api(p)('GET', '/admin/nodes')).filter((n: any) => n.status === 'online').length,
    { timeout: 60_000 },
  )
const done = async (p: Page) => {
  await expect(dialog(p).getByText('Done', { exact: true }).first()).toBeVisible({ timeout: 120_000 })
  await dialog(p).getByRole('button', { name: 'Close' }).last().click()
}
let daemon = Number(process.env.E2E_DAEMON_PID)
// The daemon needs root, the tests do not.
const root = (command: string, ...a: string[]) => {
  const all = [...(process.getuid!() ? ['sudo'] : []), 'sh', '-c', command, 'sh', ...a]
  return execFileSync(all[0]!, all.slice(1), { encoding: 'utf8' }).trim()
}
const startDaemon = () => {
  const [binary, config] = process.env.E2E_DAEMON!.split('|') as [string, string]
  daemon = Number(root('"$1" run --config "$2" >>"$2.again.log" 2>&1 & echo $!', binary, config))
}
const stopDaemon = () => root('kill "$1"', String(daemon))
test.afterAll(() => {
  if (daemon !== Number(process.env.E2E_DAEMON_PID)) stopDaemon()
})

test('servers keep running without the daemon and without the panel', async ({ page: p }) => {
  test.setTimeout(240_000)
  await p.goto('/')
  const call = api(p)
  const s = await echoServer(call, unique('alone'), true, 'stack-1')
  const before = container(s.id)
  stopDaemon()
  await online(p).toBe(1)
  // The page says what is going on instead of waiting for ever.
  await p.goto(`/servers/${s.shortId}`)
  await expect(p.getByText(/node .*(not connected|offline|cannot be reached)/i).first()).toBeVisible()
  expect(container(s.id)).toBe(before)
  startDaemon()
  await online(p).toBe(2)
  await status(p, s.id).toBe('running')
  expect(container(s.id)).toBe(before)
  // The console is attached to the same process again.
  await p.goto(`/servers/${s.shortId}`)
  await p.getByLabel('Command', { exact: true }).fill('still here')
  await p.keyboard.press('Enter')
  await expect(p.getByRole('log')).toContainText('got still here')

  // Now the panel hangs. The daemon restarts a crashed server on its own.
  const panel = Number(process.env.E2E_PANEL_PID)
  process.kill(panel, 'SIGSTOP')
  try {
    docker('kill', before)
    await expect.poll(() => container(s.id), { timeout: 60_000 }).not.toBe('')
    expect(docker('inspect', '-f', '{{.State.Running}}', container(s.id))).toBe('true')
  } finally {
    process.kill(panel, 'SIGCONT')
  }
  await online(p).toBe(2)
  await status(p, s.id).toBe('running')
  const seen = await call('GET', `/servers/${s.id}/activity`)
  expect(JSON.stringify(seen)).toMatch(/crash/)
  await call('DELETE', `/servers/${s.id}`)
})

test('back up a node, lose a server, restore it on the other node', async ({ page: p }) => {
  test.skip(!process.env.E2E_S3, 'needs WITH_SERVICES=1')
  test.setTimeout(300_000)
  const w = watch(p)
  await p.goto('/')
  const call = api(p)
  const [endpoint, bucket, key, secret] = process.env.E2E_S3!.split(',')
  const target = await call('POST', '/admin/backup-targets', {
    name: unique('Offsite'),
    storage: {
      kind: 's3',
      config: {
        endpoint,
        bucket,
        region: 'us-east-1',
        prefix: unique('n'),
        pathStyle: true,
        accessKey: key,
        secretKey: secret,
      },
    },
  })
  const s = await echoServer(call, unique('saved'), true, 'stack-1')
  const { address } = await call('GET', `/servers/${s.id}`)
  await call('PUT', `/servers/${s.id}/files/content?path=/world.txt`, Buffer.from('precious'))
  const nodes = await call('GET', '/admin/nodes')
  const one = nodes.find((n: any) => n.name === 'stack-1')
  await p.goto(`/admin/nodes/${one.id}`)
  await menu(p, 'More', 'Back up the whole node')
  await dialog(p).getByRole('button', { name: 'Start backup' }).click()
  await done(p)
  await call('PUT', `/servers/${s.id}/files/content?path=/world.txt`, Buffer.from('ruined'))
  await p.goto('/admin/nodes')
  await p.getByRole('button', { name: 'Restore' }).first().click()
  await dialog(p).getByLabel('To the node').selectOption('stack-2')
  await dialog(p).getByRole('button', { name: 'Restore' }).last().click()
  await dialog(p).getByRole('button', { name: 'Restore' }).last().click()
  await done(p)
  const now = await call('GET', `/servers/${s.id}`)
  expect(now.node.name).toBe('stack-2')
  expect(now.address.port).toBe(address.port)
  await status(p, s.id).toBe('running')
  expect(await (await p.request.get(`/api/v1/servers/${s.id}/files/content?path=/world.txt`)).text()).toBe(
    'precious',
  )
  await p.goto('/admin/nodes')
  await menu(p, 'Actions for stack-1', 'Forget')
  await dialog(p).getByRole('button', { name: 'Forget' }).click()
  await expect(p.getByText('Backups of whole nodes')).toHaveCount(0)
  await call('DELETE', `/servers/${s.id}`)
  void target
  w.check()
})

test('empty a node', async ({ page: p }) => {
  test.setTimeout(240_000)
  const w = watch(p)
  await p.goto('/')
  const call = api(p)
  const s = [
    await echoServer(call, unique('move'), true, 'stack-1'),
    await echoServer(call, unique('move'), false, 'stack-1'),
  ]
  const one = (await call('GET', '/admin/nodes')).find((n: any) => n.name === 'stack-1')
  await p.goto(`/admin/nodes/${one.id}`)
  await menu(p, 'More', 'Move all servers away')
  await dialog(p).getByRole('button', { name: 'Move servers' }).click()
  await expect(p.getByText('2 servers are moving.')).toBeVisible()
  for (const [i, x] of s.entries()) {
    await expect
      .poll(async () => (await call('GET', `/servers/${x.id}`)).node.name, { timeout: 90_000 })
      .toBe('stack-2')
    await status(p, x.id).toBe(i ? 'offline' : 'running')
  }
  // New servers avoid the node until it is opened again.
  const fresh = await echoServer(call, unique('move'), false)
  expect((await call('GET', `/servers/${fresh.id}`)).node.name).toBe('stack-2')
  await menu(p, 'More', 'Allow new servers again')
  await expect
    .poll(async () => (await call('GET', `/admin/nodes/${one.id}`)).draining, { timeout: 10_000 })
    .toBe(false)
  for (const x of [...s, fresh]) await call('DELETE', `/servers/${x.id}`)
  w.check()
})

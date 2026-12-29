import { expect, test } from '@playwright/test'
import { api, dialog, echoServer, unique } from './lib.ts'

// Changes the installation, so it only runs on request:
// E2E_UPDATE="1.2.0,1.3.0-beta.1" names the version in the stable channel and a broken one in the beta channel.
const [good, broken] = (process.env.E2E_UPDATE ?? '').split(',')
test.skip(!good, 'needs E2E_UPDATE and a machine set up with install.sh')

test('update panel and daemon while a server runs, and go back from a broken release', async ({
  page: p,
}) => {
  test.setTimeout(400_000)
  const s = await echoServer(api(p), unique('running'))
  const since = async () =>
    (await api(p)('GET', `/servers/${s.id}/stats`).catch(() => null))?.startedAt ??
    (await api(p)('GET', `/servers/${s.id}`)).startedAt
  const before = await since()
  await p.goto('/admin/system')
  await p.getByRole('button', { name: 'Look for updates' }).click()
  await expect(p.getByText(`Airlink ${good} from`)).toBeVisible()
  await p.getByRole('button', { name: 'Update', exact: true }).first().click()
  await dialog(p).getByRole('button', { name: 'Update' }).click()
  const version = async () =>
    (
      await p.request
        .get('/health/ready')
        .then((r) => r.json())
        .catch(() => ({}))
    ).version
  await expect.poll(version, { timeout: 120_000 }).toBe(good)
  await p.reload()
  await expect(p.getByText(`Installed: Airlink ${good}`)).toBeVisible()
  await p.getByRole('listitem').getByRole('button', { name: 'Update' }).first().click({ timeout: 70_000 })
  await expect
    .poll(async () => (await api(p)('GET', '/admin/nodes').catch(() => []))[0]?.version, { timeout: 90_000 })
    .toBe(good)
  expect((await api(p)('GET', `/servers/${s.id}`)).status).toBe('running')
  expect(await since()).toBe(before)
  if (broken) {
    await api(p)('PATCH', '/admin/settings/updates', { channel: 'beta' })
    await p.reload()
    await p.getByRole('button', { name: 'Look for updates' }).click()
    await expect(p.getByText(`Airlink ${broken} from`)).toBeVisible()
    await p.getByRole('button', { name: 'Update', exact: true }).first().click()
    await dialog(p).getByRole('button', { name: 'Update' }).click()
    await expect(p.getByText(`Version ${broken} did not start, so the old one is back`)).toBeVisible({
      timeout: 200_000,
    })
    await p.screenshot({ path: '../.dev/update.png' })
    expect(await version()).toBe(good)
    // The node needs a moment to connect again.
    await expect
      .poll(async () => (await api(p)('GET', `/servers/${s.id}`)).status, { timeout: 70_000 })
      .toBe('running')
    expect(await since()).toBe(before)
  }
  await api(p)('DELETE', `/servers/${s.id}`)
})

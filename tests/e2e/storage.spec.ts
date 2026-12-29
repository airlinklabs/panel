import { execFileSync } from 'node:child_process'

import { expect, test } from '@playwright/test'
import { api, dialog, echoServer, menu, unique, until, watch } from './lib.ts'

/**
 * Servers and backups on other disks. Needs two mounted disks that nothing else uses, for example
 * E2E_DISKS=/mnt/a,/mnt/b, and the right to unmount the first one. Both nodes are on this machine and see the same
 * disks, as with a network share. None of them may touch what belongs to the other.
 */
const [first = '', second = ''] = (process.env.E2E_DISKS ?? '').split(',')
const root = (command: string, ...a: string[]) => {
  const all = [...(process.getuid!() ? ['sudo'] : []), 'sh', '-c', command, 'sh', ...a]
  return execFileSync(all[0]!, all.slice(1), { encoding: 'utf8' }).trim()
}
let daemon = Number(process.env.E2E_DAEMON_PID)
const stopDaemon = () => root('kill "$1"; while kill -0 "$1" 2>/dev/null; do sleep 0.1; done', String(daemon))
test.afterAll(() => {
  if (daemon !== Number(process.env.E2E_DAEMON_PID)) stopDaemon()
})
/** The folder belongs to root. */
const has = (path: string) => {
  try {
    root('test -e "$1"', path)
    return true
  } catch {
    return false
  }
}
test.skip(!second, 'needs E2E_DISKS')
test.describe.configure({ mode: 'serial' })

test('servers and backups on another disk', async ({ page: p }) => {
  test.setTimeout(400_000)
  const w = watch(p, /power/)
  const call = api(p)
  const nodes = await call('GET', '/admin/nodes')
  const [one, two] = ['stack-1', 'stack-2'].map((n) => nodes.find((x: any) => x.name === n))
  const on = `/admin/nodes/${one.id}`
  const file = async (id: string, text?: string) => {
    const at = `/api/v1/servers/${id}/files/content?path=note.txt`
    if (text === undefined) return (await p.request.fetch(at)).text()
    const r = await p.request.fetch(at, {
      method: 'PUT',
      data: text,
      headers: { 'content-type': 'application/octet-stream', origin: new URL(process.env.E2E_URL!).origin },
    })
    expect(r.ok(), await r.text()).toBe(true)
  }
  const job = async (id: string) => {
    const j = await until(call, `/jobs/${id}`, (x) => ['succeeded', 'failed', 'cancelled'].includes(x.status))
    expect(j.status, JSON.stringify(j)).toBe('succeeded')
  }
  const back = async (id: string) => {
    const b = await call('POST', `/servers/${id}/backups`, { name: 'b' })
    const l = await until(call, `/servers/${id}/backups`, (x) =>
      (x.items ?? x).every((y: any) => !['pending', 'running'].includes(y.status)),
    )
    for (const x of l.items ?? l) expect(['ready', 'succeeded', 'completed']).toContain(x.status)
    return b.id ?? (l.items ?? l)[0].id
  }

  // A server from before, with a backup in the data folder.
  const s = await echoServer(call, unique('Disk'), true, 'stack-1')
  await file(s.id, 'one')
  const old = await back(s.id)

  await p.goto(`${on}/storage`)
  await p.getByRole('button', { name: 'Add storage' }).click()
  const d = dialog(p)
  await d.getByLabel('Name').fill('Big disk')
  await d.getByRole('combobox').click()
  await p.getByRole('option', { name: `${first} (` }).click()
  for (const k of ['Disks of machines', 'Images and ISOs', 'Backups of machines'])
    await d.getByLabel(k).uncheck()
  await d.getByRole('button', { name: 'Save' }).click()
  await expect(p.getByText(first, { exact: true })).toBeVisible()
  const n = await until(call, on, (x) => x.storages.length === 2 && x.storages[1].total > 0)
  const [data, big] = n.storages
  expect([data.kinds, big.kinds]).toEqual([['servers'], ['servers', 'server_backups']])

  // The next backup takes the older one along, and both can be used.
  await file(s.id, 'two')
  await back(s.id)
  expect(has(`${first}/airlink/${one.id}/backups/${s.id}`)).toBe(true)
  await call('POST', `/servers/${s.id}/backups/${old}/restore`, {}).then((r) => job(r.jobId))
  await until(call, `/servers/${s.id}`, (x) => ['running', 'offline'].includes(x.status))
  expect(await file(s.id)).toBe('one')

  // Move it to the disk and see that it runs there.
  await call('POST', `/servers/${s.id}/power/start`).catch(() => {})
  await until(call, `/servers/${s.id}`, (x) => x.status === 'running')
  await p.goto('/admin/servers')
  const name = (await call('GET', `/servers/${s.id}`)).name
  await menu(p, new RegExp(`Actions for ${name}`), /Move/)
  await dialog(p).getByLabel('To the node').click()
  await p.getByRole('option', { name: 'stack-1, other disk' }).click()
  await dialog(p).getByRole('button', { name: 'Move', exact: true }).click()
  await until(call, `/servers/${s.id}`, (x) => x.status === 'running' && x.node.storageId === big.id)
  expect(has(`${first}/airlink/${one.id}/servers/${s.id}/files/note.txt`)).toBe(true)
  expect(await file(s.id)).toBe('one')

  // New servers go where most room is, or where the administrator wants them.
  const wanted = await call('POST', '/admin/servers', {
    name: unique('Wanted'),
    nodeId: one.id,
    storageId: big.id,
    imageId: (await call('GET', '/admin/images')).find((i: any) => i.name === 'E2E echo').id,
    limits: { memory: 128 * 1024 ** 2, disk: 1024 ** 3, cpu: 100 },
    featureLimits: { databases: 0, backups: 0, allocations: 1, subdomains: 0 },
    start: true,
  })
  await until(call, `/servers/${wanted.id}`, (x) => x.status === 'running')
  expect(has(`${first}/airlink/${one.id}/servers/${wanted.id}/files/run.sh`)).toBe(true)

  // The disk disappears: nothing starts on an empty folder, and everything is there again when it is back.
  for (const id of [s.id, wanted.id]) {
    await call('POST', `/servers/${id}/power/stop`)
    await until(call, `/servers/${id}`, (x) => x.status === 'offline')
  }
  const device = String(execFileSync('findmnt', ['-no', 'SOURCE', first])).trim()
  // Like after a start of the machine without the disk.
  stopDaemon()
  root('umount "$1"', first)
  const [binary, config] = process.env.E2E_DAEMON!.split('|') as [string, string]
  daemon = Number(root('"$1" run --config "$2" >>"$2.again.log" 2>&1 & echo $!', binary, config))
  await until(call, on, (x) => x.status === 'online' && x.storages[1].error)
  await expect(call('POST', `/servers/${s.id}/power/start`)).rejects.toThrow('storage_missing')
  expect(has(`${first}/airlink`)).toBe(false)
  root('mount "$1" "$2"', device, first)
  await expect
    .poll(() => call('POST', `/servers/${s.id}/power/start`).then(() => 'ok', String), {
      timeout: 40_000,
    })
    .toMatch(/ok|already_running/)
  await until(call, `/servers/${s.id}`, (x) => x.status === 'running')
  expect(await file(s.id)).toBe('one')

  // To the disks of another node, with the backups. Both nodes share one Docker here, so the old one would also
  // remove the new container if the server was started right away.
  await call('POST', `/servers/${s.id}/power/stop`)
  await until(call, `/servers/${s.id}`, (x) => x.status === 'offline')
  for (const [mount, kinds] of [
    [first, ['servers']],
    [second, ['server_backups']],
  ] as const)
    await call('POST', `/admin/nodes/${two.id}/storages`, { name: mount, kinds, mount })
  const other = (await call('GET', `/admin/nodes/${two.id}`)).storages.find((x: any) => x.mount === first)
  await job(
    (await call('POST', `/admin/servers/${s.id}/transfer`, { nodeId: two.id, storageId: other.id })).jobId,
  )
  await until(call, `/servers/${s.id}`, (x) => x.node.id === two.id && x.node.storageId === other.id)
  expect(has(`${first}/airlink/${two.id}/servers/${s.id}/files/note.txt`)).toBe(true)
  expect(has(`${second}/airlink/${two.id}/backups/${s.id}`)).toBe(true)
  await expect.poll(() => has(`${first}/airlink/${one.id}/servers/${s.id}`), { timeout: 30_000 }).toBe(false)
  await call('POST', `/servers/${s.id}/power/start`)
  await until(call, `/servers/${s.id}`, (x) => x.status === 'running')
  expect(await file(s.id)).toBe('one')

  // A storage in use cannot be removed.
  await expect(call('DELETE', `${on}/storages/${big.id}`)).rejects.toThrow('in_use')
  await p.goto(`${on}/storage`)
  await expect(p.getByText('Big disk')).toBeVisible()
  expect(has(`${first}/airlink/${two.id}/servers/${s.id}/files/note.txt`)).toBe(true)
  if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/node.png`, fullPage: true })
  w.check()
})

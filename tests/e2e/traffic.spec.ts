import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import { api, dialog, echoServer, menu, unique, until, watch } from './lib.ts'

const MB = 1024 ** 2
test('a server keeps to its speed and to the traffic of a month', async ({ page: p }) => {
  test.setTimeout(150_000)
  const w = watch(p)
  const call = api(p)
  const s = await echoServer(call, unique('traffic'), true, 'stack-1')
  const { address } = await call('GET', `/servers/${s.id}`)
  const at = `/servers/${s.id}`
  const file = '/home/container/big'
  const answer = `read x; if [ $x = get ]; then cat ${file}; else head -c ${6 * MB} | wc -c; fi`
  execFileSync('docker', [
    ...['exec', '-d', `airlink-${s.id}`, 'sh', '-c'],
    `head -c ${3 * MB} /dev/zero > ${file}; echo '${answer}' > /home/container/answer; while :; do nc -l -p ${address.port} -e sh /home/container/answer; done`,
  ])
  const host = JSON.parse(execFileSync('ip', ['-j', 'addr', 'show', 'docker0']).toString())[0].addr_info[0]
    .local
  /** Another container takes the same way as somebody on the internet. */
  const visit = async (input: string, output = '') => {
    const from = Date.now()
    const { stdout } = await promisify(execFile)('docker', [
      ...['run', '--rm', 'alpine:3.21', 'sh', '-c'],
      `(${input}) > /tmp/in; timeout 20 nc -w 5 ${host} ${address.port} < /tmp/in ${output}`,
    ]).catch(() => ({ stdout: '0' }))
    return { size: Number(stdout), seconds: (Date.now() - from) / 1000 }
  }
  const load = () => visit('echo get', '| wc -c')
  const fast = await load()
  expect(fast.size).toBe(3 * MB)

  // 8 Mbit/s are 1 MB per second.
  await p.goto('/admin/servers')
  const edit = async (label: string, value: string) => {
    await dialog(p).getByLabel(label, { exact: true }).fill(value)
  }
  const name = (await call('GET', at)).name
  await p.getByRole('searchbox').first().fill(name)
  await menu(p, new RegExp(`Actions for ${name}`), 'Edit')
  await edit('Network speed in Mbit/s', '8')
  await dialog(p).getByRole('button', { name: 'Save' }).click()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  expect((await call('GET', at)).limits.network).toBe(1_000_000)
  await p.waitForTimeout(1500)
  // Sending to the server is measured, because the other way needs a module (act_police) that test machines can lack.
  const slow = await visit(`echo put; head -c ${6 * MB} /dev/zero`)
  expect(slow.size).toBe(6 * MB)
  expect(slow.seconds).toBeGreaterThan(4)
  expect(slow.seconds).toBeLessThan(15)

  const used = (await until(call, at, (x) => x.traffic.used > 9 * MB)).traffic
  const limit = (max: number) =>
    call('PATCH', `/admin/servers/${s.id}/build`, { limits: { traffic: { max, after: 'off' } } })
  await limit(used.used + MB)
  expect((await load()).size).toBe(3 * MB)
  await until(call, at, (x) => x.traffic.over)
  await p.goto(`/servers/${s.shortId}/network`)
  await expect(p.getByText('The traffic for this month is used up')).toBeVisible()
  await p.waitForTimeout(1500)
  expect((await load()).size).toBe(0)
  await limit(used.used + 100 * MB)
  await p.waitForTimeout(1500)
  expect((await load()).size).toBe(3 * MB)
  w.check()
  await call('DELETE', at)
})

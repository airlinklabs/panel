import { execFileSync } from 'node:child_process'
import { connect } from 'node:net'
import { expect, test } from '@playwright/test'
import { api, echoServer, origin, unique, watch } from './lib.ts'

const inside = (id: string, command: string) => {
  try {
    return execFileSync('docker', ['exec', `airlink-${id}`, 'sh', '-c', command], {
      timeout: 20_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim()
  } catch {
    return 'failed'
  }
}
test('a game server cannot leave its container', async ({ page: p }) => {
  const call = api(p)
  const [a, b] = await Promise.all([
    echoServer(call, unique('cell'), true, 'stack-1'),
    echoServer(call, unique('cell'), true, 'stack-1'),
  ])
  // It is not root, has no rights of root and cannot get them.
  expect(inside(a.id, 'id -u')).not.toBe('0')
  expect(inside(a.id, 'id -u')).not.toBe(inside(b.id, 'id -u'))
  const status = inside(a.id, 'cat /proc/self/status')
  expect(status).toMatch(/CapEff:\s+0+\n/)
  expect(status).toMatch(/CapBnd:\s+0+\n/)
  expect(status).toMatch(/NoNewPrivs:\s+1/)
  expect(status).toMatch(/Seccomp:\s+2/)
  expect(inside(a.id, 'ls /var/run/docker.sock /run/docker.sock')).toBe('failed')
  expect(inside(a.id, 'touch /etc/x')).toBe('failed')
  expect(inside(a.id, 'touch /home/container/ok && echo ok')).toBe('ok')
  // It reaches neither its neighbour, nor the daemon, nor the data service of a cloud.
  const ip = (id: string) =>
    execFileSync('docker', [
      'inspect',
      '-f',
      '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.Gateway}} {{end}}',
      `airlink-${id}`,
    ])
      .toString()
      .trim()
      .split(' ')
  const open = (from: string, host: string, to: number) =>
    inside(from, `nc -w 3 ${host} ${to} </dev/null >/dev/null 2>&1 && echo open || echo closed`)
  inside(b.id, '(while :; do nc -l -p 9999 </dev/null >/dev/null 2>&1; done &) ; sleep 1')
  const [address, gateway] = ip(b.id) as [string, string]
  // The neighbour does listen, so "closed" means something.
  expect(open(b.id, address, 9999)).toBe('open')
  expect(open(a.id, address, 9999)).toBe('closed')
  // SFTP of the daemon listens on every address of the machine.
  const sftp = Number(new URL(origin).port) + 11
  const banner = await new Promise((ok) => connect(sftp, '127.0.0.1').once('data', (d) => ok(d.toString())))
  expect(banner).toContain('SSH')
  expect(open(a.id, ip(a.id)[1]!, sftp)).toBe('closed')
  expect(open(a.id, gateway, sftp)).toBe('closed')
  expect(open(a.id, '169.254.169.254', 80)).toBe('closed')
  for (const s of [a, b]) await call('DELETE', `/servers/${s.id}`)
})
test('names and output cannot run code in the browser', async ({ page: p }) => {
  const w = watch(p)
  const call = api(p)
  const evil = '<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>'
  const s = await echoServer(call, `${unique('x')} ${evil}`.slice(0, 80))
  const files = `/api/v1/servers/${s.id}/files`
  const send = (path: string, data: string) =>
    p.request.put(`${files}/content?path=${encodeURIComponent(path)}`, {
      data: Buffer.from(data),
      headers: { origin, 'content-type': 'application/octet-stream' },
    })
  const name = '<img src=x onerror=window.hacked=1>.txt'
  expect((await send(name, 'x')).ok()).toBe(true)
  expect((await send('evil.md', `# Hi\n${evil}\n\n[link](javascript:window.hacked=1)`)).ok()).toBe(true)
  expect(
    (await send('evil.svg', `<svg xmlns="http://www.w3.org/2000/svg" onload="window.hacked=1"/>`)).ok(),
  ).toBe(true)
  const hacked = () => p.evaluate(() => 'hacked' in window)
  await p.goto(`/servers/${s.shortId}`)
  await call('POST', `/servers/${s.id}/command`, { command: evil })
  await p.waitForTimeout(1000)
  expect(await hacked()).toBe(false)
  await p.goto(`/servers/${s.shortId}/files`)
  await expect(p.getByText(name)).toBeVisible()
  for (const f of ['evil.md', 'evil.svg']) {
    const link = p.getByText(f, { exact: true })
    await link.click()
    await p.waitForTimeout(700)
    expect(await hacked()).toBe(false)
    expect(await p.locator('a[href^="javascript:"]').count()).toBe(0)
    await p.goto(`/servers/${s.shortId}/files`)
  }
  await p.goto('/admin/servers')
  await expect(p.getByText('onerror').first()).toBeVisible()
  expect(await hacked()).toBe(false)
  w.check()
  await call('DELETE', `/servers/${s.id}`)
})

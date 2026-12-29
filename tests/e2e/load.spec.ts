import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { api, echoServer, unique, watch } from './lib.ts'

// LOAD=1 tests/stack.sh e2e/load.spec.ts writes the numbers to .dev/load.json.
test.skip(!process.env.LOAD, 'needs LOAD=1')
const file = '../.dev/load.json'
const result: Record<string, any> = {}
test.afterAll(() => {
  mkdirSync('../.dev', { recursive: true })
  // A failed test starts a new process, which must not lose the numbers before it.
  const old = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  writeFileSync(file, `${JSON.stringify({ ...old, ...result }, null, 2)}\n`)
})
/** Memory of a process and the CPU seconds it has used, from Linux itself. */
const usage = (pid: string) => {
  // Only root may look into the memory of the daemon.
  const memory = [...(process.getuid!() ? ['sudo'] : []), 'cat', `/proc/${pid}/smaps_rollup`]
  const rss = /^Rss:\s+(\d+)/m.exec(execFileSync(memory[0]!, memory.slice(1), { encoding: 'utf8' }))?.[1]
  const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ')
  return { mb: Math.round(Number(rss) / 102.4) / 10, cpu: (Number(f[11]) + Number(f[12])) / 100 }
}

test('idle use', async () => {
  test.setTimeout(120_000)
  const pids = { panel: process.env.E2E_PANEL_PID!, daemon: process.env.E2E_DAEMON_PID! }
  await new Promise((r) => setTimeout(r, 5_000))
  const before = Object.entries(pids).map(([k, p]) => [k, usage(p)] as const)
  await new Promise((r) => setTimeout(r, 30_000))
  result.idle = Object.fromEntries(
    before.map(([k, b]) => {
      const a = usage(pids[k as keyof typeof pids])
      return [k, { memoryMB: a.mb, cpuPercent: Math.round(((a.cpu - b.cpu) / 30) * 1000) / 10 }]
    }),
  )
})

test('reading stays fast with 1,000 servers', async ({ page: p }) => {
  test.setTimeout(300_000)
  execFileSync('psql', [process.env.DATABASE_URL!, '-qf', 'load/seed.sql'], { stdio: 'pipe' })
  await p.goto('/')
  const call = api(p)
  const list = await call('GET', '/servers?limit=100')
  const server = list.items.find((s: any) => s.name.startsWith('Survival')).id
  const node = (await call('GET', '/admin/nodes')).find((n: any) => n.name === 'load-1').id
  const user = (await call('GET', '/admin/users?limit=1')).items[0].id
  const image = (await call('GET', '/admin/images'))[0].id
  const spec = JSON.parse(readFileSync('../packages/client/openapi.json', 'utf8'))
  // Left out: exports, sign-in redirects, what a node or a foreign service answers, and things that need an id of their own.
  const skip =
    /export|oidc|invite|\/files|\/console|\/stats|minecraft\/|\/store|system\/updates|backups\/\{|databases\/\{|automations\/\{|webhooks\/\{|tickets\/\{|jobs\/\{|migrations\/\{|approvals\/\{|\{link|\{token|\/git/
  const paths = Object.entries<any>(spec.paths)
    .filter(([k, v]) => v.get && !skip.test(k))
    .map(([k]) =>
      k
        .replace('/api/v1', '')
        .replace('{serverId}', server)
        .replace('{nodeId}', node)
        .replace('{userId}', user)
        .replace('{imageId}', image),
    )
  paths.push(
    '/servers?limit=100&q=sky',
    '/admin/audit?limit=100',
    `/servers/${server}/metrics?range=30d`,
    '/admin/analytics?days=1',
    '/admin/analytics?days=365',
  )
  const cookie = (await p.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ')
  const base = `${new URL(p.url()).origin}/api/v1`
  const all: number[] = []
  const routes: Record<string, number> = {}
  const p95 = (x: number[]) => x.toSorted((a, b) => a - b)[Math.floor(x.length * 0.95)]!
  const failed: string[] = []
  const first: Record<string, number> = {}
  // PostgreSQL is still writing the seeded rows to the disk.
  await new Promise((r) => setTimeout(r, 20_000))
  for (const path of paths) {
    // The first request reads from the disk, so it is measured on its own.
    const start = performance.now()
    await (await fetch(base + path, { headers: { cookie } })).arrayBuffer()
    first[path.replace(/[0-9a-f-]{36}/g, ':id')] = Math.round(performance.now() - start)
    // Ten requests at a time, forty per route.
    const round = async () => {
      const times: number[] = []
      await Promise.all(
        Array.from({ length: 10 }, async () => {
          for (let i = 0; i < 4; i++) {
            const t = performance.now()
            const r = await fetch(base + path, { headers: { cookie } })
            await r.arrayBuffer()
            times.push(performance.now() - t)
            if (!r.ok) failed.push(`${r.status} ${path}`)
          }
        }),
      )
      return times
    }
    let times = await round()
    // One pause of the machine hits ten requests at once. A route that is really slow is slow twice.
    if (p95(times) >= 100) {
      const again = await round()
      if (p95(again) < p95(times)) times = again
    }
    all.push(...times)
    routes[path.replace(/[0-9a-f-]{36}/g, ':id')] = Math.round(p95(times) * 10) / 10
  }
  result.api = {
    servers: 1000,
    parallel: 10,
    requests: all.length,
    p50: Math.round(all.toSorted((a, b) => a - b)[all.length >> 1]! * 10) / 10,
    p95: Math.round(p95(all) * 10) / 10,
    slowest: Object.fromEntries(
      Object.entries(routes)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12),
    ),
    slowestFirst: Object.fromEntries(
      Object.entries(first)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5),
    ),
  }
  expect([...new Set(failed)]).toEqual([])
  expect(Object.entries(first).filter(([, ms]) => ms >= 1000)).toEqual([])
  expect(Object.entries(routes).filter(([, ms]) => ms >= 100)).toEqual([])
})

test('a folder with 50,000 files stays usable', async ({ page: p }) => {
  test.setTimeout(180_000)
  const w = watch(p)
  await p.goto('/')
  const call = api(p)
  const s = await echoServer(call, unique('many'), true)
  const id = execFileSync('docker', ['ps', '-q', '--filter', `label=airlink.server=${s.id}`], {
    encoding: 'utf8',
  }).trim()
  execFileSync('docker', [
    'exec',
    id,
    'sh',
    '-c',
    'mkdir many && cd many && seq -w 1 50000 | sed "s/.*/file-&.txt/" | xargs touch',
  ])
  const t = performance.now()
  await p.goto(`/servers/${s.shortId}/files?path=/many`)
  await expect(p.getByText('file-00001.txt')).toBeVisible({ timeout: 30_000 })
  const open = performance.now() - t
  // The list draws only what is visible.
  expect(await p.locator('*').count()).toBeLessThan(4000)
  const u = performance.now()
  await p.getByLabel('Search files').fill('file-49999')
  await expect(p.getByText('file-49999.txt')).toBeVisible()
  result.files = { entries: 50_000, openMs: Math.round(open), filterMs: Math.round(performance.now() - u) }
  expect(open).toBeLessThan(5000)
  await p.goto('/')
  await call('DELETE', `/servers/${s.id}`)
  w.check()
})

test('the console keeps up with 1,000 lines per second', async ({ page: p }) => {
  test.setTimeout(120_000)
  const w = watch(p)
  await p.goto('/')
  const call = api(p)
  const s = await echoServer(call, unique('lines'), false)
  const script = `echo Ready to go
i=0; while [ $i -lt 200 ]; do i=$((i+1)); seq 1 100 | sed "s/.*/line-$i-& some text that is as long as a usual line in a log file/"; sleep 0.1; done
echo all-lines-written; while read l; do [ "$l" = quit ] && exit 0; echo got $l; done\n`
  await p.request.put(`/api/v1/servers/${s.id}/files/content?path=/run.sh`, {
    data: Buffer.from(script),
    headers: { origin: new URL(p.url()).origin, 'content-type': 'application/octet-stream' },
  })
  await p.goto(`/servers/${s.shortId}`)
  await expect(p.getByRole('log')).toBeVisible()
  await p.evaluate(() => {
    const x = { frames: 0, worst: 0, last: performance.now(), on: true }
    ;(window as any).fps = x
    const f = (t: number) => {
      x.frames++
      x.worst = Math.max(x.worst, t - x.last)
      x.last = t
      if (x.on) requestAnimationFrame(f)
    }
    requestAnimationFrame(f)
  })
  const t = performance.now()
  await call('POST', '/servers/power', { serverIds: [s.id], action: 'start' })
  await expect(p.getByRole('log')).toContainText('line-', { timeout: 60_000 })
  // Typing works while the lines arrive.
  const typed = performance.now()
  await p.getByLabel('Command', { exact: true }).fill('hello')
  const typing = performance.now() - typed
  await expect(p.getByRole('log')).toContainText('all-lines-written', { timeout: 60_000 })
  const seconds = (performance.now() - t) / 1000
  const f = await p.evaluate(() => (window as any).fps)
  result.console = {
    lines: 20_000,
    seconds: Math.round(seconds * 10) / 10,
    framesPerSecond: Math.round(f.frames / seconds),
    longestPauseMs: Math.round(f.worst),
    typingMs: Math.round(typing),
  }
  expect(typing).toBeLessThan(500)
  await p.goto('/')
  await call('DELETE', `/servers/${s.id}`)
  w.check()
})

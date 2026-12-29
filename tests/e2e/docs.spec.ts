import { execFileSync, spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { blocks, docs, read, root, run } from './docs.ts'
import { api, echoEgg, echoServer, origin, unique } from './lib.ts'

test('billing and API', async ({ page: p }) => {
  test.setTimeout(120_000)
  await p.goto('/')
  const call = api(p)
  await echoEgg(call)
  const server = await echoServer(call, unique('docs'))
  const { key, id } = await call('POST', '/account/api-keys', {
    name: unique('docs'),
    scopes: [
      ...[...read('billing').matchAll(/^\| (`admin\..*?) \|/gm)].flatMap((m) =>
        [...m[1]!.matchAll(/`(.*?)`/g)].map((x) => x[1]),
      ),
      'server.backups.create',
    ],
  })
  const env = { PANEL: origin, KEY: key }
  const out = run(blocks('api', 'bash').join('\n'), env)
  expect(out).toMatch(/(queued|waiting|running|succeeded)\s*$/)
  const dir = mkdtempSync(join(tmpdir(), 'airlink-docs-'))
  writeFileSync(join(dir, 'follow.mjs'), blocks('api-events', 'js')[0]!)
  const follow = spawn('node', [join(dir, 'follow.mjs')], {
    env: { ...process.env, ...env, SERVER_ID: server.id },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let seen = ''
  follow.stdout.on('data', (d) => (seen += d))
  await expect
    .poll(
      async () => {
        await call('POST', `/servers/${server.id}/command`, { command: 'hi' }).catch(() => {})
        await call('POST', `/servers/${server.id}/power`, { action: 'restart' }).catch(() => {})
        return seen
      },
      { timeout: 20_000, intervals: [1500] },
    )
    .toContain(`server:${server.id}`)
  follow.kill()
  // Each run needs a person and an order of its own.
  const n = unique('anna')
  const shop = blocks('billing', 'bash')
    .join('\n')
    .replaceAll('anna@example.com', `${n}@example.com`)
    .replaceAll('"username": "anna"', `"username": "${n}"`)
    .replaceAll('order-1042', `order-${n}`)
  expect(run(shop, env)).toMatch(/\/sso\?token=\S+\s*$/)
  await call('DELETE', `/account/api-keys/${id}`)
})

test('servers, files and console through the API', async ({ page: p }) => {
  test.setTimeout(120_000)
  await p.goto('/')
  const call = api(p)
  const server = await echoServer(call, unique('docs'), false)
  const { key, id } = await call('POST', '/account/api-keys', {
    name: unique('docs'),
    scopes: ['server.power.start', 'server.console.send', 'server.files.write', 'server.files.delete'],
  })
  const env = { PANEL: origin, KEY: key, SERVER_ID: server.shortId }
  const dir = mkdtempSync(join(tmpdir(), 'airlink-docs-'))
  run(
    `cd ${dir}\n${blocks('api-servers', 'bash').join('\n')}\nunzip -p files.zip notes/hello.txt >hello.txt`,
    env,
  )
  expect(readFileSync(join(dir, 'world.zip'))).toHaveLength(20_000_000)
  expect(readFileSync(join(dir, 'hello.txt'), 'utf8')).toBe('Hello again')
  const { entries } = await call('GET', `/servers/${server.id}/files?path=notes`)
  expect(entries.map((e: any) => e.name)).toEqual(['old.txt'])
  writeFileSync(join(dir, 'console.mjs'), blocks('api-servers', 'js')[0]!)
  const watch = spawn('node', [join(dir, 'console.mjs')], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let seen = ''
  watch.stdout.on('data', (d) => (seen += d))
  await expect.poll(() => seen.match(/got say hello/g)?.length ?? 0, { timeout: 15_000 }).toBeGreaterThan(1)
  watch.kill()
  await call('DELETE', `/account/api-keys/${id}`)

  // The node answers these itself, so nothing else notices when the description is wrong.
  const { paths } = await call('GET', '/openapi.json')
  await call('POST', `/servers/${server.id}/files/delete`, { paths: ['notes/old.txt'] })
  const all = 'path=run.sh&q=got&content=true'
  for (const [url, q] of [
    ['files', ''],
    ['files/stat', all],
    ['files/size', ''],
    ['files/search', all],
    ['files/versions', 'path=notes/hello.txt'],
    ['files/trash', ''],
    ['files/archive', 'path=files.zip'],
    ['console/log', ''],
    ['stats', ''],
    ['processes', ''],
  ]) {
    if (url === 'files/archive')
      await p.request.put(`/api/v1/servers/${server.id}/files/content?path=files.zip`, {
        headers: { origin },
        data: readFileSync(join(dir, 'files.zip')),
      })
    const answer = await call('GET', `/servers/${server.id}/${url}?${q}`)
    const { schema } =
      paths[`/api/v1/servers/{serverId}/${url}`].get.responses[200].content['application/json']
    expect(differences(schema, answer, url!)).toEqual([])
  }
})
/** Fields that are described but missing, or there but not described. Empty lists prove nothing, so they count too. */
function differences(s: any, v: any, at: string): string[] {
  if (s.type === 'array')
    return v.length ? v.flatMap((x: any) => differences(s.items, x, `${at}[]`)) : [`${at} is empty`]
  if (!s.properties) return []
  const known = Object.keys(s.properties)
  return [
    ...(s.required ?? []).filter((k: string) => !(k in v)).map((k: string) => `${at}.${k} is missing`),
    ...Object.keys(v).flatMap((k) =>
      known.includes(k) ? differences(s.properties[k], v[k], `${at}.${k}`) : [`${at}.${k} is not described`],
    ),
  ]
}

test('every live event is explained', () => {
  const src = join(root, 'apps/api/src')
  const text = read('api-events')
  const types = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .flatMap((f) => [
      ...readFileSync(join(src, f), 'utf8').matchAll(/topic: `\w+:\$\{[^`]*`,\s*type: '([\w.]+)'/g),
    ])
    .map((m) => m[1]!)
  expect(types.length).toBeGreaterThan(8)
  for (const t of types) expect(text, t).toContain(`\`${t}\``)
})

test('checking a webhook', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'airlink-docs-'))
  writeFileSync(join(dir, 'verify.mjs'), blocks('webhooks', 'js')[0]!)
  const { isFromAirlink } = await import(join(dir, 'verify.mjs'))
  const sign = (t: number) => `t=${t},v1=${createHmac('sha256', 'secret').update(`${t}.{}`).digest('hex')}`
  const now = Math.floor(Date.now() / 1000)
  expect(isFromAirlink('{}', sign(now), 'secret')).toBe(true)
  expect(isFromAirlink('{ }', sign(now), 'secret')).toBe(false)
  expect(isFromAirlink('{}', sign(now), 'other')).toBe(false)
  expect(isFromAirlink('{}', sign(now - 1000), 'secret')).toBe(false)
})

test('commands and options exist', () => {
  const all = readdirSync(docs)
    .filter((f) => f.endsWith('.md'))
    .map((f) => read(f.slice(0, -3)))
  const [cli, installer] = ['deploy/airlink', 'deploy/install.sh'].map((f) =>
    readFileSync(join(root, f), 'utf8'),
  )
  const help = run(`source <(sed -n '/^cmd_help/,/^}/p' ${root}/deploy/airlink); cmd_help`, {})
  const used = new Set(
    all.flatMap((t) => [...t.matchAll(/(?:sudo|`)\s?airlink ([a-z][a-z0-9-]+)/g)].map((m) => m[1]!)),
  )
  expect(used.size).toBeGreaterThan(8)
  for (const c of used) expect(help, c).toContain(`  ${c}`)
  for (const [, o] of read('install').matchAll(/`(--[a-z-]+)/g))
    expect(`${installer}\n${cli}`, o).toContain(o!.slice(2))
  const env = readFileSync(join(root, 'apps/api/src/core/config.ts'), 'utf8')
  for (const [, v] of read('configuration').matchAll(/`((?:AIRLINK|DATABASE)_[A-Z_]+)/g))
    expect(env).toContain(v)
})

test('daemon.toml', () => {
  test.skip(!process.env.E2E_DAEMON, 'needs the daemon')
  const f = join(mkdtempSync(join(tmpdir(), 'airlink-docs-')), 'daemon.toml')
  const [bin] = process.env.E2E_DAEMON!.split('|')
  writeFileSync(f, blocks('configuration', 'toml')[0]!.replace(/^# (?=\w+ = )/gm, ''))
  let out = ''
  try {
    out = execFileSync(bin!, ['check', '--config', f], { encoding: 'utf8', stdio: 'pipe' })
  } catch (e: any) {
    out = e.stdout + e.stderr
  }
  expect(out).not.toMatch(/unknown field|TOML|invalid type|usage/i)
})

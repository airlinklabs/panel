import { type APIRequestContext, expect, type Page } from '@playwright/test'

export const origin = new URL(process.env.E2E_URL ?? 'http://localhost:5173').origin
export type Call = <T = any>(method: string, path: string, data?: unknown) => Promise<T>
/** Calls the API with the login of a page. */
export const api =
  (p: Page): Call =>
  async (method, path, data) => {
    const r = await (p.request as APIRequestContext).fetch(`/api/v1${path}`, {
      method,
      headers: { origin },
      ...(data === undefined ? {} : { data }),
    })
    if (!r.ok()) throw new Error(`${method} ${path}: ${r.status()} ${await r.text()}`)
    return (r.headers()['content-type'] ?? '').includes('json') ? r.json() : (undefined as any)
  }
/** A tiny game: starts in a second and repeats what it is told. */
export const spec = {
  name: 'E2E echo',
  startup: 'sh run.sh {{GREETING}}',
  images: [{ name: 'Alpine', ref: 'alpine:3.21' }],
  stop: { type: 'command', value: 'quit' },
  done: ['Ready to'],
  variables: [{ key: 'GREETING', name: 'Greeting', default: 'hi', rules: [{ name: 'required', args: [] }] }],
  install: {
    image: 'alpine:3.21',
    entrypoint: 'sh',
    script:
      'cd /mnt/server\ncat > run.sh <<"X"\necho Starting $1\nsleep 1\necho Ready to $1\nwhile read l; do [ "$l" = quit ] && exit 0; echo got $l; done\nX\n',
  },
}
export async function echoEgg(call: Call): Promise<string> {
  const l = await call('GET', '/admin/images')
  return l.find((i: any) => i.name === spec.name)?.id ?? (await call('POST', '/admin/images', { spec })).id
}
export async function echoServer(
  call: Call,
  name: string,
  start = true,
  node = '',
): Promise<{ id: string; shortId: string }> {
  const { id } = await call('POST', '/admin/servers', {
    name,
    ...(node ? { nodeId: (await call('GET', '/admin/nodes')).find((n: any) => n.name === node)?.id } : {}),
    imageId: await echoEgg(call),
    limits: { memory: 128 * 1024 ** 2, disk: 1024 ** 3, cpu: process.env.E2E_NO_CPU_LIMIT ? 0 : 100 },
    featureLimits: { databases: 2, backups: 5, allocations: 2, subdomains: 0 },
    start,
  })
  await expect
    .poll(
      async () => {
        const { status } = await call('GET', `/servers/${id}`)
        if (status !== 'install_failed') return status
        const jobs = await call('GET', `/jobs?serverId=${id}`)
        throw new Error(`The installation failed: ${JSON.stringify(jobs.items ?? jobs)}`)
      },
      { timeout: 60_000 },
    )
    .toBe(start ? 'running' : 'offline')
  return { id, shortId: (await call('GET', `/servers/${id}`)).shortId }
}
export const unique = (s: string) =>
  `${s}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
/** Fails a test when the page logs an error or a request breaks that nobody expected. */
export function watch(p: Page, allow: RegExp = /$^/) {
  const bad: string[] = []
  p.on('pageerror', (e) => bad.push(`page: ${e.message}`))
  p.on('console', (m) => {
    if (m.type() === 'error' && !allow.test(m.text()) && !/Failed to load resource/.test(m.text()))
      bad.push(m.text().slice(0, 300))
  })
  p.on('response', (r) => {
    if (r.status() >= 400 && !allow.test(r.url())) bad.push(`${r.status()} ${r.url()}`)
  })
  return { check: () => expect(bad).toEqual([]) }
}
export const menu = async (p: Page, name: string | RegExp, item: string | RegExp) => {
  await p.getByRole('button', { name }).first().click()
  await p.getByRole('menuitem', { name: item }).click()
}
export const dialog = (p: Page) => p.getByRole('dialog').last()
/** Waits until an answer of the API looks as expected, and returns it. */
export const until = async (call: Call, path: string, ok: (x: any) => unknown, timeout = 90_000) => {
  let last: any
  await expect
    .poll(async () => !!ok((last = await call('GET', path))), { timeout, message: `GET ${path}` })
    .toBe(true)
  return last
}

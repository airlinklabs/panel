import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { db } from '../src/db/index.ts'
import { boot, shutdown, user } from './helpers.ts'

const sent: { url: string; body: Buffer; headers: Record<string, string> }[] = []
let answer: number | null = 201
vi.mock('../src/core/net.ts', async (real) => {
  const m = await real<typeof import('../src/core/net.ts')>()
  return {
    ...m,
    safeFetch: async (url: string, o: any) => {
      if (answer === null) return m.safeFetch(url, o)
      sent.push({ url, body: o.body, headers: o.headers })
      return { status: answer, headers: {}, body: Buffer.alloc(0), text: () => '', json: () => ({}) }
    },
  }
})
beforeAll(boot)
afterAll(shutdown)

const browser = createECDH('prime256v1')
browser.generateKeys()
const auth = randomBytes(16)
const add = async (u: Awaited<ReturnType<typeof user>>, endpoint: string) =>
  (
    await u.call('POST', '/notifications/channels', {
      name: 'Browser',
      kinds: [],
      channel: {
        kind: 'push',
        config: {
          subscription: {
            endpoint,
            keys: { p256dh: browser.getPublicKey('base64url'), auth: auth.toString('base64url') },
          },
        },
      },
    })
  ).body.id as string
/** What a browser does with the message, after RFC 8291 and RFC 8188. */
function open(b: Buffer) {
  const [salt, key] = [b.subarray(0, 16), b.subarray(21, 21 + b[20]!)]
  const hk = (k: Buffer, s: Buffer, i: string | Buffer, n: number) =>
    Buffer.from(hkdfSync('sha256', k, s, i, n))
  const ikm = hk(
    browser.computeSecret(key),
    auth,
    Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), key]),
    32,
  )
  const data = b.subarray(21 + b[20]!)
  const d = createDecipheriv(
    'aes-128-gcm',
    hk(ikm, salt, 'Content-Encoding: aes128gcm\0', 16),
    hk(ikm, salt, 'Content-Encoding: nonce\0', 12),
  )
  d.setAuthTag(data.subarray(-16))
  const plain = Buffer.concat([d.update(data.subarray(0, -16)), d.final()])
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString())
}
const note = { kind: 'test', params: {}, link: '/servers' } as any

test('a browser can read push messages, and a withdrawn permission removes the channel', async () => {
  const { sendChannel } = await import('../src/core/notify.ts')
  const id = await add(await user(), 'https://push.example.com/abc')
  await sendChannel(id, note)
  expect(sent.at(-1)!.url).toBe('https://push.example.com/abc')
  expect(sent.at(-1)!.headers.Authorization).toMatch(/^vapid t=/)
  const m = open(sent.at(-1)!.body)
  expect(m.link).toBe('/servers')
  expect(m.title).toBeTruthy()
  answer = 410
  await sendChannel(id, note)
  const left = await db.selectFrom('notification_channels').select('id').where('id', '=', id).execute()
  expect(left).toEqual([])
})
test('a push address cannot reach internal machines', async () => {
  const { sendChannel } = await import('../src/core/notify.ts')
  answer = null
  const u = await user()
  for (const host of ['127.0.0.1', 'localhost', '10.0.0.1', '[::1]', '169.254.169.254'])
    await expect(sendChannel(await add(u, `https://${host}/x`), note)).rejects.toThrow('blocked_address')
})
test('clearing removes only what the person has seen, and only their own', async () => {
  const [a, b] = [await user(), await user()]
  const put = async (u: typeof a, id: string) =>
    db
      .insertInto('notifications')
      .values({ id, user_id: u.id, kind: 'server.ready', severity: 'info', params: '{}' } as any)
      .execute()
  const ids = [1, 2, 3].map((n) => `0199${n}000-0000-7000-8000-${a.id.slice(-12)}`)
  await put(a, ids[0]!)
  await put(a, ids[1]!)
  await put(a, ids[2]!)
  await put(b, `01990000-0000-7000-8000-${b.id.slice(-12)}`)
  expect((await a.call('DELETE', `/notifications?upTo=${ids[1]}`)).status).toBeLessThan(300)
  expect((await a.call('GET', '/notifications')).body.items.map((n: any) => n.id)).toEqual([ids[2]])
  expect((await b.call('GET', '/notifications')).body.items).toHaveLength(1)
})

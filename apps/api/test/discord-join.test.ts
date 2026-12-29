import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { cookieName } from '../src/core/auth.ts'
import { uuidv7 } from '../src/core/crypto.ts'
import { db } from '../src/db/index.ts'
import { app, boot, type Client, shutdown, user } from './helpers.ts'

const discordId = '80351110224678912'
const guildId = '197038439483310086'
/** Requests to add someone to a Discord server, and what Discord answers. */
let joined: { url: string; auth?: string; body: unknown }[] = []
let answer = 201
vi.mock('../src/core/net.ts', async (original) => ({
  ...(await original<typeof import('../src/core/net.ts')>()),
  safeFetch: async (url: string, o: { method?: string; headers?: Record<string, string>; body?: string }) => {
    if (o.method === 'PUT') {
      joined.push({ url, auth: o.headers?.authorization, body: JSON.parse(o.body!) })
      if (!answer) throw new Error('timeout')
      return { status: answer, text: () => '{}' }
    }
    return { status: 200, json: () => ({ id: discordId, username: 'friend' }) }
  },
}))

let admin: Client
let providerId: string
const provider = {
  slug: 'discord',
  kind: 'discord',
  name: 'Discord',
  clientId: '123',
  clientSecret: 'secret',
}
const change = (body: object) => admin('PATCH', `/admin/identity-providers/${providerId}`, body)

beforeAll(async () => {
  await boot()
  admin = (await user('owner')).call
  const r = await admin('POST', '/admin/identity-providers', provider)
  expect(r.status).toBe(201)
  providerId = r.body.id
  const friend = await user()
  await db
    .insertInto('identities')
    .values({ id: uuidv7(), user_id: friend.id, provider_id: providerId, subject: discordId })
    .execute()
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(JSON.stringify({ access_token: 'person', token_type: 'Bearer' }), {
        headers: { 'content-type': 'application/json' },
      }),
  )
})
beforeEach(() => {
  joined = []
  answer = 201
})
afterAll(async () => {
  vi.unstubAllGlobals()
  await shutdown()
})

const login = async () => {
  const s = await app.inject({ url: '/api/v1/auth/oidc/discord/start' })
  const to = new URL(String(s.headers.location))
  const r = await app.inject({
    url: `/api/v1/auth/oidc/discord/callback?code=c&state=${to.searchParams.get('state')}`,
    headers: { cookie: String(s.headers['set-cookie']).split(';')[0]! },
  })
  return {
    scope: to.searchParams.get('scope'),
    signedIn: String(r.headers['set-cookie']).includes(`${cookieName}=`),
  }
}

test('nobody joins a Discord server unless it is turned on', async () => {
  expect(await login()).toEqual({ scope: 'identify email', signedIn: true })
  expect(joined).toEqual([])
})
test('it cannot be turned on without a server and a bot token', async () => {
  for (const body of [
    { joinGuild: true },
    { joinGuild: true, guildId },
    { joinGuild: true, botToken: 'bot' },
  ])
    expect((await change(body)).body.code).toBe('discord_join_incomplete')
  expect((await change({ guildId: '../../users' })).status).toBe(422)
  const other = { ...provider, slug: 'gh', kind: 'github', joinGuild: true, guildId, botToken: 'bot' }
  expect((await admin('POST', '/admin/identity-providers', other)).body.code).toBe('discord_join_incomplete')
})
test('a login adds the person to the chosen server', async () => {
  expect((await change({ joinGuild: true, guildId, botToken: 'bot' })).status).toBeLessThan(300)
  expect(await login()).toEqual({ scope: 'identify email guilds.join', signedIn: true })
  expect(joined).toEqual([
    {
      url: `https://discord.com/api/guilds/${guildId}/members/${discordId}`,
      auth: 'Bot bot',
      body: { access_token: 'person' },
    },
  ])
  const list = await admin('GET', '/admin/identity-providers')
  // Other tests have login services of their own.
  const mine = list.body.find((p: { id: string }) => p.id === providerId)
  expect(mine).toMatchObject({ joinGuild: true, guildId, hasBotToken: true })
  expect(mine).not.toHaveProperty('botToken')
})
test('a login works even if Discord refuses or does not answer', async () => {
  for (answer of [403, 0]) expect((await login()).signedIn).toBe(true)
  expect(joined).toHaveLength(2)
})

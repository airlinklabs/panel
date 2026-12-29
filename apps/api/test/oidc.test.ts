import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { cookieName } from '../src/core/auth.ts'
import { encrypt, uuidv7 } from '../src/core/crypto.ts'
import { db } from '../src/db/index.ts'
import { app, boot, shutdown, user } from './helpers.ts'

const issuer = 'https://id.example.com'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const b64 = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url')
const id = uuidv7()
/** What the provider says about the person, and what it saw when the login began. */
let claims: Record<string, unknown> = {}
let challenge = ''
const json = (x: object) =>
  new Response(JSON.stringify(x), { headers: { 'content-type': 'application/json' } })

beforeAll(async () => {
  await boot()
  await db
    .insertInto('identity_providers')
    .values({
      id,
      slug: 'test',
      name: 'Test',
      kind: 'oidc',
      issuer,
      client_id: 'airlink',
      client_secret_enc: encrypt('secret', `identity_providers:client_secret_enc:${id}`),
      scopes: 'openid email profile',
      enabled: true,
      allow_signup: false,
    } as any)
    .execute()
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.endsWith('/openid-configuration'))
      return json({
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/me`,
        jwks_uri: `${issuer}/keys`,
        response_types_supported: ['code'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
      })
    if (url.endsWith('/keys'))
      return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256' }] })
    if (url.endsWith('/token')) {
      const verifier = new URLSearchParams(String(init?.body)).get('code_verifier') ?? ''
      if (createHash('sha256').update(verifier).digest('base64url') !== challenge)
        return new Response('{"error":"invalid_grant"}', { status: 400 })
      const now = Math.floor(Date.now() / 1000)
      const body = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ iss: issuer, aud: 'airlink', iat: now, exp: now + 60, ...claims })}`
      const id_token = `${body}.${sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`
      return json({ access_token: 'x', token_type: 'bearer', id_token })
    }
    if (url.endsWith('/me')) return json(claims)
    throw new Error(`unexpected request: ${url}`)
  })
})
afterEach(() => db.updateTable('identity_providers').set({ allow_signup: false }).execute())
afterAll(async () => {
  vi.unstubAllGlobals()
  await shutdown()
})

const start = async () => {
  const r = await app.inject({ url: '/api/v1/auth/oidc/test/start' })
  const to = new URL(String(r.headers.location))
  challenge = to.searchParams.get('code_challenge')!
  return {
    cookie: String(r.headers['set-cookie']).split(';')[0]!,
    state: to.searchParams.get('state')!,
    nonce: to.searchParams.get('nonce')!,
  }
}
const back = async (state: string, cookie: string) => {
  const r = await app.inject({
    url: `/api/v1/auth/oidc/test/callback?code=c&state=${state}`,
    headers: { cookie },
  })
  return {
    to: String(r.headers.location),
    signedIn: String(r.headers['set-cookie']).includes(`${cookieName}=`),
  }
}

test('the same email address is not enough to get into an account', async () => {
  const u = await user()
  const s = await start()
  claims = { sub: 'stranger', nonce: s.nonce, email: `${u.name}@example.com`, email_verified: true }
  expect(await back(s.state, s.cookie)).toEqual({ to: '/login?error=oidc_not_linked', signedIn: false })
  // Also when new accounts are allowed
  await db.updateTable('identity_providers').set({ allow_signup: true }).execute()
  const again = await start()
  claims.nonce = again.nonce
  expect((await back(again.state, again.cookie)).signedIn).toBe(false)
  expect(await db.selectFrom('identities').select('id').where('user_id', '=', u.id).execute()).toEqual([])
})
test('a linked person gets in, once per login', async () => {
  const u = await user()
  await db
    .insertInto('identities')
    .values({ id: uuidv7(), user_id: u.id, provider_id: id, subject: 'friend', label: 'Friend' })
    .execute()
  const s = await start()
  claims = { sub: 'friend', nonce: s.nonce }
  expect((await back(s.state, s.cookie)).signedIn).toBe(true)
  expect((await back(s.state, s.cookie)).to).toBe('/login?error=oidc_state')
})
test('a login that someone else began is refused', async () => {
  const [mine, theirs] = [await start(), await start()]
  claims = { sub: 'friend', nonce: theirs.nonce }
  expect(await back(theirs.state, mine.cookie)).toEqual({ to: '/login?error=oidc_state', signedIn: false })
  // An answer that belongs to another login
  claims = { sub: 'friend', nonce: mine.nonce }
  expect(await back(theirs.state, theirs.cookie)).toEqual({ to: '/login?error=oidc_failed', signedIn: false })
})

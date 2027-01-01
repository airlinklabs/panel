import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.ts'
import { cookieName } from '../src/core/auth.ts'
import { hashToken, randomToken, uuidv7 } from '../src/core/crypto.ts'
import { importEgg } from '../src/core/egg.ts'
import { db, pool } from '../src/db/index.ts'

export interface Reply {
  status: number
  body: any
  text: string
}
export type Client = (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<Reply>
export let app: FastifyInstance
export async function boot() {
  app = await buildApp()
  await app.ready()
  return app
}
export async function shutdown() {
  await app.close()
  await pool.end()
}

export const client =
  (auth: Record<string, string> = {}): Client =>
  async (method, path, body, headers = {}) => {
    const r = await app.inject({
      method: method as 'GET',
      url:
        path.startsWith('/api') || path.startsWith('/mcp') || path.startsWith('/health')
          ? path
          : `/api/v1${path}`,
      headers: {
        origin: 'http://localhost:5173',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...auth,
        ...headers,
      },
      payload: body === undefined ? undefined : JSON.stringify(body),
    })
    let json: any = null
    try {
      json = JSON.parse(r.payload)
    } catch {}
    return { status: r.statusCode, body: json, text: r.payload }
  }
let n = 0
/** Creates a user with a session. `roles` are permission lists that apply everywhere. */
export async function user(permissions: string[] | 'owner' | null = null) {
  const id = uuidv7()
  // Several files can share a process, so its number is not enough.
  const name = `u${id.slice(-8)}x${++n}`
  await db
    .insertInto('users')
    .values({ id, email: `${name}@example.com`, username: name, email_verified_at: new Date() })
    .execute()
  if (permissions) {
    let role: string
    if (permissions === 'owner') {
      await db
        .insertInto('roles')
        .values({ id: uuidv7(), name: 'Owner', is_system: true, permissions: [] })
        .onConflict((c) => c.doNothing())
        .execute()
      role = (
        await db.selectFrom('roles').select('id').where('is_system', '=', true).executeTakeFirstOrThrow()
      ).id
    } else {
      role = uuidv7()
      await db.insertInto('roles').values({ id: role, name, permissions }).execute()
    }
    await db
      .insertInto('user_roles')
      .values({ id: uuidv7(), user_id: id, role_id: role, scope_type: 'all', scope_id: null } as any)
      .execute()
  }
  const token = randomToken(32)
  await db
    .insertInto('sessions')
    .values({
      id: uuidv7(),
      user_id: id,
      token_hash: hashToken(token),
      expires_at: new Date(Date.now() + 3_600_000),
      elevated_until: new Date(Date.now() + 3_600_000),
    })
    .execute()
  return { id, name, token, call: client({ cookie: `${cookieName}=${token}` }) }
}
const egg = JSON.stringify({
  meta: { version: 'PTDL_v2' },
  name: 'Test',
  author: 'a@example.com',
  docker_images: { x: 'example/image:1' },
  startup: 'run {{PORT}}',
  config: { files: '{}', startup: '{"done":"ready"}', logs: '{}', stop: '^C' },
  scripts: { installation: { script: 'true', container: 'alpine', entrypoint: 'ash' } },
  variables: [],
})
export async function server(ownerId: string) {
  const e = importEgg(egg)
  const [node, image, version, id] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()]
  await db
    .insertInto('nodes')
    .values({ id: node, name: `node-${node}`, status: 'offline' })
    .execute()
  await db.insertInto('images').values({ id: image, name: 'Test' }).execute()
  await db
    .insertInto('image_versions')
    .values({
      id: version,
      image_id: image,
      version: 1,
      source_format: e.format,
      source_doc: egg,
      normalized: JSON.stringify(e.spec),
      checksum: e.checksum,
    })
    .execute()
  await db.updateTable('images').set({ current_version_id: version }).where('id', '=', image).execute()
  await db
    .insertInto('servers')
    .values({
      id,
      short_id: randomBytes(4).toString('hex'),
      owner_id: ownerId,
      node_id: node,
      image_version_id: version,
      name: `server ${id.slice(-4)}`,
      install_state: 'ready',
      limits: JSON.stringify({
        memory: 1024 ** 3,
        swap: 0,
        cpu: 100,
        disk: 1024 ** 3,
        io: 500,
        pids: 512,
        network: 0,
        cpuset: '',
        oom: false,
      }),
      startup: e.spec.startup,
      docker_image: 'example/image:1',
    })
    .execute()
  return { id, node, image }
}
export async function subuser(serverId: string, userId: string, permissions: string[]) {
  await db
    .insertInto('subusers')
    .values({ id: uuidv7(), server_id: serverId, user_id: userId, permissions })
    .execute()
}
export { db }

import type { FastifyInstance } from 'fastify'
import { randomToken } from './crypto.ts'
import type { Actor } from './policy.ts'

let app: FastifyInstance
export const setApp = (a: FastifyInstance) => {
  app = a
}
export const getApp = () => app
const actors = new Map<string, Actor>()
/** Header values are random and live for one call, so a request from outside can never name one. */
export const internalActor = (nonce: string) => {
  const a = actors.get(nonce)
  actors.delete(nonce)
  return a ?? null
}
/** Calls the public API on behalf of an actor. Plugins and MCP use it, so they pass the same checks and audit log as everyone else. */
export async function callApi(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: any; text: string }> {
  const nonce = randomToken(32)
  actors.set(nonce, actor)
  try {
    const r = await app.inject({
      method: method as 'GET',
      url: `/api/v1${path.startsWith('/') ? path : `/${path}`}`,
      headers: {
        'x-airlink-internal': nonce,
        ...(body === undefined
          ? {}
          : { 'content-type': typeof body === 'string' ? 'application/octet-stream' : 'application/json' }),
      },
      payload: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      remoteAddress: actor.ip ?? '127.0.0.1',
    })
    let json: unknown = null
    try {
      json = r.payload ? JSON.parse(r.payload) : null
    } catch {
      json = r.payload
    }
    return { status: r.statusCode, body: json, text: r.payload }
  } finally {
    actors.delete(nonce)
  }
}

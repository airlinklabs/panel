import type { FastifyInstance, FastifyRequest } from 'fastify'
import { bus } from '../core/bus.ts'
import { authorize, routes } from '../core/http.ts'
import { getJob } from '../core/jobs.ts'
import { type Actor, isAdmin, loadGrants, serverAccess } from '../core/policy.ts'
import { db } from '../db/index.ts'
import { canSeeJob } from './jobs.ts'
import { vmAccess } from './vm/core.ts'

async function allowed(a: Actor, topic: string): Promise<boolean> {
  const [kind, id = ''] = topic.split(':')
  if (kind === 'admin') return isAdmin(a) && a.scopes === null
  if (kind === 'user') return id === a.userId
  if (!/^[0-9a-f-]{36}$/.test(id)) return false
  if (kind === 'server') return !!(await serverAccess(a, id))
  if (kind === 'vm') return !!(await vmAccess(a, id))
  if (kind === 'job') {
    const j = await getJob(id)
    return !!j && canSeeJob(a, j)
  }
  return false
}
/** Live updates. Send `{"subscribe": ["server:<id>"]}` or `{"unsubscribe": [...]}`. Your own user topic is always included. */
export default function events(app: FastifyInstance) {
  routes.push({
    method: 'GET',
    url: '/api/v1/events',
    policy: { user: true, allowPending2fa: true, allowFirstPassword: true },
  })
  app.get(
    '/api/v1/events',
    {
      websocket: true,
      schema: { hide: true } as any,
      preValidation: async (req: FastifyRequest) =>
        void (await authorize(req, { user: true, allowPending2fa: true, allowFirstPassword: true })),
    },
    (ws, req) => {
      const actor = req.actor!
      const topics = new Set([`user:${actor.userId}`])
      const off = bus.onLive((e) => {
        if (topics.has(e.topic) && ws.bufferedAmount < 2_000_000) ws.send(JSON.stringify(e))
      })
      ws.on('message', async (raw) => {
        let m: { subscribe?: unknown; unsubscribe?: unknown }
        try {
          m = JSON.parse(raw.toString())
        } catch {
          return
        }
        for (const t of Array.isArray(m.unsubscribe) ? m.unsubscribe : []) topics.delete(String(t))
        for (const t of (Array.isArray(m.subscribe) ? m.subscribe : []).slice(0, 200)) {
          if (topics.size > 500) break
          if (await allowed(actor, String(t)).catch(() => false)) topics.add(String(t))
          else ws.send(JSON.stringify({ topic: t, type: 'denied', data: null }))
        }
      })
      // Rights can change while a socket is open.
      const check = setInterval(async () => {
        try {
          if (
            actor.sessionId &&
            !(await db
              .selectFrom('sessions')
              .select('id')
              .where('id', '=', actor.sessionId)
              .where('expires_at', '>', new Date())
              .executeTakeFirst())
          )
            return ws.close(4401, 'session ended')
          actor.grants = await loadGrants(actor.userId)
          for (const t of topics) if (!(await allowed(actor, t))) topics.delete(t)
        } catch {
          ws.close(1011)
        }
      }, 30_000)
      const ping = setInterval(() => ws.ping(), 25_000)
      ws.on('close', () => {
        off()
        clearInterval(check)
        clearInterval(ping)
      })
    },
  )
}

import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { notFound } from '../core/errors.ts'
import { iso, page, pageQuery, paginate, router } from '../core/http.ts'
import { cancel, detachedTypes, getJob, type JobRow, retry, view } from '../core/jobs.ts'
import { type Actor, canAdmin, serverAccess } from '../core/policy.ts'
import { db } from '../db/index.ts'

export const jobView = z.object({
  id: z.string(),
  type: z.string(),
  status: z.string(),
  serverId: z.string().nullable(),
  nodeId: z.string().nullable(),
  actorId: z.string().nullable(),
  label: z.string().nullable(),
  phase: z.string(),
  done: z.number(),
  total: z.number(),
  unit: z.string(),
  attempt: z.number(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: iso,
  startedAt: iso.nullable(),
  finishedAt: iso.nullable(),
})
export async function canSeeJob(a: Actor, j: JobRow) {
  if (j.actor_id === a.userId || canAdmin(a, 'admin.overview.read')) return true
  return !!j.server_id && !!(await serverAccess(a, j.server_id))
}
async function load(a: Actor, id: string, control = false) {
  const j = await getJob(id)
  if (!j || !(await canSeeJob(a, j))) throw notFound('job')
  // Watching is open to everyone on the server; stopping work needs to be the person who started it, the owner or an admin.
  if (control && j.actor_id !== a.userId && !canAdmin(a, 'admin.servers.manage')) {
    const s = j.server_id ? await serverAccess(a, j.server_id) : null
    if (s?.via !== 'owner') throw notFound('job')
  }
  return j
}
export default function jobs(app: FastifyInstance) {
  const route = router(app, '/jobs', 'Jobs')
  route('GET /', {
    summary: 'Background jobs',
    policy: { user: true },
    query: pageQuery.extend({
      serverId: z.uuid().optional(),
      active: z.stringbool().optional(),
      all: z.stringbool().optional(),
    }),
    response: page(jobView),
    handler: async ({ actor, query: q }) => {
      let b = db.selectFrom('jobs').selectAll()
      if (q.serverId) {
        if (!(await serverAccess(actor, q.serverId))) throw notFound('server')
        b = b.where('server_id', '=', q.serverId)
      } else if (!(q.all && canAdmin(actor, 'admin.overview.read')))
        b = b.where('actor_id', '=', actor.userId)
      const quiet = detachedTypes()
      if (quiet.length) b = b.where('type', 'not in', quiet)
      if (q.active) b = b.where('status', 'in', ['queued', 'waiting', 'running', 'cancelling'])
      if (q.cursor) b = b.where('id', '<', q.cursor)
      const rows = await b
        .orderBy('id', 'desc')
        .limit(q.limit + 1)
        .execute()
      return paginate(rows.map(view), q.limit, (r) => r.id)
    },
  })
  route('GET /:jobId', {
    summary: 'One job',
    policy: { user: true },
    response: jobView.extend({ result: z.any() }),
    handler: async ({ actor, params }) => {
      const j = await load(actor, (params as any).jobId)
      return { ...view(j), result: j.result }
    },
  })
  route('GET /:jobId/log', {
    summary: 'Job log',
    policy: { user: true },
    query: z.object({ after: z.coerce.number().default(0) }),
    response: z.object({ lines: z.array(z.object({ id: z.number(), at: iso, line: z.string() })) }),
    handler: async ({ actor, params, query }) => {
      const j = await load(actor, (params as any).jobId)
      const rows = await db
        .selectFrom('job_logs')
        .select(['id', 'at', 'line'])
        // Steps of a larger job write into their own log.
        .where((e) =>
          e.or([
            e('job_id', '=', j.id),
            e('job_id', 'in', e.selectFrom('jobs').select('jobs.id as job_id').where('parent_id', '=', j.id)),
          ]),
        )
        .where('id', '>', query.after)
        .orderBy('id', 'desc')
        .limit(5000)
        .execute()
      return { lines: rows.reverse() }
    },
  })
  route('POST /:jobId/cancel', {
    summary: 'Cancel a job',
    policy: { user: true },
    handler: async ({ actor, params }) => {
      const j = await load(actor, (params as any).jobId, true)
      await cancel(j.id)
      await audit(actor, {
        action: 'job.cancel',
        targetType: 'job',
        targetId: j.id,
        serverId: j.server_id,
        changes: { type: j.type },
      })
    },
  })
  route('POST /:jobId/retry', {
    summary: 'Retry a failed job',
    policy: { user: true },
    handler: async ({ actor, params }) => {
      const j = await load(actor, (params as any).jobId, true)
      await retry(j.id)
    },
  })
  void sql
}

import type { FastifyInstance } from 'fastify'
import type { SelectQueryBuilder } from 'kysely'
import { z } from 'zod'
import { iso, like, page, pageQuery, paginate, router } from '../core/http.ts'
import { type DB, db } from '../db/index.ts'

export const auditView = z.object({
  id: z.string(),
  at: iso,
  actorType: z.string(),
  actorId: z.string().nullable(),
  actorName: z.string().nullable(),
  impersonatorId: z.string().nullable(),
  /** `assistant` when the person let it do this. */
  via: z.string().nullable(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  serverId: z.string().nullable(),
  ip: z.string().nullable(),
  changes: z.any(),
})
export const auditQuery = pageQuery.extend({
  action: z.string().max(80).optional(),
  actorId: z.uuid().optional(),
  serverId: z.uuid().optional(),
  from: iso.optional(),
  to: iso.optional(),
})
type Q = Partial<z.output<typeof auditQuery>> & { limit: number }
export async function listAudit(
  q: Q,
  where: (b: SelectQueryBuilder<DB, 'audit_log', {}>) => SelectQueryBuilder<DB, 'audit_log', {}> = (b) => b,
) {
  let b = where(db.selectFrom('audit_log'))
  if (q.cursor) b = b.where('id', '<', q.cursor)
  if (q.action) b = b.where('action', 'like', `${q.action.replace(/[%_\\]/g, '\\$&')}%`)
  if (q.actorId) b = b.where('actor_id', '=', q.actorId)
  if (q.serverId) b = b.where('server_id', '=', q.serverId)
  if (q.from) b = b.where('at', '>=', q.from)
  if (q.to) b = b.where('at', '<', q.to)
  if (q.search)
    b = b.where((e) =>
      e.or([
        e('actor_name', 'ilike', like(q.search!)),
        e('action', 'ilike', like(q.search!)),
        e('target_id', 'ilike', like(q.search!)),
      ]),
    )
  const rows = await b
    .selectAll()
    .orderBy('id', 'desc')
    .limit(q.limit + 1)
    .execute()
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    actorType: r.actor_type,
    actorId: r.actor_id,
    actorName: r.actor_name,
    impersonatorId: r.impersonator_id,
    via: r.via,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    serverId: r.server_id,
    ip: r.ip,
    changes: r.changes,
  }))
}
const cell = (v: unknown) => {
  let s =
    v instanceof Date ? v.toISOString() : typeof v === 'object' && v ? JSON.stringify(v) : String(v ?? '')
  // Spreadsheets run cells that start like formulas.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replaceAll('"', '""')}"`
}
export async function* auditCsv(q: Q, where?: Parameters<typeof listAudit>[1]) {
  const cols = [
    'at',
    'actorName',
    'actorType',
    'via',
    'action',
    'targetType',
    'targetId',
    'serverId',
    'ip',
    'changes',
  ] as const
  yield `${cols.join(',')}\n`
  let cursor: string | undefined
  for (let n = 0; n < 200; n++) {
    const rows = await listAudit({ ...q, cursor, limit: 500 }, where)
    for (const r of rows.slice(0, 500)) yield `${cols.map((c) => cell(r[c])).join(',')}\n`
    if (rows.length <= 500) return
    cursor = rows[499]!.id
  }
}
export default function auditRoutes(app: FastifyInstance) {
  const route = router(app, '/admin/audit', 'Audit')
  route('GET /', {
    summary: 'Global activity log',
    policy: { admin: 'admin.audit.read' },
    query: auditQuery,
    response: page(auditView),
    handler: async ({ query }) => paginate(await listAudit(query), query.limit, (r) => r.id),
  })
  route('GET /export', {
    summary: 'Export the activity log as CSV',
    policy: { admin: 'admin.audit.read' },
    query: auditQuery,
    raw: true,
    rate: 10,
    handler: async ({ query, reply }) => {
      const { Readable } = await import('node:stream')
      reply
        .type('text/csv')
        .header('content-disposition', 'attachment; filename="activity.csv"')
        .send(Readable.from(auditCsv(query)))
    },
  })
}

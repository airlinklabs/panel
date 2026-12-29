import { readFileSync } from 'node:fs'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, notFound } from '../core/errors.ts'
import { serverFiles } from '../core/files.ts'
import { isOnline, nodeJson, nodeToken } from '../core/gateway.ts'
import { iso, page, pageQuery, paginate, router } from '../core/http.ts'
import { defineCron, defineJob, enqueue } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import { personId } from '../core/nobody.ts'
import { notifyAdmins } from '../core/notify.ts'
import { getSecret, getSetting } from '../core/settings.ts'
import { db } from '../db/index.ts'

export const rules = readFileSync(
  new URL(process.env.AIRLINK_BUNDLED ? './rules/radar.json' : '../../rules/radar.json', import.meta.url),
  'utf8',
)
export const ranks = ['low', 'medium', 'high', 'critical']
defineJob('server.scan', {
  where: 'node',
  build: async (job) =>
    ({
      case: 'scan',
      value: {
        deep: !!(job.input as any).deep,
        rules,
        ignoreHashes: (await db.selectFrom('scan_ignores').select('sha256').execute()).map((r) => r.sha256),
      },
    }) as any,
  async onDone(job, status, r) {
    if (status !== 'succeeded' || !Array.isArray(r?.findings)) return
    const found: string[] = []
    let worst = 0
    for (const f of r.findings.slice(0, 5000)) {
      if (typeof f.path !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256) || !ranks.includes(f.severity))
        continue
      const row = await db
        .insertInto('scan_findings')
        .values({
          id: uuidv7(),
          server_id: job.server_id!,
          job_id: job.id,
          path: f.path.slice(0, 4096),
          inner_path: String(f.inner ?? '').slice(0, 4096),
          rule: String(f.rule).slice(0, 100),
          severity: f.severity,
          matched: String(f.match ?? '')
            .slice(0, 500)
            .replaceAll('\0', ''),
          sha256: f.sha256,
          size: Number(f.size) || 0,
        })
        .onConflict((c) => c.columns(['server_id', 'path', 'rule', 'sha256']).doNothing())
        .returning('id')
        .executeTakeFirst()
      if (row) {
        found.push(row.id)
        worst = Math.max(worst, ranks.indexOf(f.severity))
      }
    }
    // Findings that a full scan no longer sees are gone.
    await sql`delete from scan_findings where server_id = ${job.server_id} and status = 'open' and job_id is distinct from ${job.id} and not (sha256 = any(${r.findings.map((f: any) => f.sha256)}))`.execute(
      db,
    )
    if (found.length && worst >= 2) {
      const s = await db
        .selectFrom('servers')
        .select('name')
        .where('id', '=', job.server_id!)
        .executeTakeFirstOrThrow()
      await notifyAdmins('admin.scanner.read', {
        kind: 'scan.finding',
        severity: worst === 3 ? 'critical' : 'warning',
        params: { server: s.name, count: found.length, severity: ranks[worst]! },
        link: '/admin/radar',
      })
    }
  },
})
export const scan = (
  serverId: string,
  nodeId: string,
  actorId: string | null,
  deep: boolean,
  label: string,
) =>
  enqueue({
    type: 'server.scan',
    serverId,
    nodeId,
    actorId,
    input: { deep, label },
    concurrencyKey: `scan:${nodeId}`,
  })

/** What VirusTotal knows about a checksum. Null when it has too much to do. */
export async function virustotalReport(key: string, sha256: string) {
  const r = await fetch(`https://www.virustotal.com/api/v3/files/${sha256}`, {
    headers: { 'x-apikey': key, 'user-agent': 'Airlink' },
    signal: AbortSignal.timeout(20_000),
  })
  if (r.status === 429) return null
  if (r.status === 404) return { known: false }
  if (!r.ok) throw new Error(`VirusTotal answered ${r.status}`)
  const a = ((await r.json()) as any).data?.attributes ?? {}
  return {
    known: true,
    malicious: a.last_analysis_stats?.malicious ?? 0,
    suspicious: a.last_analysis_stats?.suspicious ?? 0,
    harmless: (a.last_analysis_stats?.harmless ?? 0) + (a.last_analysis_stats?.undetected ?? 0),
    name: a.popular_threat_classification?.suggested_threat_label ?? null,
    link: `https://www.virustotal.com/gui/file/${sha256}`,
  }
}
/** VirusTotal's free plan allows four requests per minute. Hashes are looked up once and remembered. */
async function virustotal() {
  const key = await getSecret('scanner.virustotalKey')
  if (!key) return
  const { virustotalUpload } = await getSetting('scanner')
  const todo = await db
    .selectFrom('scan_findings as f')
    .innerJoin('servers as s', 's.id', 'f.server_id')
    .select(['f.sha256', 'f.path', 'f.inner_path', 'f.size', 's.id', 's.node_id'])
    .distinctOn('f.sha256')
    .where('f.status', '=', 'open')
    .where('f.severity', 'in', ['medium', 'high', 'critical'])
    .where((e) =>
      e.not(
        e.exists(
          e
            .selectFrom('hash_reports as h')
            .select('h.sha256')
            .whereRef('h.sha256', '=', 'f.sha256')
            .where('h.at', '>', sql<Date>`now() - interval '7 days'`),
        ),
      ),
    )
    .orderBy('f.sha256')
    .limit(4)
    .execute()
  for (const t of todo) {
    const save = (report: object) =>
      db
        .insertInto('hash_reports')
        .values({ sha256: t.sha256, report: JSON.stringify(report) })
        .onConflict((c) => c.column('sha256').doUpdateSet({ report: JSON.stringify(report), at: new Date() }))
        .execute()
    const r = await virustotalReport(key, t.sha256)
    if (!r) return
    if (!r.known) {
      let uploaded = false
      if (virustotalUpload && !t.inner_path && t.size <= 32_000_000 && isOnline(t.node_id)) {
        const data = await serverFiles(t)
          .read(t.path, 32_000_000)
          .catch(() => null)
        if (data) {
          const form = new FormData()
          form.append('file', new Blob([data as any]), 'sample')
          uploaded = (
            await fetch('https://www.virustotal.com/api/v3/files', {
              method: 'POST',
              headers: { 'x-apikey': key },
              body: form,
              signal: AbortSignal.timeout(60_000),
            })
          ).ok
        }
      }
      await save({ known: false, uploaded })
      continue
    }
    await save(r)
  }
}
defineCron('virustotal', '* * * * *', () =>
  virustotal().catch((err) => log.warn({ err: (err as Error).message }, 'VirusTotal lookup failed')),
)
defineCron('radar', '12 2 * * *', async () => {
  if (!(await getSetting('scanner')).enabled) return
  for (const s of await db
    .selectFrom('servers')
    .select(['id', 'node_id', 'name'])
    .where('deleted_at', 'is', null)
    .execute())
    await scan(s.id, s.node_id, null, false, s.name)
})

export default function scanner(app: FastifyInstance) {
  const route = router(app, '/admin/radar', 'Radar')
  const finding = z.object({
    id: z.string(),
    server: z.object({ id: z.string(), name: z.string() }),
    path: z.string(),
    inner: z.string(),
    rule: z.string(),
    severity: z.string(),
    match: z.string(),
    sha256: z.string(),
    size: z.number(),
    status: z.string(),
    virustotal: z.any(),
    createdAt: iso,
  })
  route('GET /', {
    summary: 'Findings',
    policy: { admin: 'admin.scanner.read' },
    query: pageQuery.extend({
      status: z.enum(['open', 'ignored', 'quarantined']).default('open'),
      severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
      serverId: z.uuid().optional(),
    }),
    response: page(finding).extend({ counts: z.record(z.string(), z.number()) }),
    handler: async ({ query: q }) => {
      const rows = await db
        .selectFrom('scan_findings as f')
        .innerJoin('servers as s', 's.id', 'f.server_id')
        .leftJoin('hash_reports as h', 'h.sha256', 'f.sha256')
        .selectAll('f')
        .select(['s.name', 'h.report'])
        .where('f.status', '=', q.status)
        .$if(!!q.severity, (x) => x.where('severity', '=', q.severity!))
        .$if(!!q.serverId, (x) => x.where('server_id', '=', q.serverId!))
        .$if(!!q.cursor, (x) => x.where('f.id', '<', q.cursor!))
        .orderBy('f.id', 'desc')
        .limit(q.limit + 1)
        .execute()
      const c = await db
        .selectFrom('scan_findings')
        .select(['severity', (e) => e.fn.countAll<number>().as('n')])
        .where('status', '=', 'open')
        .groupBy('severity')
        .execute()
      const p = paginate(rows, q.limit, (r) => r.id)
      return {
        nextCursor: p.nextCursor,
        counts: Object.fromEntries(c.map((x) => [x.severity, Number(x.n)])),
        items: p.items.map((f) => ({
          id: f.id,
          server: { id: f.server_id, name: f.name },
          path: f.path,
          inner: f.inner_path,
          rule: f.rule,
          severity: f.severity,
          match: f.matched,
          sha256: f.sha256,
          size: f.size,
          status: f.status,
          virustotal: f.report,
          createdAt: f.created_at,
        })),
      }
    },
  })
  route('POST /scan', {
    summary: 'Scan one or all servers',
    policy: { admin: 'admin.scanner.manage' },
    status: 202,
    body: z.object({ serverId: z.uuid().optional(), deep: z.boolean().default(false) }),
    response: z.object({ jobs: z.array(z.string()) }),
    handler: async ({ actor, body }) => {
      const s = await db
        .selectFrom('servers')
        .select(['id', 'node_id', 'name'])
        .where('deleted_at', 'is', null)
        .$if(!!body.serverId, (q) => q.where('id', '=', body.serverId!))
        .execute()
      if (!s.length) throw notFound('server')
      const jobs: string[] = []
      for (const x of s) jobs.push(await scan(x.id, x.node_id, actor.userId, body.deep, x.name))
      await audit(actor, {
        action: 'radar.scan',
        targetType: 'server',
        targetId: body.serverId ?? null,
        changes: { servers: s.length, deep: body.deep },
      })
      return { jobs }
    },
  })
  const act = async (id: string, op: 'add' | 'restore', userId: string) => {
    const f = await db
      .selectFrom('scan_findings as f')
      .innerJoin('servers as s', 's.id', 'f.server_id')
      .selectAll('f')
      .select('s.node_id')
      .where('f.id', '=', id)
      .executeTakeFirst()
    if (!f) throw notFound('finding')
    if ((op === 'add') !== (f.status !== 'quarantined')) throw conflict('finding_state')
    const qid = f.quarantine_id ?? f.id
    await nodeJson(
      f.node_id,
      'POST',
      `/v1/servers/${f.server_id}/quarantine/${op}`,
      nodeToken(f.node_id, { userId, serverId: f.server_id, permissions: ['node.quarantine'] }),
      { id: qid, path: f.path },
    )
    // One file can match several rules. All of them move together.
    await db
      .updateTable('scan_findings')
      .set(
        op === 'add'
          ? { status: 'quarantined', quarantine_id: qid }
          : { status: 'open', quarantine_id: null },
      )
      .where('server_id', '=', f.server_id)
      .where('path', '=', f.path)
      .where('status', op === 'add' ? '!=' : '=', 'quarantined')
      .execute()
    return f
  }
  route('POST /:findingId/quarantine', {
    summary: 'Move the file out of reach of the server',
    policy: { admin: 'admin.scanner.manage' },
    handler: async ({ actor, params }) => {
      const f = await act((params as any).findingId, 'add', actor.userId)
      await audit(actor, {
        action: 'radar.quarantine',
        targetType: 'server',
        targetId: f.server_id,
        serverId: f.server_id,
        changes: { path: f.path, sha256: f.sha256 },
      })
    },
  })
  route('POST /:findingId/restore', {
    summary: 'Put a quarantined file back',
    policy: { admin: 'admin.scanner.manage' },
    handler: async ({ actor, params }) => {
      const f = await act((params as any).findingId, 'restore', actor.userId)
      await audit(actor, {
        action: 'radar.restore',
        targetType: 'server',
        targetId: f.server_id,
        serverId: f.server_id,
        changes: { path: f.path },
      })
    },
  })
  route('POST /:findingId/ignore', {
    summary: 'Ignore this exact file everywhere, or stop ignoring it',
    policy: { admin: 'admin.scanner.manage' },
    body: z.object({ ignored: z.boolean().default(true), note: z.string().max(300).default('') }),
    handler: async ({ actor, params, body }) => {
      const f = await db
        .selectFrom('scan_findings')
        .selectAll()
        .where('id', '=', (params as any).findingId)
        .executeTakeFirst()
      if (!f) throw notFound('finding')
      if (f.status === 'quarantined') throw conflict('finding_state')
      if (body.ignored)
        await db
          .insertInto('scan_ignores')
          .values({ sha256: f.sha256, note: body.note, created_by: personId(actor.userId) })
          .onConflict((c) => c.doNothing())
          .execute()
      else await db.deleteFrom('scan_ignores').where('sha256', '=', f.sha256).execute()
      await db
        .updateTable('scan_findings')
        .set({ status: body.ignored ? 'ignored' : 'open' })
        .where('sha256', '=', f.sha256)
        .where('status', '!=', 'quarantined')
        .execute()
      await audit(actor, {
        action: 'radar.ignore',
        targetType: 'server',
        targetId: f.server_id,
        serverId: f.server_id,
        changes: { sha256: f.sha256, ignored: body.ignored },
      })
    },
  })
  void ApiError
}

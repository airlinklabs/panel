import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { config } from '../core/config.ts'
import { decrypt, encrypt, randomToken, uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, invalid, notFound } from '../core/errors.ts'
import { command } from '../core/gateway.ts'
import { iso, page, pageQuery, paginate, rateLimit, router, routes } from '../core/http.ts'
import { defineJob, enqueue, getJob, JobError } from '../core/jobs.ts'
import { db } from '../db/index.ts'
import { createBackup } from './backups.ts'
import { child } from './infra.ts'
import { assertIdle } from './servers.ts'
import { publish } from './sites/index.ts'

export const gitLink = (id: string) =>
  db.selectFrom('git_links').selectAll().where('server_id', '=', id).executeTakeFirst()
const hostOf = (url: string) => /^(?:[a-z]+:\/\/)?(?:[^@/]+@)?([^/:]+)/i.exec(url)?.[1]?.toLowerCase()
defineJob('git.run', {
  where: 'node',
  async build(job) {
    const g = await gitLink(job.server_id!)
    if (!g) throw new JobError('git_not_connected')
    return {
      case: 'gitDeploy',
      value: {
        url: g.url,
        branch: g.branch,
        subfolder: g.subfolder,
        target: g.target,
        username: g.username,
        secret: g.secret_enc ? decrypt(g.secret_enc, `git_links:secret_enc:${g.server_id}`) : '',
        commit: (job.input as any).commit ?? '',
        conflict: g.conflict,
        ignore: g.ignore,
      },
    } as any
  },
})
defineJob('git.deploy', {
  where: 'panel',
  async run({ job, signal, progress }) {
    const s = await db
      .selectFrom('servers')
      .selectAll()
      .where('id', '=', job.server_id!)
      .executeTakeFirstOrThrow()
    const g = await gitLink(s.id)
    if (!g) throw new JobError('git_not_connected')
    if (g.backup) {
      await progress({ phase: 'backup' })
      const b = await createBackup(null, s, { name: 'Git', automatic: true })
      for (;;) {
        const j = await getJob(b.jobId)
        if (j?.status === 'succeeded') break
        if (!j || j.finished_at) throw new JobError('backup_failed', j?.error_message ?? '')
        if (signal.aborted) throw new JobError('cancelled')
        await new Promise((r) => setTimeout(r, 500))
      }
    }
    await progress({ phase: 'deploying' })
    const r = await child(job, 'git.run', s.node_id, { commit: (job.input as any).commit ?? '' }, signal)
    if (s.is_site) return { ...r, ...(await publish(job, signal, progress as any)) }
    if (g.restart && s.state === 'running' && (r.written || r.removed)) {
      await progress({ phase: 'restarting' })
      await command(s.node_id, { case: 'power', value: { serverId: s.id, action: 'restart' } })
    }
    return r
  },
  async onDone(job, status, r) {
    await db
      .updateTable('git_deploys')
      .set({
        status,
        commit_id: r?.commit ?? undefined,
        message: r?.message?.slice(0, 500),
        author: r?.author?.slice(0, 200),
        result: r ? JSON.stringify(r) : null,
      })
      .where('job_id', '=', job.id)
      .execute()
  },
})
export async function deploy(
  serverId: string,
  name: string,
  source: string,
  actorId: string | null,
  commit = '',
) {
  await assertIdle(serverId)
  const id = uuidv7()
  const jobId = await enqueue({
    type: 'git.deploy',
    serverId,
    actorId,
    input: { commit, label: name },
    concurrencyKey: `git:${serverId}`,
  })
  await db
    .insertInto('git_deploys')
    .values({ id, server_id: serverId, job_id: jobId, commit_id: commit || null, source })
    .execute()
  return { id, jobId }
}
const gitUrl =
  /^(https:\/\/[^\s/@?#]+\/\S+|(?!-)[\w.-]+@(?!-)[\w.-]+:(?!\/\/)\S+|ssh:\/\/(?!-)[\w.-]+@(?!-)[\w.-]+(:\d+)?\/\S+)$/
const gitBranch = /^((?!-)[\w./-]{1,200})?$/
/** Connects the repository of a new website. What is in the repository wins over changes on the server. */
export async function saveGit(id: string, g: { url: string; branch: string; secret: string }) {
  if (g.url.length > 500 || !gitUrl.test(g.url) || !gitBranch.test(g.branch)) throw invalid('invalid_git')
  await db
    .insertInto('git_links')
    .values({
      server_id: id,
      url: g.url,
      branch: g.branch,
      conflict: 'overwrite',
      secret_enc: g.secret ? encrypt(g.secret, `git_links:secret_enc:${id}`) : null,
      hook_token_enc: encrypt(randomToken(24), `git_links:hook_token_enc:${id}`),
    })
    .execute()
}
export default function git(app: FastifyInstance) {
  const route = router(app, '/servers/:serverId/git', 'Git')
  const rel = z
    .string()
    .max(500)
    .refine((p) => !p.split('/').includes('..') && !/[\0\r\n]/.test(p))
    .default('')
  const link = z.object({
    url: z.string().max(500).regex(gitUrl),
    branch: z.string().regex(gitBranch).default(''),
    subfolder: rel,
    target: rel,
    username: z.string().max(200).default(''),
    conflict: z.enum(['keep', 'overwrite']).default('keep'),
    ignore: z.array(z.string().max(300)).max(100).default([]),
    restart: z.boolean().default(false),
    backup: z.boolean().default(false),
  })
  const dep = z.object({
    id: z.string(),
    jobId: z.string().nullable(),
    commit: z.string().nullable(),
    message: z.string().nullable(),
    author: z.string().nullable(),
    status: z.string(),
    source: z.string(),
    result: z.any(),
    createdAt: iso,
  })
  route('GET /', {
    summary: 'Git connection',
    policy: { server: 'server.git.read' },
    response: z.object({
      link: link.extend({ hasSecret: z.boolean(), hookUrl: z.string().nullable() }).nullable(),
    }),
    handler: async ({ access }) => {
      const g = await gitLink(access.server.id)
      const manage = access.permissions.has('server.git.manage')
      return {
        link: g
          ? {
              url: g.url,
              branch: g.branch,
              subfolder: g.subfolder,
              target: g.target,
              username: g.username,
              conflict: g.conflict as 'keep',
              ignore: g.ignore,
              restart: g.restart,
              backup: g.backup,
              hasSecret: !!g.secret_enc,
              hookUrl:
                manage && g.hook_token_enc
                  ? new URL(
                      `/api/hooks/git/${g.server_id}/${decrypt(g.hook_token_enc, `git_links:hook_token_enc:${g.server_id}`)}`,
                      config.url,
                    ).href
                  : null,
            }
          : null,
      }
    },
  })
  route('PUT /', {
    summary: 'Connect a repository',
    policy: { server: 'server.git.manage' },
    body: link.extend({ secret: z.string().max(2000).nullable().optional() }),
    handler: async ({ actor, access, body: b }) => {
      const id = access.server.id
      if (!access.permissions.has('server.files.write'))
        throw new ApiError(403, 'forbidden', { permission: 'server.files.write' })
      const old = await gitLink(id)
      const { secret, ...rest } = b
      // A stored password never travels to another address.
      const moved = old && hostOf(old.url) !== hostOf(b.url)
      const v = {
        ...rest,
        secret_enc: secret
          ? encrypt(secret, `git_links:secret_enc:${id}`)
          : secret === null || moved
            ? null
            : (old?.secret_enc ?? null),
        hook_token_enc: old?.hook_token_enc ?? encrypt(randomToken(24), `git_links:hook_token_enc:${id}`),
        updated_at: new Date(),
      }
      await db
        .insertInto('git_links')
        .values({ server_id: id, ...v })
        .onConflict((c) => c.column('server_id').doUpdateSet(v))
        .execute()
      await audit(actor, {
        action: 'server.git.connect',
        targetType: 'server',
        targetId: id,
        serverId: id,
        changes: { url: b.url, branch: b.branch },
      })
    },
  })
  route('DELETE /', {
    summary: 'Disconnect the repository. Files stay.',
    policy: { server: 'server.git.manage' },
    handler: async ({ actor, access }) => {
      await db.deleteFrom('git_links').where('server_id', '=', access.server.id).execute()
      await audit(actor, {
        action: 'server.git.disconnect',
        targetType: 'server',
        targetId: access.server.id,
        serverId: access.server.id,
      })
    },
  })
  route('POST /deploy', {
    summary: 'Deploy the newest or an earlier commit',
    policy: { server: 'server.git.manage' },
    rate: 20,
    status: 202,
    body: z.object({
      commit: z
        .string()
        .regex(/^([0-9a-f]{40})?$/)
        .default(''),
    }),
    response: z.object({ id: z.string(), jobId: z.string() }),
    handler: async ({ actor, access, body }) => {
      if (!(await gitLink(access.server.id))) throw notFound('git_link')
      const r = await deploy(
        access.server.id,
        access.server.name,
        body.commit ? 'rollback' : 'manual',
        actor.userId,
        body.commit,
      )
      await audit(actor, {
        action: 'server.git.deploy',
        targetType: 'server',
        targetId: access.server.id,
        serverId: access.server.id,
        changes: { commit: body.commit },
      })
      return r
    },
  })
  route('GET /deploys', {
    summary: 'Deployment history',
    policy: { server: 'server.git.read' },
    query: pageQuery,
    response: page(dep),
    handler: async ({ access, query }) => {
      const rows = await db
        .selectFrom('git_deploys')
        .selectAll()
        .where('server_id', '=', access.server.id)
        .$if(!!query.cursor, (q) => q.where('id', '<', query.cursor!))
        .orderBy('id', 'desc')
        .limit(query.limit + 1)
        .execute()
      const p = paginate(rows, query.limit, (r) => r.id)
      return {
        nextCursor: p.nextCursor,
        items: p.items.map((d) => ({
          id: d.id,
          jobId: d.job_id,
          commit: d.commit_id,
          message: d.message,
          author: d.author,
          status: d.status,
          source: d.source,
          result: d.result,
          createdAt: d.created_at,
        })),
      }
    },
  })
  routes.push({
    method: 'POST',
    url: '/api/hooks/git/:id/:token',
    policy: { public: 'The address contains a random token that belongs to one server.' },
  })
  app.post(
    '/api/hooks/git/:id/:token',
    { schema: { hide: true } as any, bodyLimit: 5_000_000 },
    async (req, reply) => {
      rateLimit(`git:${req.ip}`, 30, reply)
      const p = req.params as { id: string; token: string }
      const g = /^[0-9a-f-]{36}$/.test(p.id) ? await gitLink(p.id) : undefined
      if (
        !g?.hook_token_enc ||
        decrypt(g.hook_token_enc, `git_links:hook_token_enc:${g.server_id}`) !== p.token
      )
        throw notFound('hook')
      const push = req.body as { ref?: unknown; repository?: { default_branch?: unknown } } | null
      const branch = g.branch || push?.repository?.default_branch
      if (typeof push?.ref === 'string' && branch && push.ref !== `refs/heads/${branch}`)
        return reply.code(202).send({ accepted: false, reason: 'other branch' })
      const s = await db
        .selectFrom('servers')
        .select(['id', 'name', 'suspended_at'])
        .where('id', '=', g.server_id)
        .executeTakeFirstOrThrow()
      if (s.suspended_at) throw conflict('server_suspended')
      await deploy(s.id, s.name, 'webhook', null)
      return reply.code(202).send({ accepted: true })
    },
  )
}

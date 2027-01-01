import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { actorFor } from '../core/auth.ts'
import { bus } from '../core/bus.ts'
import { uuidv7 } from '../core/crypto.ts'
import { ApiError, conflict, forbidden, notFound } from '../core/errors.ts'
import { serverFiles } from '../core/files.ts'
import { isOnline } from '../core/gateway.ts'
import { iso, router } from '../core/http.ts'
import { callApi } from '../core/internal.ts'
import { defineJob, enqueue, JobError, type JobRow } from '../core/jobs.ts'
import { type Actor, canAdmin } from '../core/policy.ts'
import { getSetting } from '../core/settings.ts'
import { resolveServer } from '../core/spec.ts'
import { db } from '../db/index.ts'
import { forget } from '../mc/server.ts'
import { removeBackup, repoSpec, repository, targetFor } from './backups.ts'
import { child } from './infra.ts'
import { applyNow, assertIdle } from './servers.ts'

/**
 * What a version leaves alone, when it is saved and when a server goes back to it: what people play, write and upload.
 * Undoing a plugin must never cost a world, an account or a day of playing.
 */
const keep = [
  ...['logs/', 'crash-reports/', '*.log', '*.log.gz', '.cache/', 'tmp/'],
  ...['*.db', '*.db-*', '*.sqlite', '*.sqlite3', '*.sqlite-*', '*.sqlite3-*', '*.mdb', '*.wld', '*.sav'],
  ...['region/', 'entities/', 'poi/', 'playerdata/', 'userdata/', 'advancements/', 'stats/', 'level.dat*'],
  ...['SaveGames/', 'saves/', 'uploads/', 'backups/'],
]
interface Srv {
  id: string
  node_id: string
}
/** Folders with a `level.dat` are worlds, whatever they are called. */
async function worlds(s: Srv) {
  const f = serverFiles(s)
  const dirs = (await f.list()).filter((e) => e.kind === 'dir' && !e.name.startsWith('.')).slice(0, 200)
  const out: string[] = []
  // A few at a time, because hosts for bots and apps can have many folders.
  for (let i = 0; i < dirs.length; i += 10)
    await Promise.all(
      dirs.slice(i, i + 10).map(async ({ name }) => {
        if (await f.exists(`${name}/level.dat`)) out.push(`/${name.replace(/[*?[\]{}\\!]/g, '?')}/`)
      }),
    )
  return out
}

const settingsShape = z.object({
  command: z.string(),
  dockerImage: z.string(),
  variables: z.record(z.string(), z.string()),
})
type Settings = z.infer<typeof settingsShape>
async function settingsOf(id: string): Promise<Settings> {
  const [s, v] = await Promise.all([
    db
      .selectFrom('servers')
      .select(['startup', 'docker_image'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow(),
    db.selectFrom('server_variables').select(['key', 'value']).where('server_id', '=', id).execute(),
  ])
  return {
    command: s.startup,
    dockerImage: s.docker_image,
    variables: Object.fromEntries(v.map((x) => [x.key, x.value])),
  }
}
/** What this person may set back. The rest stays as it is, so nobody gets around a choice of an administrator. */
async function difference(actor: Actor, id: string, to: Settings) {
  const now = await settingsOf(id)
  const { image } = await resolveServer(id)
  const s = await db
    .selectFrom('servers')
    .innerJoin('nodes', 'nodes.id', 'node_id')
    .select(['node_id', 'location_id', 'startup_editable'])
    .where('servers.id', '=', id)
    .executeTakeFirstOrThrow()
  const admin = canAdmin(actor, 'admin.servers.manage', {
    nodeId: s.node_id,
    locationId: s.location_id,
    serverId: id,
  })
  const variables = Object.fromEntries(
    image.variables
      .filter((v) => (admin || v.editable) && v.key in to.variables)
      .map((v) => [v.key, to.variables[v.key]!] as const)
      .filter(([k, v]) => now.variables[k] !== v),
  )
  return {
    ...(Object.keys(variables).length ? { variables } : {}),
    ...((admin || s.startup_editable) && to.command !== now.command ? { command: to.command } : {}),
    ...(to.dockerImage !== now.dockerImage &&
    (admin || image.images.some((i: { ref: string }) => i.ref === to.dockerImage))
      ? { dockerImage: to.dockerImage }
      : {}),
  }
}

export interface Step {
  tool: string
  input: Record<string, unknown>
  failed?: boolean
}
export interface NewVersion {
  kind: 'assistant' | 'undo' | 'redo'
  userId: string | null
  chatId?: string
  messageId?: string
  steps?: Step[]
  /** The version a server goes back to stays, also when it is the oldest. */
  protect?: string
}
type Parent = Pick<JobRow, 'id' | 'actor_id' | 'server_id'>
/** Keeps how a server is right now. Throws when that is not possible. */
export async function saveVersion(s: Srv, v: NewVersion, parent: Parent, signal: AbortSignal) {
  await assertIdle(s.id)
  if (!isOnline(s.node_id)) throw new JobError('node_offline')
  const repo = await repository(s.id, await targetFor())
  const settings = await settingsOf(s.id)
  const ignore = [...keep, ...(await worlds(s))]
  const backupId = uuidv7()
  await db
    .insertInto('backups')
    .values({
      id: backupId,
      server_id: s.id,
      repository_id: repo.id,
      name: 'version',
      ignore,
      automatic: true,
      version: true,
    })
    .execute()
  try {
    await child(
      parent,
      'version.save',
      s.node_id,
      { backupId },
      AbortSignal.any([signal, AbortSignal.timeout(900_000)]),
      s.id,
    )
  } catch (e) {
    await db.deleteFrom('backups').where('id', '=', backupId).execute()
    throw e
  }
  const id = uuidv7()
  await db
    .insertInto('server_versions')
    .values({
      id,
      server_id: s.id,
      backup_id: backupId,
      user_id: v.userId,
      chat_id: v.chatId ?? null,
      message_id: v.messageId ?? null,
      kind: v.kind,
      settings: JSON.stringify(settings),
      steps: JSON.stringify(v.steps ?? []),
    })
    .execute()
  const { versions } = await getSetting('assistant')
  const old = await db
    .selectFrom('server_versions as v')
    .innerJoin('backups as b', 'b.id', 'v.backup_id')
    .select(['b.id', 'b.snapshot_id', 'b.repository_id'])
    .where('v.server_id', '=', s.id)
    .where('b.status', '=', 'ready')
    .$if(!!v.protect, (q) => q.where('v.id', '<>', v.protect!))
    .orderBy('v.id', 'desc')
    .offset(Math.max(1, versions))
    .execute()
  for (const b of old) await removeBackup(null, s, b)
  told(s.id)
  return id
}
const told = (id: string) => bus.live({ topic: `server:${id}`, type: 'version', data: {} })
export async function addStep(versionId: string, step: Step) {
  const v = await db
    .selectFrom('server_versions')
    .select(['server_id', 'steps'])
    .where('id', '=', versionId)
    .executeTakeFirst()
  if (!v) return
  await db
    .updateTable('server_versions')
    .set({ steps: JSON.stringify([...(v.steps as unknown as Step[]), step].slice(0, 100)) })
    .where('id', '=', versionId)
    .execute()
  told(v.server_id)
}

const load = async (serverId: string, id: string) => {
  const v = await db
    .selectFrom('server_versions as v')
    .innerJoin('backups as b', 'b.id', 'v.backup_id')
    .select([
      'v.id',
      'v.kind',
      'v.settings',
      'v.steps',
      'b.id as backup',
      'b.status',
      'b.snapshot_id',
      'b.repository_id',
      'b.ignore',
    ])
    .where('v.server_id', '=', serverId)
    .where('v.id', '=', id)
    .where('b.status', '=', 'ready')
    .executeTakeFirst()
  if (!v) throw notFound('version')
  return { ...v, settings: settingsShape.parse(v.settings), steps: v.steps as unknown as Step[] }
}
defineJob('version.rollback', {
  where: 'node',
  async build(job) {
    const i = job.input as { versionId: string; keep: string[] }
    const v = await load(job.server_id!, i.versionId)
    return {
      case: 'rollback',
      value: { snapshotId: v.snapshot_id!, repo: await repoSpec(v.repository_id), keep: i.keep },
    } as any
  },
})
/** Changes startup settings with the rights of the person. */
async function put(actor: Actor, id: string, to: Settings) {
  const d = await difference(actor, id, to)
  if (!Object.keys(d).length) return
  const r = await callApi(actor, 'PATCH', `/servers/${id}/startup`, d)
  if (r.status >= 400) throw new JobError(r.body?.code ?? 'internal')
  await applyNow(id)
}
defineJob('version.restore', {
  where: 'panel',
  async run({ job, signal, progress }) {
    const id = job.server_id!
    const v = await load(id, (job.input as { versionId: string }).versionId)
    const actor = await actorFor(job.actor_id!, 'user')
    const s = await db
      .selectFrom('servers')
      .select(['id', 'node_id'])
      .where('id', '=', id)
      .where('deleted_at', 'is', null)
      .executeTakeFirst()
    if (!actor || !s) throw new JobError('not_found')
    await progress({ phase: 'saving' })
    const before = await settingsOf(id)
    const now = await saveVersion(
      s,
      { kind: v.kind === 'undo' ? 'redo' : 'undo', userId: actor.userId, steps: v.steps, protect: v.id },
      job,
      signal,
    )
    await progress({ phase: 'restoring' })
    try {
      await put(actor, id, v.settings)
      await child(
        job,
        'version.rollback',
        s.node_id,
        { versionId: v.id, keep: [...new Set([...v.ignore, ...(await worlds(s))])] },
        signal,
      )
    } catch (e) {
      await put(actor, id, before).catch(() => {})
      throw e
    }
    forget(id)
    await db.transaction().execute(async (trx) => {
      // Undoing an undo brings back what that one had taken away.
      await trx
        .updateTable('server_versions')
        .set({ undone_by: null })
        .where('server_id', '=', id)
        .where('undone_by', '>=', v.id)
        .where('id', '<', v.id)
        .execute()
      await trx
        .updateTable('server_versions')
        .set({ undone_by: now })
        .where('server_id', '=', id)
        .where('id', '>=', v.id)
        .where('id', '<>', now)
        .where('undone_by', 'is', null)
        .execute()
    })
    told(id)
    return { versionId: now }
  },
})

export default function versions(app: FastifyInstance) {
  const route = router(app, '/servers/:serverId/versions', 'Versions')
  route('GET /', {
    summary: 'States of the server from before the assistant changed it, newest first',
    policy: { server: 'server.backups.read' },
    response: z.object({
      items: z.array(
        z.object({
          id: z.string(),
          kind: z.enum(['assistant', 'undo', 'redo']),
          /** What was done after it was saved. */
          steps: z.array(
            z.object({ tool: z.string(), input: z.record(z.string(), z.any()), failed: z.boolean() }),
          ),
          user: z.string().nullable(),
          size: z.number(),
          undone: z.boolean(),
          createdAt: iso,
        }),
      ),
      /** How many are kept. */
      limit: z.number(),
      stored: z.number(),
    }),
    handler: async ({ access }) => {
      const rows = await db
        .selectFrom('server_versions as v')
        .innerJoin('backups as b', 'b.id', 'v.backup_id')
        .leftJoin('users as u', 'u.id', 'v.user_id')
        .select([
          'v.id',
          'v.kind',
          'v.steps',
          'v.undone_by',
          'v.created_at',
          'u.username',
          'b.size',
          'b.added_size',
        ])
        .where('v.server_id', '=', access.server.id)
        .where('b.status', '=', 'ready')
        .orderBy('v.id', 'desc')
        .execute()
      return {
        items: rows.map((v) => ({
          id: v.id,
          kind: v.kind as 'assistant',
          steps: (v.steps as unknown as Step[]).map((x) => ({ ...x, failed: !!x.failed })),
          user: v.username,
          size: v.size,
          undone: !!v.undone_by,
          createdAt: v.created_at,
        })),
        limit: (await getSetting('assistant')).versions,
        stored: rows.reduce((n, v) => n + v.added_size, 0),
      }
    },
  })
  route('POST /:versionId/restore', {
    summary: 'Put files and startup settings back to this state. Worlds, databases and uploads stay.',
    policy: { server: 'server.backups.restore' },
    status: 202,
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor, access, params }) => {
      const s = access.server
      const v = await load(s.id, (params as any).versionId)
      await assertIdle(s.id)
      if (s.suspended_at) throw new ApiError(409, 'server_suspended')
      if (!isOnline(s.node_id)) throw new ApiError(503, 'node_offline')
      if (
        !access.permissions.has('server.startup.update') &&
        Object.keys(await difference(actor, s.id, v.settings)).length
      )
        throw forbidden('server.startup.update')
      const busy = await db
        .selectFrom('jobs')
        .select('id')
        .where('server_id', '=', s.id)
        .where('type', '=', 'version.restore')
        .where('status', 'in', ['queued', 'waiting', 'running', 'cancelling'])
        .executeTakeFirst()
      if (busy) throw conflict('backup_running')
      const jobId = await enqueue({
        type: 'version.restore',
        actorId: actor.userId,
        serverId: s.id,
        input: { versionId: v.id },
        concurrencyKey: `backup:${s.id}`,
      })
      await audit(actor, {
        action: 'server.version.restore',
        targetType: 'server',
        targetId: s.id,
        serverId: s.id,
        changes: { version: v.id },
      })
      return { jobId }
    },
  })
  route('DELETE /:versionId', {
    summary: 'Forget a version. The server stays as it is.',
    policy: { server: 'server.backups.delete' },
    handler: async ({ actor, access, params }) => {
      const v = await load(access.server.id, (params as any).versionId)
      await removeBackup(actor, access.server, {
        id: v.backup,
        snapshot_id: v.snapshot_id,
        repository_id: v.repository_id,
      })
      await audit(actor, {
        action: 'server.version.delete',
        targetType: 'server',
        targetId: access.server.id,
        serverId: access.server.id,
        changes: { version: v.id },
      })
      told(access.server.id)
    },
  })
}

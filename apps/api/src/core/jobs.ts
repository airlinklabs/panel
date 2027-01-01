import { makeWorkerUtils, type Runner, run } from 'graphile-worker'
import { sql } from 'kysely'
import { type Db, db, pool } from '../db/index.ts'
import type { StartJob } from '../gen/airlink/node/v1/node_pb.ts'
import { bus } from './bus.ts'
import { uuidv7 } from './crypto.ts'
import { ApiError, conflict } from './errors.ts'
import { log } from './log.ts'
import { personId } from './nobody.ts'

export type JobRow = Awaited<ReturnType<typeof getJob>> & {}
export type JobStatus = 'queued' | 'waiting' | 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled'
export const getJob = (id: string) =>
  db.selectFrom('jobs').selectAll().where('id', '=', id).executeTakeFirst()

export class JobError extends Error {
  readonly code: string
  constructor(code: string, message: string = code) {
    super(message)
    this.code = code
  }
}
export interface JobContext {
  job: JobRow
  signal: AbortSignal
  progress(p: { phase?: string; done?: number; total?: number; unit?: string }): Promise<void>
  log(line: string): Promise<void>
}
interface Common {
  onDone?: (job: JobRow, status: 'succeeded' | 'failed' | 'cancelled', result: any) => Promise<void>
}
interface PanelJob extends Common {
  where: 'panel'
  /**
   * Mostly waits for others. It does not take one of the places of the queue, so it can wait for other jobs.
   * It shows its progress itself and is not listed with the work of its person.
   */
  detached?: boolean
  run(ctx: JobContext): Promise<unknown>
}
interface NodeJob extends Common {
  where: 'node'
  build(job: JobRow): Promise<StartJob['job']>
}
const types = new Map<string, PanelJob | NodeJob>()
export const detachedTypes = () =>
  [...types].filter(([, d]) => d.where === 'panel' && d.detached).map(([t]) => t)
export const defineJob = (type: string, def: PanelJob | NodeJob) => {
  if (types.has(type)) throw new Error(`Job type ${type} is defined twice`)
  types.set(type, def)
  return () => void types.delete(type)
}

export interface Enqueue {
  type: string
  actorId?: string | null
  serverId?: string | null
  nodeId?: string | null
  parentId?: string | null
  input?: object
  concurrencyKey?: string
  maxAttempts?: number
  delaySeconds?: number
}
/** Creates a job. With `trx` it is delivered only if that transaction commits. */
export async function enqueue(j: Enqueue, trx: Db = db): Promise<string> {
  if (!types.has(j.type)) throw new Error(`Unknown job type ${j.type}`)
  const id = uuidv7()
  await trx
    .insertInto('jobs')
    .values({
      id,
      type: j.type,
      actor_id: personId(j.actorId),
      server_id: j.serverId ?? null,
      node_id: j.nodeId ?? null,
      parent_id: j.parentId ?? null,
      input: JSON.stringify(j.input ?? {}),
      concurrency_key: j.concurrencyKey ?? null,
      max_attempts: j.maxAttempts ?? 1,
    })
    .execute()
  await kick(id, j.delaySeconds, trx)
  queueMicrotask(() => void publish(id))
  return id
}
const kick = (id: string, delay = 0, trx: Db = db) =>
  sql`select graphile_worker.add_job('job', json_build_object('id', ${id}::text), job_key := ${`job:${id}`}, max_attempts := 5, run_at := now() + ${delay} * interval '1 second')`.execute(
    trx,
  )
/** Fire-and-forget background work without a visible job row, for example mail. */
export const background = (
  task: string,
  payload: object,
  trx: Db = db,
  opts: { key?: string; maxAttempts?: number; delaySeconds?: number } = {},
) =>
  sql`select graphile_worker.add_job(${task}, ${JSON.stringify(payload)}::json, run_at := now() + ${opts.delaySeconds ?? 0} * interval '1 second', max_attempts := ${opts.maxAttempts ?? 5}, job_key := ${opts.key ?? null})`.execute(
    trx,
  )
const tasks: Record<string, (payload: any) => Promise<void>> = {}
export const defineTask = (name: string, fn: (payload: any) => Promise<void>) => {
  tasks[name] = fn
}
const crons: string[] = []
export const defineCron = (name: string, spec: string, fn: () => Promise<void>) => {
  tasks[name] = fn
  crons.push(`${spec} ${name} ?max=1`)
}

export const view = (j: JobRow) => ({
  id: j.id,
  type: j.type,
  status: j.status as JobStatus,
  serverId: j.server_id,
  nodeId: j.node_id,
  actorId: j.actor_id,
  phase: j.phase,
  done: j.done,
  total: j.total,
  unit: j.unit,
  attempt: j.attempt,
  errorCode: j.error_code,
  errorMessage: j.error_message,
  label: (j.input as { label?: string })?.label ?? null,
  createdAt: j.created_at,
  startedAt: j.started_at,
  finishedAt: j.finished_at,
})
async function publish(id: string, row?: JobRow) {
  const j = row ?? (await getJob(id))
  if (!j) return
  const def = types.get(j.type)
  if (def?.where === 'panel' && def.detached) return
  const data = {
    ...view(j),
    createdAt: j.created_at.toISOString(),
    startedAt: j.started_at?.toISOString() ?? null,
    finishedAt: j.finished_at?.toISOString() ?? null,
  }
  if (j.actor_id) bus.live({ topic: `user:${j.actor_id}`, type: 'job', data })
  if (j.server_id) bus.live({ topic: `server:${j.server_id}`, type: 'job', data })
  bus.live({ topic: 'admin', type: 'job', data })
}

/** Set by the node gateway. Returns false when the node is not connected. */
let sendToNode: (nodeId: string, msg: { case: 'startJob' | 'cancelJob'; value: any }) => boolean = () => false
export const setNodeSender = (fn: typeof sendToNode) => {
  sendToNode = fn
}

const running = new Map<string, AbortController>()
const active: JobStatus[] = ['queued', 'waiting', 'running', 'cancelling']

export async function dispatch(id: string) {
  const job = await getJob(id)
  if (!job || !['queued', 'waiting', 'running'].includes(job.status)) return
  const def = types.get(job.type)
  if (!def)
    return void (await finish(id, 'failed', { code: 'unknown_type', message: `No handler for ${job.type}` }))
  if (job.concurrency_key && job.status !== 'running') {
    const busy = await db
      .selectFrom('jobs')
      .select('id')
      .where('concurrency_key', '=', job.concurrency_key)
      .where('id', '<', id)
      .where('status', 'in', active)
      .executeTakeFirst()
    if (busy) return
  }
  if (def.where === 'panel') {
    const work = runPanel(job, def)
    if (!def.detached) return work
    return void work.catch((err) => log.error({ err, job: id }, 'detached job failed'))
  }
  try {
    const value = {
      jobId: id,
      serverId: job.server_id ?? '',
      attempt: job.attempt,
      job: await def.build(job),
    }
    // Mark first: a very fast node may answer before this function continues.
    await db
      .updateTable('jobs')
      .set({ status: 'running', started_at: sql`coalesce(started_at, now())` })
      .where('id', '=', id)
      .where('status', 'in', ['queued', 'waiting', 'running'])
      .execute()
    if (!sendToNode(job.node_id!, { case: 'startJob', value }))
      await db
        .updateTable('jobs')
        .set({ status: 'waiting' })
        .where('id', '=', id)
        .where('status', '=', 'running')
        .execute()
  } catch (e) {
    log.warn({ err: e, job: id }, 'job could not be prepared')
    return void (await finish(id, 'failed', {
      code: e instanceof ApiError ? e.code : e instanceof JobError ? e.code : 'prepare_failed',
      message: (e as Error).message,
    }))
  }
  await publish(id)
}

async function runPanel(job: JobRow, def: PanelJob) {
  if (running.has(job.id)) return
  const ac = new AbortController()
  running.set(job.id, ac)
  const row = await db
    .updateTable('jobs')
    .set({ status: 'running', started_at: sql`coalesce(started_at, now())` })
    .where('id', '=', job.id)
    .returningAll()
    .executeTakeFirst()
  await publish(job.id, row)
  let last = 0
  try {
    const result = await def.run({
      job,
      signal: ac.signal,
      async progress(p) {
        const force = p.phase !== undefined
        if (!force && Date.now() - last < 500) return
        last = Date.now()
        const r = await db
          .updateTable('jobs')
          .set(p)
          .where('id', '=', job.id)
          .returningAll()
          .executeTakeFirst()
        await publish(job.id, r)
      },
      log: (line) => addLogs(job.id, [line]),
    })
    await finish(job.id, ac.signal.aborted ? 'cancelled' : 'succeeded', undefined, result)
  } catch (e) {
    if (!ac.signal.aborted && !(e instanceof JobError)) log.error({ err: e, job: job.id }, 'panel job failed')
    await finish(job.id, ac.signal.aborted ? 'cancelled' : 'failed', {
      code: e instanceof JobError || e instanceof ApiError ? e.code : 'internal',
      message: (e as Error).message,
    })
  } finally {
    running.delete(job.id)
  }
}

export async function addLogs(id: string, lines: string[]) {
  if (!lines.length) return
  await db
    .insertInto('job_logs')
    .values(lines.map((line) => ({ job_id: id, line: line.slice(0, 4000).replaceAll('\0', '') })))
    .execute()
  bus.live({ topic: `job:${id}`, type: 'job.log', data: { id, lines } })
  // The log of a larger job contains the ones of its steps.
  const parent = (await db.selectFrom('jobs').select('parent_id').where('id', '=', id).executeTakeFirst())
    ?.parent_id
  if (parent) bus.live({ topic: `job:${parent}`, type: 'job.log', data: { id, lines } })
}

export async function finish(
  id: string,
  status: 'succeeded' | 'failed' | 'cancelled',
  error?: { code: string; message: string },
  result?: unknown,
) {
  const job = await getJob(id)
  if (!job || !active.includes(job.status as JobStatus)) return
  if (status === 'failed' && job.attempt < job.max_attempts) {
    await db
      .updateTable('jobs')
      .set({
        status: 'queued',
        attempt: job.attempt + 1,
        error_code: error?.code ?? null,
        error_message: error?.message ?? null,
      })
      .where('id', '=', id)
      .execute()
    await kick(id, Math.min(600, 10 * 2 ** job.attempt))
    return publish(id)
  }
  const row = await db
    .updateTable('jobs')
    .set({
      status,
      finished_at: new Date(),
      error_code: error?.code ?? null,
      error_message: error?.message?.slice(0, 2000) ?? null,
      result: result === undefined ? null : JSON.stringify(result),
    })
    .where('id', '=', id)
    .where('status', 'in', active)
    .returningAll()
    .executeTakeFirst()
  if (!row) return
  try {
    await types.get(job.type)?.onDone?.(row, status, result)
  } catch (err) {
    log.error({ err, job: id }, 'job completion hook failed')
  }
  await publish(id, row)
  bus.emit('job.finished', {
    jobId: id,
    type: job.type,
    status,
    serverId: job.server_id,
    nodeId: job.node_id,
    actorId: job.actor_id,
  })
  if (job.concurrency_key) {
    const next = await db
      .selectFrom('jobs')
      .select('id')
      .where('concurrency_key', '=', job.concurrency_key)
      .where('status', '=', 'queued')
      .orderBy('id')
      .executeTakeFirst()
    if (next) await kick(next.id)
  }
}

const lastWrite = new Map<string, number>()
export async function nodeUpdate(
  nodeId: string,
  u: {
    jobId: string
    status: string
    phase: string
    done: bigint
    total: bigint
    unit: string
    log: string[]
    errorCode: string
    errorMessage: string
    resultJson: string
  },
) {
  const job = await getJob(u.jobId)
  if (!job || job.node_id !== nodeId) return
  await addLogs(u.jobId, u.log)
  if (u.status === 'running') {
    if (Date.now() - (lastWrite.get(u.jobId) ?? 0) < 400 && u.phase === job.phase) return
    lastWrite.set(u.jobId, Date.now())
    const row = await db
      .updateTable('jobs')
      .set({ phase: u.phase, done: Number(u.done), total: Number(u.total), unit: u.unit })
      .where('id', '=', u.jobId)
      .where('status', 'in', ['running', 'cancelling'])
      .returningAll()
      .executeTakeFirst()
    return row && publish(u.jobId, row)
  }
  lastWrite.delete(u.jobId)
  if (!['succeeded', 'failed', 'cancelled'].includes(u.status)) return
  let result: unknown
  try {
    result = u.resultJson ? JSON.parse(u.resultJson) : undefined
  } catch {
    /* node sent malformed output */
  }
  await finish(
    u.jobId,
    u.status as 'succeeded',
    u.status === 'failed' ? { code: u.errorCode || 'failed', message: u.errorMessage } : undefined,
    result,
  )
}

export async function cancel(id: string) {
  const job = await getJob(id)
  if (!job || !active.includes(job.status as JobStatus)) throw conflict('job_not_active')
  if (job.status === 'queued' || job.status === 'waiting') return finish(id, 'cancelled')
  const row = await db
    .updateTable('jobs')
    .set({ status: 'cancelling' })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst()
  await publish(id, row)
  if (types.get(job.type)?.where === 'panel') return running.get(id)?.abort()
  // An offline node receives the cancellation when it reconnects.
  sendToNode(job.node_id!, { case: 'cancelJob', value: { jobId: id } })
}
export async function retry(id: string) {
  const row = await db
    .updateTable('jobs')
    .set({
      status: 'queued',
      attempt: sql`attempt + 1`,
      finished_at: null,
      error_code: null,
      error_message: null,
      done: 0,
      total: 0,
      phase: '',
    })
    .where('id', '=', id)
    .where('status', 'in', ['failed', 'cancelled'])
    .returningAll()
    .executeTakeFirst()
  if (!row) throw conflict('job_not_retryable')
  await kick(id)
  await publish(id, row)
}
/** Called when a node connects. `known` are the jobs the node still holds. */
export async function resumeNodeJobs(nodeId: string, known: string[]) {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'status'])
    .where('node_id', '=', nodeId)
    .where('status', 'in', ['waiting', 'running', 'cancelling'])
    .orderBy('id')
    .execute()
  for (const r of rows) {
    if (
      !types.has((await getJob(r.id))?.type ?? '') ||
      types.get((await getJob(r.id))!.type)!.where === 'panel'
    )
      continue
    if (r.status === 'cancelling')
      known.includes(r.id)
        ? sendToNode(nodeId, { case: 'cancelJob', value: { jobId: r.id } })
        : await finish(r.id, 'cancelled')
    else if (!known.includes(r.id)) await dispatch(r.id)
  }
}

let runner: Runner | null = null
export async function startWorker() {
  // One panel instance owns the queue, so jobs still marked running were interrupted by a restart.
  const panelTypes = [...types].filter(([, d]) => d.where === 'panel').map(([t]) => t)
  if (panelTypes.length)
    for (const j of await db
      .selectFrom('jobs')
      .select(['id', 'attempt', 'max_attempts'])
      .where('type', 'in', panelTypes)
      .where('status', 'in', ['running', 'cancelling'])
      .execute())
      await finish(j.id, 'failed', {
        code: 'interrupted',
        message: 'The panel restarted while this job was running.',
      })
  const u = await makeWorkerUtils({ pgPool: pool })
  await sql`update graphile_worker._private_jobs set locked_at = null, locked_by = null where locked_at is not null`
    .execute(db)
    .catch((err) => log.warn({ err }, 'could not release stale locks'))
  await u.release()
  runner = await run({
    pgPool: pool,
    concurrency: 10,
    pollInterval: 2000,
    noHandleSignals: true,
    taskList: {
      job: async (p) => dispatch((p as { id: string }).id),
      ...Object.fromEntries(Object.entries(tasks).map(([k, f]) => [k, async (p: unknown) => f(p)])),
    },
    crontab: crons.join('\n') || undefined,
    logger: undefined,
  })
  runner.promise.catch((err) => log.error({ err }, 'job runner stopped'))
}
export const stopWorker = () => runner?.stop()

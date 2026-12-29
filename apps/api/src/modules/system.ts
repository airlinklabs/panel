import { resolve4, resolve6 } from 'node:dns/promises'
import { createReadStream, existsSync } from 'node:fs'
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { commit, config, daemonVersion, version } from '../core/config.ts'
import { decrypt, keyFingerprint } from '../core/crypto.ts'
import { ApiError, conflict, notFound } from '../core/errors.ts'
import { command, isOnline } from '../core/gateway.ts'
import { iso, router } from '../core/http.ts'
import { defineCron, defineJob, enqueue, JobError } from '../core/jobs.ts'
import { log } from '../core/log.ts'
import { notifyAdmins } from '../core/notify.ts'
import { backupDir, createPanelBackup, NAME, readHeader } from '../core/panel-backup.ts'
import { type Actor, isFullAdmin } from '../core/policy.ts'
import { type Channel, isNewer, latestCode, latestDaemonCode, latestRelease } from '../core/release.ts'
import { getSetting } from '../core/settings.ts'
import { type Storage, s3Config, s3Storage, sftpConfig, sftpStorage } from '../core/storage.ts'
import { db } from '../db/index.ts'

// ── Backups of the panel ──────────────────────────────────────────────────
async function remote(id: string | null): Promise<Storage | null> {
  if (!id) return null
  const t = await db.selectFrom('backup_targets').selectAll().where('id', '=', id).executeTakeFirst()
  if (!t || t.kind === 'local' || !t.config_enc) return null
  const c = JSON.parse(decrypt(t.config_enc, `backup_targets:config_enc:${t.id}`))
  return t.kind === 's3' ? s3Storage(s3Config.parse(c), 'panel') : sftpStorage(sftpConfig.parse(c), 'panel')
}
const names = async () =>
  existsSync(backupDir())
    ? (await readdir(backupDir()))
        .filter((n) => NAME.test(n))
        .sort()
        .reverse()
    : []
defineJob('panel.backup', {
  where: 'panel',
  async run({ progress, log }) {
    await progress({ phase: 'saving' })
    const b = await createPanelBackup()
    const s = await getSetting('panelBackups')
    const store = await remote(s.targetId)
    if (store) {
      await progress({ phase: 'uploading' })
      await store.write(b.name, createReadStream(b.path))
      const old = (await store.list(''))
        .map((i) => i.key)
        .filter((k) => NAME.test(k))
        .sort()
        .reverse()
        .slice(s.keep)
      for (const k of old) await store.remove(k)
    }
    for (const n of (await names()).slice(s.keep)) {
      await rm(join(backupDir(), n), { force: true })
      await log(`Removed ${n}`)
    }
    return { name: b.name, size: b.size, uploaded: !!store }
  },
  async onDone(job, status) {
    if (status === 'failed')
      await notifyAdmins('admin.settings.manage', {
        kind: 'panel.backup.failed',
        severity: 'critical',
        params: { reason: job.error_message ?? '' },
        link: '/admin/system',
      })
  },
})
defineCron('panel-backup', '7 * * * *', async () => {
  const s = await getSetting('panelBackups')
  if (s.auto && new Date().getHours() === s.hour)
    await enqueue({ type: 'panel.backup', concurrencyKey: 'panel.backup', input: { label: '' } })
})

// ── Updates ───────────────────────────────────────────────────────────────
/** The panel cannot replace itself. It leaves a request for the updater service, which runs with the rights to do so. */
let known: {
  at: Date
  stable: Channel | null
  beta: Channel | null
  daemon: string | null
  error: string | null
} | null = null
export async function checkReleases() {
  if (commit) {
    const [panel, daemon] = await Promise.allSettled([latestCode(), latestDaemonCode()])
    const bad = [panel, daemon].find((x) => x.status === 'rejected')
    known = {
      at: new Date(),
      stable: panel.status === 'fulfilled' ? panel.value : (known?.stable ?? null),
      beta: null,
      daemon: daemon.status === 'fulfilled' ? daemon.value : (known?.daemon ?? null),
      error: bad ? String(bad.reason?.message) : null,
    }
    return known
  }
  const r = await Promise.allSettled([latestRelease('stable'), latestRelease('beta')])
  const v = (i: number) =>
    r[i]!.status === 'fulfilled' ? (r[i] as PromiseFulfilledResult<Channel | null>).value : null
  const bad = r.find((x) => x.status === 'rejected')
  known = {
    at: new Date(),
    stable: v(0),
    beta: v(1),
    daemon: null,
    error: bad ? String(bad.reason?.message) : null,
  }
  return known
}
const offered = async () => {
  if (commit) return known?.stable && known.stable.version !== commit ? known.stable : null
  const { channel } = await getSetting('updates')
  const c = known
  const best = !c
    ? null
    : channel === 'beta' && c.beta && (!c.stable || isNewer(c.beta.version, c.stable.version))
      ? c.beta
      : c.stable
  return best && isNewer(best.version) ? best : null
}
const lastRun = async () => {
  try {
    return JSON.parse(await readFile(join(config.updateDir, 'status.json'), 'utf8'))
  } catch {
    return null
  }
}
export const canUpdate = () => !!config.updateDir && existsSync(config.updateDir)
async function requestPanel(v: string) {
  if (!canUpdate()) throw conflict('update_manual')
  const f = join(config.updateDir, 'request.json')
  // The updater watches for the final name, so it never sees half a file.
  await writeFile(
    `${f}.tmp`,
    JSON.stringify({
      component: 'panel',
      version: commit ? 'source' : v,
      requestedAt: new Date().toISOString(),
    }),
  )
  await rename(`${f}.tmp`, f)
}
// ── Address ───────────────────────────────────────────────────────────────
const lastAddress = async () => {
  try {
    return JSON.parse(await readFile(join(config.updateDir, 'address.json'), 'utf8'))
  } catch {
    return null
  }
}
const requestNode = (id: string, v: string) => command(id, { case: 'updateDaemon', value: { version: v } })
/** The version that nodes should run. With a release it is the one of the panel; code of the daemon may be newer. */
const wantedDaemon = () =>
  known?.daemon && isNewer(known.daemon, daemonVersion) ? known.daemon : daemonVersion
export const inWindow = (s: { windowStart: number; windowHours: number }, hour = new Date().getHours()) =>
  (hour - s.windowStart + 24) % 24 < s.windowHours
const outdatedNodes = async (v: string) =>
  (
    await db
      .selectFrom('nodes')
      .select(['id', 'name', 'version'])
      .where('status', '=', 'online')
      .orderBy('name')
      .execute()
  ).filter((n) => n.version && isNewer(v, n.version))

/** What the updater of a node wrote down last. The daemon reports it as "<version> <state>: <message>". */
export function updateState(checks: unknown) {
  const c = Array.isArray(checks) ? checks.find((x) => x?.check === 'update') : null
  const m = /^(\S+) (running|succeeded|failed|rolled_back): ?(.*)$/s.exec(String(c?.detail ?? ''))
  return m && { to: m[1]!, state: m[2]!, message: m[3]! }
}
const nodeState = async (id: string) =>
  updateState(await command(id, { case: 'diagnose', value: {} }, 30_000).catch(() => null))
const gone = (e: unknown) => e instanceof ApiError && ['node_offline', 'update_manual'].includes(e.code)

/** Updates one node after another. The first one that fails stops the others. */
export const rollout = { poll: 5000, limit: 2 * 3_600_000 }
defineJob('nodes.update', {
  where: 'panel',
  async run({ job, signal, progress, log }) {
    const to = (job.input as { version: string }).version
    const nodes = await outdatedNodes(to)
    let done = 0
    for (const n of nodes) {
      // Whatever does not fit into the hours is left for the next night.
      if (signal.aborted || (done && !inWindow(await getSetting('updates')))) break
      await progress({ phase: 'updating', done, total: nodes.length })
      const before = JSON.stringify(await nodeState(n.id))
      try {
        await requestNode(n.id, to)
      } catch (e) {
        if (!gone(e)) throw new JobError('node_update_failed', `${n.name}: ${(e as Error).message}`)
        await log(`${n.name}: skipped, it is offline or was not installed with the installer`)
        continue
      }
      await log(`${n.name}: ${n.version} → ${to}`)
      const end = Date.now() + rollout.limit
      let fresh = false
      for (;;) {
        await new Promise((r) => setTimeout(r, rollout.poll))
        if (signal.aborted) return { updated: done }
        if (Date.now() > end) throw new JobError('node_update_failed', `${n.name}: no answer`)
        const s = await nodeState(n.id)
        if (!s || s.to !== to) continue
        // The result of an earlier attempt stays there until the updater starts.
        fresh ||= s.state === 'running' || JSON.stringify(s) !== before
        if (!fresh || s.state === 'running') continue
        if (s.state !== 'succeeded') throw new JobError('node_update_failed', `${n.name}: ${s.message}`)
        const now = await db.selectFrom('nodes').select('version').where('id', '=', n.id).executeTakeFirst()
        if (!now || (now.version && !isNewer(to, now.version))) break
      }
      await log(`${n.name}: done`)
      done++
    }
    return { updated: done }
  },
  async onDone(job, status) {
    if (status === 'failed' && job.error_code !== 'interrupted')
      await notifyAdmins('admin.settings.manage', {
        kind: 'node.update.failed',
        severity: 'critical',
        params: { version: (job.input as { version: string }).version, reason: job.error_message ?? '' },
        link: '/admin/system',
      })
  },
})
export async function updateNodes() {
  const v = wantedDaemon()
  if (!(await outdatedNodes(v)).length) return
  // Runs already, or this version failed before. Then somebody has to look at it, or a newer version comes.
  // After a run that went well, nodes that were left out get another chance the next night.
  const stop = await db
    .selectFrom('jobs')
    .select('id')
    .where('type', '=', 'nodes.update')
    .where((e) =>
      e.or([
        e('status', 'in', ['queued', 'running', 'cancelling']),
        e.and([
          e.or([
            e.and([e('status', '=', 'failed'), e('error_code', '!=', 'interrupted')]),
            e.and([
              e('status', 'in', ['succeeded', 'cancelled']),
              e('created_at', '>', new Date(Date.now() - 20 * 3_600_000)),
            ]),
          ]),
          e(sql`input->>'version'`, '=', v),
        ]),
      ]),
    )
    .executeTakeFirst()
  if (stop) return
  await enqueue({ type: 'nodes.update', concurrencyKey: 'nodes.update', input: { label: v, version: v } })
}
// Twice an hour, so nodes still get their turn after the panel in a window of one hour.
defineCron('updates', '11,41 * * * *', async () => {
  const before = known?.stable?.version
  if (!config.releaseKey) return
  await checkReleases()
  const next = await offered()
  const s = await getSetting('updates')
  if (next && next.version !== before && !s.auto)
    await notifyAdmins('admin.settings.manage', {
      kind: 'panel.update',
      params: { version: next.version },
      link: '/admin/system',
    })
  if (!s.auto || !inWindow(s)) return
  // The panel goes first. Nodes follow once it runs the new version, so both sides speak a protocol the other knows.
  if (next) {
    const last = await lastRun()
    const tried = commit ? last?.to?.endsWith(`.g${next.version}`) : last?.to === next.version
    if (tried && last.state !== 'succeeded') return
    return requestPanel(next.version).catch((err) =>
      log.warn({ err: (err as Error).message }, 'automatic update not possible'),
    )
  }
  await updateNodes()
})

export default function system(app: FastifyInstance) {
  const route = router(app, '/admin/system', 'System')
  const read = { admin: 'admin.settings.read' } as const
  const manage = { admin: 'admin.settings.manage', elevated: true } as const
  const full = (a: Actor) => {
    if (!isFullAdmin(a)) throw new ApiError(403, 'full_admin_required')
  }
  const file = (n: string) => {
    if (!NAME.test(n) || !existsSync(join(backupDir(), n))) throw notFound('backup')
    return join(backupDir(), n)
  }
  route('GET /backups', {
    summary: 'Backups of the panel itself',
    policy: read,
    response: z.object({
      key: z.string(),
      keyFile: z.string(),
      items: z.array(z.object({ name: z.string(), size: z.number(), createdAt: iso, key: z.string() })),
    }),
    handler: async () => ({
      key: keyFingerprint(),
      keyFile: config.masterKeyFile,
      items: await Promise.all(
        (await names()).map(async (name) => {
          const s = await stat(join(backupDir(), name))
          return {
            name,
            size: s.size,
            createdAt: s.mtime,
            key: (await readHeader(join(backupDir(), name))).fingerprint,
          }
        }),
      ),
    }),
  })
  route('POST /backups', {
    summary: 'Back up the panel now',
    policy: { admin: 'admin.settings.manage' },
    status: 202,
    response: z.object({ jobId: z.string() }),
    handler: async ({ actor }) => {
      const jobId = await enqueue({
        type: 'panel.backup',
        actorId: actor.userId,
        concurrencyKey: 'panel.backup',
        input: { label: '' },
      })
      await audit(actor, { action: 'panel.backup.create' })
      return { jobId }
    },
  })
  route('GET /backups/:name', {
    summary: 'Download a panel backup. It is encrypted with the master key.',
    policy: manage,
    raw: true,
    handler: async ({ actor, params, reply }) => {
      full(actor)
      const n = (params as any).name
      const f = file(n)
      await audit(actor, { action: 'panel.backup.download', changes: { name: n } })
      return reply
        .header('content-type', 'application/octet-stream')
        .header('content-disposition', `attachment; filename="${n}"`)
        .header('content-length', (await stat(f)).size)
        .send(createReadStream(f))
    },
  })
  route('DELETE /backups/:name', {
    summary: 'Delete a panel backup',
    policy: manage,
    handler: async ({ actor, params }) => {
      full(actor)
      const n = (params as any).name
      await rm(file(n))
      await audit(actor, { action: 'panel.backup.delete', changes: { name: n } })
    },
  })

  route('GET /address', {
    summary: 'Address of the panel',
    policy: read,
    response: z.object({
      url: z.string(),
      trusted: z.boolean(),
      automatic: z.boolean(),
      last: z
        .object({ domain: z.string(), state: z.string(), message: z.string(), at: z.string() })
        .nullable(),
    }),
    handler: async () => ({
      url: config.url.origin,
      trusted: config.secure && !config.caFile,
      automatic: canUpdate(),
      last: await lastAddress(),
    }),
  })
  route('POST /address', {
    summary:
      'Move the panel to a domain with an automatic certificate. The old address keeps working if this fails.',
    policy: manage,
    status: 202,
    rate: 6,
    body: z.object({
      domain: z
        .string()
        .trim()
        .toLowerCase()
        .max(253)
        .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/),
    }),
    handler: async ({ actor, body: b }) => {
      full(actor)
      if (!canUpdate()) throw conflict('address_manual')
      const found = (await Promise.allSettled([resolve4(b.domain), resolve6(b.domain)])).some(
        (r) => r.status === 'fulfilled' && r.value.length,
      )
      if (!found) throw new ApiError(422, 'domain_not_found', { domain: b.domain })
      const f = join(config.updateDir, 'request.json')
      await writeFile(`${f}.tmp`, JSON.stringify({ component: 'address', domain: b.domain }))
      await rename(`${f}.tmp`, f)
      await audit(actor, { action: 'panel.address', changes: { from: config.url.origin, to: b.domain } })
    },
  })

  const release = z
    .object({
      version: z.string(),
      publishedAt: z.string(),
      notes: z.string(),
      notesUrl: z.string().optional(),
    })
    .nullable()
  route('GET /updates', {
    summary: 'Installed and available versions',
    policy: read,
    response: z.object({
      version: z.string(),
      available: release,
      checkedAt: iso.nullable(),
      error: z.string().nullable(),
      configured: z.boolean(),
      automatic: z.boolean(),
      source: z.boolean(),
      last: z.any(),
      nodes: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          version: z.string().nullable(),
          online: z.boolean(),
          outdated: z.boolean(),
        }),
      ),
    }),
    handler: async () => ({
      version,
      available: await offered(),
      checkedAt: known?.at ?? null,
      error: known?.error ?? null,
      configured: !!config.releaseKey,
      automatic: canUpdate(),
      source: !!commit,
      last: await lastRun(),
      nodes: (await db.selectFrom('nodes').select(['id', 'name', 'version']).orderBy('name').execute()).map(
        (n) => ({
          ...n,
          online: isOnline(n.id),
          outdated: !!n.version && isNewer(wantedDaemon(), n.version),
        }),
      ),
    }),
  })
  route('POST /updates/check', {
    summary: 'Look for updates now',
    policy: { admin: 'admin.settings.manage' },
    rate: 6,
    handler: async () => {
      if (!config.releaseKey) throw conflict('update_key_missing')
      const k = await checkReleases()
      if (k.error) throw new ApiError(502, 'update_check_failed', { reason: k.error })
    },
  })
  route('POST /updates/panel', {
    summary: 'Update the panel. It saves a backup first and goes back if the new version does not start.',
    policy: manage,
    status: 202,
    handler: async ({ actor }) => {
      const n = await offered()
      if (!n) throw conflict('already_up_to_date')
      await requestPanel(n.version)
      await audit(actor, { action: 'panel.update', changes: { from: version, to: n.version } })
    },
  })
  route('POST /updates/nodes/:nodeId', {
    summary: 'Update the daemon of a node. Servers keep running.',
    policy: manage,
    status: 202,
    handler: async ({ actor, params }) => {
      const id = (params as any).nodeId
      const to = wantedDaemon()
      await requestNode(id, to)
      await audit(actor, {
        action: 'node.update',
        targetType: 'node',
        targetId: id,
        changes: { to },
      })
    },
  })
}

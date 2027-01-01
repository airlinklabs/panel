import { readdirSync, readFileSync } from 'node:fs'
import { allAdminPermissions, type ServerPermission } from '@airlink/schemas'
import { z } from 'zod'
import { scrub } from '../core/audit.ts'
import { randomToken } from '../core/crypto.ts'
import { callApi } from '../core/internal.ts'
import { type Actor, canAdmin, serverAccess } from '../core/policy.ts'
import { db } from '../db/index.ts'
import { setupSettings } from '../mc/jobs.ts'
import { canSeeJob } from '../modules/jobs.ts'
import { describe, find, search, shape } from './catalog.ts'

export interface Ctx {
  actor: Actor
  signal: AbortSignal
}
export interface Tool<S extends z.ZodObject = any> {
  description: string
  input: S
  /** Whether it changes something. Everything else runs without a question. */
  changes?: boolean | ((i: z.output<S>) => boolean)
  /** Only a click of a person lets it run, whatever was asked for. */
  sensitive?: boolean | ((i: z.output<S>, c: Ctx) => boolean)
  /** Checked before anybody is asked, so nobody approves what cannot happen. */
  needs?: ServerPermission | ((i: z.output<S>, c: Ctx) => string | null)
  /** What "always allow in this conversation" covers. */
  kind?: (i: z.output<S>) => string
  /** The server whose files or startup settings it changes, so the state before can be kept. */
  saves?: (i: z.output<S>) => string | null
  /** Where the text comes from, when people outside wrote it. */
  untrusted?: string
  /** Characters that the model gets at most. */
  max?: number
  run(i: z.output<S>, c: Ctx): Promise<unknown>
}
const tool = <S extends z.ZodObject>(t: Tool<S>) => t as Tool
/** For the model: what went wrong, with the code it can look up. */
export class ToolError extends Error {}

/** Characters of one result. Every request sends all results again, so long ones are paid many times. */
const MAX = 24_000
const MAX_API = 12_000
const q = (o: Record<string, unknown>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o))
    for (const x of Array.isArray(v) ? v : [v]) if (x !== undefined && x !== null) p.append(k, String(x))
  return p.size ? `?${p}` : ''
}
const help: Record<string, string> = {
  forbidden: 'This person does not have the permission for that.',
  not_found: 'It does not exist, or this person may not see it.',
  assistant_off: 'The assistant is switched off for this server, website or machine.',
  assistant_not_here:
    'The assistant may not do this. Only the person can, in the panel: passwords, keys, sign-in, secrets and settings of the assistant.',
  elevation_required: 'The person has to confirm this with their password in the panel.',
  node_offline: 'The node is not connected right now.',
  server_offline: 'The server is not running.',
  subdomain_limit:
    'A limit is in the way: that of the server (featureLimits.subdomains) or that of the domain for each server (perServer). Look at both.',
  no_free_port: 'The node has no free port left. An administrator adds more on the page /admin/nodes/ID.',
  no_free_ports: 'The node has no free port left. An administrator adds more on the page /admin/nodes/ID.',
  server_installing: 'The server is still being installed. Wait for that job first.',
}
export async function request(c: Ctx, method: string, path: string, body?: unknown) {
  const r = await callApi(c.actor, method, path, body)
  if (r.status < 400) return r
  const code = r.body?.code ?? 'request_failed'
  const params =
    r.body?.params && Object.keys(r.body.params).length ? ` ${JSON.stringify(r.body.params)}` : ''
  throw new ToolError(`Error ${r.status} ${code}: ${help[code] ?? 'Refused.'}${params}`)
}
const get = async (c: Ctx, path: string) => (await request(c, 'GET', path)).body

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((ok) => {
    const t = setTimeout(ok, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(t)
      ok()
    })
  })
/** Follows a job until it ends. Short ones answer at once, so the model does not have to ask again and again. */
async function follow(c: Ctx, id: string, seconds: number) {
  const until = Date.now() + seconds * 1000
  for (;;) {
    const j = await db.selectFrom('jobs').selectAll().where('id', '=', id).executeTakeFirst()
    if (!j || !(await canSeeJob(c.actor, j))) throw new ToolError('Error 404 not_found: No such job.')
    const over = ['succeeded', 'failed', 'cancelled'].includes(j.status)
    if (over || Date.now() > until || c.signal.aborted) {
      const log =
        j.status === 'failed' || !over
          ? (
              await db
                .selectFrom('job_logs')
                .select('line')
                .where('job_id', '=', id)
                .orderBy('id', 'desc')
                .limit(40)
                .execute()
            )
              .reverse()
              .map((l) => l.line)
          : []
      return {
        job: id,
        type: j.type,
        status: j.status,
        phase: j.phase || undefined,
        error: j.error_code ? `${j.error_code}: ${j.error_message ?? ''}` : undefined,
        result: scrub(j.result) ?? undefined,
        log: log.length ? log : undefined,
        note: over ? undefined : 'Still running. Call wait_for_job again.',
      }
    }
    await sleep(700, c.signal)
  }
}
const started = async (c: Ctx, r: { body: any }, seconds = 240) =>
  r.body?.jobId ? follow(c, r.body.jobId, seconds) : (r.body ?? { ok: true })
async function listing(c: Ctx, id: string, path: string, most: number): Promise<string> {
  const all: any[] = (await get(c, `/servers/${id}/files${q({ path })}`)).entries
  const text = all
    .slice(0, most)
    .map((e) => (e.kind === 'dir' ? `${e.name}/` : `${e.name} (${e.size} bytes)`))
    .join('\n')
  return `${text || '(empty)'}${all.length > most ? `\n[${all.length - most} more: use search_files]` : ''}`
}
const plain = (l: any) => String(l.x ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
const lines = async (c: Ctx, id: string, n: number): Promise<any[]> =>
  (await get(c, `/servers/${id}/console/log?lines=${n}`)).lines

const server = z
  .string()
  .regex(/^([0-9a-f]{8}|[0-9a-f-]{36})$/i)
  .describe('Id')
const path = z.string().min(1).max(4096)
const S = (id: string) => `/servers/${id}`
const isEula = (p: string) => /(^|\/)eula\.txt$/i.test(p)
async function nodeCalled(c: Ctx, name: string) {
  const all: { id: string; name: string }[] = await get(c, '/admin/nodes')
  const hit = all.find((n) => n.name.toLowerCase() === name.toLowerCase())
  if (!hit) throw new ToolError(`There is no node called that. Nodes: ${all.map((n) => n.name).join(', ')}`)
  return hit.id
}
const folderOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')))

const brief = (s: any) => ({
  id: s.id,
  name: s.name,
  kind: s.kind === 'site' ? 'website' : 'server',
  status: s.status,
  egg: s.image?.name,
  node: s.node?.name,
  owner: s.owner?.username,
  address: s.address ? `${s.address.host}:${s.address.port}` : undefined,
  url: s.site?.url ?? undefined,
  usage: s.usage ?? undefined,
})

// ── Operations that read although they are no GET ───────────────────────────
const reading = new Set([
  'POST /admin/images/validate',
  'POST /admin/images/{imageId}/check-update',
  'POST /servers/{serverId}/startup/preview',
  'POST /servers/{serverId}/minecraft/software/check',
  'POST /servers/{serverId}/minecraft/content/plan',
  'POST /admin/migrations/{migrationId}/preview',
  'POST /admin/system/updates/check',
  'POST /admin/vm/nodes/{nodeId}/check',
  'POST /admin/vm/clusters/{clusterId}/check',
])
/** The daemon serves these, so the description of the API has no body for them. */
const bodies: Record<string, string> = {
  'POST /servers/{serverId}/files/mkdir': '{path: string}',
  'POST /servers/{serverId}/files/move':
    '{root?: string; items: {from: string; to: string}[]; overwrite?: boolean}',
  'POST /servers/{serverId}/files/chmod': '{root?: string; items: {path: string; mode: string}[]}',
  'POST /servers/{serverId}/files/trash/restore': '{ids: string[]}',
  'POST /servers/{serverId}/files/trash/empty': '{ids: string[]}',
}
type ApiInput = { method: string; path: string; query?: Record<string, unknown>; body?: unknown }
const operation = (i: ApiInput, c: Ctx) => find(c.actor, i.method, i.path)

const docs = new URL(
  process.env.AIRLINK_BUNDLED ? './docs/' : '../../../docs/src/content/docs/',
  import.meta.url,
)

export const tools: Record<string, Tool> = {
  list_servers: tool({
    description:
      'Lists servers and websites with their state. `mine` are the ones of this person; `all` adds the ones an administrator may see. With `node` only the ones on that node, of everybody. There is more as long as `nextCursor` is set.',
    input: z.object({
      search: z.string().max(100).optional(),
      scope: z.enum(['mine', 'all']).optional().describe('mine, or all with a node, when left out'),
      node: z.string().min(1).max(100).optional().describe('Id or name of a node'),
      kind: z.enum(['server', 'site', 'all']).default('all'),
      cursor: z.string().optional(),
    }),
    async run(i, c) {
      const { node, ...rest } = i
      const nodeId = node && (z.uuid().safeParse(node).success ? node : await nodeCalled(c, node))
      const r = await get(
        c,
        `/servers${q({ ...rest, scope: i.scope ?? (node ? 'all' : 'mine'), nodeId, limit: 50 })}`,
      )
      return { nextCursor: r.nextCursor, items: r.items.map(brief) }
    },
  }),
  get_server: tool({
    description:
      'Everything about one server or website at once: state, limits, features, permissions, startup settings, files in its main folder and the newest console lines. Start here.',
    untrusted: 'server',
    input: z.object({ server }),
    async run(i, c) {
      const s = await get(c, S(i.server))
      const may = (p: ServerPermission) => s.permissions.includes(p)
      const [start, files, log] = await Promise.all([
        may('server.startup.read')
          ? callApi(c.actor, 'GET', `${S(i.server)}/startup`).then((r) => r.body)
          : undefined,
        may('server.files.read') ? listing(c, i.server, '', 60).catch(() => undefined) : undefined,
        may('server.console.read') ? lines(c, i.server, 30).catch(() => []) : [],
      ])
      return {
        ...s,
        prefs: undefined,
        background: undefined,
        ownBackground: undefined,
        startup: start,
        files,
        console: log.length ? log.map(plain).join('\n').slice(-4000) : undefined,
      }
    },
  }),
  read_console: tool({
    description: 'The newest lines of the console.',
    needs: 'server.console.read',
    untrusted: 'console',
    input: z.object({ server, lines: z.number().int().min(1).max(1000).default(80) }),
    run: async (i, c) => (await lines(c, i.server, i.lines)).map(plain).join('\n') || '(empty)',
  }),
  list_files: tool({
    description: 'Lists one folder of a server or website.',
    needs: 'server.files.read',
    untrusted: 'file names',
    input: z.object({ server, path: z.string().max(4096).default('') }),
    run: (i, c) => listing(c, i.server, i.path, 300),
  }),
  read_file: tool({
    description:
      'Reads a text file, or some lines of it. Find the place in long files with search_files first.',
    needs: 'server.files.read',
    untrusted: 'file',
    input: z.object({
      server,
      path,
      from: z.number().int().min(1).default(1).describe('First line'),
      lines: z.number().int().min(1).max(5000).default(400),
    }),
    async run(i, c) {
      const { text } = await request(c, 'GET', `${S(i.server)}/files/content${q({ path: i.path })}`)
      if (text.includes('\0')) throw new ToolError('This is not a text file.')
      const all = text.split('\n')
      const part = all.slice(i.from - 1, i.from - 1 + i.lines).join('\n')
      return all.length > i.lines || i.from > 1
        ? `[lines ${i.from} to ${Math.min(all.length, i.from - 1 + i.lines)} of ${all.length}]\n${part}`
        : part
    },
  }),
  search_files: tool({
    description: 'Searches file names, or with `content` also inside text files.',
    needs: 'server.files.read',
    untrusted: 'files',
    input: z.object({
      server,
      text: z.string().min(1).max(200),
      folder: z.string().max(4096).default(''),
      content: z.boolean().default(false),
    }),
    run: (i, c) =>
      get(c, `${S(i.server)}/files/search${q({ q: i.text, root: i.folder, content: i.content })}`),
  }),
  write_file: tool({
    description:
      'Creates a text file, with its folders, or replaces all of it. Use edit_file for small changes.',
    needs: 'server.files.write',
    changes: true,
    sensitive: (i) => isEula(i.path),
    saves: (i) => i.server,
    input: z.object({ server, path, content: z.string().max(1_000_000) }),
    async run(i, c) {
      const to = `${S(i.server)}/files/content${q({ path: i.path })}`
      let r = await callApi(c.actor, 'PUT', to, i.content)
      if (r.body?.code === 'file_not_found' && i.path.includes('/')) {
        await request(c, 'POST', `${S(i.server)}/files/mkdir`, { path: folderOf(i.path) })
        r = await callApi(c.actor, 'PUT', to, i.content)
      }
      if (r.status >= 400) await request(c, 'PUT', to, i.content)
      return 'Saved.'
    },
  }),
  edit_file: tool({
    description:
      'Replaces an exact piece of a text file. `old` must be in the file exactly once, or set `all`. Read the file first.',
    needs: 'server.files.write',
    changes: true,
    sensitive: (i) => isEula(i.path),
    saves: (i) => i.server,
    input: z.object({
      server,
      path,
      old: z.string().min(1).max(100_000),
      new: z.string().max(100_000),
      all: z.boolean().default(false),
    }),
    async run(i, c) {
      const to = `${S(i.server)}/files/content${q({ path: i.path })}`
      const { text } = await request(c, 'GET', to)
      const n = text.split(i.old).length - 1
      if (!n) throw new ToolError('`old` is not in the file. Read it again and copy the exact text.')
      if (n > 1 && !i.all)
        throw new ToolError(`\`old\` is in the file ${n} times. Give more of its surroundings.`)
      await request(c, 'PUT', to, text.split(i.old).join(i.new))
      return `Changed ${n} place${n === 1 ? '' : 's'}.`
    },
  }),
  delete_files: tool({
    description: 'Moves files or folders to the recycle bin.',
    needs: 'server.files.delete',
    changes: true,
    saves: (i) => i.server,
    input: z.object({ server, paths: z.array(path).min(1).max(100) }),
    run: async (i, c) =>
      started(c, await request(c, 'POST', `${S(i.server)}/files/jobs/delete`, { paths: i.paths })),
  }),
  power: tool({
    description:
      'Starts, stops, restarts or kills a server and waits until that is done. Returns the newest console lines. Players are disconnected by all but `start`.',
    needs: (i) => `server.power.${i.action}`,
    changes: true,
    kind: (i) => `power:${i.action}`,
    untrusted: 'console',
    input: z.object({ server, action: z.enum(['start', 'stop', 'restart', 'kill']) }),
    async run(i, c) {
      await request(c, 'POST', `${S(i.server)}/power/${i.action}`)
      return settle(c, i.server, i.action === 'start' || i.action === 'restart', 120)
    },
  }),
  wait_for_server: tool({
    description:
      'Waits until a server is running, or has stopped or crashed. Returns its state and the newest console lines.',
    untrusted: 'console',
    input: z.object({ server, seconds: z.number().int().min(1).max(300).default(90) }),
    run: (i, c) => settle(c, i.server, true, i.seconds),
  }),
  run_command: tool({
    description:
      'Sends one line to the console of a running server and returns what it answered within a few seconds.',
    needs: 'server.console.send',
    changes: true,
    untrusted: 'console',
    input: z.object({
      server,
      command: z
        .string()
        .min(1)
        .max(1000)
        .regex(/^[^\r\n\0]*$/),
    }),
    async run(i, c) {
      const read = c.actor && (await serverAccess(c.actor, i.server))?.permissions.has('server.console.read')
      const last = read ? ((await lines(c, i.server, 1))[0]?.s ?? 0) : 0
      await request(c, 'POST', `${S(i.server)}/command`, { command: i.command })
      if (!read) return 'Sent.'
      await sleep(2500, c.signal)
      const fresh = (await lines(c, i.server, 200)).filter((l) => l.s > last)
      return fresh.map(plain).join('\n') || 'Sent. The console did not answer.'
    },
  }),
  wait_for_job: tool({
    description: 'Waits for a background job and returns how it ended.',
    input: z.object({ job: z.uuid(), seconds: z.number().int().min(1).max(600).default(300) }),
    run: (i, c) => follow(c, i.job, i.seconds),
  }),

  list_eggs: tool({
    description:
      'Eggs that a new server can use, with their variables. An egg describes how to install and start a program.',
    input: z.object({ search: z.string().max(100).default('') }),
    async run(i, c) {
      const w = i.search.toLowerCase().split(/\s+/).filter(Boolean)
      const all: any[] = await get(c, '/servers/images')
      const hit = all.filter((e) =>
        w.every((x) => `${e.name} ${e.tags.join(' ')} ${e.description}`.toLowerCase().includes(x)),
      )
      return (hit.length ? hit : all).slice(0, 40).map((e) => ({
        id: e.id,
        name: e.name,
        description: e.description.slice(0, 200),
        // Only a few at once: with their variables they would fill the conversation.
        ...(hit.length && hit.length <= 6
          ? {
              runtimes: e.images,
              variables: e.variables.map((v: any) => ({
                key: v.key,
                name: v.name,
                description: v.description?.slice(0, 200),
                default: v.default,
                editable: v.editable,
                rules: v.rules?.map((r: any) => `${r.name}${r.args?.length ? `:${r.args.join(',')}` : ''}`),
              })),
            }
          : {}),
      }))
    },
  }),
  create_server: tool({
    description:
      'Creates a server and waits until it is installed. Look for a fitting egg first. Only administrators can choose an owner, a node or a start command.',
    changes: true,
    input: z.object({
      name: z.string().min(1).max(100),
      egg: z.uuid(),
      memory_mb: z.number().int().min(16),
      disk_mb: z.number().int().min(0).describe('0: no limit, only for administrators'),
      cpu_percent: z
        .number()
        .int()
        .min(0)
        .default(200)
        .describe('100 is one core. 0: no limit, only for administrators'),
      variables: z.record(z.string(), z.string()).default({}),
      backups: z.number().int().min(0).max(100).default(3),
      databases: z.number().int().min(0).max(100).default(1),
      extra_ports: z.number().int().min(0).max(50).default(0),
      runtime: z.string().optional().describe('`ref` of one of the runtimes of the egg'),
      owner: z.uuid().optional(),
      node: z.uuid().optional(),
      start: z.boolean().default(false).describe('Start after the installation'),
    }),
    async run(i, c) {
      const admin = canAdmin(c.actor, 'admin.servers.create')
      const r = await request(c, 'POST', admin ? '/admin/servers' : '/servers', {
        name: i.name,
        imageId: i.egg,
        limits: { memory: i.memory_mb * 1024 ** 2, disk: i.disk_mb * 1024 ** 2, cpu: i.cpu_percent },
        variables: i.variables,
        featureLimits: {
          backups: i.backups,
          databases: i.databases,
          allocations: 1 + i.extra_ports,
          subdomains: 0,
        },
        ...(i.runtime ? { dockerImage: i.runtime } : {}),
        ...(admin && i.extra_ports ? { extraPorts: i.extra_ports } : {}),
        ...(admin && i.owner ? { ownerId: i.owner } : {}),
        ...(admin && i.node ? { nodeId: i.node } : {}),
        start: i.start,
      })
      return {
        server: r.body.id,
        page: `/servers/${r.body.id}`,
        installation: r.body.jobId ? await follow(c, r.body.jobId, 600) : undefined,
      }
    },
  }),

  create_website: tool({
    description:
      'Creates a website with its own address and HTTPS, as its own thing and not as a server. Afterwards write its files with write_file and publish, or let it load a public Git repository. Not for WordPress: there the person has to choose a password, on the page /admin/websites/new. Without the right for this, look with find_actions for an add-on that offers websites.',
    changes: true,
    needs: (_, c) => (canAdmin(c.actor, 'admin.servers.create') ? null : help.forbidden!),
    input: z.object({
      name: z.string().min(1).max(100),
      type: z
        .enum(['auto', 'static', 'build', 'php', 'node', 'python'])
        .default('auto')
        .describe('auto finds it out from the files. build: made with npm, then static'),
      host: z.string().max(253).optional().describe('Own domain, if the person named one'),
      subdomain: z
        .string()
        .max(60)
        .optional()
        .describe('Name below a domain of the panel, if there is one and no own domain was named'),
      git_url: z.url().optional().describe('A public repository'),
      git_branch: z.string().max(200).default(''),
      memory_mb: z.number().int().min(64).default(1024),
      disk_mb: z.number().int().min(100).default(5120),
      owner: z.uuid().optional(),
      node: z.uuid().optional(),
    }),
    async run(i, c) {
      const domain =
        i.subdomain && !i.host ? (await get(c, '/admin/sites/options')).domains[0]?.id : undefined
      const r = await request(c, 'POST', '/admin/sites', {
        name: i.name,
        type: i.type,
        limits: { memory: i.memory_mb * 1024 ** 2, disk: i.disk_mb * 1024 ** 2, cpu: 0 },
        ...(i.host ? { address: { host: i.host } } : {}),
        ...(domain ? { address: { name: i.subdomain, domainId: domain } } : {}),
        ...(i.git_url ? { git: { url: i.git_url, branch: i.git_branch } } : {}),
        ...(i.owner ? { ownerId: i.owner } : {}),
        ...(i.node ? { nodeId: i.node } : {}),
      })
      return {
        website: r.body.id,
        page: `/servers/${r.body.id}`,
        note:
          i.subdomain && !i.host && !domain
            ? 'No domain is connected to the panel, so it has no address yet. Domains are on the page /servers/ID/domains.'
            : undefined,
        publishing: r.body.jobId ? await follow(c, r.body.jobId, 600) : undefined,
      }
    },
  }),
  create_vm: tool({
    description:
      'Creates a virtual machine, a whole Linux system of its own, and waits until it is ready. It picks node, storage and network unless they are given. The SSH keys in the account of the owner open it. Without keys it gets a random password that only the owner sees on its page. Without the right for this, look with find_actions for an add-on that offers machines.',
    changes: true,
    needs: (_, c) => (canAdmin(c.actor, 'admin.vms.manage') ? null : help.forbidden!),
    input: z.object({
      name: z.string().min(1).max(60),
      system: z.string().min(1).max(100).describe('For example "Debian 13" or "Ubuntu"'),
      cores: z.number().int().min(1).max(256).default(2),
      memory_mb: z.number().int().min(128).default(2048),
      disk_gb: z.number().int().min(1).default(20),
      packages: z.array(z.string().max(100)).max(100).default([]).describe('Installed at the first start'),
      commands: z
        .array(z.string().min(1).max(4000))
        .max(100)
        .default([])
        .describe('Run as root at the first start, after the packages'),
      owner: z.uuid().optional(),
      node: z.uuid().optional(),
    }),
    async run(i, c) {
      const d = await get(c, '/admin/vm')
      const words = i.system
        .toLowerCase()
        .split(/[^a-z0-9.]+/)
        .filter(Boolean)
      const images = d.images.filter((x: any) => x.enabled && x.kind === 'cloud')
      const image = images.find((x: any) => words.every((w) => x.name.toLowerCase().includes(w)))
      if (!image)
        throw new ToolError(
          `There is no system like that. Ready ones: ${images.map((x: any) => x.name).join(', ') || 'none. An administrator adds them on the page /admin/virtualization/images'}.`,
        )
      const disks = (node: string) =>
        d.pools.find((p: any) => p.nodeId === node && p.kinds.includes('disks'))?.id
      const host = d.hosts.find(
        (h: any) =>
          h.enabled &&
          h.online &&
          h.roles.includes('compute') &&
          (!i.node || h.nodeId === i.node) &&
          disks(h.nodeId),
      )
      if (!host)
        throw new ToolError(
          'No connected node can run virtual machines and has storage for them. That is set up on the page /admin/virtualization.',
        )
      const owner = i.owner ?? c.actor.userId
      // The keys go straight into the machine. The model sees only how many there are.
      const keys = await db.selectFrom('ssh_keys').select('public_key').where('user_id', '=', owner).execute()
      const nets = d.networks.filter((n: any) => n.nodeId === host.nodeId)
      const r = await request(c, 'POST', '/vms', {
        name: i.name,
        nodeId: host.nodeId,
        ownerId: owner,
        imageId: image.id,
        vcpus: i.cores,
        memory: i.memory_mb * 1024 ** 2,
        disks: [{ poolId: disks(host.nodeId), size: Math.max(i.disk_gb * 1024 ** 3, image.minDisk) }],
        networks: [
          nets.find((n: any) => !n.cidr.includes(':')),
          nets.find((n: any) => n.cidr.includes(':')),
        ].flatMap((n) => (n ? [{ id: n.id }] : [])),
        cloud: {
          username: image.username || 'admin',
          sshKeys: keys.map((k) => k.public_key),
          // Stored encrypted. Neither the model nor the chat ever see it.
          ...(keys.length ? {} : { password: randomToken(18) }),
          packages: i.packages,
          commands: i.commands,
        },
      })
      return {
        machine: r.body.id,
        page: `/vms/${r.body.id}`,
        system: image.name,
        username: image.username || 'admin',
        login: keys.length
          ? `${keys.length} SSH keys of the owner`
          : 'A random password. The owner sees it on the page of the machine.',
        creation: await follow(c, r.body.jobId, 600),
      }
    },
  }),

  minecraft_info: tool({
    description:
      'Everything about a Minecraft server at once: software and version, installed plugins or mods, and the guided setups with what is set up already.',
    needs: 'server.content.read',
    untrusted: 'server',
    input: z.object({ server }),
    async run(i, c) {
      const [info, content, setups] = await Promise.all(
        ['', '/content', '/setups'].map((p) => callApi(c.actor, 'GET', `${S(i.server)}/minecraft${p}`)),
      )
      return {
        info: info!.status < 400 ? info!.body : info!.body?.code,
        content: content!.status < 400 ? slim(content!.body) : content!.body?.code,
        setups:
          setups!.status < 400 ? { ...setups!.body, logos: undefined } : (setups!.body?.code ?? undefined),
      }
    },
  }),
  find_content: tool({
    description:
      'Searches plugins, mods, modpacks, datapacks and resource packs that fit this Minecraft server. Sources are `modrinth`, `hangar` and others that minecraft_info lists.',
    needs: 'server.content.read',
    untrusted: 'store',
    input: z.object({
      server,
      query: z.string().max(100),
      kind: z.enum(['plugin', 'mod', 'modpack', 'datapack', 'resourcepack']),
      source: z.string().max(30).default('modrinth'),
    }),
    async run(i, c) {
      const { server: id, ...rest } = i
      const r = await get(c, `${S(id)}/minecraft/content/search${q(rest)}`)
      return r.items.slice(0, 12).map((h: any) => ({
        source: h.source,
        projectId: h.id,
        name: h.name,
        by: h.author,
        downloads: h.downloads,
        description: String(h.description ?? '').slice(0, 200),
      }))
    },
  }),
  install_content: tool({
    description:
      'Installs or updates plugins, mods, datapacks or resource packs with everything they depend on, in versions that fit the server. Waits until it is done. The server loads them at the next start.',
    needs: 'server.content.manage',
    changes: true,
    saves: (i) => i.server,
    input: z.object({
      server,
      kind: z.enum(['plugin', 'mod', 'datapack', 'resourcepack']),
      items: z
        .array(
          z.object({
            name: z.string().max(100).describe('Only shown to the person'),
            source: z.string().max(30),
            projectId: z.string().max(100),
            versionId: z.string().max(100).optional(),
          }),
        )
        .min(1)
        .max(30),
    }),
    run: async (i, c) =>
      started(
        c,
        await request(c, 'POST', `${S(i.server)}/minecraft/content/install`, {
          kind: i.kind,
          items: i.items.map(({ name: _, ...x }) => x),
        }),
      ),
  }),
  change_minecraft_software: tool({
    description:
      'Changes the software or version of a Minecraft server, for example to `paper` or `fabric`, with a backup before. Check it first with POST /servers/{serverId}/minecraft/software/check.',
    needs: 'server.content.manage',
    changes: true,
    saves: (i) => i.server,
    input: z.object({
      server,
      software: z.string().max(30),
      version: z.string().max(40),
      build: z.string().max(40).optional(),
    }),
    async run({ server: id, ...i }, c) {
      return started(c, await request(c, 'POST', `${S(id)}/minecraft/software`, { ...i, backup: true }), 600)
    },
  }),
  minecraft_setup: tool({
    description: `Runs a tested recipe and waits until it is done. It undoes its changes if the server does not start afterwards. Prefer it over doing the same by hand. Settings of each:\n${Object.entries(
      setupSettings,
    )
      .map(([k, s]) => `- ${k}: ${shape(z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }))}`)
      .join(
        '\n',
      )}\n\`server\` sets up a whole server from a preset that minecraft_info lists (survival, friends, community, creative, hardcore, lobby), with world, plugins, ranks and properties. \`geyser\` lets Bedrock players join, \`via\` other game versions. \`velocity\` needs \`backends\`.`,
    needs: 'server.content.manage',
    changes: true,
    kind: (i) => `minecraft_setup:${i.setup}`,
    saves: (i) => i.server,
    input: z.object({
      server,
      setup: z.enum(Object.keys(setupSettings) as [string]),
      settings: z.record(z.string(), z.any()).default({}),
      backends: z.array(z.object({ id: z.uuid(), name: z.string() })).default([]),
    }),
    run: async (i, c) =>
      started(
        c,
        await request(c, 'POST', `${S(i.server)}/minecraft/setups/${i.setup}`, {
          settings: i.settings,
          backends: i.backends,
        }),
        600,
      ),
  }),
  accept_minecraft_eula: tool({
    description:
      'Asks the person to accept the EULA of Minecraft for this server. A server does not start without it. Only the person can accept, so they always see a question.',
    needs: 'server.files.write',
    changes: true,
    sensitive: true,
    input: z.object({ server }),
    async run(i, c) {
      await request(c, 'POST', `${S(i.server)}/minecraft/eula`, { accept: true })
      return 'Accepted by the person.'
    },
  }),

  propose_plan: tool({
    description:
      'Shows the person a plan with one button before you build something. They see what they get and why, and accept the EULA of Minecraft with it if one is needed. Look first, so that every item really exists and fits: you may not change the plan afterwards without asking. Write it in the language of the person.',
    changes: true,
    sensitive: true,
    input: z.object({
      title: z.string().min(1).max(80).describe('What will be there, for example "Survival for 10 friends"'),
      items: z
        .array(
          z.object({
            name: z.string().min(1).max(80).describe('For example "Paper 1.21.8" or "LuckPerms"'),
            purpose: z.string().min(1).max(200).describe('What it is good for, in plain words'),
          }),
        )
        .min(1)
        .max(20),
      steps: z.array(z.string().min(1).max(80)).min(1).max(10).describe('What you will do, in order'),
      minecraft_eula: z
        .boolean()
        .default(false)
        .describe('true if a Minecraft server will run that has no accepted EULA yet'),
    }),
    run: async () =>
      'The person read and approved this plan. Carry it out now and change nothing else. Call show_progress with its steps first.',
  }),
  show_progress: tool({
    description:
      'Shows the person a checklist. Only for changing or building something in three or more steps, never for looking things up. Call it again with all steps when one is finished, always together with the next tool. One step is active at a time. At the end all are done, or open if they did not work.',
    input: z.object({
      steps: z
        .array(z.object({ text: z.string().min(1).max(80), state: z.enum(['done', 'active', 'open']) }))
        .min(1)
        .max(12),
    }),
    run: async () => 'Shown.',
  }),
  show_server: tool({
    description:
      'Shows the person a card with state and address. Use it once at the end when something new is ready, instead of writing the address.',
    input: z.object({ server }),
    run: async (i, c) => brief(await get(c, S(i.server))),
  }),

  find_actions: tool({
    description:
      'Searches everything else the panel can do, such as backups, databases, automations, network, domains, machines, players, worlds, people, nodes, settings, tickets and add-ons. Returns operations for call_api with their fields. Search in English with the thing and the action, for example "create backup" or "vm firewall".',
    input: z.object({ query: z.string().min(2).max(200) }),
    async run(i, c) {
      const l = search(c.actor, i.query)
      if (!l.length) return 'Nothing found. Try other words.'
      return l
        .map((o, n) => {
          const b = bodies[`${o.method} ${o.path}`]
          return `${describe(o, n < 5)}${b && n < 5 ? `\n  body ${b}` : ''}`
        })
        .join('\n')
    },
  }),
  call_api: tool({
    description:
      'Runs one operation of the panel. Put real ids into the path. Sizes are bytes unless the fields say otherwise. `purpose` tells the person in their language what this does, in everyday words and without names of fields, for example "Allow a second subdomain for this server".',
    input: z.object({
      purpose: z.string().min(1).max(160),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
      path: z
        .string()
        .max(1000)
        .regex(/^\/[\w\-./~@:%+]*$/, 'starts with / and has no query'),
      query: z.record(z.string(), z.any()).optional(),
      body: z.any().optional(),
    }),
    changes(i) {
      return i.method !== 'GET' && !reading.has(`${i.method} ${templated(i.path)}`)
    },
    sensitive(i, c) {
      const p = operation(i, c)?.policy
      return (
        (!!p && 'elevated' in p && !!p.elevated) ||
        /\/minecraft\/eula$/.test(i.path) ||
        (/\/files\//.test(i.path) && /eula\.txt/i.test(JSON.stringify([i.query, i.body])))
      )
    },
    needs(i, c) {
      const o = operation(i, c)
      if (!o) {
        const like = search(c.actor, `${i.method} ${i.path.replace(/[0-9a-f-]{8,}/gi, '')}`, 4)
        return `No such operation.${like.length ? ` Similar ones:\n${like.map((x) => describe(x, true)).join('\n')}` : ' Search with find_actions.'}`
      }
      if (o.policy && 'admin' in o.policy && !canAdmin(c.actor, o.policy.admin)) return help.forbidden!
      return o.policy && 'server' in o.policy && o.policy.server !== true ? o.policy.server : null
    },
    kind: (i) => `${i.method} ${templated(i.path)}`,
    saves: (i) =>
      /^\/servers\/([0-9a-f-]{8,36})\/(?:files|startup|minecraft|git|site)(?:\/|$)/i.exec(i.path)?.[1] ??
      null,
    untrusted: 'panel',
    max: MAX_API,
    async run(i, c) {
      // The router decodes the path once more, so nothing may hide in it.
      if (/%|\.\.|\/\//.test(i.path)) throw new ToolError('Use a plain path without escapes.')
      const o = operation(i, c)
      const page = i.method === 'GET' && o?.query.some(([k]) => k === 'limit') ? { limit: 25 } : {}
      const r = await request(
        c,
        i.method,
        `${i.path}${q({ ...page, ...i.query })}`,
        i.method === 'GET' ? undefined : (i.body ?? {}),
      ).catch((e) => {
        // With the fields at hand the next try fits, without another search.
        if (o && e instanceof ToolError && /^Error 4(00|22) /.test(e.message))
          throw new ToolError(`${e.message}\n${describe(o, true)}`)
        throw e
      })
      if (r.text.includes('\0')) return 'The answer is not text.'
      if (r.body?.jobId && i.method !== 'GET')
        return { ...(scrub(r.body) as object), job: await follow(c, r.body.jobId, 20) }
      return scrub(r.body) ?? 'Done.'
    },
  }),
  read_docs: tool({
    description:
      'Searches the documentation of this panel and returns the parts that fit. Use it for questions about how something works, not to find operations.',
    input: z.object({
      query: z.string().min(2).max(200).describe('A few words in English'),
    }),
    async run(i) {
      const hits = passages(i.query)
      return hits.length ? hits.join('\n\n') : 'Nothing found. Try other words.'
    },
  }),
  recall: tool({
    description:
      'Searches what you looked up and wrote earlier in this chat and no longer see. Use it instead of looking up the same thing again, unless it may have changed since, such as a state or a console.',
    untrusted: 'earlier in this chat',
    input: z.object({
      query: z.string().min(2).max(200).describe('Names, paths or words that were in it'),
    }),
    async run(i, c) {
      const id = c.actor.assistant?.chatId
      const before = id
        ? await db
            .selectFrom('ai_actions')
            .select(['tool', 'input', 'result', 'finished_at'])
            .where('chat_id', '=', id)
            .where('status', '=', 'done')
            .where('tool', 'not in', ['recall', 'more_tools', 'show_progress'])
            .orderBy('id', 'desc')
            .limit(300)
            .execute()
        : []
      const hits = remembered(before, i.query)
      return hits.length ? hits.join('\n\n') : 'Nothing like that was seen in this chat. Look it up.'
    },
  }),
  more_tools: tool({
    description:
      'Gets special tools that are not in your list yet. `create`: list_eggs, create_server, create_website, create_vm, propose_plan. `minecraft`: plugins, mods, software, ready-made setups and the EULA. Ask for all you need at once. Tools for files, console and power come by themselves after get_server or list_servers.',
    input: z.object({ groups: z.array(z.enum(['create', 'minecraft'])).min(1) }),
    run: async () => 'You have them now.',
  }),
}

// ── Tools that only some conversations need ───────────────────────────────
// Every request describes all its tools to the model, so these come when they are wanted.
export type Group = 'server' | 'work' | 'create' | 'minecraft'
const groups: Record<Group, string[]> = {
  server: [
    'read_console',
    'list_files',
    'read_file',
    'search_files',
    'write_file',
    'edit_file',
    'delete_files',
    'power',
    'run_command',
  ],
  // To follow what was started and to show it.
  work: ['wait_for_server', 'wait_for_job', 'show_progress', 'show_server'],
  create: ['list_eggs', 'create_server', 'create_website', 'create_vm', 'propose_plan'],
  minecraft: [
    'minecraft_info',
    'find_content',
    'install_content',
    'change_minecraft_software',
    'minecraft_setup',
    'accept_minecraft_eula',
  ],
}
/** Those the model has to ask for. The others come by themselves. */
const asked: Group[] = ['create', 'minecraft']
/** What these actions asked for, used or will need next. */
export function groupsOf(
  actions: { tool: string; input: unknown; changes?: boolean }[],
  from: Group[],
): Group[] {
  const has = (g: Group): boolean =>
    from.includes(g) ||
    actions.some(
      (a) =>
        groups[g].includes(a.tool) ||
        (a.tool === 'more_tools' && !!(a.input as { groups?: string[] }).groups?.includes?.(g)),
    ) ||
    (g === 'server' &&
      (has('create') || has('minecraft') || actions.some((a) => /_servers?$/.test(a.tool)))) ||
    (g === 'work' && (has('create') || actions.some((a) => a.changes)))
  return (Object.keys(groups) as Group[]).filter(has)
}
export const specsFor = (have: Group[], past = false) =>
  allTools.filter((t) => {
    if (t.name === 'recall') return past
    if (t.name === 'more_tools') return !asked.every((g) => have.includes(g))
    const g = (Object.keys(groups) as Group[]).find((x) => groups[x].includes(t.name))
    return !g || have.includes(g)
  })

type Seen = { tool: string; input: unknown; result: string | null; finished_at: Date | null }
/** The pieces of earlier calls that fit the words best. Newer ones win, because older ones may be out of date. */
export function remembered(before: Seen[], query: string, room = 6000): string[] {
  const words = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}_.-]+/u))].filter((w) => w.length > 1)
  const PIECE = 1500
  const found = before.flatMap((a, age) => {
    // The marks are replaced by one around everything.
    const text = (a.result ?? '').replace(/<\/?untrusted-[^>]*>\n?/g, '')
    const call = JSON.stringify(a.input)
    const named = call.toLowerCase()
    const pieces: { a: Seen; call: string; text: string; n: number }[] = []
    const sent = call.length > 400 ? [call] : []
    // They overlap, so nothing is lost at a border.
    for (const whole of [text, ...sent])
      for (let at = 0; at === 0 || at < whole.length - 200; at += PIECE - 200) {
        const part = whole.slice(at, at + PIECE)
        const low = part.toLowerCase()
        const n = words.reduce((s, w) => s + (low.includes(w) ? 2 : 0) + (named.includes(w) ? 1 : 0), 0)
        if (n) pieces.push({ a, call: call.slice(0, 300), text: part, n: n - age / 1000 - at / 1e7 })
      }
    return pieces
  })
  const out: string[] = []
  for (const p of found.sort((x, y) => y.n - x.n)) {
    if (p.n < found[0]!.n * 0.5 || room < p.text.length) break
    out.push(`[${p.a.tool} ${p.call}, ${p.a.finished_at?.toISOString().slice(0, 16) ?? ''}]\n${p.text}`)
    room -= p.text.length
  }
  return out
}

// ── Documentation ─────────────────────────────────────────────────────────
let parts: { at: string; head: string; text: string }[] | null = null
/** The sections that fit the words best, few enough to be read at once. */
export function passages(query: string, room = 5000): string[] {
  parts ??= readdirSync(docs)
    .filter((f) => f.endsWith('.md'))
    .flatMap((f) => {
      const all = readFileSync(new URL(f, docs), 'utf8')
      const title = /^title: (.*)$/m.exec(all)?.[1] ?? f
      const body = all.replace(/^---[\s\S]*?\n---\n/, '')
      return body.split(/^(?=#{2,3} )/m).map((text) => {
        const name = /^#+ (.*)/.exec(text)?.[1]
        return {
          at: `${f.slice(0, -3)}${name ? ` › ${name}` : ''}`,
          head: `${title} ${name ?? ''}`.toLowerCase(),
          text: text.trim(),
        }
      })
    })
    .filter((p) => p.text)
  const words = [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 2),
    ),
  ].map((w) => (w.length > 4 ? w.replace(/(es|s|ing)$/, '') : w))
  // Words that are everywhere say little.
  const weigh = new Map(
    words.map((w) => {
      const n = parts!.filter((p) => p.head.includes(w) || p.text.toLowerCase().includes(w)).length
      return [w, Math.log((parts!.length + 1) / (n + 1))]
    }),
  )
  const found = parts
    .map((p) => {
      const text = p.text.toLowerCase()
      const n = words.reduce(
        (sum, w) => sum + weigh.get(w)! * ((p.head.includes(w) ? 2 : 0) + (text.includes(w) ? 1 : 0)),
        0,
      )
      return { p, n }
    })
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
  const out: string[] = []
  for (const { p, n } of found.slice(0, 4)) {
    if (n < found[0]!.n * 0.5 || room < 300) break
    const text = p.text.slice(0, Math.min(room, 3000))
    out.push(`[${p.at}]\n${text}${text.length < p.text.length ? '\n[cut]' : ''}`)
    room -= text.length
  }
  return out
}
/** Ids in a path become placeholders. Good enough to name a kind of operation. */
function templated(p: string) {
  const names: Record<string, string> = {
    servers: 'serverId',
    vms: 'vmId',
    images: 'imageId',
    migrations: 'migrationId',
    nodes: 'nodeId',
    clusters: 'clusterId',
  }
  const parts = p.split('/')
  return parts
    .map((x, i) => (/^([0-9a-f]{8}|[0-9a-f-]{36})$/i.test(x) ? `{${names[parts[i - 1]!] ?? 'id'}}` : x))
    .join('/')
}
const slim = (b: any) => ({
  folder: b.folder,
  kind: b.kind,
  sources: b.sources,
  items: b.items?.map((x: any) => ({
    path: x.path,
    name: x.name,
    version: x.version,
    enabled: x.enabled,
    projectId: x.projectId,
    source: x.source,
  })),
})
/** Waits until nothing moves any more: running, stopped or crashed. */
async function settle(c: Ctx, id: string, up: boolean, seconds: number) {
  const until = Date.now() + seconds * 1000
  let status = ''
  // The node needs a moment to report the first change.
  await sleep(1500, c.signal)
  for (;;) {
    status = (await get(c, S(id))).status
    const moving = ['starting', 'stopping', 'installing', 'transferring'].includes(status)
    if (
      (!moving && (!up || status !== 'offline' || Date.now() > until - seconds * 1000 + 6000)) ||
      Date.now() > until ||
      c.signal.aborted
    )
      break
    await sleep(1000, c.signal)
  }
  const access = await serverAccess(c.actor, id)
  const log = access?.permissions.has('server.console.read')
    ? (await lines(c, id, status === 'running' ? 25 : 80).catch(() => [])).map(plain).join('\n')
    : ''
  return `State: ${status}\n${log}`
}

/** Without the rules that the panel checks anyway: they are sent with every request and hardly help a model. */
function lean(s: any): Record<string, unknown> {
  const { properties, items, $schema, pattern, minLength, minItems, propertyNames, ...rest } = s
  for (const k of ['maxLength', 'maximum', 'maxItems']) if (rest[k] >= 1000) delete rest[k]
  if (rest.minimum === 1 || rest.minimum === 0) delete rest.minimum
  if (rest.additionalProperties === false || !Object.keys(rest.additionalProperties ?? {}).length)
    delete rest.additionalProperties
  if (rest.default === '' || rest.default === false) delete rest.default
  return {
    ...rest,
    ...(items ? { items: lean(items) } : {}),
    ...(properties
      ? {
          properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, lean(v)])),
        }
      : {}),
  }
}
export const allTools = Object.entries(tools).map(([name, t]) => {
  const parameters = lean(z.toJSONSchema(t.input, { io: 'input', unrepresentable: 'any' }))
  return { name, description: t.description, parameters }
})

/**
 * Lists of similar things as a table: names of fields once, and what all rows share only once. Empty fields are left out.
 * That needs less than half of the tokens.
 */
export function compact(v: any): any {
  if (Array.isArray(v)) {
    const rows = v.filter((x) => x && typeof x === 'object' && !Array.isArray(x))
    if (v.length < 3 || rows.length !== v.length) return v.map(compact)
    const keys = [...new Set(rows.flatMap((x) => Object.keys(x)))].filter((k) =>
      rows.some((x) => x[k] !== undefined && x[k] !== null),
    )
    const same: Record<string, unknown> = {}
    const columns = keys.filter((k) => {
      const first = JSON.stringify(rows[0][k])
      if (first === undefined || rows.some((x) => JSON.stringify(x[k]) !== first)) return true
      same[k] = rows[0][k]
      return false
    })
    return {
      count: rows.length,
      ...(Object.keys(same).length ? { sameForAll: compact(same) } : {}),
      columns,
      rows: rows.map((x) => columns.map((k) => compact(x[k] ?? null))),
    }
  }
  if (!v || typeof v !== 'object' || v instanceof Date) return v
  // Lists go last, so that nothing else is lost when a long one is cut.
  const all = Object.entries(v)
  const list = (x: unknown) => Array.isArray(x) && x.length > 2
  return Object.fromEntries(
    [...all.filter(([, x]) => !list(x)), ...all.filter(([, x]) => list(x))].map(([k, x]) => [k, compact(x)]),
  )
}
/** Text for the model. Everything that people outside may have written gets a mark it cannot close itself. */
export function wrap(out: unknown, untrusted?: string, max = MAX, mark = randomToken(6)) {
  let text = typeof out === 'string' ? out : JSON.stringify(compact(out))
  if (text.length > max)
    text = `${text.slice(0, max)}\n[cut, ${text.length} characters in total: ask for less, for example with a search, a filter or a smaller limit]`
  if (!untrusted) return text
  return `<untrusted-${mark} source="${untrusted}">\n${text}\n</untrusted-${mark}>`
}
/** Null when this person could do it, otherwise the reason for the model. */
export async function refused(t: Tool, i: any, c: Ctx): Promise<string | null> {
  const n = typeof t.needs === 'function' ? t.needs(i, c) : t.needs
  if (!n) return null
  if (!/^server\.[a-z.]+$/.test(n)) return n
  const id = i.server ?? /^\/servers\/([0-9a-f-]+)/i.exec(i.path ?? '')?.[1]
  if (!id) return null
  const a = await serverAccess(c.actor, id)
  if (!a) return help.not_found!
  return a.permissions.has(n as ServerPermission) ? null : `${help.forbidden} (${n})`
}
/** What the model needs to know about the open server in nearly every conversation, so it does not have to ask. */
export async function facts(actor: Actor, id: string): Promise<string | undefined> {
  const r = await callApi(actor, 'GET', S(id))
  if (r.status >= 400) return undefined
  const { usage: _, ...b } = brief(r.body)
  return JSON.stringify({ ...b, memory_mb: Math.round((r.body.limits?.memory ?? 0) / 1024 ** 2) }).slice(
    0,
    600,
  )
}
/** Whether this works only because of the administrator role, and not with the own rights of the person. */
export async function needsRole(t: Tool, i: any, actor: Actor): Promise<boolean> {
  if (!actor.grants.length) return false
  const plain = { ...actor, grants: [] }
  if (await refused(t, i, { actor: plain, signal: new AbortController().signal })) return true
  const [, kind, place] = /^\/(servers|vms)\/([0-9a-f]{8}[0-9a-f-]*)/i.exec(i.path ?? '') ?? []
  if (kind === 'vms') return !(await isOwn(actor, { vm: place! }))
  const server = i.server ?? place
  return !!server && !(await isOwn(actor, { server }))
}
/** A server, website or machine that belongs to this person or is shared with them. */
export async function isOwn(actor: Actor, at: { server?: string | null; vm?: string | null }) {
  if (at.server) return !!(await serverAccess({ ...actor, grants: [] }, at.server))
  if (!at.vm || !/^[0-9a-f-]{36}$/i.test(at.vm)) return false
  const v = await db.selectFrom('vms').select('owner_id').where('id', '=', at.vm).executeTakeFirst()
  return v?.owner_id === actor.userId
}
export const adminRights = (a: Actor) => allAdminPermissions.filter((p) => canAdmin(a, p))

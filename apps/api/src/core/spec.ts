import { crashPolicy, featureLimits, type ImageSpec, type ServerLimits, serverLimits } from '@airlink/schemas'
import { sql } from 'kysely'
import { type Db, db } from '../db/index.ts'
import type { ServerSpec } from '../gen/airlink/node/v1/node_pb.ts'

export interface Resolved {
  server: any
  image: ImageSpec
  limits: ServerLimits
  variables: Record<string, string>
  ports: { ip: string; port: number; primary: boolean; alias: string | null }[]
  /** True when the node reaches the internet through another node or the panel. Its public address is not its own. */
  tunneled: boolean
}
export async function resolveServer(id: string, trx: Db = db): Promise<Resolved> {
  const s = await trx
    .selectFrom('servers')
    .innerJoin('image_versions as iv', 'iv.id', 'servers.image_version_id')
    .innerJoin('nodes', 'nodes.id', 'servers.node_id')
    .innerJoin('users', 'users.id', 'servers.owner_id')
    .leftJoin('vm_pools', 'vm_pools.id', 'servers.pool_id')
    .selectAll('servers')
    .select('vm_pools.mount as storage')
    .select([
      'iv.normalized',
      'nodes.name as node_name',
      'users.timezone as owner_timezone',
      sql<boolean>`exists (select 1 from node_tunnels t where t.node_id = servers.node_id and (t.via_panel or t.gateway_node_id is not null))`.as(
        'tunneled',
      ),
    ])
    .where('servers.id', '=', id)
    .executeTakeFirstOrThrow()
  const image = s.normalized as unknown as ImageSpec
  const stored = Object.fromEntries(
    (
      await trx.selectFrom('server_variables').select(['key', 'value']).where('server_id', '=', id).execute()
    ).map((v) => [v.key, v.value]),
  )
  const ports = (
    await trx
      .selectFrom('allocations')
      .select(['ip', 'port', 'is_primary', 'alias'])
      .where('server_id', '=', id)
      .orderBy('is_primary', 'desc')
      .orderBy('port')
      .execute()
  ).map((p) => ({ ip: p.ip.split('/')[0]!, port: p.port, primary: p.is_primary, alias: p.alias }))
  return {
    server: s,
    image,
    limits: serverLimits.parse(s.limits),
    ports,
    tunneled: !!s.tunneled,
    variables: Object.fromEntries(image.variables.map((v) => [v.key, stored[v.key] ?? v.default])),
  }
}

export function environment(r: Resolved): Record<string, string> {
  const primary = r.ports.find((p) => p.primary)
  return {
    ...r.variables,
    TZ: r.server.owner_timezone,
    STARTUP: r.server.startup,
    SERVER_MEMORY: String(Math.floor(r.limits.memory / 1_048_576)),
    SERVER_IP: r.tunneled ? '0.0.0.0' : (primary?.ip ?? '0.0.0.0'),
    SERVER_PORT: String(primary?.port ?? 0),
    P_SERVER_UUID: r.server.id,
    P_SERVER_LOCATION: r.server.node_name,
    P_SERVER_ALLOCATION_LIMIT: String(featureLimits.parse(r.server.feature_limits).allocations),
  }
}
/** Placeholders used in config file templates. Covers the Pterodactyl and Pelican spellings. */
export function placeholder(r: Resolved, env: Record<string, string>, path: string): string | null {
  const primary = r.ports.find((p) => p.primary)
  const e = /^(?:server\.build\.env|server\.environment|env)\.(\w+)$/.exec(path)
  if (e) return env[e[1]!] ?? ''
  if (/^\w+$/.test(path)) return env[path] ?? null
  switch (path) {
    case 'server.build.default.port':
    case 'server.allocations.default.port':
      return String(primary?.port ?? 0)
    // Inside the container the server listens on every interface; Docker binds the public address.
    case 'server.build.default.ip':
    case 'server.allocations.default.ip':
      return '0.0.0.0'
    case 'server.build.memory':
    case 'server.build.memory_limit':
    case 'server.build.limits.memory':
      return env.SERVER_MEMORY!
    case 'config.docker.interface':
    case 'config.docker.network.interface':
      return '{{node.gateway}}'
    case 'server.uuid':
      return r.server.id
    case 'server.name':
      return r.server.name
    case 'node.gateway':
      return '{{node.gateway}}'
  }
  return null
}
export const fill = (text: string, r: Resolved, env: Record<string, string>) =>
  text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, p) => placeholder(r, env, p) ?? m)
/** The command as the container's shell will see it. Values users may not see are masked. */
export function previewStartup(r: Resolved, startup = r.server.startup as string, showHidden = false) {
  const env = environment(r)
  const hidden = new Set(r.image.variables.filter((v) => !v.viewable).map((v) => v.key))
  return startup.replace(/\{\{\s*([\w.]+)\s*\}\}|\$\{(\w+)\}/g, (m, a, b) => {
    const k = (a ?? b).replace(/^(server\.build\.env|env)\./, '')
    return hidden.has(k) && !showHidden ? '[hidden]' : (env[k] ?? m)
  })
}

const hooks: ((id: string, spec: SpecInit) => Promise<void>)[] = []
/** Lets modules such as mounts, firewall and automations contribute to what a node receives. */
export const extendSpec = (fn: (id: string, spec: SpecInit) => Promise<void>) => void hooks.push(fn)
type SpecInit = Partial<
  Omit<
    ServerSpec,
    | '$typeName'
    | '$unknown'
    | 'limits'
    | 'ports'
    | 'mounts'
    | 'configFiles'
    | 'firewall'
    | 'crash'
    | 'backupHooks'
  >
> & { id: string; ports: any[]; mounts: any[]; firewall: any[]; consolePatterns: string[]; [k: string]: any }

export async function buildSpec(id: string): Promise<SpecInit> {
  const r = await resolveServer(id)
  const env = environment(r)
  const { limits: l, image } = r
  const c = crashPolicy.parse(r.server.crash_policy)
  const fillJson = (v: any): any =>
    typeof v === 'string'
      ? fill(v, r, env)
      : Array.isArray(v)
        ? v.map(fillJson)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillJson(x)]))
          : v
  const spec: SpecInit = {
    id,
    generation: BigInt(r.server.generation),
    image: r.server.docker_image,
    startup: r.server.startup,
    env,
    limits: {
      memoryBytes: BigInt(l.memory),
      swapBytes: BigInt(l.swap),
      cpuPercent: l.cpu,
      diskBytes: BigInt(l.disk),
      ioWeight: l.io,
      pids: l.pids,
      // The panel stores bytes, the node wants bits.
      networkBps: BigInt(l.network) * 8n,
      cpuset: l.cpuset,
      oomKillDisabled: !l.oomKill,
    },
    ports: r.ports.flatMap((p) =>
      ['tcp', 'udp'].map((protocol) => ({
        // A tunneled node does not own its public address: Docker must bind locally, the tunnel forwards the ports.
        ip: r.tunneled ? '0.0.0.0' : p.ip,
        port: p.port,
        protocol,
        primary: p.primary,
      })),
    ),
    mounts: [],
    firewall: [],
    consolePatterns: [],
    stopCommand: image.stop.type === 'command' ? image.stop.value : '',
    stopSignal: image.stop.type === 'signal' ? image.stop.value : '',
    donePatterns: image.done,
    stripAnsi: image.stripAnsi,
    configFiles: image.configs.map((f) => ({
      path: f.file,
      parser: f.parser,
      edits: f.edits.map((e) => ({
        match: e.match.replace(/^regex:/, ''),
        regex: e.match.startsWith('regex:'),
        valueJson: JSON.stringify(fillJson(e.value)),
        onlyIf: e.onlyIf ?? '',
      })),
    })),
    fileDenylist: image.fileDenylist,
    suspended: !!r.server.suspended_at,
    crash: {
      restart: c.restart,
      maxRestarts: c.maxRestarts,
      windowSeconds: c.windowSeconds,
      cleanExitIsCrash: c.cleanExitIsCrash,
    },
    playerQuery: image.query === 'none' ? '' : image.query,
    backupHooks: image.backupHooks
      ? {
          before: image.backupHooks.before,
          waitFor: image.backupHooks.waitFor,
          after: image.backupHooks.after,
        }
      : undefined,
    sleepWhenEmpty: !!r.server.features?.sleep,
    sleepAfterMinutes: r.server.features?.sleepMinutes ?? 10,
    storage: r.server.storage ?? '',
  }
  for (const h of hooks) await h(id, spec)
  return spec
}

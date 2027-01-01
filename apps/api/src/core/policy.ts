import {
  type AdminPermission,
  allPermissions,
  allServerPermissions,
  type Permission,
  type ServerPermission,
  withoutPermissions,
} from '@airlink/schemas'
import { type ExpressionBuilder, sql } from 'kysely'
import { type DB, db } from '../db/index.ts'
import { ApiError, forbidden, notFound } from './errors.ts'

export type ScopeType = 'all' | 'node' | 'location' | 'server'
export interface Grant {
  permissions: ReadonlySet<Permission>
  scopeType: ScopeType
  scopeId: string | null
}
export interface Actor {
  type: 'user' | 'apikey' | 'automation' | 'system' | 'plugin'
  userId: string
  username: string
  locale: string
  sessionId: string | null
  apiKeyId: string | null
  impersonatorId: string | null
  /** Null means no restriction beyond the user's own rights. */
  scopes: ReadonlySet<string> | null
  grants: Grant[]
  elevated: boolean
  ip: string | null
  mcp?: boolean
  /** Set while the assistant works for this person. With `only` it changes nothing but that server. */
  assistant?: { chatId: string; only?: string }
}

export async function loadGrants(userId: string): Promise<Grant[]> {
  const rows = await db
    .selectFrom('user_roles')
    .innerJoin('roles', 'roles.id', 'user_roles.role_id')
    .select(['permissions', 'is_system', 'scope_type', 'scope_id'])
    .where('user_id', '=', userId)
    .execute()
  return rows.map((r) => ({
    permissions: new Set(r.is_system ? allPermissions : (r.permissions as Permission[])),
    scopeType: r.scope_type as ScopeType,
    scopeId: r.scope_id,
  }))
}

const inScopes = (a: Actor, p: string) => a.scopes === null || a.scopes.has(p)
export const isAdmin = (a: Actor) =>
  a.grants.some((g) => [...g.permissions].some((p) => p.startsWith('admin.')))
export const isFullAdmin = (a: Actor) =>
  a.scopes === null &&
  a.grants.some((g) => g.scopeType === 'all' && g.permissions.size === allPermissions.length)

export interface Where {
  nodeId?: string | null
  locationId?: string | null
  serverId?: string | null
}
/** `where` omitted: does the actor hold this permission anywhere? Handlers must then filter with a scope function. */
export function canAdmin(a: Actor, p: Permission, where?: Where): boolean {
  if (!inScopes(a, p)) return false
  return a.grants.some((g) => {
    if (!g.permissions.has(p)) return false
    if (g.scopeType === 'all' || !where) return true
    return (
      g.scopeId === { node: where.nodeId, location: where.locationId, server: where.serverId }[g.scopeType]
    )
  })
}
export function requireAdmin(a: Actor, p: AdminPermission, where?: Where) {
  if (!canAdmin(a, p, where)) throw forbidden(p)
}

export type ServerRow = Awaited<ReturnType<typeof loadServer>> & {}
export async function loadServer(idOrShort: string) {
  const byId = /^[0-9a-f-]{36}$/i.test(idOrShort)
  return db
    .selectFrom('servers')
    .innerJoin('nodes', 'nodes.id', 'servers.node_id')
    .selectAll('servers')
    .select(['nodes.location_id'])
    .where(byId ? 'servers.id' : 'servers.short_id', '=', idOrShort)
    .where('servers.deleted_at', 'is', null)
    .executeTakeFirst()
}
export interface ServerAccess {
  server: ServerRow
  permissions: ReadonlySet<ServerPermission>
  via: 'owner' | 'role' | 'subuser' | 'support'
}

export async function serverAccess(a: Actor, idOrShort: string): Promise<ServerAccess | null> {
  const server = await loadServer(idOrShort)
  if (!server) return null
  const perms = new Set<ServerPermission>()
  let via: ServerAccess['via'] | null = null
  const where = { nodeId: server.node_id, locationId: server.location_id, serverId: server.id }
  for (const p of allServerPermissions)
    if (canAdmin(a, p, where)) {
      perms.add(p)
      via = 'role'
    }
  if (!via && canAdmin(a, 'admin.servers.read', where)) via = 'role'
  const suspended = server.suspended_at !== null
  const locked = (server.feature_limits as { locked?: string[] } | null)?.locked
  const gone = locked?.length ? withoutPermissions(locked) : null
  const give = (list: readonly string[]) => {
    if (!suspended) for (const p of list) if (!gone?.has(p)) perms.add(p as ServerPermission)
  }
  if (server.owner_id === a.userId) {
    via = 'owner'
    give(allServerPermissions)
  } else {
    const extra = await db
      .selectFrom('subusers')
      .select('permissions')
      .where('server_id', '=', server.id)
      .where('user_id', '=', a.userId)
      .where((e) => e.or([e('expires_at', 'is', null), e('expires_at', '>', sql<Date>`now()`)]))
      .executeTakeFirst()
    if (extra) {
      via ??= 'subuser'
      give(extra.permissions)
    }
    for (const g of await supportGrants(a.userId, server.id)) {
      via ??= 'support'
      give(g)
    }
  }
  if (!via) return null
  if (a.scopes) for (const p of perms) if (!a.scopes.has(p)) perms.delete(p)
  return { server, permissions: perms, via }
}
/** Replaced by the tickets module, which owns support grants. */
let supportGrants: (userId: string, serverId: string) => Promise<string[][]> = async () => []
export const setSupportGrantLookup = (fn: typeof supportGrants) => {
  supportGrants = fn
}

/** Replaced by the assistant, which stays away from servers where it is switched off. */
let assistantGate: (
  server: { id: string; node_id: string; image_version_id: string | null },
  permissions: ReadonlySet<ServerPermission> | null,
) => Promise<void> = async () => {}
export const setAssistantGate = (fn: typeof assistantGate) => {
  assistantGate = fn
}
export const askAssistantGate: typeof assistantGate = (s, p) => assistantGate(s, p)

export async function requireServer(a: Actor, id: string, p?: ServerPermission): Promise<ServerAccess> {
  const access = await serverAccess(a, id)
  if (!access) throw notFound('server')
  if (a.assistant) await assistantGate(access.server, access.permissions)
  if (p && !access.permissions.has(p)) {
    if (access.server.suspended_at && access.via !== 'role')
      throw new ApiError(403, 'server_suspended', { reason: access.server.suspend_reason })
    throw forbidden(p)
  }
  return access
}

/** SQL predicate for servers the actor may see. `mine` ignores admin roles. */
export function serverScope(a: Actor, mine: boolean) {
  return (eb: ExpressionBuilder<DB, 'servers' | 'nodes'>) => {
    const own = [
      eb('servers.owner_id', '=', a.userId),
      eb.exists(
        eb
          .selectFrom('subusers')
          .select('subusers.id')
          .whereRef('subusers.server_id', '=', 'servers.id')
          .where('subusers.user_id', '=', a.userId)
          .where((e) =>
            e.or([e('subusers.expires_at', 'is', null), e('subusers.expires_at', '>', sql<Date>`now()`)]),
          ),
      ),
    ]
    if (mine) return eb.or(own)
    const admin = !inScopes(a, 'admin.servers.read')
      ? []
      : a.grants
          .filter((g) => g.permissions.has('admin.servers.read'))
          .map((g) =>
            g.scopeType === 'all'
              ? eb.val(true)
              : eb(
                  g.scopeType === 'node'
                    ? 'servers.node_id'
                    : g.scopeType === 'location'
                      ? 'nodes.location_id'
                      : 'servers.id',
                  '=',
                  g.scopeId!,
                ),
          )
    return eb.or([...own, ...admin])
  }
}
/** Nodes the actor may see with permission `p`. */
export function nodeScope(a: Actor, p: AdminPermission) {
  return (eb: ExpressionBuilder<DB, 'nodes'>) => {
    const g = !inScopes(a, p) ? [] : a.grants.filter((x) => x.permissions.has(p))
    if (g.some((x) => x.scopeType === 'all')) return eb.val(true)
    return eb.or([
      eb.val(false),
      ...g
        .filter((x) => x.scopeType !== 'server')
        .map((x) => eb(x.scopeType === 'node' ? 'nodes.id' : 'nodes.location_id', '=', x.scopeId!)),
    ])
  }
}
/** Nobody can hand out a permission they do not hold themselves. */
export function assertGrantable(held: (p: Permission) => boolean, wanted: readonly string[]) {
  const missing = wanted.filter((p) => !held(p as Permission))
  if (missing.length) throw new ApiError(403, 'cannot_grant', { permissions: missing })
}

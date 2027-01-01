import { assistantMayCall, type Policy, routes } from '../core/http.ts'
import { getApp } from '../core/internal.ts'
import { type Actor, canAdmin } from '../core/policy.ts'
import * as plugins from '../plugins/manager.ts'

/** Everything the panel can do, as the assistant sees it: the description of the API and the routes of plugins. */
export interface Operation {
  method: string
  /** With placeholders, without `/api/v1`. */
  path: string
  summary: string
  words: string
  policy: Policy | null
  query: [string, any, boolean][]
  body: any
  plugin?: string
}
let known: { from: object; list: Operation[] } | null = null
const prefix = '/api/v1'
/** Words that people use for the same thing. */
const alike: Record<string, string> = {
  egg: 'image',
  eggs: 'image',
  addon: 'extension plugin',
  addons: 'extension plugin',
  mod: 'content',
  mods: 'content',
  website: 'site',
  websites: 'site',
  kvm: 'vm',
  machine: 'vm',
  schedule: 'automation',
  cron: 'automation',
  subuser: 'user',
  port: 'allocation forward',
  ports: 'allocation forward',
  dns: 'domain address',
  subdomain: 'address domain',
  java: 'startup',
  ram: 'build limits memory',
  motd: 'motd',
  delete: 'remove',
  remove: 'delete',
}

function builtin(): Operation[] {
  const doc = (getApp() as any).swagger() as { paths: Record<string, Record<string, any>> }
  if (known?.from === doc.paths) return known.list
  const policies = new Map(routes.map((r) => [`${r.method} ${r.url}`, r.policy]))
  const list: Operation[] = []
  for (const [path, methods] of Object.entries(doc.paths))
    for (const [m, o] of Object.entries(methods)) {
      const method = m.toUpperCase()
      const url = path.replace(/\{(\w+)\}/g, ':$1')
      const policy = policies.get(`${method} ${url}`) ?? null
      if (!path.startsWith(`${prefix}/`) || !policy || !assistantMayCall(method, url, policy)) continue
      const short = path.slice(prefix.length)
      list.push({
        method,
        path: short,
        summary: o.summary ?? '',
        words: `${short} ${o.summary ?? ''} ${(o.tags ?? []).join(' ')}`.toLowerCase(),
        policy,
        query: (o.parameters ?? [])
          .filter((p: any) => p.in === 'query')
          .map((p: any) => [p.name, p.schema, !!p.required]),
        body: o.requestBody?.content?.['application/json']?.schema ?? null,
      })
    }
  known = { from: doc.paths, list }
  return list
}
function extra(actor: Actor): Operation[] {
  return plugins.described().flatMap((p) =>
    p.routes
      .filter((r) => r.access !== 'admin' || canAdmin(actor, 'admin.extensions.manage'))
      .map((r) => {
        const path = `/plugins/${p.id}/${r.path.replace(/^\//, '')}`.replace(/:(\w+)/g, '{$1}')
        return {
          method: r.method,
          path,
          summary: r.summary || `Route of the add-on ${p.name}`,
          words:
            `${path} ${p.name} ${p.description} ${r.summary ?? ''} plugin extension add-on`.toLowerCase(),
          policy: null,
          query: [],
          body: r.input ?? null,
          plugin: p.name,
        }
      }),
  )
}
const open = (a: Actor, o: Operation) => !o.policy || !('admin' in o.policy) || canAdmin(a, o.policy.admin)

/** The operations that fit the words best, without those this person may not use anyway. */
export function search(actor: Actor, query: string, limit = 10) {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
  const score = (o: Operation) => {
    let n = 0
    for (const w of words) {
      const stem = w.length > 4 ? w.replace(/(es|s|ing)$/, '') : w
      if (o.words.includes(stem)) n += 3
      else if (alike[w]?.split(' ').some((x) => o.words.includes(x))) n += 2
    }
    // Short paths are usually the main operation of an area.
    return n ? n - o.path.split('/').length * 0.15 : 0
  }
  return (
    [...builtin(), ...extra(actor)]
      .filter((o) => open(actor, o))
      .map((o) => ({ o, n: score(o) }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n)
      // What fits much worse than the best only costs tokens.
      .filter((x, _, all) => x.n >= all[0]!.n * 0.6)
      .slice(0, limit)
      .map((x) => x.o)
  )
}
/** Operations that are needed often. Who knows them does not have to search. */
export function common(actor: Actor, servers: boolean): string {
  const paths = [
    '/admin/audit',
    '/admin/settings',
    '/admin/extensions',
    '/admin/nodes',
    '/admin/users',
    '/admin/alerts',
    '/admin/vm',
    '/jobs',
    '/vms',
    '/servers/{serverId}/activity',
    '/servers/{serverId}/automations',
    '/servers/{serverId}/backups',
    '/servers/{serverId}/network',
    '/servers/{serverId}/users',
    '/servers/{serverId}/metrics',
  ]
  const all = builtin()
  return paths
    .filter((p) => servers || !p.startsWith('/servers/'))
    .flatMap((p) => all.find((o) => o.method === 'GET' && o.path === p && open(actor, o)) ?? [])
    .map(
      (o) => `- ${o.path}${o.query.length ? ` {${o.query.map(([k]) => k).join(', ')}}` : ''}: ${o.summary}`,
    )
    .join('\n')
}
/** The operation behind a real path. Fixed parts win over placeholders, as in the router. */
export function find(actor: Actor, method: string, path: string): Operation | null {
  const want = path.split('/')
  let best: { o: Operation; n: number } | null = null
  for (const o of [...builtin(), ...extra(actor)]) {
    if (o.method !== method) continue
    const have = o.path.split('/')
    if (have.length !== want.length) continue
    let n = 0
    if (!have.every((h, i) => (h.startsWith('{') ? want[i] !== '' : h === want[i] && ++n))) continue
    if (!best || n > best.n) best = { o, n }
  }
  return best?.o ?? null
}

/** A schema in the short form of TypeScript, which models read well and which needs few tokens. */
export function shape(s: any, depth = 0): string {
  if (!s || typeof s !== 'object') return 'any'
  if (s.const !== undefined) return JSON.stringify(s.const)
  if (s.enum)
    return s.enum
      .slice(0, 60)
      .map((x: unknown) => JSON.stringify(x))
      .join(' | ')
  const many = s.anyOf ?? s.oneOf
  if (many) return [...new Set(many.map((x: any) => shape(x, depth)))].join(' | ')
  if (s.allOf) return s.allOf.map((x: any) => shape(x, depth)).join(' & ')
  const type = Array.isArray(s.type) ? s.type[0] : s.type
  if (type === 'array') {
    const inner = shape(s.items, depth)
    return /[|&]/.test(inner) ? `(${inner})[]` : `${inner}[]`
  }
  if (type === 'object' || s.properties) {
    if (depth > 4) return 'object'
    const p = Object.entries(s.properties ?? {})
    if (!p.length)
      return typeof s.additionalProperties === 'object'
        ? `{[key: string]: ${shape(s.additionalProperties, depth + 1)}}`
        : 'object'
    return `{${p
      .map(([k, v]: [string, any]) => {
        const note = [
          v.description,
          v.default !== undefined && typeof v.default !== 'object'
            ? `default ${JSON.stringify(v.default)}`
            : '',
          v.maximum !== undefined && Math.abs(v.maximum) < 1e12 ? `max ${v.maximum}` : '',
        ].filter(Boolean)
        const must = s.required?.includes(k) && v.default === undefined
        return `${k}${must ? '' : '?'}: ${shape(v, depth + 1)}${note.length ? ` /* ${note.join(', ')} */` : ''}`
      })
      .join('; ')}}`
  }
  if (type === 'string') return s.format === 'uuid' ? 'uuid' : 'string'
  return type === 'integer' ? 'int' : (type ?? 'any')
}
export const describe = (o: Operation, full: boolean) => {
  const q = o.query.map(([k, v, must]) => `${k}${must ? '' : '?'}: ${shape(v)}`).join('; ')
  return [
    `${o.method} ${o.path}: ${o.summary}`,
    full && q ? `  query {${q}}` : '',
    full && o.body ? `  body ${shape(o.body).slice(0, 2500)}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

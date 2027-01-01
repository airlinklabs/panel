import type { PluginRequest } from '@airlink/plugin-sdk'
import { bad, entries, type Host, lane, MiB, percent, renewal, simple, strings } from './host.ts'
import { isMiner, type Process } from './programs.ts'
import {
  type AdminSites,
  type MySite,
  type SiteConfig,
  type SiteInfo,
  siteDefaults,
  siteFeatures,
  siteRanges,
  siteTypes,
  usualPerDay,
} from './shared.ts'

interface Row {
  server_id: string
  user_id: string
  username: string
  name: string
  node_id: string
  memory: string
  blocked: boolean
  expired: boolean
  renewed_at: Date
  created_at: Date
}
interface Options {
  domains: { id: string; name: string }[]
  database: boolean
}
/** Free websites. They stay online, so they book their memory for good and have no queue. */
export async function sites(h: Host) {
  const { ctx, q, no } = h
  /** One after the other, so nobody gets more than the node has. */
  const alone = lane()
  const stored = await ctx.kv.get<Partial<SiteConfig>>('sites')
  let config: SiteConfig = { ...siteDefaults, perDay: usualPerDay(stored), ...stored }
  if (h.fresh && !config.off.includes('assistant')) {
    config.off = [...config.off, 'assistant']
    await ctx.kv.set('sites', config)
  }
  const time = renewal(h, 'sites', 'server_id')
  const row = async (id: string) =>
    (await q<Row>('select * from sites where server_id = $1 and not trashed', [id]))[0]
  const mine = (user: string) =>
    q<Row>('select * from sites where user_id = $1 and not trashed order by created_at, server_id', [user])
  const own = async (req: PluginRequest) =>
    (await mine(req.user!.id)).find((r) => r.server_id === String(req.params.id))
  let options: { at: number; v: Options } | null = null
  const choices = async () => {
    if (!options || Date.now() - options.at > 30_000)
      options = { at: Date.now(), v: await ctx.api<Options>('GET', '/admin/sites/options') }
    return options.v
  }

  const nodes = async () => {
    const booked = new Map(
      (
        await q<{ node_id: string; sum: string }>(
          'select node_id, sum(memory) from sites where not trashed group by 1',
        )
      ).map((x) => [x.node_id, Number(x.sum)]),
    )
    return (await ctx.api<any[]>('GET', '/admin/nodes')).map((n) => {
      const memory: number = n.limits.memory || n.info?.memoryTotal || 0
      const share = (memory * (config.nodes ? (config.nodes[n.id] ?? 0) : config.share)) / 100
      return {
        id: n.id as string,
        name: n.name as string,
        online: n.status === 'online' && !n.maintenance,
        memory,
        share,
        booked: booked.get(n.id) ?? 0,
      }
    })
  }
  const total = async () =>
    (await q<{ n: number }>('select count(*)::int n from sites where not trashed'))[0]!.n
  /** How many more fit. */
  const room = async () => {
    const fit = (await nodes())
      .filter((n) => n.online)
      .reduce((a, n) => a + Math.max(0, Math.floor((n.share - n.booked) / (config.memory * MiB))), 0)
    return config.max ? Math.max(0, Math.min(fit, config.max - (await total()))) : fit
  }
  const domain = async () => (await choices()).domains.find((d) => d.id === config.domainId) ?? null
  const info = async (): Promise<SiteInfo | null> => {
    if (!config.open || !config.types.length) return null
    const free = await room()
    return {
      open: free > 0,
      memory: config.memory * MiB,
      disk: config.disk * MiB,
      cpu: config.cpu,
      databases: config.databases,
      domains: config.domains,
      types: config.types,
      domain: config.domains ? ((await domain())?.name ?? null) : null,
      git: !config.off.includes('git'),
      perUser: config.perUser,
      days: config.days,
      free,
    }
  }
  const limits = () => ({
    memory: config.memory * MiB,
    disk: config.disk * MiB,
    cpu: config.cpu,
    swap: 0,
  })
  const rules = () => ({
    siteTypes: config.types,
    locked: Object.entries(siteFeatures)
      .filter(([k]) => config.off.includes(k) && (k !== 'assistant' || h.assistant))
      .map(([, right]) => right as string),
  })
  const allowed = () => ({
    backups: config.backups,
    databases: config.databases,
    subdomains: config.domains,
    ...rules(),
  })
  const change = async (body: object) => {
    const all = await q<Row>('select * from sites where not trashed')
    let done = 0
    for (const r of all)
      try {
        await ctx.api('PATCH', `/admin/servers/${r.server_id}/build`, body)
        if ('limits' in body)
          await q('update sites set memory = $2 where server_id = $1', [r.server_id, config.memory * MiB])
        done++
      } catch (e: any) {
        ctx.log.warn('website could not be changed', r.server_id, e.code)
      }
    return { done, all: all.length }
  }
  const show = async (r: Row): Promise<MySite> => {
    const s = await ctx.api('GET', `/servers/${r.server_id}`)
    return {
      id: r.server_id,
      name: s.name,
      status: s.status,
      url: s.site?.url ?? null,
      host: s.site?.host ?? null,
      blocked: r.blocked,
      expired: r.expired,
      until: time.until(r.renewed_at, config.days),
    }
  }
  const stop = (id: string) =>
    ctx
      .api('POST', `/servers/${id}/power/stop`)
      .catch((e) => e.code === 'not_running' || ctx.log.warn('stop failed', id, e.code))

  if (h.fresh) void change({ featureLimits: rules() })

  ctx.route('POST', '/sites', { access: 'user' }, async (req) => {
    const u = req.user!
    const b = req.body ?? {}
    const name = String(b.name ?? '').trim()
    const type = String(b.type ?? 'auto')
    if (!config.open) return no(req, 'siteClosed')
    if (!name || name.length > 100) return no(req, 'name')
    if (type !== 'auto' && !config.types.includes(type as 'static')) return no(req, 'siteType')
    const base = config.domains ? await domain() : null
    const label = String(b.address ?? '')
      .trim()
      .toLowerCase()
    if (base && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return no(req, 'siteAddress')
    const git = String(b.git?.url ?? '').trim()
    if (git && config.off.includes('git')) return no(req, 'siteType')
    const wp = type === 'wordpress' ? b.wordpress : null
    if (type === 'wordpress' && (!wp || String(wp.password ?? '').length < 10)) return no(req, 'password')
    return alone(async () => {
      if ((await mine(u.id)).length >= config.perUser) return no(req, 'siteOne')
      if (config.max && (await total()) >= config.max) return no(req, 'siteFull')
      if (await h.often(u.id, 'site', config.perDay)) return no(req, 'siteOften')
      const size = config.memory * MiB
      const fit = (await nodes())
        .filter((n) => n.online && n.share - n.booked >= size)
        .sort((x, y) => x.booked / x.share - y.booked / y.share)
      for (const n of fit) {
        const made = await ctx
          .api('POST', '/admin/sites', {
            name,
            ownerId: u.id,
            nodeId: n.id,
            type,
            // How many fit is counted here, with the part of the node that the administrator gave.
            shared: true,
            limits: limits(),
            featureLimits: allowed(),
            ownerChose: true,
            ...(base ? { address: { name: label, domainId: base.id } } : {}),
            ...(git ? { git: { url: git, branch: String(b.git?.branch ?? '').trim() } } : {}),
            ...(wp
              ? {
                  wordpress: {
                    title: name,
                    username: String(wp.username ?? ''),
                    password: String(wp.password),
                    email: String(wp.email ?? ''),
                    database: config.databases > 0 && (await choices()).database,
                  },
                }
              : {}),
          })
          .catch((e) => {
            ctx.log.warn('website could not be created', n.name, e.message)
            return ['node_full', 'node_in_maintenance', 'node_offline'].includes(e.code)
              ? null
              : Promise.reject(e)
          })
        if (!made) continue
        await q(
          'insert into sites (server_id, user_id, username, name, node_id, memory) values ($1,$2,$3,$4,$5,$6)',
          [made.id, u.id, u.username, name, n.id, size],
        )
        await h.created(u.id, 'site')
        await ctx.kv.set(`locale:${u.id}`, u.locale)
        h.changed()
        return { status: 201, body: { id: made.id } }
      }
      return no(req, 'siteFull')
    })
  })
  ctx.route(
    'POST',
    '/sites/:id/renew',
    { access: 'user', summary: 'Free hosting: say that a free website is still needed' },
    async (req) => {
      const r = await own(req)
      if (!r) return no(req, 'none')
      if (r.blocked) return no(req, 'blocked')
      await time.renew(r.server_id)
      if (r.expired)
        await ctx.api('POST', `/servers/${r.server_id}/power/start`).catch((e) => {
          if (e.code !== 'already_running') ctx.log.warn('website could not be started', r.server_id, e.code)
        })
      return null
    },
  )
  ctx.route('DELETE', '/sites/:id', { access: 'user' }, async (req) => {
    const r = await own(req)
    if (!r) return no(req, 'none')
    if (r.blocked) return no(req, 'blocked')
    await ctx.api('DELETE', `/servers/${r.server_id}`)
    await ctx.kv.set(`deletedSite:${r.user_id}`, r.server_id)
    await q('update sites set trashed = true where server_id = $1', [r.server_id])
    h.changed()
    return null
  })
  /** Only what someone deleted themselves comes back. */
  const gone = async (user: string) => {
    const id = await ctx.kv.get<string>(`deletedSite:${user}`)
    return id
      ? (await q<Row>('select * from sites where server_id = $1 and trashed and not blocked', [id]))[0]
      : undefined
  }
  ctx.route('POST', '/sites/restore', { access: 'user' }, (req) =>
    alone(async () => {
      const r = await gone(req.user!.id)
      if (!r) return no(req, 'none')
      if ((await mine(r.user_id)).length >= config.perUser) return no(req, 'siteOne')
      const n = (await nodes()).find((x) => x.id === r.node_id)
      if (!n || n.share - n.booked < Number(r.memory)) return no(req, 'siteFull')
      await ctx.api('POST', `/deleted-servers/${r.server_id}/restore`)
      await q('update sites set trashed = false where server_id = $1', [r.server_id])
      await time.renew(r.server_id)
      await ctx.kv.delete(`deletedSite:${r.user_id}`)
      h.changed()
      return null
    }),
  )

  ctx.route(
    'GET',
    '/admin/sites',
    { access: 'admin', summary: 'Free hosting: settings and list of free websites' },
    async (): Promise<AdminSites> => {
      const o = await choices()
      return {
        config,
        nodes: (await nodes()).map((n) => ({ id: n.id, name: n.name, memory: n.memory })),
        domains: o.domains,
        database: o.database,
        free: await room(),
        list: await q(
          'select server_id id, username, name, blocked, expired, created_at from sites where not trashed order by created_at desc limit 500',
        ),
      }
    },
  )
  ctx.route(
    'PUT',
    '/admin/sites/config',
    { access: 'admin', summary: 'Free hosting: change settings of free websites' },
    async (req) => {
      const b = req.body ?? {}
      const c = { ...config }
      const wrong = simple(b, c, siteDefaults, siteRanges)
      if (wrong) return bad(wrong)
      if ('types' in b) c.types = siteTypes.filter((t) => strings(b.types).includes(t))
      if ('off' in b) c.off = strings(b.off).filter((x) => x in siteFeatures)
      if ('domainId' in b) c.domainId = String(b.domainId ?? '').slice(0, 40)
      if ('nodes' in b)
        c.nodes = b.nodes
          ? Object.fromEntries(
              entries(b.nodes)
                .map(([id, n]) => [id, percent(n)] as const)
                .filter(([, n]) => n),
            )
          : null
      const before = JSON.stringify(rules())
      config = c
      await ctx.kv.set('sites', config)
      options = null
      h.changed()
      // What is allowed counts for all websites. Sizes change only when asked.
      if (before !== JSON.stringify(rules())) await change({ featureLimits: rules() })
      return config
    },
  )
  ctx.route('POST', '/admin/sites/apply', { access: 'admin' }, () =>
    change({ limits: limits(), featureLimits: allowed() }),
  )

  const block = async (r: Row, kind: string, key: string, detail: string, serious = true) => {
    const hard = serious && h.block()
    const why = await h.report('site', { ...r, id: r.server_id }, kind, key, detail, hard)
    if (!why || !hard) return false
    await q('update sites set blocked = true where server_id = $1', [r.server_id])
    await ctx.api('POST', `/servers/${r.server_id}/power/kill`).catch(() => {})
    await ctx.api('POST', `/admin/servers/${r.server_id}/suspend`, { reason: `Free hosting: ${why}` })
    await ctx.notify([r.user_id], h.say(await h.language(r.user_id), 'gone', { name: r.name, why }))
    return true
  }
  const busy = new Map<string, number>()
  const look = async (r: Row) => {
    const s = await ctx.api('GET', `/servers/${r.server_id}`)
    if (s.name !== r.name || s.node.id !== r.node_id)
      await q('update sites set name = $2, node_id = $3 where server_id = $1', [
        r.server_id,
        s.name,
        s.node.id,
      ])
    if (s.status !== 'running') return void busy.delete(r.server_id)
    const { list } = await ctx.api<{ list: Process[] }>('GET', `/servers/${r.server_id}/processes`)
    const miner = list.find(isMiner)
    if (miner) {
      const name = String(miner.exe ?? miner.name)
      await block(r, 'miner', `miner:${name.split('/').pop()}`, [name, ...miner.args.slice(1)].join(' '))
      return
    }
    const n = (s.usage?.cpu ?? 0) >= config.cpu * 0.85 ? (busy.get(r.server_id) ?? 0) + 1 : 0
    busy.set(r.server_id, n)
    if (n === 30) await block(r, 'cpu', 'cpu', `${Math.round(s.usage.cpu)} % CPU`, false)
  }
  return {
    info,
    row,
    block,
    async mine(user: string) {
      const list = await mine(user)
      return {
        sites: await Promise.all(list.map(show)),
        deletedSite: list.length < config.perUser ? ((await gone(user))?.name ?? null) : null,
      }
    },
    show: async (id: string) => {
      const r = await row(id)
      return r ? show(r) : null
    },
    /** Why this website may not start, or nothing. The panel refuses blocked ones itself. */
    async held(r: Row, locale: string) {
      if (r.blocked) {
        await q('update sites set blocked = false where server_id = $1', [r.server_id])
        await q("update events set state = 'done' where server_id = $1 and state = 'open' and blocked", [
          r.server_id,
        ])
      }
      return r.expired ? h.say(locale, 'renew') : null
    },
    async tick() {
      const all = await q<Row>('select * from sites where not trashed and not blocked and not expired')
      for (let i = 0; i < all.length; i += 10)
        await Promise.all(
          all.slice(i, i + 10).map((r) =>
            look(r).catch(async (e) => {
              if (e.code === 'not_found') await q('delete from sites where server_id = $1', [r.server_id])
              else ctx.log.warn('check failed', r.server_id, e.code ?? e.message)
            }),
          ),
        )
      await time.check(config.days, stop)
    },
    async unblock(id: string) {
      await ctx.api('POST', `/admin/servers/${id}/unsuspend`)
      await q('update sites set blocked = false where server_id = $1', [id])
      await ctx.api('POST', `/servers/${id}/power/start`).catch(() => {})
    },
  }
}

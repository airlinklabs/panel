import type { PluginRequest } from '@airlink/plugin-sdk'
import { bad, entries, type Host, lane, MiB, percent, renewal, simple, strings } from './host.ts'
import {
  type AdminVms,
  type MyVm,
  usualPerDay,
  type VmConfig,
  type VmInfo,
  vmDefaults,
  vmRanges,
} from './shared.ts'

interface Row {
  vm_id: string
  user_id: string
  username: string
  name: string
  image_id: string
  node_id: string
  memory: string
  place: 'off' | 'waiting' | 'on'
  waiting_since: Date | null
  on_since: Date | null
  off_since: Date | null
  stopped: string | null
  expired: boolean
  renewed_at: Date
  created_at: Date
}
interface Panel {
  hosts: any[]
  pools: any[]
  networks: any[]
  domains?: { id: string; name: string }[]
  images: { id: string; name: string; kind: string; username: string; minDisk: number; enabled: boolean }[]
}
/** The name rule for new machines, when a domain is chosen for them. */
const nameRule = (config: VmConfig) =>
  config.autoName && config.domainId
    ? {
        domainId: config.domainId,
        pattern: config.namePattern || '{name}-free-kvm',
        uses: [{ protocol: 'tcp' as const, port: 22 }],
        locked: false,
      }
    : undefined
/** How long a place stays reserved after a stop, so a restart does not mean waiting again. */
const GRACE = 45_000

// Without signs that look alike, because people also type it into the console.
const signs = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
/** Everybody on the internet can try to sign in, so nobody chooses a weak one. The owner sees it on the page of the machine. */
const newPassword = () => {
  let out = ''
  while (out.length < 20) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0]!
    // Leaving out the rest keeps every sign equally likely.
    if (b < 256 - (256 % signs.length)) out += signs[b % signs.length]
  }
  return out
}

/** Free virtual machines. They take turns like free servers, but nobody can see inside of them who uses them. */
export async function vms(h: Host) {
  const { ctx, q, no } = h
  /** Changes of the queue happen one after the other, so a place is never given away twice. */
  const alone = lane()
  /** Creating takes longer and must not hold up the queue. */
  const making = lane()
  const stored = await ctx.kv.get<Partial<VmConfig>>('vms')
  let config: VmConfig = { ...vmDefaults, perDay: usualPerDay(stored), ...stored }
  const time = renewal(h, 'vms', 'vm_id')
  const row = async (id: string) => (await q<Row>('select * from vms where vm_id = $1', [id]))[0]
  const mine = (user: string) =>
    q<Row>('select * from vms where user_id = $1 order by created_at, vm_id', [user])
  const own = async (req: PluginRequest) =>
    (await mine(req.user!.id)).find((r) => r.vm_id === String(req.params.id))
  const count = async (where: string) =>
    (await q<{ n: number }>(`select count(*)::int n from vms where ${where}`))[0]!.n
  let known: { at: number; v: Panel } | null = null
  const panel = async () => {
    if (!known || Date.now() - known.at > 10_000)
      known = { at: Date.now(), v: await ctx.api<Panel>('GET', '/admin/vm') }
    return known.v
  }
  const hosts = async () => {
    const p = await panel()
    return p.hosts
      .filter((x) => x.enabled && x.roles.includes('compute'))
      .map((x) => {
        const mine = config.nodes[x.nodeId]
        const pools = p.pools.filter((y) => y.nodeId === x.nodeId && y.kinds.includes('disks'))
        const networks = p.networks.filter((y) => y.nodeId === x.nodeId)
        const chosen = networks.filter((y) => mine?.networks.includes(y.id))
        const usual = networks.find((y) => y.nat) ?? networks[0]
        return {
          id: x.nodeId as string,
          name: x.name as string,
          online: x.online as boolean,
          memory: x.room.memory.total as number,
          share: (x.room.memory.total * (mine?.share ?? 0)) / 100,
          pools,
          networks,
          pool: pools.find((y) => y.id === mine?.pool) ?? pools[0],
          use: chosen.length ? chosen : usual ? [usual] : [],
        }
      })
  }
  const images = async () =>
    (await panel()).images.filter(
      (i) =>
        i.enabled && config.images.includes(i.id) && (i.kind !== 'cloud' || i.minDisk <= config.disk * MiB),
    )

  // ── The queue ───────────────────────────────────────────────────────────
  const used = async () =>
    new Map(
      (
        await q<{ node_id: string; sum: string }>(
          "select node_id, sum(memory) from vms where place = 'on' group by 1",
        )
      ).map((x) => [x.node_id, Number(x.sum)]),
    )
  const anyPlace = async () => !config.slots || (await count("place = 'on'")) < config.slots
  const fits = async (r: Row) => {
    const n = (await hosts()).find((x) => x.id === r.node_id)
    return !!n && ((await used()).get(n.id) ?? 0) + Number(r.memory) <= n.share
  }
  const hold = (id: string) =>
    q(
      "update vms set place = 'on', on_since = now(), off_since = now(), waiting_since = null, stopped = null where vm_id = $1",
      [id],
    )
  const wait = (id: string, since: Date | null = null) =>
    q(
      "update vms set place = 'waiting', waiting_since = coalesce($2, waiting_since, now()), on_since = null, off_since = null, stopped = null where vm_id = $1",
      [id, since],
    )
  const free = (id: string, why: string | null = null) =>
    q(
      "update vms set place = 'off', waiting_since = null, on_since = null, off_since = null, stopped = coalesce($2, stopped) where vm_id = $1",
      [id, why],
    )
  /** Everyone waits for the own node, or for one of the places of all nodes when their number is limited. */
  const ahead = async (r: Row) =>
    (
      await q<{ n: number; all: number }>(
        `select count(*) filter (where (waiting_since, vm_id) <= (select waiting_since, vm_id from vms where vm_id = $1))::int n, count(*)::int "all"
         from vms where place = 'waiting' and ($2 or node_id = $3)`,
        [r.vm_id, config.slots > 0, r.node_id],
      )
    )[0]!
  const ask = async (r: Row) => {
    if (r.place === 'on') return true
    const others = await q(
      "select 1 from vms where place = 'waiting' and node_id = $1 and vm_id <> $2 limit 1",
      [r.node_id, r.vm_id],
    )
    if (!others.length && (await anyPlace()) && (await fits(r))) {
      await hold(r.vm_id)
      return true
    }
    await wait(r.vm_id)
    return false
  }
  const retry = new Map<string, number>()
  const next = async () => {
    const full = new Set<string>()
    for (const r of await q<Row>("select * from vms where place = 'waiting' order by waiting_since, vm_id")) {
      if (!(await anyPlace())) return
      if (full.has(r.node_id) || (retry.get(r.vm_id) ?? 0) > Date.now()) continue
      if (!(await fits(r))) {
        full.add(r.node_id)
        continue
      }
      await hold(r.vm_id)
      void begin(r, true).catch((e) => ctx.log.warn('start from the queue failed', r.vm_id, e.message))
    }
  }
  /** Starts a machine that holds a place. */
  const begin = async (r: Row, tell: boolean) => {
    const locale = await h.language(r.user_id)
    try {
      await ctx.api('POST', `/vms/${r.vm_id}/power`, { action: 'start' })
      retry.delete(r.vm_id)
      if (tell) await ctx.notify([r.user_id], h.say(locale, 'vmTurn', { name: r.name }))
    } catch (e: any) {
      if (e.code === 'vm_running') return
      if (['vm_busy', 'node_offline'].includes(e.code)) {
        // Still being set up, or the node is away: it keeps its number, and others go first for a moment.
        retry.set(r.vm_id, Date.now() + 15_000)
        await wait(r.vm_id, r.waiting_since)
      } else {
        await free(r.vm_id, 'start')
        ctx.log.warn('machine could not be started', r.vm_id, e.code, e.message)
        if (tell) await ctx.notify([r.user_id], h.say(locale, 'vmFailed', { name: r.name }))
      }
      await alone(next)
      if (!tell && !['vm_busy', 'node_offline'].includes(e.code)) throw e
    }
  }
  ctx.guard('vm.start', (i) =>
    alone(async () => {
      const r = await row(i.vmId)
      if (!r) return null
      if (r.expired) return { deny: h.say(i.locale, 'renew') }
      if (await ask(r)) return null
      return { deny: h.say(i.locale, 'vmQueued', { n: (await ahead(r)).n }) }
    }),
  )
  const stop = (id: string) =>
    ctx
      .api('POST', `/vms/${id}/power`, { action: 'stop' })
      .catch((e) => ctx.log.warn('stop failed', id, e.code))
  /** The place goes to the next one when the machine is off, so its memory is free by then. */
  const finish = async (id: string, why: string) => {
    await q('update vms set stopped = $2 where vm_id = $1', [id, why])
    await stop(id)
  }
  const release = async () => {
    await q(
      `update vms set place = 'off', on_since = null, off_since = null where place = 'on' and off_since < now() - interval '${GRACE} milliseconds'`,
    )
    await next()
  }
  const state = (id: string, s: string) =>
    alone(async () => {
      const r = await row(id)
      if (!r) return
      if (s === 'offline') {
        if (r.stopped) {
          await free(id)
          await next()
        } else if (r.place === 'on') {
          await q('update vms set off_since = now() where vm_id = $1', [id])
          setTimeout(() => void alone(release).catch(() => {}), GRACE + 1000)
        }
        return
      }
      if (r.place === 'on') await q('update vms set off_since = null where vm_id = $1', [id])
      // Only when the plugin was off can a machine run without a place.
      else if (s !== 'stopping' && (r.expired || !(await ask(r)))) void stop(id)
      else await q('update vms set off_since = null where vm_id = $1', [id])
    })
  ctx.on('vm.state', (e) => state(e.vmId, e.state))
  ctx.on('vm.deleted', (e) =>
    alone(async () => {
      await q('delete from vms where vm_id = $1', [e.vmId])
      h.changed()
      await next()
    }),
  )

  // ── What people see ─────────────────────────────────────────────────────
  const info = async (): Promise<VmInfo | null> => {
    if (!config.open) return null
    const list = await images()
    if (!list.length) return null
    const [all, busy] = [(await hosts()).filter((n) => n.online && n.pool), await used()]
    const size = config.memory * MiB
    const fit = all.reduce((a, n) => a + Math.max(0, Math.floor((n.share - (busy.get(n.id) ?? 0)) / size)), 0)
    const places = config.slots ? Math.min(fit, config.slots - (await count("place = 'on'"))) : fit
    return {
      open: all.some((n) => n.share >= size) && (!config.max || (await count('true')) < config.max),
      vcpus: config.vcpus,
      memory: size,
      disk: config.disk * MiB,
      forwards: config.forwards,
      backups: config.backups,
      images: list.map((i) => ({ id: i.id, name: i.name, kind: i.kind, username: i.username })),
      perUser: config.perUser,
      maxHours: config.maxHours,
      days: config.days,
      free: Math.max(0, places),
      waiting: await count("place = 'waiting'"),
    }
  }
  const show = async (r: Row): Promise<MyVm> => {
    const v = await ctx.api('GET', `/vms/${r.vm_id}`)
    const line = r.place === 'waiting' ? await ahead(r) : { n: 0, all: 0 }
    const end = config.maxHours && r.on_since ? r.on_since.getTime() + config.maxHours * 3_600_000 : 0
    return {
      id: r.vm_id,
      name: v.name,
      image: v.image ?? v.iso?.name ?? '',
      status: v.status === 'ready' ? v.state : v.status,
      host: v.host ?? v.sharedIpv4 ?? v.nodeAddress ?? null,
      place: r.place,
      position: line.n,
      waiting: line.all,
      stopsAt:
        end && v.state === 'running' && end - Date.now() < 3_600_000 ? new Date(end).toISOString() : null,
      stopped: r.stopped,
      blocked: v.suspended,
      expired: r.expired,
      until: time.until(r.renewed_at, config.days),
    }
  }
  ctx.route('GET', '/vms/:id', { access: 'user' }, async (req) => {
    const r = await own(req)
    return { vm: r ? await show(r) : null }
  })
  const size = () => ({
    vcpus: config.vcpus,
    memory: config.memory * MiB,
    cpuPercent: config.cpu,
    network: config.network * 1_000_000,
  })
  const allowed = () => ({
    backups: config.backups,
    forwards: config.forwards,
    images: config.images,
    mail: config.mail,
    assistant: config.assistant,
  })
  ctx.route('POST', '/vms', { access: 'user' }, async (req) => {
    const u = req.user!
    const b = req.body ?? {}
    const name = String(b.name ?? '').trim()
    if (!config.open) return no(req, 'vmClosed')
    if (!name || name.length > 60) return no(req, 'name')
    const image = (await images()).find((i) => i.id === b.image)
    if (!image) return no(req, 'vmImage')
    return making(async () => {
      if ((await mine(u.id)).length >= config.perUser) return no(req, 'vmOne')
      if (config.max && (await count('true')) >= config.max) return no(req, 'vmFull')
      if (await h.often(u.id, 'vm', config.perDay)) return no(req, 'vmOften')
      const booked = new Map(
        (await q<{ node_id: string; sum: string }>('select node_id, sum(memory) from vms group by 1')).map(
          (x) => [x.node_id, Number(x.sum)],
        ),
      )
      const part = (n: { id: string; share: number }) => (booked.get(n.id) ?? 0) / n.share
      const memory = config.memory * MiB
      const fit = (await hosts())
        .filter((n) => n.online && n.pool && n.share >= memory)
        .sort((x, y) => part(x) - part(y))
      for (const n of fit) {
        const made = await ctx
          .api('POST', '/vms', {
            name,
            ownerId: u.id,
            nodeId: n.id,
            ...size(),
            disks: [{ poolId: n.pool.id, size: config.disk * MiB }],
            imageId: image.id,
            networks: n.use.map((x) => ({ id: x.id })),
            cloud: {
              ...(image.username ? { username: image.username } : {}),
              password: newPassword(),
            },
            // Mail stays blocked at first, also when owners may allow it.
            firewall: { denyIn: config.denyIn, blockMail: true },
            limits: allowed(),
            autoName: config.autoName,
            ...(nameRule(config) ? { naming: nameRule(config) } : {}),
            // The queue decides how many run at once.
            shared: true,
          })
          .catch((e) => {
            ctx.log.warn('machine could not be created', n.name, e.message)
            const other = [
              'vm_no_room',
              'no_free_address',
              'no_free_port',
              'node_offline',
              'node_maintenance',
              'vm_disabled',
            ]
            return other.includes(e.code) ? null : Promise.reject(e)
          })
        if (!made) continue
        await q(
          'insert into vms (vm_id, user_id, username, name, image_id, node_id, memory) values ($1,$2,$3,$4,$5,$6,$7)',
          [made.id, u.id, u.username, name, image.id, n.id, memory],
        )
        await h.created(u.id, 'vm')
        await ctx.kv.set(`locale:${u.id}`, u.locale)
        h.changed()
        return { status: 201, body: { id: made.id } }
      }
      return no(req, 'vmFull')
    })
  })
  ctx.route(
    'POST',
    '/vms/:id/start',
    { access: 'user', summary: 'Free hosting: start a free machine, or wait in the queue for a place' },
    async (req) => {
      const r = await own(req)
      if (!r) return no(req, 'none')
      if (r.expired) return no(req, 'renew')
      await ctx.kv.set(`locale:${r.user_id}`, req.user!.locale)
      if (await alone(async () => ask((await row(r.vm_id))!))) await begin((await row(r.vm_id))!, false)
      h.changed()
      return null
    },
  )
  ctx.route('POST', '/vms/:id/leave', { access: 'user' }, async (req) => {
    const r = await own(req)
    if (r)
      await alone(async () => {
        if ((await row(r.vm_id))?.place === 'waiting') await free(r.vm_id)
      })
    h.changed()
    return null
  })
  ctx.route(
    'POST',
    '/vms/:id/renew',
    { access: 'user', summary: 'Free hosting: say that a free machine is still needed' },
    async (req) => {
      const r = await own(req)
      if (!r) return no(req, 'none')
      await time.renew(r.vm_id)
      return null
    },
  )
  ctx.route('DELETE', '/vms/:id', { access: 'user' }, async (req) => {
    const r = await own(req)
    if (!r) return no(req, 'none')
    // Evidence stays until an administrator looked at it.
    if ((await ctx.api('GET', `/vms/${r.vm_id}`)).suspended) return no(req, 'blocked')
    // The entry goes when the panel says that the machine is really gone.
    await ctx.api('DELETE', `/vms/${r.vm_id}`)
    return null
  })

  // ── Administration ──────────────────────────────────────────────────────
  ctx.route(
    'GET',
    '/admin/vms',
    { access: 'admin', summary: 'Free hosting: settings and list of free machines' },
    async (): Promise<AdminVms> => {
      const p = await panel()
      return {
        config,
        domains: p.domains ?? [],
        hosts: (await hosts()).map((x) => ({
          id: x.id,
          name: x.name,
          online: x.online,
          memory: x.memory,
          pools: x.pools.map((y) => ({ id: y.id, name: y.name })),
          networks: x.networks.map((y) => ({ id: y.id, name: y.name, nat: y.nat, cidr: y.cidr })),
        })),
        images: p.images
          .filter((i) => i.enabled)
          .map((i) => ({ id: i.id, name: i.name, kind: i.kind, minDisk: i.minDisk })),
        free: (await info())?.free ?? 0,
        list: await q(
          "select vm_id id, username, name, place, expired, created_at from vms order by (place = 'on') desc, (place = 'waiting') desc, waiting_since, created_at desc limit 500",
        ),
      }
    },
  )
  const change = async (body: object, ipv4 = false) => {
    const all = await q<Row>('select * from vms')
    let done = 0
    for (const r of all)
      try {
        await ctx.api('PATCH', `/vms/${r.vm_id}`, body)
        if ('memory' in body)
          await q('update vms set memory = $2 where vm_id = $1', [r.vm_id, config.memory * MiB])
        // Machines from before every one had IPv4. Those that have it stay as they are.
        if (ipv4)
          await ctx
            .api('POST', `/vms/${r.vm_id}/ipv4`)
            // A panel that is not updated yet does not know this.
            .catch((e) => (e.code === 'not_found' ? null : Promise.reject(e)))
        done++
      } catch (e: any) {
        ctx.log.warn('machine could not be changed', r.vm_id, e.code)
      }
    return { done, all: all.length }
  }
  if (h.fresh) void change({ limits: { assistant: config.assistant } })
  ctx.route(
    'PUT',
    '/admin/vms/config',
    { access: 'admin', summary: 'Free hosting: change settings of free machines' },
    async (req) => {
      const b = req.body ?? {}
      const c = { ...config }
      const wrong = simple(b, c, vmDefaults, vmRanges)
      if (wrong) return bad(wrong)
      if ('images' in b) c.images = strings(b.images)
      if ('domainId' in b) c.domainId = String(b.domainId ?? '').slice(0, 40)
      if ('namePattern' in b) {
        const pattern = String(b.namePattern ?? '')
          .trim()
          .toLowerCase()
          .slice(0, 120)
        if (pattern && !/^([a-z0-9-]|\{(n|name|node)\})+(\.([a-z0-9-]|\{(n|name|node)\})+)*$/.test(pattern))
          return bad('namePattern')
        c.namePattern = pattern
      }
      if ('nodes' in b)
        c.nodes = Object.fromEntries(
          entries(b.nodes)
            .map(
              ([id, n]) =>
                [
                  id,
                  {
                    share: percent(n?.share),
                    pool: String(n?.pool ?? '').slice(0, 40),
                    networks: strings(n?.networks, 8),
                  },
                ] as const,
            )
            .filter(([, n]) => n.share),
        )
      const rules = () => JSON.stringify([config.images, config.mail, config.assistant])
      const before = rules()
      config = c
      await ctx.kv.set('vms', config)
      known = null
      h.changed()
      // What is allowed counts for all machines. Sizes change only when asked.
      if (before !== rules())
        await change({ limits: { images: config.images, mail: config.mail, assistant: config.assistant } })
      await alone(next)
      return config
    },
  )
  ctx.route('POST', '/admin/vms/apply', { access: 'admin' }, () =>
    change({ ...size(), limits: allowed() }, true),
  )
  ctx.route('POST', '/admin/vms/:id/stop', { access: 'admin' }, async (req) => {
    const r = await row(req.params.id!)
    if (!r) return { status: 404, body: { code: 'not_found' } }
    if (r.place === 'on') await finish(r.vm_id, 'admin')
    else await alone(() => free(r.vm_id))
    return null
  })

  // ── Every minute ────────────────────────────────────────────────────────
  const busy = new Map<string, number>()
  const stopping = new Map<string, number>()
  const look = async (r: Row) => {
    const v = await ctx.api('GET', `/vms/${r.vm_id}`)
    if (v.name !== r.name || v.node.id !== r.node_id)
      await q('update vms set name = $2, node_id = $3 where vm_id = $1', [r.vm_id, v.name, v.node.id])
    // The node is away, so nobody knows.
    if (v.state === 'unknown') return
    if (v.state === 'offline') {
      busy.delete(r.vm_id)
      stopping.delete(r.vm_id)
      if (!r.off_since) await q('update vms set off_since = now() where vm_id = $1', [r.vm_id])
      return
    }
    if (r.off_since) await q('update vms set off_since = null where vm_id = $1', [r.vm_id])
    if (r.stopped) {
      // A system that ignores the power button would keep running for free.
      const n = (stopping.get(r.vm_id) ?? 0) + 1
      stopping.set(r.vm_id, n)
      if (n >= 3) await ctx.api('POST', `/vms/${r.vm_id}/power`, { action: 'kill' })
      return
    }
    stopping.delete(r.vm_id)
    if (config.maxHours && r.on_since && Date.now() - r.on_since.getTime() >= config.maxHours * 3_600_000)
      return finish(r.vm_id, 'time')
    const most = v.cpuPercent || v.vcpus * 100
    const n = (v.stat?.cpu ?? 0) >= most * 0.85 ? (busy.get(r.vm_id) ?? 0) + 1 : 0
    busy.set(r.vm_id, n)
    if (config.busyMinutes && n === config.busyMinutes)
      await h.report('vm', { ...r, id: r.vm_id }, 'cpu', 'cpu', `${Math.round(v.stat.cpu)} % CPU`, false)
  }
  const sync = async () => {
    for (const r of await q<Row>("select * from vms where place <> 'on'")) {
      const v = await ctx.api('GET', `/vms/${r.vm_id}`).catch((e) => {
        if (e.code === 'not_found') return q('delete from vms where vm_id = $1', [r.vm_id]).then(() => null)
        return null
      })
      if (v && ['starting', 'running'].includes(v.state)) await state(r.vm_id, v.state)
    }
  }
  setTimeout(() => void sync().catch((e) => ctx.log.warn('sync failed', e.message)), 4000)
  return {
    info,
    row,
    async mine(user: string) {
      return { vms: await Promise.all((await mine(user)).map(show)) }
    },
    async tick() {
      const on = await q<Row>("select * from vms where place = 'on'")
      for (let i = 0; i < on.length; i += 10)
        await Promise.all(
          on.slice(i, i + 10).map((r) =>
            look(r).catch(async (e) => {
              if (e.code === 'not_found') await q('delete from vms where vm_id = $1', [r.vm_id])
              else ctx.log.warn('check failed', r.vm_id, e.code ?? e.message)
            }),
          ),
        )
      await time.check(config.days, (id) =>
        alone(async () => {
          const r = await row(id)
          if (r?.place === 'on') await finish(id, 'expired')
          else await free(id)
        }),
      )
      await alone(release)
    },
  }
}

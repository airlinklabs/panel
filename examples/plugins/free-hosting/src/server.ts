import { definePlugin, type PluginContext, type PluginRequest } from '@airlink/plugin-sdk'
import { type Host, lane } from './host.ts'
import { checker, type Process } from './programs.ts'
import {
  type Config,
  defaults,
  features,
  type Game,
  type MyServer,
  type Pages,
  type PublicInfo,
  ranges,
  type Section,
  tools,
  usualPerDay,
} from './shared.ts'
import { sites } from './sites.ts'
import { vms } from './vms.ts'

const texts = {
  en: {
    queued: 'You are number {n} in the queue. Your server starts by itself when it is your turn.',
    blocked: 'This server is blocked.',
    closed: 'There are no new free servers at the moment.',
    full: 'All free servers are taken. Try again later.',
    one: 'You already have as many free servers as you can.',
    often: 'You created several servers today. Try again tomorrow.',
    game: 'This game is not available.',
    name: 'Give your server a name.',
    otherQueued: 'The node is full. {name} is number {n} in the queue and starts by itself.',
    otherTurn: '{name} starts now.',
    none: 'This was not found.',
    stopping: 'The server is still stopping. Try again in a moment.',
    turn: 'It is your turn: {name} is starting. Join soon, it stops when nobody plays.',
    gone: '{name} was blocked: {why}',
    failed: '{name} could not be started. Check the installation.',
    soon: '{name} is stopped in {n} days unless you say that you still need it. Open “Free hosting” and click “Keep it”.',
    expired: '{name} was stopped because nobody said that it is still needed. Your files are still there.',
    renew: 'The time is over. Open “Free hosting” and click “Keep it”.',
    password: 'The password needs at least 10 characters.',
    siteClosed: 'There are no new free websites at the moment.',
    siteFull: 'All free websites are taken. Try again later.',
    siteOne: 'You already have as many free websites as you can.',
    siteOften: 'You created several websites today. Try again tomorrow.',
    siteType: 'This kind of website is not available here.',
    siteAddress: 'Choose an address with letters, numbers and hyphens.',
    vmClosed: 'There are no new free virtual machines at the moment.',
    vmFull: 'All free virtual machines are taken. Try again later.',
    vmOne: 'You already have as many free virtual machines as you can.',
    vmOften: 'You created several virtual machines today. Try again tomorrow.',
    vmImage: 'This system is not available.',
    vmQueued: 'Your machine is number {n} in the queue. It starts by itself when it is its turn.',
    vmTurn: 'It is your turn: {name} is starting.',
    vmFailed: '{name} could not be started. Open it to see the reason.',
  },
  de: {
    queued: 'Du bist Nummer {n} in der Warteschlange. Dein Server startet von selbst, sobald du dran bist.',
    blocked: 'Dieser Server ist gesperrt.',
    closed: 'Zurzeit gibt es keine neuen kostenlosen Server.',
    full: 'Alle kostenlosen Server sind vergeben. Versuche es später noch einmal.',
    one: 'Du hast schon so viele kostenlose Server, wie möglich sind.',
    often: 'Du hast heute schon mehrere Server erstellt. Versuche es morgen wieder.',
    game: 'Dieses Spiel gibt es hier nicht.',
    name: 'Gib deinem Server einen Namen.',
    otherQueued: 'Der Node ist voll. {name} steht auf Platz {n} der Warteschlange und startet von selbst.',
    otherTurn: '{name} startet jetzt.',
    none: 'Das wurde nicht gefunden.',
    stopping: 'Der Server stoppt noch. Versuche es gleich noch einmal.',
    turn: 'Du bist dran: {name} startet. Komm bald auf den Server, ohne Spieler geht er wieder aus.',
    gone: '{name} wurde gesperrt: {why}',
    failed: '{name} konnte nicht gestartet werden. Prüfe die Installation.',
    soon: '{name} wird in {n} Tagen gestoppt, wenn du nicht sagst, dass du es noch brauchst. Öffne „Kostenloses Hosting“ und klicke auf „Behalten“.',
    expired:
      '{name} wurde gestoppt, weil niemand gesagt hat, dass es noch gebraucht wird. Deine Dateien sind noch da.',
    renew: 'Die Zeit ist um. Öffne „Kostenloses Hosting“ und klicke auf „Behalten“.',
    password: 'Das Passwort braucht mindestens 10 Zeichen.',
    siteClosed: 'Zurzeit gibt es keine neuen kostenlosen Websites.',
    siteFull: 'Alle kostenlosen Websites sind vergeben. Versuche es später noch einmal.',
    siteOne: 'Du hast schon so viele kostenlose Websites, wie möglich sind.',
    siteOften: 'Du hast heute schon mehrere Websites erstellt. Versuche es morgen wieder.',
    siteType: 'Diese Art von Website gibt es hier nicht.',
    siteAddress: 'Wähle eine Adresse aus Buchstaben, Zahlen und Bindestrichen.',
    vmClosed: 'Zurzeit gibt es keine neuen kostenlosen virtuellen Maschinen.',
    vmFull: 'Alle kostenlosen virtuellen Maschinen sind vergeben. Versuche es später noch einmal.',
    vmOne: 'Du hast schon so viele kostenlose virtuelle Maschinen, wie möglich sind.',
    vmOften: 'Du hast heute schon mehrere virtuelle Maschinen erstellt. Versuche es morgen wieder.',
    vmImage: 'Dieses System gibt es hier nicht.',
    vmQueued:
      'Deine Maschine ist Nummer {n} in der Warteschlange. Sie startet von selbst, sobald sie dran ist.',
    vmTurn: 'Du bist dran: {name} startet.',
    vmFailed: '{name} konnte nicht gestartet werden. Öffne die Maschine, um den Grund zu sehen.',
  },
}
type Key = keyof (typeof texts)['en']
const say = (locale: string, k: Key, v: Record<string, string | number> = {}) =>
  texts[locale.startsWith('de') ? 'de' : 'en'][k].replace(/\{(\w+)\}/g, (_, x) => String(v[x] ?? ''))
/** Shown as it is. The panel knows this code. */
const no = (req: { user: PluginRequest['user'] }, k: Key) => ({
  status: 409,
  body: { code: 'held_by_plugin', params: { message: say(req.user?.locale ?? 'en', k) } },
})

interface Row {
  server_id: string
  user_id: string
  username: string
  name: string
  image_id: string
  trashed: boolean
  place: 'off' | 'waiting' | 'on'
  waiting_since: Date | null
  on_since: Date | null
  off_since: Date | null
  empty_since: Date | null
  stopped: string | null
  scanned_at: Date | null
  blocked: boolean
  node_id: string | null
  /** The driver returns large numbers as text. */
  memory: string | null
}
interface Other {
  server_id: string
  node_id: string
  memory: string
  name: string
  user_id: string | null
  locale: string
}
interface Node {
  id: string
  name: string
  online: boolean
  /** All of it, and the part for free servers. */
  memory: number
  share: number
}
interface Egg {
  name: string
  description: string
  startup: string
  query: string
  ask: Game['ask']
}
const MiB = 1024 ** 2
const str = (v: unknown, max: number) =>
  String(v ?? '')
    .trim()
    .slice(0, max)
const list = (v: unknown, max: number): any[] => (Array.isArray(v) ? v.slice(0, max) : [])
const pageKeys = [
  'headline',
  'text',
  'button',
  'showPlaces',
  'rules',
  'steps',
  'sections',
  'showOffer',
  'mineTitle',
  'mineText',
  'createTitle',
  'createText',
  'categories',
] as const satisfies readonly (keyof Pages)[]
/** Every built-in part stays once, whatever was sent. */
const sections = (v: unknown): Section[] => {
  const usual = defaults.sections
  const seen = new Set<string>()
  const l = list(v, 40)
    .map((x): Section => {
      const own = x?.kind === 'text'
      const link = str(x?.link, 500)
      return {
        id: own ? str(x.id, 40) : str(x?.kind, 40),
        kind: x?.kind,
        start: !!x?.start,
        // The form to create a server already shows the games there.
        mine: !!x?.mine && !['games', 'sites', 'vms'].includes(x.kind),
        title: str(x?.title, 120),
        text: own ? str(x.text, 5000) : '',
        link: own && /^(https?:\/\/|\/(?!\/))/i.test(link) ? link : '',
        linkText: own ? str(x.linkText, 60) : '',
      }
    })
    .filter(
      (x) => (x.kind === 'text' || usual.some((u) => u.kind === x.kind)) && !seen.has(x.id) && seen.add(x.id),
    )
  return [
    ...l,
    ...usual
      .filter((u) => !seen.has(u.id))
      // Settings from before these existed: they only show once they are offered.
      .map((u) => ({ ...u, start: u.kind === 'sites' || u.kind === 'vms', mine: false })),
  ]
}
/** Settings of older versions: one node or all of them, and one list of sections for each page. */
const joined = (old: Record<string, any> | null | undefined): Partial<Config> => {
  if (!old) return {}
  const { nodeId, ...stored } = old
  stored.perDay ??= usualPerDay(stored)
  if (!('share' in stored)) {
    stored.share = 100
    stored.nodes = nodeId ? { [nodeId]: 100 } : null
    stored.slots ??= 5
  }
  if (!stored.start && !stored.mine) return stored
  const { start = [], mine = [], ...rest } = stored
  const other = (x: any) => mine.find((m: any) => m.id === x.id)
  return {
    ...rest,
    sections: sections([
      ...start.map((x: any) => ({
        ...x,
        title: x.title || other(x)?.title,
        start: x.on,
        mine: other(x)?.on,
      })),
      ...mine
        .filter((m: any) => !start.some((x: any) => x.id === m.id))
        .map((m: any) => ({ ...m, start: false, mine: m.on })),
    ]),
  }
}
const minutes = (from: Date, now = Date.now()) => (now - from.getTime()) / 60_000
/** How long a place stays reserved after a stop, so a restart does not mean waiting again. */
const GRACE = 45_000

export default definePlugin({
  async setup(ctx) {
    const q = async <T = Row>(text: string, values: unknown[] = []) =>
      (await ctx.db.query<T>(text, values)).rows
    const row = async (id: string) =>
      (await q('select * from servers where server_id = $1 and not trashed', [id]))[0]
    const mine = (user: string) =>
      q('select * from servers where user_id = $1 and not trashed order by created_at, server_id', [user])
    /** One server of a person. Nobody reaches the servers of others. */
    const own = async (req: PluginRequest) => {
      const id = String(req.params.id)
      return (await mine(req.user!.id)).find((r) => r.server_id === id)
    }
    const count = async (where: string) =>
      (await q<{ n: number }>(`select count(*)::int n from servers where not trashed and ${where}`))[0]!.n
    let config: Config = { ...defaults, ...joined(await ctx.kv.get('config')) }
    const assistant = await ctx.api('GET', '/assistant').then(
      () => true,
      (e: any) => e.code !== 'not_found',
    )
    const fresh = assistant && !(await ctx.kv.get('assistant'))
    if (fresh && !config.off.includes('assistant')) {
      config.off = [...config.off, 'assistant']
      await ctx.kv.set('config', config)
    }
    config.sections = sections(config.sections)

    /** Own pictures of eggs as data addresses, by egg. */
    const pictures: Record<string, { version: string; data: string }> = {}
    for (const id of (await ctx.kv.get<string[]>('pictures')) ?? []) {
      const p = await ctx.kv.get(`picture:${id}`)
      if (p) pictures[id] = p
    }
    const eggs = new Map<string, { at: number; egg: Egg }>()
    const egg = async (id: string): Promise<Egg> => {
      const c = eggs.get(id)
      if (c && Date.now() - c.at < 300_000) return c.egg
      const { name, spec } = await ctx.api('GET', `/admin/images/${id}`)
      const e: Egg = {
        name,
        description: spec.description,
        startup: spec.startup,
        query: spec.query,
        ask: spec.variables
          .filter((v: any) => v.editable && !v.default && v.rules.some((r: any) => r.name === 'required'))
          .map((v: any) => ({ key: v.key, name: v.name, description: v.description })),
      }
      eggs.set(id, { at: Date.now(), egg: e })
      return e
    }
    const games = async (): Promise<Game[]> =>
      (
        await Promise.all(
          config.images.map(async (id) => {
            const e = await egg(id).catch(() => null)
            const look = config.looks[id]
            return (
              e && {
                id,
                name: look?.name || e.name,
                description: look?.description || e.description,
                picture: pictures[id]?.version ?? null,
                category: look?.category ?? '',
                whole: !!look?.whole,
                ask: e.ask,
              }
            )
          }),
        )
      ).filter((g) => g !== null)
    const limits = () => ({
      memory: config.memory * MiB,
      disk: config.disk * MiB,
      cpu: config.cpu,
      backups: config.backups,
      databases: config.databases,
      allocations: config.allocations,
    })
    const build = () => ({
      limits: {
        memory: config.memory * MiB,
        disk: config.disk * MiB,
        cpu: config.cpu,
        swap: 0,
      },
      ...allowed(),
    })
    const allowed = () => ({
      featureLimits: {
        backups: config.backups,
        databases: config.databases,
        allocations: config.allocations,
        subdomains: 0,
        locked: Object.entries(features)
          .filter(([k]) => config.off.includes(k) && (k !== 'assistant' || assistant))
          .map(([, right]) => right as string),
      },
    })
    const setTools = (id: string) =>
      ctx.api('PUT', `/admin/minecraft/servers/${id}/tools`, {
        tools: Object.fromEntries(tools.filter((x) => config.off.includes(x)).map((x) => [x, false])),
      })
    /** Changes existing servers. Returns how many worked. */
    const change = async (body: object) => {
      const all = await q('select server_id from servers where not trashed')
      let done = 0
      for (const r of all)
        try {
          await ctx.api('PATCH', `/admin/servers/${r.server_id}/build`, body)
          if ('limits' in body)
            await q('update servers set memory = $2 where server_id = $1', [r.server_id, config.memory * MiB])
          await setTools(r.server_id)
          done++
        } catch (e: any) {
          ctx.log.warn('server could not be changed', r.server_id, e.code)
        }
      return { done, all: all.length }
    }

    const active = ['starting', 'running', 'stopping']
    // ── The queue ─────────────────────────────────────────────────────────
    /** Changes of the queue happen one after the other, so a place is never given away twice. */
    const alone = lane()
    let known: { at: number; list: Node[] } | null = null
    const nodes = async (): Promise<Node[]> => {
      if (known && Date.now() - known.at < 10_000) return known.list
      const list = (await ctx.api<any[]>('GET', '/admin/nodes')).map((n) => {
        const memory: number = n.limits.memory || n.info?.memoryTotal || 0
        const percent = config.nodes ? (config.nodes[n.id] ?? 0) : config.share
        return {
          id: n.id,
          name: n.name,
          online: n.status === 'online' && !n.maintenance,
          memory,
          share: (memory * percent) / 100,
        }
      })
      known = { at: Date.now(), list }
      return list
    }
    /** Remembers where a server is and how much it may use. */
    const place = async (r: Row, s?: any) => {
      if (!s && r.node_id && r.memory) return r
      s ??= await ctx.api('GET', `/servers/${r.server_id}`)
      if (r.node_id !== s.node.id || Number(r.memory) !== s.limits.memory) {
        r.node_id = s.node.id
        r.memory = String(s.limits.memory)
        await q('update servers set node_id = $2, memory = $3 where server_id = $1', [
          r.server_id,
          r.node_id,
          r.memory,
        ])
      }
      return r
    }
    /** Memory of the free servers that hold a place, by node. */
    const used = async () =>
      new Map(
        (
          await q<{ node_id: string; sum: string }>(
            "select node_id, sum(memory) from servers where place = 'on' and not trashed and node_id is not null group by 1",
          )
        ).map((x) => [x.node_id, Number(x.sum)]),
      )
    /** Everyone waits for the own node, or for one of the places of all nodes when their number is limited. */
    const ahead = async (r: Row) =>
      (
        await q<{ n: number; all: number }>(
          `select count(*) filter (where (waiting_since, server_id) <= (select waiting_since, server_id from servers where server_id = $1))::int n, count(*)::int "all"
           from servers where place = 'waiting' and not trashed and ($2 or node_id is not distinct from $3)`,
          [r.server_id, config.slots > 0, r.node_id],
        )
      )[0]!
    const position = async (r: Row) => (await ahead(r)).n
    const hold = (id: string) =>
      q(
        "update servers set place = 'on', on_since = now(), off_since = now(), waiting_since = null, empty_since = null, stopped = null where server_id = $1",
        [id],
      )
    const wait = (id: string) =>
      q(
        "update servers set place = 'waiting', waiting_since = now(), on_since = null, off_since = null, empty_since = null, stopped = null where server_id = $1 and place <> 'waiting'",
        [id],
      )
    const free = (id: string, why: string | null = null) =>
      q(
        "update servers set place = 'off', waiting_since = null, on_since = null, off_since = null, empty_since = null, stopped = coalesce($2, stopped) where server_id = $1",
        [id, why],
      )
    const anyPlace = async () => !config.slots || (await count("place = 'on'")) < config.slots
    /** Whether the part of the node for free servers still has room for this one. */
    const fits = async (r: Row) => {
      const n = (await nodes()).find((x) => x.id === r.node_id)
      return !!n && ((await used()).get(n.id) ?? 0) + Number(r.memory) <= n.share
    }
    /** Gives a place, or puts the server at the end of the queue. True when it may start now. */
    const ask = async (r: Row) => {
      if (r.place === 'on') return true
      await place(r)
      const others = await q(
        "select 1 from servers where place = 'waiting' and not trashed and node_id = $1 and server_id <> $2 limit 1",
        [r.node_id, r.server_id],
      )
      if (!others.length && (await anyPlace()) && (await fits(r))) {
        await hold(r.server_id)
        return true
      }
      await wait(r.server_id)
      return false
    }
    /** Gives free places to the front of the queue. The start itself runs outside of `alone`, because a node may be slow. */
    const next = async () => {
      const full = new Set<string>()
      for (const r of await q(
        "select * from servers where place = 'waiting' and not trashed order by waiting_since, server_id",
      )) {
        if (!(await anyPlace())) return
        if ((retry.get(r.server_id) ?? 0) > Date.now()) continue
        try {
          await place(r)
        } catch {
          continue
        }
        if (full.has(r.node_id!)) continue
        if (!(await fits(r))) {
          full.add(r.node_id!)
          continue
        }
        await hold(r.server_id)
        void begin(r).catch((e) => ctx.log.warn('start from the queue failed', r.server_id, e.message))
      }
    }
    const retry = new Map<string, number>()
    const begin = async (r: Row) => {
      try {
        await ctx.api('POST', `/servers/${r.server_id}/power/start`)
        retry.delete(r.server_id)
        await ctx.notify([r.user_id], say(await language(r), 'turn', { name: r.name }))
      } catch (e: any) {
        if (['install_failed', 'server_suspended', 'not_found'].includes(e.code)) {
          await free(r.server_id, 'start')
          await ctx.notify([r.user_id], say(await language(r), 'failed', { name: r.name }))
        } else {
          // Still installing, or the node is away: it keeps its number, and others go first for a moment.
          retry.set(r.server_id, Date.now() + 15_000)
          await q(
            "update servers set place = 'waiting', waiting_since = $2, on_since = null, off_since = null where server_id = $1",
            [r.server_id, r.waiting_since],
          )
        }
        await alone(next)
      }
    }
    const languageOf = async (user: string) => (await ctx.kv.get<string>(`locale:${user}`)) ?? 'en'
    const language = (r: Row) => languageOf(r.user_id)

    // ── Websites and virtual machines ─────────────────────────────────────
    const creating = new Set<string>()
    const often = async (user: string, type: string, most: number) =>
      most > 0 &&
      (
        await q("select 1 from created where user_id = $1 and type = $2 and at > now() - interval '1 day'", [
          user,
          type,
        ])
      ).length >= most
    const created = (user: string, type: string) =>
      q('insert into created (user_id, type) values ($1, $2)', [user, type])
    const host: Host = {
      ctx,
      q,
      no: (req, k) => no(req, k as Key),
      say: (locale, k, v) => say(locale, k as Key, v),
      language: languageOf,
      report: (...x) => report(...x),
      often,
      created,
      block: () => config.block,
      assistant,
      fresh,
      changed: () => {
        page = null
      },
    }
    const web = await sites(host)
    const machines = await vms(host)
    if (fresh) {
      // Later choices of the administrator stay.
      await ctx.kv.set('assistant', true)
      void change({ featureLimits: { locked: allowed().featureLimits.locked } })
    }

    ctx.guard('server.start', (i) =>
      alone(async () => {
        const r = await row(i.serverId)
        if (!r) {
          // Websites book their memory for good, so they never wait.
          const site = await web.row(i.serverId)
          if (site) {
            const deny = await web.held(site, i.locale)
            return deny ? { deny } : null
          }
          return await askOther(i)
        }
        // The panel refuses suspended servers before it asks, so someone lifted the suspension there.
        if (r.blocked) await lift(r)
        if (i.userId === r.user_id) await ctx.kv.set(`locale:${r.user_id}`, i.locale)
        if (await ask(r)) return null
        return { deny: say(i.locale, 'queued', { n: await position(r) }) }
      }),
    )
    // ── The queue of all other servers, only when it is turned on ─────────
    /** Servers that may start now but do not run yet. */
    const starting = new Map<string, { node: string; memory: number; until: number }>()
    const fitsOther = async (o: { id: string; node: string; memory: number }) => {
      const n = (await nodes()).find((x) => x.id === o.node)
      if (!n?.memory) return true
      let sum = o.memory
      const counted = new Set([o.id])
      let cursor: string | null = null
      do {
        const p: any = await ctx.api(
          'GET',
          `/servers?scope=all&limit=100&nodeId=${o.node}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        )
        for (const s of p.items)
          if (active.includes(s.status) && !counted.has(s.id)) {
            counted.add(s.id)
            sum += s.limits.memory
          }
        cursor = p.nextCursor
      } while (cursor)
      for (const [id, x] of starting)
        if (x.until < Date.now()) starting.delete(id)
        else if (x.node === o.node && !counted.has(id)) sum += x.memory
      return sum <= (n.memory * config.othersShare) / 100
    }
    const othersOf = (node: string) =>
      q<Other>('select * from others where node_id = $1 order by since, server_id', [node])
    const askOther = async (i: { serverId: string; userId: string | null; locale: string }) => {
      if (!config.queueOthers) return null
      const s = await ctx.api('GET', `/servers/${i.serverId}`)
      const o = { id: s.id as string, node: s.node.id as string, memory: s.limits.memory as number }
      const before = (await othersOf(o.node)).filter((x) => x.server_id !== o.id)
      // A server that runs already is only starting again.
      if (active.includes(s.status) || (!before.length && (await fitsOther(o)))) {
        starting.set(o.id, { node: o.node, memory: o.memory, until: Date.now() + 60_000 })
        await q('delete from others where server_id = $1', [o.id])
        return null
      }
      await q(
        'insert into others (server_id, node_id, memory, name, user_id, locale) values ($1,$2,$3,$4,$5,$6) on conflict (server_id) do nothing',
        [o.id, o.node, o.memory, s.name, i.userId, i.locale],
      )
      const n = (await othersOf(o.node)).findIndex((x) => x.server_id === o.id) + 1
      return { deny: say(i.locale, 'otherQueued', { name: s.name, n }) }
    }
    const nextOther = async () => {
      const full = new Set<string>()
      for (const o of await q<Other>('select * from others order by since, server_id')) {
        if (full.has(o.node_id) || (retry.get(o.server_id) ?? 0) > Date.now()) continue
        const x = { id: o.server_id, node: o.node_id, memory: Number(o.memory) }
        if (config.queueOthers && !(await fitsOther(x))) {
          full.add(o.node_id)
          continue
        }
        starting.set(x.id, { node: x.node, memory: x.memory, until: Date.now() + 60_000 })
        void (async () => {
          try {
            await ctx.api('POST', `/servers/${x.id}/power/start`)
            if (o.user_id) await ctx.notify([o.user_id], say(o.locale, 'otherTurn', { name: o.name }))
          } catch (e: any) {
            starting.delete(x.id)
            // Still installing, or the node is away: it keeps its number.
            if (!['already_running', 'install_failed', 'server_suspended', 'not_found'].includes(e.code)) {
              retry.set(x.id, Date.now() + 30_000)
              return
            }
          }
          retry.delete(x.id)
          await q('delete from others where server_id = $1', [x.id])
        })().catch((e) => ctx.log.warn('start from the queue failed', x.id, e.message))
      }
    }
    const lift = async (r: Row) => {
      await q('update servers set blocked = false where server_id = $1', [r.server_id])
      await q("update events set state = 'done' where server_id = $1 and state = 'open' and blocked", [
        r.server_id,
      ])
    }
    const stop = (id: string) =>
      ctx.api('POST', `/servers/${id}/power/stop`).catch((e) => ctx.log.warn('stop failed', id, e.code))
    /** The place goes to the next one when the server is off, so its memory is free by then. */
    const finish = async (r: Row, why: string) => {
      await q('update servers set stopped = $2 where server_id = $1', [r.server_id, why])
      await stop(r.server_id)
    }
    const state = (id: string, s: string) =>
      alone(async () => {
        if (['offline', 'crashed', 'sleeping'].includes(s)) {
          starting.delete(id)
          await nextOther()
        }
        const r = await row(id)
        if (!r) return
        if (s === 'running')
          await q('update servers set off_since = null, empty_since = now() where server_id = $1', [id])
        if (s === 'starting') await q('update servers set off_since = null where server_id = $1', [id])
        if (s === 'sleeping' || (s === 'offline' && r.stopped)) await free(id)
        else if (['offline', 'crashed'].includes(s) && r.place === 'on') {
          await q('update servers set off_since = now(), empty_since = null where server_id = $1', [id])
          setTimeout(() => void alone(release).catch(() => {}), GRACE + 1000)
        }
        // The node can start a server without asking, for example when a player wakes it up.
        if ((s === 'starting' || s === 'running') && r.place !== 'on' && !(await ask(r))) void stop(id)
        if (s === 'sleeping' || s === 'offline') await next()
      })
    const release = async () => {
      await q(
        `update servers set place = 'off', on_since = null, off_since = null where place = 'on' and off_since < now() - interval '${GRACE} milliseconds'`,
      )
      await next()
    }
    ctx.on('server.state', (e) => state(e.serverId, e.state))
    // Someone who joins stops the countdown at once, not only when the page or the next check asks.
    ctx.on('server.player', async (e) => {
      if (e.kind === 'join')
        await q('update servers set empty_since = null where server_id = $1', [e.serverId])
    })
    ctx.on('server.trashed', (e) =>
      alone(async () => {
        await q('delete from others where server_id = $1', [e.serverId])
        await nextOther()
        await free(e.serverId)
        await q('update servers set trashed = true where server_id = $1', [e.serverId])
        await q('update sites set trashed = true where server_id = $1', [e.serverId])
        await next()
      }),
    )
    ctx.on('server.restored', async (e) => {
      await q('update servers set trashed = false where server_id = $1', [e.serverId])
      await q('update sites set trashed = false where server_id = $1', [e.serverId])
    })
    ctx.on('server.deleted', async (e) => {
      await q('delete from servers where server_id = $1', [e.serverId])
      await q('delete from sites where server_id = $1', [e.serverId])
    })

    // ── Every minute: empty servers, time limits and abuse ────────────────
    const busy = new Map<string, number>()
    const stopping = new Map<string, number>()
    const look = async (r: Row) => {
      const s = await ctx.api('GET', `/servers/${r.server_id}`)
      if (s.name !== r.name)
        await q('update servers set name = $2 where server_id = $1', [r.server_id, s.name])
      await place(r, s)
      if (!active.includes(s.status)) {
        busy.delete(r.server_id)
        if (!r.off_since) await q('update servers set off_since = now() where server_id = $1', [r.server_id])
        return
      }
      if (r.off_since) await q('update servers set off_since = null where server_id = $1', [r.server_id])
      // A server that does not want to stop would keep running for free.
      const slow = s.status === 'stopping' ? (stopping.get(r.server_id) ?? 0) + 1 : 0
      stopping.set(r.server_id, slow)
      if (slow >= 4) await ctx.api('POST', `/servers/${r.server_id}/power/kill`)
      if (slow) return
      const e = await egg(r.image_id)
      if (await programs(r, e)) return
      const on = r.on_since ? minutes(r.on_since) : 0
      const end = (why: string) => finish(r, why)
      if (config.maxHours && on >= config.maxHours * 60) return end('time')
      if (s.status === 'starting') return on >= 20 ? end('start') : undefined
      const players: number | null = s.usage?.players ?? null
      // A game that should answer but does not is most likely another program, so it counts as empty.
      const asks = e.query !== 'none'
      if (players === null && !asks) return on >= config.unknownMinutes ? end('time') : undefined
      if (players) {
        busy.delete(r.server_id)
        if (r.empty_since)
          await q('update servers set empty_since = null where server_id = $1', [r.server_id])
        return
      }
      const work = (s.usage?.cpu ?? 0) >= config.cpu * 0.85 ? (busy.get(r.server_id) ?? 0) + 1 : 0
      busy.set(r.server_id, work)
      if (work === 4) await found(r, 'cpu', 'cpu', `${Math.round(s.usage.cpu)} % CPU`, false)
      if (!r.empty_since)
        await q('update servers set empty_since = now() where server_id = $1 and empty_since is null', [
          r.server_id,
        ])
      else if (minutes(r.empty_since) >= config.idleMinutes) return end('empty')
    }
    const programs = async (r: Row, e: Egg) => {
      const { list } = await ctx.api<{ list: Process[] }>('GET', `/servers/${r.server_id}/processes`)
      const check = checker(e.startup, config.programs)
      for (const p of list) {
        const bad = check(p)
        if (
          bad &&
          (await found(
            r,
            bad.kind,
            `${bad.kind}:${bad.name}`,
            `${p.exe} ${p.args.slice(1).join(' ')}`.trim(),
          ))
        )
          return true
      }
      return false
    }
    /** Writes it down. Returns the reason, or null when it is known already. */
    const report = async (
      type: string,
      x: { id: string; name: string; user_id: string; username: string },
      kind: string,
      key: string,
      detail: string,
      block: boolean,
    ) => {
      const isNew = await q(
        'insert into events (server_id, server_name, user_id, username, kind, key, detail, blocked, type) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict do nothing returning id',
        [x.id, x.name, x.user_id, x.username, kind, key, detail.slice(0, 500), block, type],
      )
      if (!isNew.length) return null
      const cpu = type === 'server' ? 'full CPU without players' : 'full CPU for a long time'
      const why = `${kind === 'miner' ? 'miner' : kind === 'cpu' ? cpu : 'program or file that is not allowed'} (${detail.slice(0, 120)})`
      await ctx.notify('admins', `${x.username}, ${x.name}: ${why}`)
      return why
    }
    /** Writes it down and blocks the server. True when it was blocked. */
    const found = async (r: Row, kind: string, key: string, detail: string, serious = true) => {
      const block = serious && config.block
      const why = await report('server', { ...r, id: r.server_id }, kind, key, detail, block)
      if (!why || !block) return false
      await q('update servers set blocked = true where server_id = $1', [r.server_id])
      await ctx.api('POST', `/servers/${r.server_id}/power/kill`).catch(() => {})
      await ctx.api('POST', `/admin/servers/${r.server_id}/suspend`, { reason: `Free hosting: ${why}` })
      await alone(async () => {
        await free(r.server_id)
        await next()
      })
      await ctx.notify([r.user_id], say(await language(r), 'gone', { name: r.name, why }))
      return true
    }
    /** Running scans of the panel's malware scanner, by server. */
    const scans = new Map<string, string>()
    const scan = async (id: string) => {
      await q('update servers set scanned_at = now() where server_id = $1', [id])
      await q('update sites set scanned_at = now() where server_id = $1', [id])
      const { jobs } = await ctx.api<{ jobs: string[] }>('POST', '/admin/radar/scan', { serverId: id })
      if (jobs[0]) scans.set(id, jobs[0])
    }
    /** The worst findings in files block a server. Only a finished scan counts: older findings may be gone from the files. */
    const files = async () => {
      for (const [id, job] of scans) {
        const j = await ctx.api('GET', `/jobs/${job}`).catch(() => null)
        if (j && ['queued', 'running', 'waiting'].includes(j.status)) continue
        scans.delete(id)
        const r = await row(id)
        const site = r ? undefined : await web.row(id)
        const x = r ?? site
        if (j?.status !== 'succeeded' || !x) continue
        const { items } = await ctx.api('GET', `/admin/radar?limit=100&serverId=${id}`)
        for (const f of items)
          if (!x.blocked && ['critical', 'high'].includes(f.severity)) {
            const what = [
              f.rule.startsWith('miner') ? 'miner' : 'file',
              `file:${f.rule}:${f.sha256}`,
              `${f.path}${f.inner ? ` → ${f.inner}` : ''} (${f.rule})`,
              f.severity === 'critical',
            ] as const
            x.blocked = r ? await found(r, ...what) : await web.block(site!, ...what)
          }
      }
      const due = await q<{ server_id: string }>(
        `(select server_id from servers where place = 'on' and off_since is null and (scanned_at is null or scanned_at < now() - interval '1 hour') limit 5)
         union all (select server_id from sites where not trashed and not blocked and not expired and (scanned_at is null or scanned_at < now() - interval '1 hour') order by scanned_at nulls first limit 5)`,
      )
      for (const r of due) await scan(r.server_id).catch((e) => ctx.log.warn('scan failed', e.code))
    }
    let ticking = false
    ctx.cron('* * * * *', async () => {
      if (ticking) return
      ticking = true
      try {
        const on = await q("select * from servers where place = 'on' and not trashed")
        for (let i = 0; i < on.length; i += 10)
          await Promise.all(
            on.slice(i, i + 10).map((r) =>
              look(r).catch(async (e) => {
                ctx.log.warn('check failed', r.server_id, e.code ?? e.message)
                if (e.code === 'not_found') await q('delete from servers where server_id = $1', [r.server_id])
              }),
            ),
          )
        await web.tick().catch((e) => ctx.log.warn('websites failed', e.code ?? e.message))
        await machines.tick().catch((e) => ctx.log.warn('machines failed', e.code ?? e.message))
        await files().catch((e) => ctx.log.warn('radar failed', e.code ?? e.message))
        await alone(release)
        await alone(nextOther)
      } finally {
        ticking = false
      }
    })
    /** Servers whose time is up stop at once and not only at the next full minute. */
    const due = async () => {
      if (ticking) return
      const list = await q(
        `select * from servers where place = 'on' and not trashed and stopped is null and empty_since <= now() - $1 * interval '1 minute' limit 20`,
        [config.idleMinutes],
      )
      for (const r of list) await look(r)
    }
    setInterval(() => void due().catch((e) => ctx.log.warn('check failed', e.code ?? e.message)), 5000)
    // Servers that ran while the plugin was off need a place too.
    const sync = async () => {
      for (const r of await q(
        'select * from servers where not trashed and (node_id is null or memory is null)',
      ))
        await place(r).catch((e) => ctx.log.warn('server not found', r.server_id, e.code))
      for (const r of await q("select * from servers where not trashed and place <> 'on' and not blocked")) {
        const s = await ctx.api('GET', `/servers/${r.server_id}`).catch(() => null)
        if (s?.status === 'stopping') await hold(r.server_id)
        else if (s && active.includes(s.status)) await state(r.server_id, s.status)
      }
    }
    setTimeout(() => void sync().catch((e) => ctx.log.warn('sync failed', e.message)), 3000)

    // ── Start page ────────────────────────────────────────────────────────
    let page: { at: number; info: PublicInfo } | null = null
    const info = async (): Promise<PublicInfo> => {
      if (page && Date.now() - page.at < 5000) return page.info
      const servers = await count('true')
      const running = await count("place = 'on'")
      const [list, busy] = [(await nodes()).filter((n) => n.online), await used()]
      const size = config.memory * MiB
      const most = config.slots || Infinity
      const sum = (f: (n: Node) => number) =>
        list.reduce((a, n) => a + Math.max(0, Math.floor(f(n) / size)), 0)
      const i: PublicInfo = {
        startPage: config.startPage,
        open: config.open && config.images.length > 0 && (!config.maxServers || servers < config.maxServers),
        page: Object.fromEntries(pageKeys.map((k) => [k, config[k]])) as unknown as Pages,
        banner: pictures.banner?.version ?? null,
        idleMinutes: config.idleMinutes,
        perUser: config.perUser,
        limits: limits(),
        games: await games(),
        slots: Math.min(
          most,
          sum((n) => n.share),
        ),
        free: Math.max(
          0,
          Math.min(
            most - running,
            sum((n) => n.share - (busy.get(n.id) ?? 0)),
          ),
        ),
        running,
        waiting: await count("place = 'waiting'"),
        servers,
        // Without the right to do so, or with a node that does not answer, the rest still works.
        sites: await web.info().catch(() => null),
        vms: await machines.info().catch(() => null),
      }
      page = { at: Date.now(), info: i }
      return i
    }
    ctx.route('GET', '/public', { access: 'public' }, info)

    ctx.route('GET', '/pictures', { access: 'public' }, () =>
      Object.fromEntries(Object.entries(pictures).map(([id, p]) => [id, p.data])),
    )

    // ── The servers of a person ────────────────────────────────────────────
    const show = async (r: Row): Promise<MyServer> => {
      const s = await ctx.api('GET', `/servers/${r.server_id}`)
      const e = await egg(r.image_id).catch(() => null)
      const known = e?.query !== 'none'
      const running = s.status === 'running'
      const players: number = s.usage?.players ?? 0
      // Between two checks of every minute, this page knows better who is on.
      if (known && running && r.place === 'on' && !!r.empty_since === players > 0) {
        r.empty_since = players ? null : new Date()
        await q('update servers set empty_since = $2 where server_id = $1', [r.server_id, r.empty_since])
      }
      const time = known
        ? config.maxHours * 60
        : Math.min(config.unknownMinutes, config.maxHours * 60 || Infinity)
      const ends: { why: 'empty' | 'time'; at: number; of: number }[] = []
      if (known && r.empty_since)
        ends.push({
          why: 'empty',
          at: r.empty_since.getTime() + config.idleMinutes * 60_000,
          of: config.idleMinutes,
        })
      // The longest time is only news when it is nearly over.
      if (time && r.on_since) {
        const at = r.on_since.getTime() + time * 60_000
        if (at - Date.now() < 600_000) ends.push({ why: 'time', at, of: Math.min(10, time) })
      }
      const end = running ? ends.sort((a, b) => a.at - b.at)[0] : undefined
      return {
        id: r.server_id,
        name: s.name,
        game: config.looks[r.image_id]?.name || e?.name || '',
        status: s.status,
        place: r.place,
        position: r.place === 'waiting' ? await position(r) : 0,
        waiting: r.place === 'waiting' ? (await ahead(r)).all : 0,
        stopsAt: end ? new Date(end.at).toISOString() : null,
        ends: end?.why ?? null,
        of: end?.of ?? 0,
        stopped: r.stopped,
        blocked: r.blocked,
        idleMinutes: config.idleMinutes,
      }
    }
    /** Only what someone deleted themselves comes back, not what an administrator removed. */
    const gone = async (user: string) => {
      const id = await ctx.kv.get<string>(`deleted:${user}`)
      return id
        ? (await q('select * from servers where server_id = $1 and trashed and not blocked', [id]))[0]
        : null
    }
    ctx.route('POST', '/mine/restore', { access: 'user' }, async (req) => {
      const u = req.user!
      const r = await gone(u.id)
      if (!r) return no(req, 'none')
      if (creating.has(u.id) || (await mine(u.id)).length >= config.perUser) return no(req, 'one')
      await ctx.api('POST', `/deleted-servers/${r.server_id}/restore`)
      await q('update servers set trashed = false where server_id = $1', [r.server_id])
      await ctx.kv.delete(`deleted:${u.id}`)
      page = null
      return null
    })
    ctx.route(
      'GET',
      '/mine',
      { access: 'user', summary: 'Free hosting: the free servers of this person' },
      async (req) => {
        const list = await mine(req.user!.id)
        return {
          info: await info(),
          ...(await web.mine(req.user!.id)),
          ...(await machines.mine(req.user!.id)),
          servers: await Promise.all(list.map(show)),
          deleted: list.length < config.perUser ? ((await gone(req.user!.id))?.name ?? null) : null,
        }
      },
    )
    ctx.route('GET', '/servers/:serverId', { access: { server: true } }, async (req) => {
      const r = await row(req.params.serverId!)
      const o = r
        ? undefined
        : (await q<Other>('select * from others where server_id = $1', [req.params.serverId]))[0]
      const line = o ? await othersOf(o.node_id) : []
      return {
        server: r ? await show(r) : null,
        site: r ? null : await web.show(req.params.serverId!),
        other: o
          ? { position: line.findIndex((x) => x.server_id === o.server_id) + 1, waiting: line.length }
          : null,
      }
    })
    ctx.route(
      'POST',
      '/servers/:serverId/leave',
      { access: { server: 'server.power.start' } },
      async (req) => {
        await alone(() => q('delete from others where server_id = $1', [req.params.serverId]))
        return null
      },
    )
    ctx.route('POST', '/mine', { access: 'user' }, async (req) => {
      const u = req.user!
      const name = String(req.body?.name ?? '').trim()
      const image = String(req.body?.image ?? '')
      if (!config.open) return no(req, 'closed')
      if (!config.images.includes(image)) return no(req, 'game')
      if (!name || name.length > 100) return no(req, 'name')
      if (creating.has(u.id)) return no(req, 'one')
      creating.add(u.id)
      try {
        if ((await mine(u.id)).length >= config.perUser) return no(req, 'one')
        if (config.maxServers && (await count('true')) >= config.maxServers) return no(req, 'full')
        if (await often(u.id, 'server', config.perDay)) return no(req, 'often')
        const { ask } = await egg(image)
        const given = req.body?.variables ?? {}
        // The node where free servers have booked the smallest part of what they may use comes first.
        const booked = new Map(
          (
            await q<{ node_id: string; sum: string }>(
              'select node_id, sum(memory) from servers where not trashed and node_id is not null group by 1',
            )
          ).map((x) => [x.node_id, Number(x.sum)]),
        )
        const part = (n: Node) => (booked.get(n.id) ?? 0) / n.share
        const fit = (await nodes())
          .filter((n) => n.online && n.share >= config.memory * MiB)
          .sort((a, b) => part(a) - part(b))
        let s: any = null
        for (const n of fit) {
          s = await ctx
            .api('POST', '/admin/servers', {
              name,
              imageId: image,
              ownerId: u.id,
              nodeId: n.id,
              // The queue decides how many run at once, so stopped servers need no memory of their own.
              shared: true,
              variables: Object.fromEntries(ask.map((v) => [v.key, String(given[v.key] ?? '')])),
              ...build(),
            })
            .catch((e) => {
              ctx.log.warn('server could not be created', n.name, e.message)
              return ['node_full', 'no_free_ports', 'node_in_maintenance'].includes(e.code)
                ? null
                : Promise.reject(e)
            })
          if (s) {
            await q(
              'insert into servers (server_id, user_id, username, name, image_id, node_id, memory) values ($1,$2,$3,$4,$5,$6,$7)',
              [s.id, u.id, u.username, name, image, n.id, config.memory * MiB],
            )
            break
          }
        }
        if (!s) return no(req, 'full')
        await created(u.id, 'server')
        if (tools.some((x) => config.off.includes(x))) await setTools(s.id)
        await ctx.kv.set(`locale:${u.id}`, u.locale)
        page = null
        return { status: 201, body: { id: s.id } }
      } finally {
        creating.delete(u.id)
      }
    })
    ctx.route(
      'POST',
      '/mine/:id/start',
      { access: 'user', summary: 'Free hosting: start a free server, or wait in the queue for a place' },
      async (req) => {
        const r = await own(req)
        if (!r) return no(req, 'none')
        if (r.blocked) return no(req, 'blocked')
        await ctx.kv.set(`locale:${r.user_id}`, req.user!.locale)
        const s = await ctx.api('GET', `/servers/${r.server_id}`)
        if (s.status === 'stopping') return no(req, 'stopping')
        if (await alone(async () => ask((await row(r.server_id))!)))
          await ctx.api('POST', `/servers/${r.server_id}/power/start`).catch(async (e) => {
            if (e.code === 'already_running') return
            // Nothing runs, so the place goes back at once. Installing takes a moment: it waits in the queue.
            await free(r.server_id)
            if (e.code !== 'server_installing') throw e
            retry.set(r.server_id, Date.now() + 10_000)
            await wait(r.server_id)
            setTimeout(() => void alone(next).catch(() => {}), 11_000)
          })
        page = null
        return show((await row(r.server_id))!)
      },
    )
    ctx.route(
      'POST',
      '/mine/:id/leave',
      { access: 'user', summary: 'Free hosting: leave the queue' },
      async (req) => {
        const r = await own(req)
        if (r?.place === 'waiting') await alone(() => free(r.server_id))
        page = null
        return null
      },
    )
    ctx.route('DELETE', '/mine/:id', { access: 'user' }, async (req) => {
      const r = await own(req)
      if (!r) return no(req, 'none')
      if (r.blocked) return no(req, 'blocked')
      await ctx.api('DELETE', `/servers/${r.server_id}`)
      await ctx.kv.set(`deleted:${r.user_id}`, r.server_id)
      await q('update servers set trashed = true where server_id = $1', [r.server_id])
      page = null
      return null
    })

    // ── Administration ────────────────────────────────────────────────────
    ctx.route(
      'GET',
      '/admin',
      { access: 'admin', summary: 'Free hosting: settings, free servers, the queue and findings' },
      async () => {
        const [images, all] = await Promise.all([ctx.api('GET', '/admin/images'), nodes()])
        return {
          config,
          pictures: Object.fromEntries(Object.entries(pictures).map(([id, p]) => [id, p.version])),
          images: images.map((i: any) => ({
            id: i.id,
            name: i.name,
            description: i.description,
            features: i.features,
          })),
          nodes: all.map((n) => ({ id: n.id, name: n.name, memory: n.memory })),
          places: await info(),
          servers: await q(
            "select server_id, username, name, place, waiting_since, on_since, empty_since, stopped, blocked, created_at from servers where not trashed order by (place = 'on') desc, (place = 'waiting') desc, waiting_since, created_at desc limit 500",
          ),
          findings: await q(
            "select id::text, type, server_id, server_name, username, kind, detail, blocked, state, created_at from events order by (state = 'open') desc, id desc limit 200",
          ),
        }
      },
    )
    ctx.route(
      'PUT',
      '/admin/config',
      {
        access: 'admin',
        summary: 'Free hosting: change settings of free servers, with the fields of GET /admin',
      },
      async (req) => {
        const c = { ...config } as Record<string, any>
        for (const [k, v] of Object.entries(req.body ?? {})) {
          const r = ranges[k as keyof typeof ranges]
          if (r) {
            const n = Math.round(Number(v))
            if (!Number.isFinite(n) || n < r[0] || n > r[1])
              return { status: 422, body: { code: 'invalid_setting', params: { key: k } } }
            c[k] = n
          } else if (k === 'images') c[k] = (Array.isArray(v) ? v : []).map(String).slice(0, 200)
          else if (k === 'off')
            c[k] = (Array.isArray(v) ? v : []).filter((x) => x in features || tools.includes(x))
          else if (k === 'looks')
            c[k] = Object.fromEntries(
              Object.entries(v && typeof v === 'object' ? (v as Record<string, any>) : {})
                .slice(0, 200)
                .map(([id, l]) => [
                  id,
                  {
                    name: String(l?.name ?? '')
                      .trim()
                      .slice(0, 100),
                    description: String(l?.description ?? '')
                      .trim()
                      .slice(0, 1000),
                    category: str(l?.category, 40),
                    whole: !!l?.whole,
                  },
                ]),
            )
          else if (k === 'steps')
            c[k] = list(v, 12)
              .map((x) => str(x, 500))
              .filter(Boolean)
          else if (k === 'categories')
            c[k] = list(v, 50)
              .map((x) => ({ id: str(x?.id, 40), name: str(x?.name, 60) }))
              .filter((x) => x.id && x.name)
          else if (k === 'sections') c[k] = sections(v)
          else if (k === 'nodes')
            c[k] =
              v && typeof v === 'object'
                ? Object.fromEntries(
                    Object.entries(v)
                      .slice(0, 500)
                      .map(([id, n]) => [id, Math.min(1000, Math.max(0, Math.round(Number(n)) || 0))])
                      .filter(([, n]) => n),
                  )
                : null
          else if (k in defaults)
            c[k] = typeof defaults[k as keyof Config] === 'boolean' ? !!v : String(v).slice(0, 5000)
        }
        const hidden = (x: string[]) => [...x].sort().join()
        const before = hidden(config.off)
        config = c as Config
        await ctx.kv.set('config', config)
        // Hiding something is for all servers. Sizes change only when asked.
        if (before !== hidden(config.off))
          await change({ featureLimits: { locked: allowed().featureLimits.locked } })
        page = null
        known = null
        eggs.clear()
        await alone(next)
        await alone(nextOther)
        return config
      },
    )
    ctx.route('PUT', '/admin/pictures/:id', { access: 'admin' }, async (req) => {
      const id = req.params.id!
      const data = req.body?.data
      if (data === null) {
        delete pictures[id]
        await ctx.kv.delete(`picture:${id}`)
      } else {
        // Only pictures without scripts, and small enough to load at once with the page.
        if (
          !/^([0-9a-f-]{36}|banner)$/.test(id) ||
          typeof data !== 'string' ||
          data.length > 300_000 ||
          !/^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(data)
        )
          return { status: 422, body: { code: 'invalid_setting', params: { key: 'picture' } } }
        pictures[id] = { version: Date.now().toString(36), data }
        await ctx.kv.set(`picture:${id}`, pictures[id])
      }
      await ctx.kv.set('pictures', Object.keys(pictures))
      page = null
      return null
    })
    ctx.route(
      'POST',
      '/admin/apply',
      { access: 'admin', summary: 'Free hosting: give all free servers the configured size' },
      () => change(build()),
    )
    ctx.route(
      'POST',
      '/admin/servers/:id/stop',
      { access: 'admin', summary: 'Free hosting: stop a free server and free its place' },
      async (req) => {
        const r = await row(req.params.id!)
        if (!r) return { status: 404, body: { code: 'not_found' } }
        if (r.place === 'on') await finish(r, 'admin')
        else await alone(() => free(r.server_id))
        return null
      },
    )
    ctx.route('POST', '/admin/findings/:id', { access: 'admin' }, async (req) => {
      const allow = req.body?.allow === true
      const [f] = await q<{ server_id: string; type: string }>(
        'update events set state = $2 where id = $1 returning server_id, type',
        [Number(req.params.id), allow ? 'allowed' : 'done'],
      )
      if (!f) return { status: 404, body: { code: 'not_found' } }
      const others = await q("select 1 from events where server_id = $1 and state = 'open' and blocked", [
        f.server_id,
      ])
      if (f.type === 'site') {
        if ((await web.row(f.server_id))?.blocked && !others.length) {
          await web.unblock(f.server_id)
          await scan(f.server_id).catch((e) => ctx.log.warn('scan failed', e.code))
        }
        return null
      }
      const r = await row(f.server_id)
      if (r?.blocked && !others.length) {
        await ctx.api('POST', `/admin/servers/${r.server_id}/unsuspend`)
        await q('update servers set blocked = false where server_id = $1', [r.server_id])
        // If the file is still there, this finds it again.
        await scan(r.server_id).catch((e) => ctx.log.warn('scan failed', e.code))
      }
      return null
    })
  },
} satisfies { setup(ctx: PluginContext): Promise<void> })

import { type ConsoleHandler, id, noise, on, publish, setConsole } from './core.ts'
import { isOn, log, one, online, type Server, servers, setStatus, started, usage } from './world.ts'

/** A server that writes a believable log and answers a few commands. */
interface Line {
  s: number
  t: number
  x: string
}
interface Con {
  run: string
  next: number
  lines: Line[]
  open: Set<(m: object) => void>
}
const cons = new Map<string, Con>()
const time = (t = Date.now()) => new Date(t).toTimeString().slice(0, 8)
const names = ['lena_builds', 'Marek', 'yuki_', 'Pixelfuchs', 'stonewall', 'Noor', 'theo42', 'CreeperTom']
export const players = (s: Server) => {
  if (s.image.name !== 'Paper' || s.status !== 'running') return []
  let l = online.get(s.id)
  if (!l) {
    l = names.slice(0, 5)
    online.set(s.id, l)
  }
  return l
}

const chat = [
  'anyone at the iron farm?',
  'gg',
  'the new spawn looks great',
  'who left the door open…',
  'trading mending books for diamonds',
  'brb',
  'meet at the nether hub?',
]
function boot(s: Server, t: number): [number, string][] {
  const p = (x: string) => `[${time(t)} INFO]: ${x}`
  if (s.image.name === 'Paper')
    return [
      [0, `[${time(t)} INFO]: Starting minecraft server version 1.21.11`],
      [300, p('Loading properties')],
      [
        300,
        p(
          'This server is running Paper version 1.21.11-88-main (Implementing API version 1.21.11-R0.1-SNAPSHOT)',
        ),
      ],
      [300, p(`Starting Minecraft server on *:${s.address?.port}`)],
      [500, p('[LuckPerms] Enabling LuckPerms v5.5.17')],
      [100, p('[Essentials] Enabling Essentials v2.21.2')],
      [
        200,
        `[${time(t)} \u001b[33mWARN\u001b[m]: [Essentials] Starting Metrics. Opt-out using the global bStats config.`,
      ],
      [300, p('[WorldEdit] Enabling WorldEdit v7.3.17')],
      [500, p('Preparing level "world"')],
      [600, p('Preparing start region for dimension minecraft:overworld')],
      [300, p('Time elapsed: 412 ms')],
      [100, p('Done (4.183s)! For help, type "help"')],
    ]
  if (s.image.name === 'Velocity')
    return [
      [0, p('Booting up Velocity 3.4.0…')],
      [400, p('Loaded 1 plugins')],
      [300, p(`Listening on /0.0.0.0:${s.address?.port}`)],
      [200, p('Done (1.92s)!')],
    ]
  if (s.image.name === 'Node.js')
    return [
      [0, '> bot@1.0.0 start'],
      [300, '> node index.js'],
      [900, 'Signed in as Moderator#4821'],
      [200, '\u001b[32m✔\u001b[m 14 commands registered'],
    ]
  return [
    [0, 'Loading world "Dedicated"'],
    [800, 'Server connected'],
    [300, 'Opened Steam server'],
  ]
}
function get(s: Server): Con {
  let c = cons.get(s.id)
  if (!c) {
    c = { run: id(), next: 1, lines: [], open: new Set() }
    cons.set(s.id, c)
    if (isOn(s)) {
      const t = started.get(s.id) ?? Date.now()
      for (const [, x] of boot(s, t)) c.lines.push({ s: c.next++, t, x })
      for (let i = 24; i > 0; i--) {
        const at = Date.now() - i * 47_000
        const x = chatter(s, i + Math.floor(at / 1e7), at)
        if (x) c.lines.push({ s: c.next++, t: at, x })
      }
    }
  }
  return c
}
export function say(s: Server, x: string) {
  const c = get(s)
  const l = { s: c.next++, t: Date.now(), x }
  c.lines.push(l)
  if (c.lines.length > 2000) c.lines.splice(0, 500)
  for (const f of c.open) f({ t: 'lines', lines: [l] })
}
const info = (s: Server, x: string) => say(s, `[${time()} INFO]: ${x}`)
function chatter(s: Server, n: number, at = Date.now()): string | null {
  const r = noise(n)
  const who = names[Math.floor(noise(n + 9) * 5)]
  if (s.image.name === 'Paper')
    return `[${time(at)} INFO]: ${r < 0.5 ? `<${who}> ${chat[Math.floor(noise(n + 3) * chat.length)]}` : r < 0.65 ? `${who} has made the advancement [Subspace Bubble]` : r < 0.8 ? `${who} was slain by Zombie` : `[Essentials] ${who} teleported to home.`}`
  if (s.image.name === 'Node.js')
    return `${new Date(at).toISOString()} handled /${['play', 'rank', 'poll', 'help'][Math.floor(r * 4)]} in ${Math.round(20 + r * 90)} ms`
  return null
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
export async function power(s: Server, action: string) {
  if (['suspended', 'installing'].includes(s.status)) return
  if (action === 'restart') {
    if (isOn(s)) await power(s, 'stop')
    return power(s, 'start')
  }
  if (action === 'start') {
    if (isOn(s)) return
    get(s)
    setStatus(s, 'starting')
    for (const [ms, x] of boot(s, Date.now())) {
      await wait(ms)
      if (s.status !== 'starting') return
      say(s, x)
    }
    return setStatus(s, 'running')
  }
  if (!isOn(s)) return
  if (action === 'stop') {
    setStatus(s, 'stopping')
    if (s.image.name === 'Paper')
      for (const x of [
        'Stopping the server',
        'Stopping server',
        'Saving players',
        'Saving worlds',
        "Saving chunks for level 'ServerLevel[world]'/minecraft:overworld",
      ]) {
        info(s, x)
        await wait(280)
      }
    else await wait(700)
  }
  online.delete(s.id)
  setStatus(s, 'offline')
}
export function command(s: Server, text: string) {
  const c = text.trim().replace(/^\//, '')
  const [name, ...args] = c.split(/\s+/)
  log('server.console.command', s, { command: c })
  if (s.image.name === 'Node.js') return say(s, `Unknown input: ${c}`)
  const l = players(s)
  if (name === 'stop') return void power(s, 'stop')
  if (name === 'list') return info(s, `There are ${l.length} of a max of 40 players online: ${l.join(', ')}`)
  if (name === 'say') return info(s, `[Not Secure] [Server] ${args.join(' ')}`)
  if (name === 'tps')
    return info(
      s,
      'TPS from last 1m, 5m, 15m: \u001b[32m20.0\u001b[m, \u001b[32m20.0\u001b[m, \u001b[32m19.98\u001b[m',
    )
  if (name === 'help') return info(s, 'This is a demo. Try: list, say, tps, kick, time, weather, stop')
  if (name === 'version') return info(s, 'This server is running Paper version 1.21.11-88-main')
  if (name === 'kick' && args[0]) {
    const i = l.indexOf(args[0])
    if (i < 0) return info(s, 'No player was found')
    l.splice(i, 1)
    publish(`server:${s.id}`, 'player', {})
    info(s, `${args[0]} lost connection: Kicked by an operator`)
    return info(s, `${args[0]} left the game`)
  }
  if (name === 'time' || name === 'weather') return info(s, `Set the ${name} to ${args.at(-1) ?? 'day'}`)
  if (name === 'whitelist' || name === 'op' || name === 'ban' || name === 'pardon' || name === 'deop')
    return info(s, `Done: ${c}`)
  say(s, `[${time()} INFO]: Unknown or incomplete command, see below for error`)
  say(s, `[${time()} INFO]: \u001b[31m${c}<--[HERE]\u001b[m`)
}
const stats = (s: Server) => {
  const u = usage(s)
  return {
    t: 'stats',
    stats: {
      state: s.status,
      ...u,
      maxPlayers: s.image.name === 'Paper' ? 40 : null,
      players: u.players === null ? null : players(s).length,
      startedAt: isOn(s) ? Math.floor((started.get(s.id) ?? Date.now()) / 1000) : null,
    },
  }
}
setConsole(
  (serverId): ConsoleHandler =>
    (send) => {
      const s = one(serverId)
      if (!s) return { receive() {}, close() {} }
      const c = get(s)
      c.open.add(send)
      send({ t: 'hello', run: c.run, state: s.status, stats: stats(s).stats, lines: c.lines.slice(-500) })
      let last = s.status
      const timer = setInterval(() => {
        if (s.status !== last) {
          last = s.status
          send({ t: 'state', state: last })
        }
        send(stats(s))
      }, 1000)
      return {
        receive: (m) => {
          if (m.t === 'command') {
            if (!isOn(s)) return send({ t: 'error', code: 'server_offline' })
            say(s, `> ${m.text}`)
            setTimeout(() => command(s, m.text), 60)
          }
        },
        close: () => {
          clearInterval(timer)
          c.open.delete(send)
        },
      }
    },
)
export function startWorld() {
  setInterval(() => {
    for (const s of servers) if (isOn(s)) publish(`server:${s.id}`, 'server.usage', { id: s.id, ...usage(s) })
  }, 2000)
  let n = Math.floor(Date.now() / 1000)
  setInterval(() => {
    n++
    for (const s of servers)
      if (s.status === 'running' && cons.get(s.id)?.open.size) {
        const x = chatter(s, n)
        if (x) say(s, x)
      }
  }, 6500)
}
const S = '/servers/{serverId}'
for (const a of ['start', 'stop', 'restart', 'kill'])
  on(`POST ${S}/power/${a}`, (c) => {
    const s = one(c.p.serverId!)!
    log(`server.power.${a}`, s)
    void power(s, a)
  })
on('POST /servers/power', (c) =>
  c.b.serverIds.map((k: string) => {
    const s = one(k)
    if (s) void power(s, c.b.action)
    return {
      id: k,
      ok: !!s && s.status !== 'suspended',
      code: s?.status === 'suspended' ? 'server_suspended' : null,
    }
  }),
)
on(`POST ${S}/command`, (c) => {
  const s = one(c.p.serverId!)!
  say(s, `> ${c.b.command}`)
  command(s, c.b.command)
})
on(`POST ${S}/connect`, (c) => ({
  directUrl: null,
  relayUrl: `/api/v1/servers/${c.p.serverId}`,
  token: 'demo',
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  online: true,
}))
on(
  `GET ${S}/console/log`,
  (c) =>
    new Response(
      get(one(c.p.serverId!)!)
        .lines.map((l) => l.x)
        .join('\n'),
    ),
)

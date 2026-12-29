/** What the server itself understands. `<player>` and lists after it are completed as well. */
const P = '<player>'
type Node = { [k: string]: Node | string | string[] | null }
const items =
  'diamond iron_ingot gold_ingot netherite_ingot emerald bread cooked_beef golden_apple torch oak_log cobblestone elytra firework_rocket ender_pearl diamond_sword diamond_pickaxe bow arrow shield totem_of_undying'.split(
    ' ',
  )
const effects =
  'speed slowness haste strength instant_health jump_boost regeneration resistance fire_resistance water_breathing invisibility night_vision saturation glowing slow_falling'.split(
    ' ',
  )
const rules =
  'keep_inventory advance_time advance_weather mob_griefing spawn_mobs natural_health_regeneration show_death_messages random_tick_speed players_sleeping_percentage spawn_monsters fire_spread_radius_around_player'.split(
    ' ',
  )
const minecraft: Node = {
  advancement: { grant: P, revoke: P },
  ban: P,
  'ban-ip': P,
  banlist: ['ips', 'players'],
  clear: P,
  deop: P,
  difficulty: ['peaceful', 'easy', 'normal', 'hard'],
  effect: { give: { [P]: effects }, clear: P },
  enchant: P,
  experience: { add: P, set: P, query: P },
  fill: null,
  forceload: ['add', 'remove', 'query'],
  gamemode: { survival: P, creative: P, adventure: P, spectator: P },
  gamerule: rules,
  give: { [P]: items },
  help: null,
  kick: P,
  kill: P,
  list: ['uuids'],
  locate: ['structure', 'biome', 'poi'],
  msg: P,
  op: P,
  pardon: null,
  'pardon-ip': null,
  reload: null,
  'save-all': ['flush'],
  'save-off': null,
  'save-on': null,
  say: null,
  scoreboard: ['objectives', 'players'],
  seed: null,
  setidletimeout: null,
  setworldspawn: null,
  spawnpoint: P,
  stop: null,
  summon: null,
  tellraw: P,
  time: { set: ['day', 'noon', 'night', 'midnight'], add: null, query: ['daytime', 'gametime', 'day'] },
  title: { [P]: ['title', 'subtitle', 'actionbar', 'clear', 'reset'] },
  tp: P,
  transfer: null,
  weather: ['clear', 'rain', 'thunder'],
  whitelist: { add: null, remove: P, list: null, on: null, off: null, reload: null },
  worldborder: ['add', 'center', 'get', 'set', 'warning'],
}
const paper: Node = {
  paper: ['reload', 'version', 'heap', 'entity', 'fixlight', 'chunkinfo', 'mobcaps'],
  plugins: null,
  version: null,
  tps: null,
  mspt: null,
  timings: null,
  spark: ['profiler', 'tps', 'health', 'gc', 'heapsummary'],
  restart: null,
  spigot: ['reload'],
}
const proxy: Node = {
  alert: null,
  find: P,
  glist: ['all'],
  send: { [P]: null },
  server: null,
  shutdown: null,
  velocity: ['info', 'plugins', 'reload', 'dump'],
}
export const treeFor = (software: string | undefined): Node =>
  !software
    ? {}
    : ['velocity'].includes(software)
      ? proxy
      : ['paper', 'purpur', 'folia'].includes(software)
        ? { ...minecraft, ...paper }
        : ['fabric', 'quilt'].includes(software)
          ? minecraft
          : ['forge', 'neoforge'].includes(software)
            ? { ...minecraft, [software]: ['tps', 'mods', 'entity', 'track'] }
            : minecraft
export interface Suggestion {
  text: string
  hint?: string
}
/** Suggestions for the word at the end of the input. Without a match, earlier commands with the same start are offered. */
export function suggest(
  input: string,
  tree: Node,
  o: {
    players: string[]
    history: string[]
    plugins: { name: string; description: string; plugin: string }[]
  },
): { from: number; list: Suggestion[] } {
  const clean = input.replace(/^\//, '')
  const words = clean.split(/\s+/)
  const last = words.pop()!
  const from = input.length - last.length
  let node: Node | string | string[] | null | undefined = tree
  for (const w of words)
    node =
      node && typeof node === 'object' && !Array.isArray(node)
        ? (node[w] ?? (P in node ? node[P] : undefined))
        : undefined
  const raw = node === P ? [P] : Array.isArray(node) ? node : node ? Object.keys(node) : []
  const names = raw.flatMap((x) => (x === P ? [...o.players, '@a', '@p'] : [x]))
  const l = last.toLowerCase()
  const hit = (x: string) => x.toLowerCase().startsWith(l) && x.toLowerCase() !== l
  const list: Suggestion[] = names.filter(hit).map((text) => ({ text }))
  if (!words.length)
    list.push(
      ...o.plugins
        .filter((c) => hit(c.name) && !(c.name in tree))
        .map((c) => ({ text: c.name, hint: c.description || c.plugin })),
    )
  else if (!list.length && node === undefined) list.push(...o.players.filter(hit).map((text) => ({ text })))
  if (list.length || !input) return { from, list: list.slice(0, 8) }
  return {
    from: 0,
    list: [...new Set(o.history)]
      .filter((h) => h.startsWith(input) && h !== input)
      .slice(0, 5)
      .map((text) => ({ text })),
  }
}

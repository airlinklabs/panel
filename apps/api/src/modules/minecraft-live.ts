import { z } from 'zod'
import { conflict, invalid, notFound } from '../core/errors.ts'
import type { serverFiles } from '../core/files.ts'
import type { router } from '../core/http.ts'
import type { ServerAccess } from '../core/policy.ts'
import { parseConfig } from '../mc/configs.ts'
import { at, readNbt, type Tag, writeNbt } from '../mc/nbt.ts'
import { assets, head, itemIcons, tile } from '../mc/pictures.ts'
import { ask, type Info, type Srv } from '../mc/server.ts'
import { parseSnbt } from '../mc/snbt.ts'

type Files = ReturnType<typeof serverFiles>
type Use = (a: ServerAccess, tool: any) => Promise<{ s: Srv; i: Info; f: Files; up: boolean }>

/** Asks the running server for the data of one player. This works without saving the world. */
export async function liveData(s: Srv, who: string, path = ''): Promise<any | null> {
  const r = await ask(
    s,
    `data get entity ${who}${path && ` ${path}`}`,
    /has the following entity data: (.*)$|No entity was found|Unknown or incomplete command/m,
    2500,
    'has the following entity data: |^.*No entity was found',
  ).catch(() => null)
  const t = r?.match?.[1]
  if (!t) return null
  try {
    return parseSnbt(t)
  } catch {
    return null
  }
}
export async function onlinePlayers(s: Srv): Promise<{ online: string[]; max: number | null }> {
  const r = await ask(
    s,
    'list',
    /There are (\d+)(?: of a max(?: of)? |\/)(\d+) players online:?[ \t]*([^\n]*)/,
    3000,
    'There are \\d+(?: of a max(?: of)? |/)\\d+ players online',
  ).catch(() => null)
  if (!r?.match) return { online: [], max: null }
  return {
    max: Number(r.match[2]),
    online: r.match[3]!.replaceAll(/\[[^\]]*\]\s*/g, '')
      .split(',')
      .map((x) => x.trim())
      .filter((x) => /^[^\s"\\@]{1,32}$/.test(x)),
  }
}
const kinds = ['overworld', 'the_nether', 'the_end'] as const
/** Where the regions of a world are. The place depends on the version and on the software. */
async function regionFolders(f: Files, world: string) {
  const folders: Record<(typeof kinds)[number], string[]> = {
    overworld: [`${world}/dimensions/minecraft/overworld/region`, `${world}/region`],
    the_nether: [
      `${world}/dimensions/minecraft/the_nether/region`,
      `${world}_nether/DIM-1/region`,
      `${world}/DIM-1/region`,
    ],
    the_end: [
      `${world}/dimensions/minecraft/the_end/region`,
      `${world}_the_end/DIM1/region`,
      `${world}/DIM1/region`,
    ],
  }
  return Promise.all(
    kinds.map(async (id) => {
      for (const folder of folders[id]) {
        const regions = (await f.list(folder)).flatMap((e) => {
          const m = /^r\.(-?\d{1,6})\.(-?\d{1,6})\.mca$/.exec(e.name)
          return m && e.size > 8192 ? [{ x: Number(m[1]), z: Number(m[2]), v: e.modified }] : []
        })
        if (regions.length) return { id, folder, regions }
      }
      return { id, folder: '', regions: [] }
    }),
  )
}
const worldName = z.string().regex(/^(?!\.)[\w. -]{1,64}$/)
/** Game rules moved to a file of their own in newer versions. */
async function rulesOf(f: Files, world: string) {
  for (const [file, ...path] of [
    [`${world}/data/minecraft/game_rules.dat`, 'data'],
    [`${world}/level.dat`, 'Data', 'GameRules'],
    [`${world}/level.dat`, 'Data', 'game_rules'],
  ] as const) {
    const raw = await f.read(file, 20_000_000).catch(() => null)
    const root = raw && readNbt(raw)
    const tag = root ? at(root, ...path) : undefined
    if (tag?.t === 10 && Object.keys(tag.v).length) return { file, root: root!, tag }
  }
  return null
}
const ruleValue = (t: Tag) => {
  if (t.t === 8) return t.v === 'true' ? true : t.v === 'false' ? false : Number(t.v)
  return t.t === 1 ? !!t.v : Number(t.v)
}

export function pictures(route: ReturnType<typeof router>) {
  route('GET /items', {
    summary: 'Pictures of items',
    policy: { user: true },
    rate: 120,
    query: z.object({ ids: z.string().max(8000) }),
    response: z.record(z.string(), z.string()),
    handler: ({ query }) => itemIcons([...new Set(query.ids.split(','))].slice(0, 200)),
  })
  route('GET /items/names', {
    summary: 'Ids of all items in the newest version of the game',
    policy: { user: true },
    response: z.array(z.string()),
    handler: async () => Object.keys((await assets().catch(() => null))?.items ?? {}),
  })
  route('GET /heads/:uuid', {
    summary: 'The head of a player as a picture',
    policy: { user: true },
    raw: true,
    // Ids of Bedrock players do not follow the rules for UUIDs, only their shape.
    params: z.object({ uuid: z.guid() }),
    query: z.object({ name: z.string().max(40).default('') }),
    handler: async ({ params, query, reply }) => {
      const b = await head(params.uuid.toLowerCase(), query.name).catch(() => {
        throw notFound('player')
      })
      reply.headers({ 'content-type': 'image/png', 'cache-control': 'private, max-age=3600' }).send(b)
    },
  })
  route('GET /default-icon', {
    summary: 'The picture that the game shows for servers without an own one',
    policy: { user: true },
    raw: true,
    handler: async ({ reply }) => {
      const a = await assets().catch(() => null)
      if (!a?.server) throw notFound('icon')
      reply
        .headers({ 'content-type': 'image/png', 'cache-control': 'private, max-age=86400' })
        .send(Buffer.from(a.server, 'base64'))
    },
  })
}

const saved = new Map<string, number>()
/** New land is only on the disk after a save. Asks for one at most once a minute. */
async function saveWorld(s: Srv) {
  if (Date.now() - (saved.get(s.id) ?? 0) < 60_000) return
  if (saved.size > 5000) saved.clear()
  saved.set(s.id, Date.now())
  await ask(
    s,
    'save-all',
    /Saved the (game|world)/,
    6000,
    'Saving the game|Saved the (game|world)|Saving chunks for|All chunks are saved|All dimensions are saved',
  ).catch(() => null)
}
export function live(
  route: ReturnType<typeof router>,
  use: Use,
  did: (actor: any, s: Srv, action: string, changes?: Record<string, any>) => Promise<unknown>,
) {
  // ── Map ─────────────────────────────────────────────────────────────────
  const levelOf = async (f: Files) =>
    String(
      parseConfig((await f.text('server.properties')) ?? '', 'properties').find(
        (x) => x.path[0] === 'level-name',
      )?.value || 'world',
    )
  route('GET /map', {
    summary: 'Generated parts of a world',
    policy: { server: 'server.files.read' },
    query: z.object({ world: worldName.optional() }),
    response: z.object({
      world: z.string(),
      spawn: z.object({ x: z.number(), z: z.number() }),
      dimensions: z.array(
        z.object({
          id: z.string(),
          regions: z.array(z.object({ x: z.number(), z: z.number(), v: z.number() })),
        }),
      ),
    }),
    handler: async ({ access, query }) => {
      const { s, f, up } = await use(access, 'worlds')
      if (up) await saveWorld(s)
      const world = query.world ?? (await levelOf(f))
      const [d, raw] = await Promise.all([
        regionFolders(f, world),
        f.read(`${world}/level.dat`, 20_000_000).catch(() => null),
      ])
      let spawn = { x: 0, z: 0 }
      try {
        const data = raw ? at(readNbt(raw), 'Data') : undefined
        const pos = at(data, 'spawn', 'pos')?.v
        if (pos) spawn = { x: Number(pos[0]), z: Number(pos[2]) }
        else spawn = { x: Number(at(data, 'SpawnX')?.v ?? 0), z: Number(at(data, 'SpawnZ')?.v ?? 0) }
      } catch {
        // A damaged world can still have a map.
      }
      return { world, spawn, dimensions: d.map(({ id, regions }) => ({ id, regions })) }
    },
  })
  route('GET /map/tile', {
    summary: 'One region of 512×512 blocks as a picture',
    policy: { server: 'server.files.read' },
    raw: true,
    rate: 1200,
    query: z.object({
      world: worldName,
      dimension: z.enum(kinds),
      x: z.coerce.number().int().min(-60_000).max(60_000),
      z: z.coerce.number().int().min(-60_000).max(60_000),
      v: z.coerce.number(),
    }),
    handler: async ({ access, query: q, reply }) => {
      const { s, f } = await use(access, 'worlds')
      const b = await tile(
        [s.id, q.world, q.dimension, q.x, q.z, q.v].join('|'),
        async () => {
          const d = (await regionFolders(f, q.world)).find((x) => x.id === q.dimension)!
          return d.folder ? f.read(`${d.folder}/r.${q.x}.${q.z}.mca`, 120_000_000) : null
        },
        q.dimension === 'the_nether',
      )
      if (!b) return void reply.code(204).send()
      reply
        .headers({ 'content-type': 'image/png', 'cache-control': 'private, max-age=604800, immutable' })
        .send(b)
    },
  })
  route('GET /map/players', {
    summary: 'Where online players are',
    policy: { server: 'server.players.read' },
    rate: 60,
    response: z.array(
      z.object({ name: z.string(), uuid: z.string(), x: z.number(), z: z.number(), dimension: z.string() }),
    ),
    handler: async ({ access }) => {
      const { s, f } = await use(access, 'players')
      if (s.state !== 'running') return []
      const { online } = await onlinePlayers(s)
      const ids = new Map(((await f.json<any[]>('usercache.json')) ?? []).map((x) => [x.name, x.uuid]))
      const out: { name: string; uuid: string; x: number; z: number; dimension: string }[] = []
      for (const name of online.slice(0, 20)) {
        const pos = await liveData(s, name, 'Pos')
        const dim = await liveData(s, name, 'Dimension')
        if (Array.isArray(pos))
          out.push({
            name,
            uuid: ids.get(name) ?? '00000000-0000-3000-8000-000000000000',
            x: pos[0],
            z: pos[2],
            dimension: String(dim ?? 'minecraft:overworld').replace(/^minecraft:/, ''),
          })
      }
      return out
    },
  })

  // ── Game rules of a world ───────────────────────────────────────────────
  const rule = z.union([z.boolean(), z.number().int().min(-2147483648).max(2147483647)])
  route('GET /worlds/:name/rules', {
    summary: 'Game rules of a world',
    policy: { server: 'server.files.read' },
    params: z.object({ serverId: z.string(), name: worldName }),
    response: z.record(z.string(), rule),
    handler: async ({ access, params }) => {
      const { f } = await use(access, 'worlds')
      const r = await rulesOf(f, params.name)
      if (!r) throw conflict('world_not_generated')
      return Object.fromEntries(
        Object.entries(r.tag.v as Record<string, Tag>)
          .map(([k, t]) => [k.replace(/^minecraft:/, ''), ruleValue(t)] as const)
          .filter(([, v]) => typeof v === 'boolean' || Number.isInteger(v)),
      )
    },
  })
  route('PATCH /worlds/:name/rules', {
    summary: 'Change game rules. A running server gets them at once.',
    policy: { server: 'server.files.write' },
    params: z.object({ serverId: z.string(), name: worldName }),
    body: z.record(z.string().regex(/^[\w:.]{1,80}$/), rule),
    handler: async ({ actor, access, params, body }) => {
      const { s, f, up } = await use(access, 'worlds')
      const r = await rulesOf(f, params.name)
      if (!r) throw conflict('world_not_generated')
      const entries = Object.entries(body).slice(0, 200)
      if (up && params.name === (await levelOf(f))) {
        if (s.state !== 'running') throw conflict('server_busy')
        for (const [k, v] of entries) {
          const a = await ask(
            s,
            `gamerule ${k} ${v}`,
            /Gamerule .* is now set to|Incorrect argument|Unknown or incomplete|Integer must/i,
            5000,
          )
          if (!a.match || !/now set/i.test(a.match[0])) throw invalid('rule_refused', { rule: k })
        }
      } else {
        if (up) throw conflict('server_running')
        const tags = r.tag.v as Record<string, Tag>
        for (const [k, v] of entries) {
          const t = tags[k] ?? tags[`minecraft:${k}`]
          if (!t) throw invalid('rule_refused', { rule: k })
          t.v = t.t === 8 ? String(v) : Number(v)
        }
        await f.write(r.file, writeNbt(r.root))
      }
      await did(actor, s, 'world.rules', { world: params.name, ...body })
    },
  })
}

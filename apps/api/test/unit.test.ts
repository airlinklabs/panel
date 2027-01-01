import { strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { decrypt, encrypt, hashPassword, uuidv7, verifyPassword } from '../src/core/crypto.ts'
import { exportEgg, importEgg } from '../src/core/egg.ts'
import { isPublicAddress } from '../src/core/net.ts'
import { editConfig, parseConfig } from '../src/mc/configs.ts'
import { plain, readNbt, writeNbt } from '../src/mc/nbt.ts'
import { mergePacks } from '../src/mc/packs.ts'
import { fromPterodactyl, pterodactylSchedule } from '../src/modules/automations.ts'

describe('config editor', () => {
  const changed = (a: string, b: string) => {
    const [x, y] = [a.split('\n'), b.split('\n')]
    return y.filter((l, i) => l !== x[i])
  }
  it('changes one YAML value and keeps everything else', () => {
    const t = '# Head\na:\n  # Why\n  b: 1 # one\n  c: "x"\nlist:\n- 1\n- 2\nunknown: ~\n'
    expect(changed(t, editConfig(t, 'yaml', [{ path: ['a', 'b'], value: 2 }]))).toEqual(['  b: 2 # one'])
    expect(parseConfig(t, 'yaml').find((f) => f.path.join('.') === 'a.b')?.comment).toContain('Why')
  })
  it('handles properties with escapes', () => {
    const t = '#x\nmotd=A \\u00a7cB\nmax-players=20\n'
    expect(changed(t, editConfig(t, 'properties', [{ path: ['max-players'], value: 5 }]))).toEqual([
      'max-players=5',
    ])
  })
  it('replaces a TOML array that spans lines', () => {
    const t =
      'bind = "0.0.0.0:1"\n[servers]\nlobby = "a"\ntry = [ # first\n  "lobby", # ] inside a comment\n  "b]"\n]\n[forced-hosts]\n"x.y" = ["lobby"]\n'
    const r = editConfig(t, 'toml', [{ path: ['servers', 'try'], value: ['new'] }])
    expect(r).toBe(
      'bind = "0.0.0.0:1"\n[servers]\nlobby = "a"\ntry = ["new"]\n[forced-hosts]\n"x.y" = ["lobby"]\n',
    )
  })
})
it('writes NBT exactly as it was read', () => {
  const root = {
    t: 10,
    v: {
      Data: {
        t: 10,
        v: {
          Name: { t: 8, v: 'Wörld' },
          Time: { t: 4, v: 12345678901234n },
          List: { t: 9, l: 8, v: [{ t: 8, v: 'a' }] },
        },
      },
    },
  }
  const bytes = writeNbt(root as any)
  expect(writeNbt(readNbt(bytes)).equals(bytes)).toBe(true)
  expect(plain(readNbt(bytes)).Data.Name).toBe('Wörld')
})
describe('resource packs', () => {
  const zip = (o: Record<string, unknown>) =>
    Buffer.from(
      zipSync(
        Object.fromEntries(
          Object.entries(o).map(([k, v]) => [k, strToU8(typeof v === 'string' ? v : JSON.stringify(v))]),
        ),
      ),
    )
  const a = zip({
    'pack.mcmeta': { pack: { pack_format: 40, description: 'a' } },
    'assets/minecraft/lang/en_us.json': { x: 'A' },
    't.png': 'A',
  })
  const b = zip({
    'in/pack.mcmeta': { pack: { pack_format: 46, description: 'b' } },
    'in/assets/minecraft/lang/en_us.json': { x: 'B', y: 'B' },
    'in/t.png': 'B',
  })
  it('merges JSON, reports real conflicts and follows the choice', () => {
    const m = mergePacks([a, b], { 't.png': 1 })
    const f = unzipSync(m.data)
    expect(JSON.parse(Buffer.from(f['assets/minecraft/lang/en_us.json']!).toString())).toEqual({
      x: 'A',
      y: 'B',
    })
    expect(Buffer.from(f['t.png']!).toString()).toBe('B')
    expect(m.conflicts.map((c) => c.path)).toEqual(['t.png'])
    expect(mergePacks([a, b], { 't.png': 1 }).sha1).toBe(m.sha1)
  })
})
describe('eggs', () => {
  const base = {
    name: 'X',
    author: 'a@b.c',
    startup: 'java -jar {{SERVER_JARFILE}}',
    config: {
      files:
        '{"server.properties":{"parser":"properties","find":{"server-port":"{{server.build.default.port}}"}}}',
      startup: '{"done":")! For help"}',
      logs: '{}',
      stop: 'stop',
    },
    scripts: { installation: { script: 'echo', container: 'alpine', entrypoint: 'ash' } },
    variables: [
      {
        name: 'Jar',
        description: '',
        env_variable: 'SERVER_JARFILE',
        default_value: 'server.jar',
        user_viewable: true,
        user_editable: true,
        rules: 'required|regex:/^([\\w\\d._-]+)(\\.jar)$/',
      },
    ],
  }
  it('reads both Pterodactyl formats the same way', () => {
    const v1 = importEgg(JSON.stringify({ ...base, meta: { version: 'PTDL_v1' }, images: ['i:1'] })).spec
    const v2 = importEgg(
      JSON.stringify({ ...base, meta: { version: 'PTDL_v2' }, docker_images: { 'i:1': 'i:1' } }),
    ).spec
    expect({ ...v1, images: 0 }).toEqual({ ...v2, images: 0 })
    expect(v2.images[0]!.ref).toBe('i:1')
  })
  it('survives an export and a new import', () => {
    const s = importEgg(
      JSON.stringify({ ...base, meta: { version: 'PTDL_v2' }, docker_images: { 'Java 21': 'i:1' } }),
    ).spec
    expect(importEgg(JSON.stringify(exportEgg(s, null))).spec).toEqual(s)
  })
  it('refuses other documents', () => {
    expect(() => importEgg('{"a":1}')).toThrow()
    expect(() => importEgg('not json: [')).toThrow()
  })
})
describe('secrets', () => {
  it('binds encrypted values to their place', () => {
    const c = encrypt('s', 'a:b:1')
    expect(decrypt(c, 'a:b:1')).toBe('s')
    expect(() => decrypt(c, 'a:b:2')).toThrow()
  })
  it('checks passwords', async () => {
    const h = await hashPassword('correct')
    expect(await verifyPassword('correct', h)).toBe(true)
    expect(await verifyPassword('wrong', h)).toBe(false)
  })
  it('knows private addresses', () => {
    for (const a of [
      '127.0.0.1',
      '10.1.1.1',
      '169.254.169.254',
      '192.168.1.1',
      '100.64.0.1',
      '::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '0.0.0.0',
      '64:ff9b::7f00:1',
    ])
      expect(isPublicAddress(a), a).toBe(false)
    for (const a of ['1.1.1.1', '2606:4700::1111']) expect(isPublicAddress(a), a).toBe(true)
  })
})
it('turns a Pterodactyl schedule into an automation', () => {
  const r = fromPterodactyl(
    pterodactylSchedule.parse({
      name: 'Nightly',
      is_active: true,
      only_when_online: 1,
      cron: { minute: '0', hour: '4', day_of_month: '*', month: '*', day_of_week: '*' },
      tasks: [
        { sequence_id: 2, action: 'power', payload: 'restart', time_offset: 60 },
        { sequence_id: 1, action: 'command', payload: 'say hi', time_offset: 0 },
      ],
    }),
  )
  expect(r.graph.actions.map((a) => a.action.type)).toEqual(['command', 'delay', 'power'])
  expect(r.graph.triggers[0]).toMatchObject({ type: 'cron', expression: '0 4 * * *', onlyWhenOnline: true })
})
it('ids made one after another keep their order', () => {
  const l = Array.from({ length: 20_000 }, uuidv7)
  expect(new Set(l).size).toBe(l.length)
  expect([...l].sort()).toEqual(l)
  expect(
    l.every((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x)),
  ).toBe(true)
})

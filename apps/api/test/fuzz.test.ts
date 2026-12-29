import { imageSpec } from '@airlink/schemas'
import { expect, test } from 'vitest'
import { exportEgg, importEgg } from '../src/core/egg.ts'

/** Eggs come from strangers. Damaged ones must give a clear error, never a crash or an endless loop. */
const good = JSON.stringify({
  meta: { version: 'PTDL_v2' },
  name: 'Test',
  author: 'a@example.com',
  docker_images: { 'Java 21': 'example/java:21' },
  startup: 'java -jar {{SERVER_JARFILE}}',
  config: {
    files:
      '{"server.properties":{"parser":"properties","find":{"server-port":"{{server.build.default.port}}"}}}',
    startup: '{"done":"Done"}',
    stop: 'stop',
    logs: '{}',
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
      rules: 'required|string|max:20',
    },
  ],
})
let seed = 7
const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
const junk = [
  'null',
  '[]',
  '{}',
  '""',
  '0',
  '-1',
  '1e999',
  'true',
  '"\\u0000"',
  '"{{"',
  '"regex:/(a+)+$/"',
  '{"__proto__":{"x":1}}',
]

test('damaged eggs give an error or a valid egg', () => {
  let read = 0
  for (let i = 0; i < 5000; i++) {
    let s = good
    for (let k = rnd(3) + 1; k--; ) {
      const at = rnd(s.length)
      if (rnd(2)) s = s.slice(0, at) + s.slice(at + rnd(6) + 1)
      else {
        const values = [...s.matchAll(/:(\{|\[|"[^"]*"|true)/g)]
        const v = values[rnd(values.length || 1)]
        if (v) s = `${s.slice(0, v.index + 1)}${junk[rnd(junk.length)]}${s.slice(v.index + v[0].length)}`
      }
    }
    let egg: ReturnType<typeof importEgg>
    try {
      egg = importEgg(s)
    } catch (e) {
      expect((e as { code?: string }).code, `${(e as Error).stack}\n${s}`).toMatch(/^[a-z_.]+$/)
      continue
    }
    read++
    imageSpec.parse(egg.spec)
    importEgg(JSON.stringify(exportEgg(egg.spec, null)))
  }
  expect(read).toBeGreaterThan(500)
  expect(({} as { x?: number }).x).toBeUndefined()
}, 30_000)

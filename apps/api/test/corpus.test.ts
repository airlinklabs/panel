import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { imageSpec, lintImage } from '@airlink/schemas'
import { expect, test } from 'vitest'
import { exportEgg, importEgg } from '../src/core/egg.ts'

/** Real eggs are not part of this repository. tests/eggs.sh downloads public collections and runs this. */
const dir = process.env.AIRLINK_EGG_CORPUS
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((e) => {
    const p = join(d, e)
    return e === '.git' || e === '.github' || e === 'Fixtures'
      ? []
      : statSync(p).isDirectory()
        ? walk(p)
        : /egg.*\.(json|ya?ml)$/i.test(e)
          ? [p]
          : []
  })
test.skipIf(!dir)('imports and exports every public egg', () => {
  const failed: string[] = []
  const codes: Record<string, number> = {}
  const files = walk(dir!)
  expect(files.length).toBeGreaterThan(500)
  for (const f of files) {
    try {
      const egg = importEgg(readFileSync(f, 'utf8'))
      for (const w of egg.warnings) codes[w.code] = (codes[w.code] ?? 0) + 1
      const again = importEgg(JSON.stringify(exportEgg(egg.spec, null)))
      for (const k of ['startup', 'variables', 'install', 'stop', 'done', 'configs'] as const)
        expect(again.spec[k], `${f} ${k}`).toEqual(egg.spec[k])
      for (const i of lintImage(imageSpec.parse(egg.spec)))
        if (i.level === 'error') codes[`lint:${i.code}`] = (codes[`lint:${i.code}`] ?? 0) + 1
      if (process.env.AIRLINK_EGG_VERBOSE)
        for (const i of lintImage(egg.spec))
          if (i.level === 'error') console.log(f.slice(dir!.length), i.code, i.at, i.detail)
    } catch (e) {
      failed.push(`${f.slice(dir!.length)}: ${(e as Error).message.slice(0, 200)}`)
    }
  }
  console.log(files.length, 'eggs', codes)
  expect(failed).toEqual([])
})

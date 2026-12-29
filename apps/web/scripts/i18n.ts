/**
 * Collects every text of the interface. `--check` (used in CI) changes nothing and fails when
 *  - a language misses a text or its placeholders differ,
 *  - an error code or activity code of the panel or daemon has no text.
 * The daemon has a repository of its own. Its code is read from AIRLINK_DAEMON or from the folder "daemon" next to this one.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = join(import.meta.dirname, '../../..')
const web = join(root, 'apps/web')
const check = process.argv.includes('--check')
const walk = (d: string, ok: RegExp): string[] =>
  readdirSync(d, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && ok.test(f.name) && !f.parentPath.includes('/gen'))
    .map((f) => join(f.parentPath, f.name))
const problems: string[] = []

const texts = new Set<string>()
for (const f of walk(join(web, 'src'), /\.tsx?$/)) {
  const code = readFileSync(f, 'utf8')
  for (const m of code.matchAll(
    /(?<![\w.$])(?:t|msg)\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`([^`$]*)`)/g,
  ))
    texts.add((m[1] ?? m[2] ?? m[3])!.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c)))
  // t(cond ? 'a' : 'b') hides texts from this script.
  for (const m of code.matchAll(/(?<![\w.$])t\(\s*[\w.!]+\s*\?\s*'[^']*'/g))
    problems.push(`${f.slice(web.length + 1)}: write "cond ? t('a') : t('b')" instead of ${m[0]}…`)
}
const en = Object.fromEntries([...texts].sort((a, b) => (a < b ? -1 : 1)).map((x) => [x, x]))
const file = (l: string) => join(web, `locales/${l}.json`)
const read = (l: string): Record<string, string> => {
  try {
    return JSON.parse(readFileSync(file(l), 'utf8'))
  } catch {
    return {}
  }
}
const save = (l: string, v: Record<string, string>) =>
  writeFileSync(file(l), `${JSON.stringify(v, null, 1)}\n`)
if (check) {
  if (JSON.stringify(read('en')) !== JSON.stringify(en))
    problems.push('locales/en.json is old. Run: pnpm --filter @airlink/web i18n')
} else save('en', en)

/** Placeholders outside and inside of plural cases, without the case names. */
const holes = (s: string) =>
  // The branches of a plural are texts, not placeholders: one {minute} other {# minutes}
  [
    ...new Set(
      [
        ...s
          .replace(/(?:\b(?:zero|one|two|few|many|other)|=\d+)\s*\{/g, '')
          .matchAll(/\{\s*(\w+)\s*(?=[,}])/g),
      ].map((m) => m[1]!),
    ),
  ]
    .sort()
    .join()
const balanced = (s: string) => {
  let n = 0
  for (const c of s) {
    if (c === '{') n++
    if (c === '}' && --n < 0) return false
  }
  return n === 0
}
for (const l of readdirSync(join(web, 'locales'))
  .filter((f) => f !== 'en.json')
  .map((f) => f.slice(0, -5))) {
  const all = read(l)
  const missing = Object.keys(en).filter((k) => !all[k])
  const old = Object.keys(all).filter((k) => !(k in en))
  if (missing.length) {
    problems.push(
      `${l}: ${missing.length} texts are not translated:\n    ${missing.slice(0, 20).join('\n    ')}`,
    )
    if (!check) writeFileSync(join(root, `.dev/i18n-${l}-missing.json`), JSON.stringify(missing, null, 1))
  }
  for (const [k, v] of Object.entries(all))
    if (k in en && (holes(k) !== holes(v) || !balanced(v))) problems.push(`${l}: placeholders differ: ${k}`)
  if (!check && old.length)
    save(
      l,
      Object.fromEntries(
        Object.entries(all)
          .filter(([k]) => k in en)
          .sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
    )
  if (check && old.length)
    problems.push(`${l}: ${old.length} texts are no longer used. Run: pnpm --filter @airlink/web i18n`)
}

// Codes: the server sends them, the interface has to know them.
const api = walk(join(root, 'apps/api/src'), /\.ts$/)
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n')
const crates = join(resolve(process.env.AIRLINK_DAEMON ?? join(root, '../daemon')), 'crates')
if (!existsSync(crates)) console.warn('The code of the daemon is not here, so its codes are not checked.')
const daemon = (existsSync(crates) ? walk(crates, /\.rs$/) : [])
  .map((f) => readFileSync(f, 'utf8').split('#[cfg(test)]')[0])
  .join('\n')
const all = (s: string, r: RegExp) => [...s.matchAll(r)].map((m) => m[1]!)
const known = (name: string) =>
  new Set(all(readFileSync(join(web, name), 'utf8'), /(?<=[{,\n]\s*)'?([a-z][\w.]*)'?: (?:msg\(|\[|'|t\()/g))
const errors = new Set([
  ...all(api, /\b(?:conflict|invalid|JobError)\('([a-z][a-z0-9_]+)'/g),
  ...all(api, /ApiError\(\d+, '([a-z][a-z0-9_]+)'/g),
  ...all(daemon, /Fail::new\(\s*"([a-z][a-z0-9_]+)"/g),
  ...all(daemon, /\(4\d\d, "([a-z_]+)"/g),
  ...all(daemon, /StatusCode::\w+, "([a-z_]+)"/g),
  ...all(daemon, /bad\("([a-z_]+)"/g),
])
const have = known('src/lib/errors.ts')
const without = [...errors].filter((e) => !have.has(e)).sort()
if (without.length) problems.push(`error codes without a text in lib/errors.ts:\n    ${without.join(' ')}`)
const actions = new Set([
  ...all(api, /\baction: '([a-z][\w.]+)'/g),
  ...all(daemon, /"((?:file|sftp|git)\.[a-z_.]+)"/g),
])
const named = known('src/app/activity.tsx')
// Most are put together from a thing and a verb.
const silent = [...actions]
  .filter(
    (a) =>
      a.includes('.') &&
      !named.has(a) &&
      !(named.has(a.slice(0, a.lastIndexOf('.'))) && named.has(a.slice(a.lastIndexOf('.') + 1))),
  )
  .sort()
if (silent.length)
  problems.push(`activity codes without a text in app/activity.tsx:\n    ${silent.join(' ')}`)
const phases = new Set([
  ...all(api, /phase: '([a-z_]+)'/g),
  ...all(daemon, /"phase": "([a-z_]+)"/g),
  ...all(daemon, /phase\("([a-z_]+)"/g),
])
const shown = known('src/app/jobs.tsx')
const mute = [...phases].filter((p) => !shown.has(p)).sort()
if (mute.length) problems.push(`steps of tasks without a text in app/jobs.tsx:\n    ${mute.join(' ')}`)

console.log(`${texts.size} texts, ${errors.size} error codes, ${actions.size} activity codes`)
if (problems.length) {
  console.error(problems.map((p) => `- ${p}`).join('\n'))
  process.exit(1)
}

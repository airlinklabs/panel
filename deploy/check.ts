/** Checks the finished build: `node deploy/check.ts`. Fails when a library has an unexpected licence or the first page grew too large. */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const root = resolve(import.meta.dirname, '..')
const read = (f: string) => readFileSync(join(root, f), 'utf8')
const problems: string[] = []

const allowed = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'Unlicense',
  'MPL-2.0',
  'CC0-1.0',
  'Python-2.0',
])
/** Libraries that do not name their licence in package.json, checked by hand. */
const known: Record<string, string> = { ssh2: 'MIT' }
let count = 0
for (const f of ['apps/api/dist/packages.json', 'apps/web/dist-packages.json'])
  for (const p of JSON.parse(read(f)) as { name: string; version: string; license: string }[]) {
    count++
    const l = p.license === 'unknown' ? (known[p.name] ?? 'unknown') : p.license
    const ok = l
      .replace(/[()]/g, '')
      .split(' OR ')
      .some((o) => o.split(' AND ').every((x) => allowed.has(x.trim())))
    if (!ok) problems.push(`${p.name} ${p.version} has the licence ${l}`)
  }

const html = read('apps/web/dist/index.html')
const files = [...new Set([...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]!))]
const size = files.reduce(
  (n, f) => n + gzipSync(readFileSync(join(root, 'apps/web/dist', f)), { level: 9 }).length,
  0,
)
if (!files.length) problems.push('index.html loads no scripts')
if (size > 250_000)
  problems.push(`the first page loads ${(size / 1000).toFixed(1)} KB of JavaScript, 250 KB is the limit`)
if (!existsSync(join(root, 'apps/web/dist/index.html'))) problems.push('the web app is missing')

console.log(`${count} libraries, ${(size / 1000).toFixed(1)} KB of JavaScript (gzip) for the first page`)
if (problems.length) {
  console.error(problems.map((p) => `- ${p}`).join('\n'))
  process.exit(1)
}

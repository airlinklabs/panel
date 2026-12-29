import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Runs the commands of the documentation as they are written there.
export const root = join(import.meta.dirname, '../..')
export const docs = join(root, 'apps/docs/src/content/docs')
export const read = (page: string) => readFileSync(join(docs, `${page}.md`), 'utf8')
export const blocks = (page: string, lang: string) =>
  [...read(page).matchAll(new RegExp(`^\`\`\`${lang}(?: [^\\n]*)?\\n([\\s\\S]*?)^\`\`\``, 'gm'))].map(
    (m) => m[1]!,
  )
export const run = (script: string, env: Record<string, string>) =>
  execFileSync('bash', ['-c', `set -euo pipefail\n${script}`], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

// Finds links in the built pages that lead nowhere.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const base = (process.env.DOCS_BASE ?? '/panel').replace(/\/$/, '')
const pages = readdirSync('dist', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.html'))
const read = (f: string) => readFileSync(join('dist', f), 'utf8')
const bad: string[] = []
for (const f of pages) {
  const at = new URL(`http://x${base}/${f.replace(/index\.html$/, '')}`)
  for (const [, href] of read(f).matchAll(/<a[^>]*\shref="([^"]+)"/g)) {
    const u = new URL(href!.replaceAll('&amp;', '&'), at)
    if (u.host !== 'x') continue
    const path = decodeURIComponent(u.pathname.slice(base.length + 1))
    const file = /\.\w+$/.test(path) ? path : join(path, 'index.html')
    if (!u.pathname.startsWith(`${base}/`) || !existsSync(join('dist', file))) bad.push(`${f}: ${href}`)
    else if (u.hash && !read(file).includes(`id="${decodeURIComponent(u.hash.slice(1))}"`))
      bad.push(`${f}: ${href}`)
  }
}
if (bad.length) {
  console.error(`Broken links:\n${[...new Set(bad)].join('\n')}`)
  process.exit(1)
}
console.log(`${pages.length} pages, all links work.`)

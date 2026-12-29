import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** Extensions share the panel's copy of React and its interface parts. These small modules hand them out. */
const shared: Record<string, () => Promise<string[]>> = {
  react: async () => Object.keys(await import('react')),
  'jsx-runtime': async () => Object.keys(await import('react/jsx-runtime')),
  'react-dom': async () => Object.keys(await import('react-dom')),
  ui: async () => (await import('./src/lib/sdk-exports.ts')).uiExports,
  theme: async () => ['defineTheme'],
}
async function shim(name: string) {
  const names = (await shared[name]!()).filter(
    (n) => n !== 'default' && n !== 'module.exports' && !n.startsWith('__CLIENT'),
  )
  return `const m = globalThis.__airlink[${JSON.stringify(name)}];\nexport default m.default ?? m;\n${names.map((n) => `export const ${n} = m.${n};`).join('\n')}\n`
}
const sharedModules = (): Plugin => ({
  name: 'airlink-shared',
  async generateBundle() {
    for (const n of Object.keys(shared))
      this.emitFile({ type: 'asset', fileName: `shared/${n}.js`, source: await shim(n) })
  },
  configureServer(s) {
    s.middlewares.use(async (req, res, next) => {
      const n = /^\/shared\/([\w-]+)\.js$/.exec(req.url ?? '')?.[1]
      if (!n || !shared[n]) return next()
      res.setHeader('content-type', 'text/javascript')
      res.end(await shim(n))
    })
  },
})
/** Static hosts show 404.html for unknown addresses. With the same page there, links into the demo work. */
const fallback = (): Plugin => ({
  name: 'airlink-fallback',
  enforce: 'post',
  generateBundle(_o, bundle) {
    const i = bundle['index.html']
    if (i?.type === 'asset') this.emitFile({ type: 'asset', fileName: '404.html', source: i.source })
  },
})

/** Without its own address there is no service worker and nothing to install. */
const inFrame = (): Plugin => ({
  name: 'airlink-embed',
  transformIndexHtml: (html) =>
    html
      .replace(/\s*<link rel="manifest"[^>]*>/, '')
      .replaceAll('"/shared/', '"./shared/')
      .replace('<title>Airlink</title>', '<title>Airlink demo</title>'),
})

/** Lists the libraries inside the build for the bill of materials. */
const packages = (): Plugin => ({
  name: 'airlink-packages',
  writeBundle() {
    const dirs = new Set(
      [...this.getModuleIds()].flatMap(
        (id) => /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+\//.exec(id.replace('\0', ''))?.[0] ?? [],
      ),
    )
    const list = [...dirs]
      .filter((d) => existsSync(`${d}package.json`))
      .map((d) => {
        const j = JSON.parse(readFileSync(`${d}package.json`, 'utf8'))
        return {
          name: j.name,
          version: j.version,
          license: typeof j.license === 'string' ? j.license : 'unknown',
        }
      })
    writeFileSync(
      new URL('dist-packages.json', import.meta.url),
      JSON.stringify(
        list.sort((a, b) => a.name.localeCompare(b.name)),
        null,
        1,
      ),
    )
  },
})

const embed = !!process.env.AIRLINK_EMBED
/// <reference types="vitest/config" />
export default defineConfig(({ mode }) => ({
  test: { environment: 'happy-dom' },
  plugins: [
    react(),
    tailwindcss(),
    sharedModules(),
    embed ? inFrame() : mode === 'demo' ? fallback() : packages(),
  ],
  // A demo that runs inside a page of someone else, below any path
  ...(embed ? { base: './' } : {}),
  define: { __DEMO__: JSON.stringify(mode === 'demo'), __EMBED__: JSON.stringify(embed) },
  build: {
    target: 'es2023',
    ...(embed ? { assetsInlineLimit: 200_000, rolldownOptions: { output: { codeSplitting: false } } } : {}),
    outDir: embed ? 'dist-embed' : mode === 'demo' ? 'dist-demo' : 'dist',
    chunkSizeWarningLimit: 700,
  },
  server: {
    port: 5173,
    proxy: Object.fromEntries(
      ['/api', '/extensions', '/health', '/packs'].map((p) => [
        p,
        { target: process.env.AIRLINK_API ?? 'http://localhost:8080', ws: true },
      ]),
    ),
  },
}))

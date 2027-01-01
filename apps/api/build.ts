import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

/** Packs the server and its libraries into a few files, so a release needs neither pnpm nor node_modules. */
const out = new URL('./dist/', import.meta.url).pathname
rmSync(out, { recursive: true, force: true })
mkdirSync(out)
const root = fileURLToPath(new URL('../..', import.meta.url))
const result = await build({
  entryPoints: {
    server: 'src/main.ts',
    cli: 'src/cli.ts',
    packs: 'src/mc/packs.ts',
    render: 'src/mc/render.ts',
  },
  absWorkingDir: new URL('.', import.meta.url).pathname,
  outdir: out,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node26',
  sourcemap: 'linked',
  sourcesContent: false,
  metafile: true,
  logLevel: 'warning',
  // Everything lands in one folder, so files next to the code are found from every chunk.
  chunkNames: '[name]-[hash]',
  define: { 'process.env.AIRLINK_BUNDLED': '"1"', 'process.env.NODE_ENV': '"production"' },
  // Optional native parts. The libraries work without them.
  external: ['pg-native', 'cpu-features', '*.node', 'bufferutil', 'utf-8-validate'],
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; import { dirname as __dn } from 'node:path'; import { fileURLToPath as __fp } from 'node:url'; const require = __cr(import.meta.url), __filename = __fp(import.meta.url), __dirname = __dn(__filename);",
  },
})
const copy = (from: string, to: string) =>
  cpSync(new URL(from, import.meta.url), `${out}${to}`, { recursive: true })
copy('./migrations', 'migrations')
copy('./locales', 'api-locales')
copy('./rules', 'rules')
// The assistant reads the documentation.
copy('../docs/src/content/docs', 'docs')
copy('../../registry', 'registry')
copy('../../deploy/windows', 'windows')
copy('./src/plugins/host.mjs', 'host.mjs')
const geo = './node_modules/@ip-location-db/geo-whois-asn-country-mmdb/'
for (const v of ['ipv4', 'ipv6'])
  copy(`${geo}geo-whois-asn-country-${v}.mmdb`, `geo/geo-whois-asn-country-${v}.mmdb`)
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
writeFileSync(
  `${out}package.json`,
  JSON.stringify({ name: 'airlink-panel', version: pkg.version, type: 'module', license: 'MIT' }),
)
// The bill of materials lists what is really inside, not everything that was installed.
const packages = [
  ...new Set(
    Object.keys(result.metafile.inputs).flatMap(
      (f) => /node_modules\/\.pnpm\/[^/]+\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(f)?.[0] ?? [],
    ),
  ),
  // Data that is copied, not bundled.
  `${relative(root, realpathSync(new URL(geo, import.meta.url)))}/`,
]
writeFileSync(
  `${out}packages.json`,
  JSON.stringify(
    packages
      .map((p) => {
        const j = JSON.parse(
          readFileSync(new URL(`../../${p.replace(/^(\.\.\/)+/, '')}package.json`, import.meta.url), 'utf8'),
        )
        return {
          name: j.name,
          version: j.version,
          license: typeof j.license === 'string' ? j.license : (j.license?.type ?? 'unknown'),
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    null,
    1,
  ),
)
const size = Object.entries(result.metafile.outputs)
  .filter(([f]) => f.endsWith('.js'))
  .reduce((n, [, o]) => n + o.bytes, 0)
console.log(`Server bundle: ${(size / 1e6).toFixed(1)} MB with ${packages.length} libraries`)

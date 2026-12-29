#!/usr/bin/env node
// Creates, builds, packs and signs Airlink plugins and themes.
import { spawnSync } from 'node:child_process'
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import tar from 'tar-stream'

const [cmd, ...rest] = process.argv.slice(2)
const flag = (n) => {
  const i = rest.indexOf(`--${n}`)
  return i < 0 ? undefined : rest.splice(i, 2)[1]
}
const fail = (m) => {
  console.error(m)
  process.exit(1)
}
const help = `airlink-ext init plugin|theme <id> [folder]   Start a new extension
airlink-ext pack [folder] [--out file.tgz]       Build and pack it
airlink-ext dev [folder] --panel <url>           Build, install and reload on every change (AIRLINK_TOKEN: API key)
airlink-ext index <folder> --name <name>         Write index.json for a registry
airlink-ext keygen <file>                        Create a signing key
airlink-ext sign <index.json> --key <file>       Sign a registry index`

async function pack(dir, out) {
  const m = JSON.parse(readFileSync(join(dir, 'airlink.json'), 'utf8'))
  // The panel provides these at runtime, so all extensions share one copy of React and the interface parts.
  const external = ['react', 'react/jsx-runtime', 'react-dom', '@airlink/plugin-sdk/ui', '@airlink/theme-sdk']
  const bundle = async (outfile, name, platform) => {
    const src = ['tsx', 'ts', 'jsx', 'js'].map((e) => join(dir, 'src', `${name}.${e}`)).find(existsSync)
    if (src)
      await build({
        entryPoints: [src],
        outfile: join(dir, outfile),
        bundle: true,
        format: 'esm',
        platform,
        target: platform === 'node' ? 'node24' : 'es2022',
        external: platform === 'node' ? [] : external,
        alias:
          platform === 'node'
            ? { '@airlink/plugin-sdk': new URL('../plugin-sdk/src/index.ts', import.meta.url).pathname }
            : {},
        jsx: 'automatic',
        minify: platform === 'browser',
        logLevel: 'warning',
      })
  }
  if (m.server) await bundle(m.server, 'server', 'node')
  if (m.ui) await bundle(m.ui, 'ui', 'browser')
  if (m.theme?.components) await bundle(m.theme.components, 'theme', 'browser')
  if (m.daemon && existsSync(join(dir, 'daemon', 'Cargo.toml'))) {
    const r = spawnSync(
      'cargo',
      [
        'build',
        '--release',
        '--target',
        'wasm32-unknown-unknown',
        '--target-dir',
        join(dir, 'daemon/target'),
      ],
      { cwd: join(dir, 'daemon'), stdio: 'inherit' },
    )
    if (r.status) fail('The WebAssembly part could not be built.')
    const f = readdirSync(join(dir, 'daemon/target/wasm32-unknown-unknown/release')).find((x) =>
      x.endsWith('.wasm'),
    )
    mkdirSync(join(dir, m.daemon, '..'), { recursive: true })
    cpSync(join(dir, 'daemon/target/wasm32-unknown-unknown/release', f), join(dir, m.daemon))
  }
  const files = [
    'airlink.json',
    'README.md',
    'LICENSE',
    m.server,
    m.ui,
    m.daemon,
    m.theme?.components,
  ].filter((f) => f && existsSync(join(dir, f)))
  const walk = (d) => {
    for (const e of existsSync(join(dir, d)) ? readdirSync(join(dir, d)) : []) {
      const p = join(d, e)
      statSync(join(dir, p)).isDirectory() ? walk(p) : files.push(p)
    }
  }
  walk('assets')
  if (m.migrations) walk(m.migrations)
  const t = tar.pack()
  // Fixed times and order make packages reproducible: the same source gives the same checksum.
  for (const f of files.sort())
    t.entry({ name: relative('.', f), mtime: new Date(0), mode: 0o644 }, readFileSync(join(dir, f)))
  t.finalize()
  const parts = []
  for await (const c of t) parts.push(c)
  const data = gzipSync(Buffer.concat(parts), { level: 9 })
  const file = out ?? `${m.id}-${m.version}.tgz`
  writeFileSync(file, data)
  console.log(`${file}  ${data.length} bytes  sha256 ${createHash('sha256').update(data).digest('hex')}`)
}
async function manifest(file) {
  const x = tar.extract()
  let doc
  x.on('entry', (h, s, next) => {
    const p = []
    s.on('data', (c) => p.push(c)).on('end', () => {
      if (h.name === 'airlink.json') doc = JSON.parse(Buffer.concat(p))
      next()
    })
  })
  await new Promise((ok, no) => {
    x.on('finish', ok).on('error', no)
    x.end(gunzipSync(readFileSync(file)))
  })
  return doc
}
if (cmd === 'init') {
  const [kind, id, to = basename(id ?? '')] = rest
  if (!['plugin', 'theme'].includes(kind) || !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/.test(id ?? ''))
    fail(`Give a kind and an id such as com.example.votes.\n\n${help}`)
  if (existsSync(to) && readdirSync(to).length) fail(`${to} is not empty.`)
  cpSync(new URL(`./templates/${kind}`, import.meta.url), to, { recursive: true })
  const f = join(to, 'airlink.json')
  writeFileSync(f, readFileSync(f, 'utf8').replace('com.example.template', id))
  // Types for the editor come from the copy of Airlink that this tool belongs to.
  const from = (p) => new URL(`../${p}`, import.meta.url).pathname
  const react = from('plugin-sdk/node_modules/@types/react')
  writeFileSync(
    join(to, 'tsconfig.json'),
    `${JSON.stringify({ compilerOptions: { target: 'es2024', module: 'preserve', strict: true, noEmit: true, jsx: 'react-jsx', skipLibCheck: true, types: [], lib: ['es2024', 'dom'], paths: { '@airlink/plugin-sdk': [from('plugin-sdk/src/index.ts')], '@airlink/plugin-sdk/ui': [from('plugin-sdk/src/ui.d.ts')], '@airlink/theme-sdk': [from('theme-sdk/src/index.ts')], react: [react], 'react/jsx-runtime': [`${react}/jsx-runtime.d.ts`] } }, include: ['src'] }, null, 2)}\n`,
  )
  console.log(`Created ${to}. Next: airlink-ext pack ${to}`)
} else if (cmd === 'pack') {
  const out = flag('out')
  await pack(resolve(rest[0] ?? '.'), out)
} else if (cmd === 'dev') {
  const panel = flag('panel')
  const dir = resolve(rest[0] ?? '.')
  const token = process.env.AIRLINK_TOKEN
  if (!panel || !token)
    fail('Give --panel <url> and set AIRLINK_TOKEN to an API key that may manage extensions.')
  const out = join(mkdtempSync(join(tmpdir(), 'airlink-ext-')), 'dev.tgz')
  const m = JSON.parse(readFileSync(join(dir, 'airlink.json'), 'utf8'))
  const push = async () => {
    try {
      await pack(dir, out)
      const r = await fetch(new URL('/api/v1/admin/extensions/upload', panel), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
        body: readFileSync(out),
      })
      const b = await r.json().catch(() => ({}))
      console.log(
        r.ok
          ? `Installed ${b.id} ${b.version}`
          : `The panel refused it: ${b.code ?? r.status} ${JSON.stringify(b.params ?? {})}`,
      )
    } catch (e) {
      console.error(e.message)
    }
  }
  await push()
  // Results of the build would start the next build.
  const built = [m.server, m.ui, m.daemon, m.theme?.components]
    .filter(Boolean)
    .map((f) => f.replace(/^\.\//, ''))
  let timer
  let busy = Promise.resolve()
  watch(dir, { recursive: true }, (_e, f) => {
    if (!f || built.includes(f) || /(^|\/)(node_modules|target|\.git)(\/|$)/.test(f)) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      busy = busy.then(push)
    }, 150)
  })
  console.log(`Watching ${dir}`)
} else if (cmd === 'index') {
  const name = flag('name') ?? 'Registry'
  const report = flag('report')
  const dir = resolve(rest[0] ?? '.')
  const old = existsSync(join(dir, 'index.json'))
    ? JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'))
    : { packages: [] }
  const packages = new Map(
    old.packages.map((p) => [
      p.id,
      { ...p, versions: p.versions.filter((v) => existsSync(join(dir, v.url))) },
    ]),
  )
  for (const f of readdirSync(dir)
    .filter((x) => x.endsWith('.tgz'))
    .sort()) {
    const m = await manifest(join(dir, f))
    const data = readFileSync(join(dir, f))
    const p = packages.get(m.id) ?? { versions: [], tags: [], screenshots: [] }
    const before = p.versions.find((v) => v.version === m.version)
    Object.assign(p, {
      kind: m.kind,
      id: m.id,
      name: m.name,
      description: m.description ?? '',
      author: m.author ?? '',
      ...(m.homepage ? { homepage: m.homepage } : {}),
    })
    p.versions = [
      {
        changelog: '',
        ...before,
        version: m.version,
        airlink: m.airlink,
        url: f,
        sha256: createHash('sha256').update(data).digest('hex'),
        size: data.length,
        permissions: m.permissions ?? [],
      },
      ...p.versions.filter((v) => v.version !== m.version),
    ]
    packages.set(m.id, p)
  }
  writeFileSync(
    join(dir, 'index.json'),
    `${JSON.stringify({ schema: 1, name, ...(report ? { reportUrl: report } : {}), packages: [...packages.values()].filter((p) => p.versions.length) }, null, 2)}\n`,
  )
  console.log(`index.json lists ${packages.size} packages`)
} else if (cmd === 'keygen') {
  if (!rest[0] || existsSync(rest[0])) fail('Give a new file name.')
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  writeFileSync(rest[0], privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  console.log(`Public key: ${publicKey.export({ format: 'jwk' }).x}`)
} else if (cmd === 'sign') {
  const key = flag('key') ?? fail('--key is missing.')
  writeFileSync(
    `${rest[0]}.sig`,
    `${sign(null, readFileSync(rest[0]), createPrivateKey(readFileSync(key))).toString('base64')}\n`,
  )
  console.log(`${rest[0]}.sig written`)
} else {
  console.log(help)
  if (cmd && cmd !== '--help') process.exit(1)
}

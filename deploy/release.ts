/**
 * Prepares a release. Servers build the panel and the daemon themselves, so a published one (`--source`) only holds the installer
 * and a signed list that names the commits of the panel and the daemon. Without `--source` it packs finished programs too, which the installation tests use.
 *
 * `node deploy/release.ts --out release [--version 1.2.3] [--channel stable] [--key release.pem] [--arch amd64,arm64] [--daemon ../daemon]`.
 * `--daemon` is a checkout of the daemon. Without `--source` its binaries have to be in target/<triple>/release. Needs the internet for Node.
 * Without --key a key pair for tests is created next to the output. Real releases are signed in CI.
 */
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values: o } = parseArgs({
  options: {
    out: { type: 'string', default: 'release' },
    version: { type: 'string' },
    channel: { type: 'string', default: 'stable' },
    key: { type: 'string' },
    arch: { type: 'string', default: 'amd64,arm64' },
    releases: { type: 'string', default: 'https://github.com/airlinklabs/panel/releases/download' },
    notes: { type: 'string' },
    'skip-build': { type: 'boolean' },
    source: { type: 'boolean' },
    daemon: { type: 'string' },
  },
})
const root = resolve(import.meta.dirname, '..')
const daemonRoot = resolve(o.daemon ?? process.env.AIRLINK_DAEMON ?? join(root, '../daemon'))
const NODE = '26.15.1'
/** The checksums of this version are in deploy/caddy.sums. Change both together. */
const CADDY = '2.11.9'
const triple = { amd64: 'x86_64-unknown-linux-musl', arm64: 'aarch64-unknown-linux-musl' } as Record<
  string,
  string
>
const run = (cmd: string, args: string[], cwd = root, env: Record<string, string> = {}) =>
  execFileSync(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 1 << 28,
  })
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'))
const version = o.version ?? json(join(root, 'apps/api/package.json')).version
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`${version} is not a version`)

const out = resolve(o.out!)
const dir = join(out, `v${version}`)
const cache = join(root, '.dev/release-cache')
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
mkdirSync(join(out, 'channels'), { recursive: true })
mkdirSync(cache, { recursive: true })
const keyFile = o.key ?? join(out, 'test-key.pem')
if (!existsSync(keyFile)) {
  if (o.key) throw new Error(`${o.key} does not exist`)
  writeFileSync(keyFile, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
  })
}
const key = createPrivateKey(readFileSync(keyFile))
const publicKey = createPublicKey(key).export({ format: 'jwk' }).x!
const signFile = (f: string) =>
  writeFileSync(`${f}.sig`, `${sign(null, readFileSync(f), key).toString('base64')}\n`)
const sha256 = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex')

if (!o['skip-build'] && !o.source) run('pnpm', ['build'])
/** Node for one processor, checked against the list nodejs.org publishes. */
function node(arch: string) {
  const a = arch === 'amd64' ? 'x64' : 'arm64'
  const name = `node-v${NODE}-linux-${a}`
  const file = join(cache, name)
  if (!existsSync(file)) {
    const base = `https://nodejs.org/dist/v${NODE}`
    run('curl', ['-fsSL', '-o', `${file}.tar.xz`, `${base}/${name}.tar.xz`])
    const want = run('curl', ['-fsSL', `${base}/SHASUMS256.txt`])
      .toString()
      .split('\n')
      .find((l) => l.endsWith(` ${name}.tar.xz`))
      ?.split(' ')[0]
    if (!want || want !== sha256(`${file}.tar.xz`)) throw new Error('The Node.js download is damaged')
    const tmp = mkdtempSync(join(cache, 'x-'))
    run('tar', ['-xJf', `${file}.tar.xz`, '-C', tmp, `${name}/bin/node`])
    renameSync(join(tmp, name, 'bin/node'), file)
    rmSync(`${file}.tar.xz`)
    rmSync(tmp, { recursive: true })
  }
  return file
}
/** The same input gives the same archive, so anyone can check a release by building it again. */
const epoch = process.env.SOURCE_DATE_EPOCH ?? run('git', ['log', '-1', '--format=%ct']).toString().trim()
const pack = (from: string, name: string) => {
  run('sh', [
    '-c',
    `tar --sort=name --mtime=@${epoch} --owner=0 --group=0 --numeric-owner -C "$1" -cf - . | gzip -9n > "$2"`,
    'sh',
    from,
    join(dir, name),
  ])
}
const script = readFileSync(join(root, 'deploy/install.sh'), 'utf8')
  .replace('@RELEASE_KEY@', publicKey)
  .replace('@RELEASES@', o.releases!)
const common = (to: string) => {
  writeFileSync(join(to, 'install.sh'), script, { mode: 0o755 })
  copyFileSync(join(root, 'deploy/airlink'), join(to, 'airlink'))
  copyFileSync(join(root, 'deploy/caddy.sums'), join(to, 'caddy.sums'))
  chmodSync(join(to, 'airlink'), 0o755)
  cpSync(join(root, 'deploy/systemd'), join(to, 'systemd'), { recursive: true })
  writeFileSync(join(to, 'version'), `${version}\n`)
  writeFileSync(join(to, 'caddy.version'), `${CADDY}\n`)
  if (existsSync(join(root, 'LICENSE'))) copyFileSync(join(root, 'LICENSE'), join(to, 'LICENSE'))
}
for (const arch of o.source ? [] : o.arch!.split(',')) {
  if (!triple[arch]) throw new Error(`Unknown processor ${arch}`)
  const tmp = mkdtempSync(join(tmpdir(), 'airlink-release-'))
  try {
    const panel = join(tmp, 'panel')
    mkdirSync(panel)
    common(panel)
    copyFileSync(node(arch), join(panel, 'node'))
    chmodSync(join(panel, 'node'), 0o755)
    cpSync(join(root, 'apps/api/dist'), join(panel, 'server'), { recursive: true })
    writeFileSync(
      join(panel, 'server/package.json'),
      JSON.stringify({ ...json(join(panel, 'server/package.json')), version }),
    )
    cpSync(join(root, 'apps/web/dist'), join(panel, 'web'), { recursive: true })
    pack(panel, `airlink-panel-${version}-linux-${arch}.tar.gz`)
    const daemon = join(tmp, 'daemon')
    mkdirSync(daemon)
    common(daemon)
    copyFileSync(join(daemonRoot, 'target', triple[arch]!, 'release/airlinkd'), join(daemon, 'airlinkd'))
    chmodSync(join(daemon, 'airlinkd'), 0o755)
    pack(daemon, `airlink-daemon-${version}-linux-${arch}.tar.gz`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
writeFileSync(join(dir, 'install.sh'), script, { mode: 0o755 })

// Bill of materials (CycloneDX) with everything that ships. Without finished programs, the lock files of the commit say it.
function bill() {
  const rust = JSON.parse(
    run(
      'cargo',
      ['metadata', '--format-version', '1', '--locked', '--filter-platform', triple.amd64!],
      daemonRoot,
    ).toString(),
  ) as {
    packages: { id: string; name: string; version: string; license: string | null; source: string | null }[]
    resolve: {
      nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[]
      root: string | null
    }
  }
  const used = new Set<string>()
  const visit = (id: string) => {
    if (used.has(id)) return
    used.add(id)
    for (const d of rust.resolve.nodes.find((n) => n.id === id)?.deps ?? [])
      if (d.dep_kinds.some((k) => k.kind === null)) visit(d.pkg)
  }
  for (const p of rust.packages) if (p.name === 'airlinkd') visit(p.id)
  const part = (type: string, name: string, v: string, license: string | null, purl: string) => ({
    type,
    name,
    version: v,
    ...(license ? { licenses: [{ expression: license.replaceAll('/', ' OR ') }] } : {}),
    purl,
    'bom-ref': purl,
  })
  writeFileSync(
    join(dir, 'sbom.cdx.json'),
    JSON.stringify(
      {
        bomFormat: 'CycloneDX',
        specVersion: '1.6',
        version: 1,
        metadata: {
          timestamp: new Date(Number(epoch) * 1000).toISOString(),
          component: { type: 'application', name: 'airlink', version },
        },
        components: [
          part('application', 'node', NODE, 'MIT', `pkg:generic/node@${NODE}`),
          part(
            'application',
            'caddy',
            CADDY,
            'Apache-2.0',
            `pkg:golang/github.com/caddyserver/caddy/v2@v${CADDY}`,
          ),
          ...(
            json(join(root, 'apps/api/dist/packages.json')) as {
              name: string
              version: string
              license: string
            }[]
          ).map((p) =>
            part(
              'library',
              p.name,
              p.version,
              p.license === 'unknown' ? null : p.license,
              `pkg:npm/${p.name.replace('@', '%40')}@${p.version}`,
            ),
          ),
          ...(existsSync(join(root, 'apps/web/dist-packages.json'))
            ? (
                json(join(root, 'apps/web/dist-packages.json')) as {
                  name: string
                  version: string
                  license: string
                }[]
              ).map((p) =>
                part(
                  'library',
                  p.name,
                  p.version,
                  p.license === 'unknown' ? null : p.license,
                  `pkg:npm/${p.name.replace('@', '%40')}@${p.version}`,
                ),
              )
            : []),
          ...rust.packages
            .filter((p) => used.has(p.id) && p.source)
            .map((p) => part('library', p.name, p.version, p.license, `pkg:cargo/${p.name}@${p.version}`)),
        ].filter((c, i, all) => all.findIndex((x) => x.purl === c.purl) === i),
      },
      null,
      1,
    ),
  )
}
if (!o.source) bill()

const files = readdirSync(dir).sort()
const head = (dir: string) => run('git', ['rev-parse', 'HEAD'], dir).toString().trim()
const commit = o.source ? `# commit ${head(root)}\n# daemon ${head(daemonRoot)}\n` : ''
writeFileSync(
  join(dir, 'SHA256SUMS'),
  `# airlink ${version}\n${commit}${files.map((f) => `${sha256(join(dir, f))}  ${f}`).join('\n')}\n`,
)
signFile(join(dir, 'SHA256SUMS'))
const channel = join(out, `channels/${o.channel}.json`)
writeFileSync(
  channel,
  JSON.stringify({
    version,
    publishedAt: new Date().toISOString(),
    notes: o.notes && existsSync(o.notes) ? readFileSync(o.notes, 'utf8').slice(0, 20_000) : '',
  }),
)
signFile(channel)
for (const f of files) console.log(`${(statSync(join(dir, f)).size / 1e6).toFixed(1).padStart(7)} MB  ${f}`)
console.log(`Key ${publicKey}`)

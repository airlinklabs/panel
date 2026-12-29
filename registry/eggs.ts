import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { type ImageSpec, imageSpec } from '../packages/schemas/src/image.ts'

/**
 * The eggs of the built-in store. Run `node registry/eggs.ts` after a change and raise the version of the egg:
 * a published version never changes its content.
 */
const AUTHOR = 'Airlink'
const yolk = (name: string, tag: string) => ({ name, ref: `ghcr.io/pelican-eggs/yolks:${tag}` })
const java = [
  yolk('Java 25', 'java_25'),
  yolk('Java 21', 'java_21'),
  yolk('Java 17', 'java_17'),
  yolk('Java 8', 'java_8'),
]
type Var = ImageSpec['variables'][number]
const rules = (s: string) =>
  s.split('|').map((r) => {
    const [name, args] = r.split(/:(.*)/)
    return { name: name!, args: args ? (name === 'regex' ? [args] : args.split(',')) : [] }
  })
const v = (key: string, name: string, def: string, rule: string, description = ''): Var => ({
  key,
  name,
  description,
  default: def,
  viewable: true,
  editable: true,
  rules: rules(rule),
})
const jar = v(
  'SERVER_JARFILE',
  'Server file',
  'server.jar',
  'required|regex:/^[\\w.-]+\\.jar$/',
  'The file that is started.',
)
const version = v(
  'MINECRAFT_VERSION',
  'Minecraft version',
  'latest',
  'required|regex:/^(latest|[\\w.-]{1,20})$/',
  'For example 1.21.11, or latest.',
)
const properties: ImageSpec['configs'] = [
  {
    file: 'server.properties',
    parser: 'properties',
    edits: [
      { match: 'server-ip', value: '0.0.0.0' },
      { match: 'server-port', value: '{{server.build.default.port}}' },
      { match: 'query.port', value: '{{server.build.default.port}}' },
    ],
  },
]
const script = (body: string) => ({
  image: `ghcr.io/pelican-eggs/installers:debian`,
  entrypoint: 'bash',
  script: `#!/bin/bash\nset -euo pipefail\ncd /mnt/server\nget() { curl -fsSL --retry 3 -A airlink-installer "$@"; }\n${body.trim()}\necho "Installed."\n`,
})
const minecraft = (name: string, description: string, install: string, tags: string[]) => ({
  name,
  description,
  startup:
    'java -Xms128M -XX:MaxRAMPercentage=85.0 -Dterminal.jline=false -Dterminal.ansi=true -jar {{SERVER_JARFILE}}',
  images: java,
  stop: { type: 'command' as const, value: 'stop' },
  done: [')! For help, type '],
  configs: properties,
  variables: [version, jar],
  install: script(install),
  features: ['eula', 'java_version', 'pid_limit'],
  tags: ['minecraft', ...tags],
  query: 'minecraft' as const,
  backupHooks: { before: ['save-off', 'save-all flush'], waitFor: 'Saved the game', after: ['save-on'] },
})
/** Paper and Velocity come from the same service. Without a version, the newest one with a stable build is taken. */
const paper = (project: string, variable: string) => `
api=https://fill.papermc.io/v3/projects/${project}
wanted=$${variable}
build=
if [ "$wanted" = latest ]; then
  for x in $(get "$api" | jq -r '[.versions[][]][]' | head -n 15); do
    build=$(get "$api/versions/$x/builds" | jq -c '[.[] | select(.channel == "STABLE" or .channel == "RECOMMENDED")][0] // empty')
    [ -z "$build" ] || { wanted=$x; break; }
  done
fi
[ -n "$build" ] || build=$(get "$api/versions/$wanted/builds/latest")
echo "Downloading ${project} $wanted, build $(jq -r .id <<<"$build")"
get "$(jq -r '.downloads["server:default"].url' <<<"$build")" -o "$SERVER_JARFILE.new"
echo "$(jq -r '.downloads["server:default"].checksums.sha256' <<<"$build")  $SERVER_JARFILE.new" | sha256sum -c -
mv "$SERVER_JARFILE.new" "$SERVER_JARFILE"`
const repo = [
  v(
    'GIT_ADDRESS',
    'Git repository',
    '',
    'nullable|url|max:300',
    'A public repository that is copied when the server is installed. Leave it empty to upload your own files.',
  ),
  v('GIT_BRANCH', 'Branch', '', 'nullable|regex:/^[\\w.\\/-]{1,100}$/', 'Empty means the main branch.'),
]
const clone = `
if [ -n "\${GIT_ADDRESS:-}" ] && [ -z "$(ls -A)" ]; then
  git clone --depth 1 \${GIT_BRANCH:+--branch "$GIT_BRANCH"} -- "$GIT_ADDRESS" .
fi`

const eggs: Record<
  string,
  { version: string; spec: Partial<ImageSpec> & Pick<ImageSpec, 'name' | 'startup' | 'images' | 'stop'> }
> = {
  paper: {
    version: '1.0.0',
    spec: minecraft(
      'Paper',
      'Minecraft: Java Edition with plugins. The usual choice for most servers.',
      paper('paper', 'MINECRAFT_VERSION'),
      ['plugins'],
    ),
  },
  purpur: {
    version: '1.0.0',
    spec: minecraft(
      'Purpur',
      'Like Paper, with many more settings for how the game behaves. Runs Paper plugins.',
      `
api=https://api.purpurmc.org/v2/purpur
wanted=$MINECRAFT_VERSION
[ "$wanted" != latest ] || wanted=$(get "$api" | jq -r '.metadata.current // .versions[-1]')
echo "Downloading Purpur $wanted"
get "$api/$wanted/latest/download" -o "$SERVER_JARFILE.new"
echo "$(get "$api/$wanted/latest" | jq -r .md5)  $SERVER_JARFILE.new" | md5sum -c -
mv "$SERVER_JARFILE.new" "$SERVER_JARFILE"`,
      ['plugins'],
    ),
  },
  fabric: {
    version: '1.0.0',
    spec: minecraft(
      'Fabric',
      'Minecraft: Java Edition with Fabric mods.',
      `
api=https://meta.fabricmc.net/v2/versions
wanted=$MINECRAFT_VERSION
[ "$wanted" != latest ] || wanted=$(get "$api/game" | jq -r '[.[] | select(.stable)][0].version')
loader=$(get "$api/loader" | jq -r '[.[] | select(.stable)][0].version')
installer=$(get "$api/installer" | jq -r '[.[] | select(.stable)][0].version')
echo "Downloading Fabric $loader for Minecraft $wanted"
get "$api/loader/$wanted/$loader/$installer/server/jar" -o "$SERVER_JARFILE.new"
mv "$SERVER_JARFILE.new" "$SERVER_JARFILE"
mkdir -p mods`,
      ['mods'],
    ),
  },
  vanilla: {
    version: '1.0.0',
    spec: minecraft(
      'Vanilla Minecraft',
      'Minecraft: Java Edition as Mojang publishes it, without plugins or mods.',
      `
list=$(get https://piston-meta.mojang.com/mc/game/version_manifest_v2.json)
wanted=$MINECRAFT_VERSION
[ "$wanted" != latest ] || wanted=$(jq -r .latest.release <<<"$list")
about=$(jq -r --arg v "$wanted" '.versions[] | select(.id == $v).url' <<<"$list")
[ -n "$about" ] || { echo "There is no Minecraft $wanted." >&2; exit 1; }
file=$(get "$about" | jq -c .downloads.server)
echo "Downloading Minecraft $wanted"
get "$(jq -r .url <<<"$file")" -o "$SERVER_JARFILE.new"
echo "$(jq -r .sha1 <<<"$file")  $SERVER_JARFILE.new" | sha1sum -c -
mv "$SERVER_JARFILE.new" "$SERVER_JARFILE"`,
      [],
    ),
  },
  velocity: {
    version: '1.0.0',
    spec: {
      name: 'Velocity',
      description: 'A proxy that joins several Minecraft servers into one network.',
      startup:
        'java -Xms128M -XX:MaxRAMPercentage=85.0 -Dterminal.jline=false -Dterminal.ansi=true -jar {{SERVER_JARFILE}}',
      images: java.slice(0, 2),
      stop: { type: 'command', value: 'end' },
      done: ['Done ('],
      configs: [
        {
          file: 'velocity.toml',
          parser: 'toml',
          edits: [{ match: 'bind', value: '0.0.0.0:{{server.build.default.port}}' }],
        },
      ],
      variables: [
        v(
          'VELOCITY_VERSION',
          'Velocity version',
          'latest',
          'required|regex:/^[\\w.-]{1,40}$/',
          'For example 3.4.0-SNAPSHOT, or latest.',
        ),
        jar,
      ],
      install: script(paper('velocity', 'VELOCITY_VERSION')),
      tags: ['minecraft', 'proxy'],
    },
  },
  bedrock: {
    version: '1.0.0',
    spec: {
      name: 'Minecraft Bedrock',
      description:
        'The official server for phones, consoles and Windows. Needs a computer with an x86 processor.',
      startup: 'env LD_LIBRARY_PATH=. ./bedrock_server',
      images: [yolk('Debian', 'debian')],
      stop: { type: 'command', value: 'stop' },
      done: ['Server started.'],
      configs: [
        {
          file: 'server.properties',
          parser: 'properties',
          edits: [
            { match: 'server-port', value: '{{server.build.default.port}}' },
            { match: 'server-name', value: '{{SERVER_NAME}}' },
          ],
        },
      ],
      variables: [
        v('SERVER_NAME', 'Name in the server list', 'Bedrock server', 'required|string|max:60'),
        v(
          'BEDROCK_VERSION',
          'Version',
          'latest',
          'required|regex:/^(latest|[\\d.]{3,20})$/',
          'For example 1.26.71.1, or latest.',
        ),
      ],
      install: script(`
if [ "$BEDROCK_VERSION" = latest ]; then
  url=$(get https://net-secondary.web.minecraft-services.net/api/v1.0/download/links | jq -r '.result.links[] | select(.downloadType == "serverBedrockLinux").downloadUrl')
else
  url=https://www.minecraft.net/bedrockdedicatedserver/bin-linux/bedrock-server-$BEDROCK_VERSION.zip
fi
echo "Downloading \${url##*/}"
curl -fsSL --retry 3 --http1.1 -A 'Mozilla/5.0 (X11; Linux x86_64)' "$url" -o /tmp/server.zip
# Settings, players and worlds of an existing server stay.
keep=()
for f in server.properties allowlist.json permissions.json; do [ ! -f "$f" ] || keep+=("$f"); done
unzip -qo /tmp/server.zip \${keep[0]:+-x "\${keep[@]}"}
chmod +x bedrock_server`),
      tags: ['minecraft', 'bedrock'],
    },
  },
  nodejs: {
    version: '1.0.0',
    spec: {
      name: 'Node.js',
      description:
        'Runs a program or bot written in JavaScript or TypeScript. Packages are installed on every start.',
      startup: 'bash start.sh',
      images: [yolk('Node.js 24', 'nodejs_24'), yolk('Node.js 22', 'nodejs_22')],
      stop: { type: 'signal', value: 'SIGINT' },
      variables: [v('MAIN_FILE', 'Start file', 'index.js', 'required|regex:/^[\\w.\\/-]{1,120}$/'), ...repo],
      install: script(`${clone}
[ -n "$(ls -A)" ] || cat >index.js <<'END'
const http = require('node:http')
http.createServer((req, res) => res.end('It works.')).listen(process.env.SERVER_PORT, () => console.log('Listening on port', process.env.SERVER_PORT))
END
cat >start.sh <<'END'
#!/bin/bash
set -e
if [ -f package.json ]; then npm install --omit=dev --no-audit --no-fund; fi
exec node "$MAIN_FILE"
END`),
      tags: ['bot', 'javascript'],
    },
  },
  python: {
    version: '1.0.0',
    spec: {
      name: 'Python',
      description:
        'Runs a program or bot written in Python. Packages from requirements.txt are installed on every start.',
      startup: 'bash start.sh',
      images: [yolk('Python 3.13', 'python_3.13'), yolk('Python 3.12', 'python_3.12')],
      stop: { type: 'signal', value: 'SIGINT' },
      variables: [v('MAIN_FILE', 'Start file', 'main.py', 'required|regex:/^[\\w.\\/-]{1,120}$/'), ...repo],
      install: script(`${clone}
[ -n "$(ls -A)" ] || cat >main.py <<'END'
import http.server, os
port = int(os.environ["SERVER_PORT"])
print("Listening on port", port)
http.server.HTTPServer(("0.0.0.0", port), http.server.SimpleHTTPRequestHandler).serve_forever()
END
cat >start.sh <<'END'
#!/bin/bash
set -e
if [ -f requirements.txt ]; then pip install --disable-pip-version-check --quiet --target .packages -r requirements.txt; fi
export PYTHONPATH=/home/container/.packages PYTHONUNBUFFERED=1
exec python3 "$MAIN_FILE"
END`),
      tags: ['bot', 'python'],
    },
  },
}

const here = new URL('./', import.meta.url)
const index = JSON.parse(readFileSync(new URL('index.json', here), 'utf8'))
const old = new Map<string, any>(index.packages.map((p: any) => [p.id, p]))
index.packages = index.packages.filter((p: any) => p.kind !== 'image')
const files = new Set<string>()
for (const [key, e] of Object.entries(eggs)) {
  const id = `dev.airlink.${key}`
  const spec = imageSpec.parse({ author: AUTHOR, ...e.spec })
  const text = `${JSON.stringify({ format: 'airlink/image@1', updateUrl: null, spec }, null, 1)}\n`
  const url = `${id}-${e.version}.json`
  const sha256 = createHash('sha256').update(text).digest('hex')
  const before = old.get(id)?.versions.find((x: any) => x.version === e.version)
  if (before && before.sha256 !== sha256 && !process.argv.includes('--force'))
    throw new Error(`${id} ${e.version} exists with other content. Raise its version.`)
  files.add(url)
  writeFileSync(new URL(url, here), text)
  index.packages.push({
    versions: [
      {
        changelog: '',
        version: e.version,
        airlink: '>=0.1.0',
        url,
        sha256,
        size: Buffer.byteLength(text),
        permissions: [],
      },
    ],
    tags: spec.tags,
    screenshots: [],
    kind: 'image',
    id,
    name: spec.name,
    description: spec.description,
    author: AUTHOR,
  })
}
for (const f of readdirSync(here))
  if (f.endsWith('.json') && f !== 'index.json' && !files.has(f)) rmSync(new URL(f, here))
writeFileSync(new URL('index.json', here), `${JSON.stringify(index, null, 1)}\n`)

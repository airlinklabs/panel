import { configParsers, type ImageSpec, imageSpec, parseRules, unsupportedRules } from '@airlink/schemas'
import YAML from 'yaml'
import { sha256 } from './crypto.ts'
import { ApiError, invalid } from './errors.ts'

export interface EggWarning {
  code: string
  at: string
  detail: string
}
export interface ImportedEgg {
  format: string
  spec: ImageSpec
  warnings: EggWarning[]
  updateUrl: string | null
  checksum: string
}

const json = (v: unknown): any => {
  if (typeof v !== 'string') return v ?? {}
  if (!v.trim()) return {}
  return JSON.parse(v)
}
const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : v ? [v] : []).map(String)
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))

/** Accepts PTDL_v1/v2, PLCN_v1–v3 and Airlink's own export, as JSON or YAML. */
export function importEgg(source: string): ImportedEgg {
  try {
    return read(source)
  } catch (e) {
    if (e instanceof ApiError) throw e
    // Fields with an unexpected type, for example a number where a list belongs.
    throw invalid('egg_not_parsable', { detail: (e as Error).message.slice(0, 200) })
  }
}
function read(source: string): ImportedEgg {
  if (source.length > 2_000_000) throw invalid('egg_too_large')
  let doc: any
  try {
    doc = source.trimStart().startsWith('{') ? JSON.parse(source) : YAML.parse(source, { maxAliasCount: 20 })
  } catch (e) {
    throw invalid('egg_not_parsable', { detail: (e as Error).message.slice(0, 200) })
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc))
    throw invalid('egg_not_parsable', { detail: 'not an object' })
  const checksum = sha256(source).toString('hex')
  if (doc.format === 'airlink/image@1') {
    const r = imageSpec.safeParse(doc.spec)
    if (!r.success)
      throw invalid('egg_invalid', {
        issues: r.error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message })),
      })
    return { format: 'airlink', spec: r.data, warnings: [], updateUrl: doc.updateUrl ?? null, checksum }
  }
  const warnings: EggWarning[] = []
  const warn = (code: string, at: string, detail = '') =>
    void warnings.push({ code, at, detail: detail.slice(0, 300) })
  let format = str(doc.meta?.version)
  if (!/^(PTDL_v[12]|PLCN_v[123])$/.test(format)) {
    if (!doc.config || !(doc.startup || doc.startup_commands))
      throw invalid('egg_unknown_format', { version: format || null })
    warn('unknown_version', 'meta.version', format)
    format = 'PTDL_v2'
  }
  const part = (key: string): any => {
    try {
      return json(doc.config?.[key])
    } catch {
      warn('malformed_config', `config.${key}`, str(doc.config?.[key]))
      return {}
    }
  }

  const images =
    doc.docker_images && typeof doc.docker_images === 'object' && !Array.isArray(doc.docker_images)
      ? Object.entries(doc.docker_images).map(([name, ref]) => ({ name, ref: str(ref).replace(/^~/, '') }))
      : list(doc.docker_images ?? doc.images ?? (str(doc.image).startsWith('data:') ? [] : doc.image)).map(
          (ref) => ({ name: ref, ref: ref.replace(/^~/, '') }),
        )
  if (!images.length) throw invalid('egg_no_image')
  const starts = doc.startup_commands ? Object.values(doc.startup_commands) : [doc.startup]
  if (starts.length > 1)
    warn(
      'multiple_startup_commands',
      'startup_commands',
      Object.keys(doc.startup_commands).slice(1).join(', '),
    )

  const startup = part('startup')
  const done = list(startup.done).filter((d) => d !== '')
  if (!done.length) warn('no_done_pattern', 'config.startup.done')
  for (const d of done)
    if (d.startsWith('regex:'))
      try {
        new RegExp(d.slice(6))
      } catch {
        warn('bad_regex', 'config.startup.done', d)
      }

  const stopRaw = str(doc.config?.stop).trim()
  const sig = /^\^+(SIG)?([A-Z0-9]+)$/i.exec(stopRaw)
  const signals: Record<string, string> = {
    C: 'SIGINT',
    X: 'SIGTERM',
    INT: 'SIGINT',
    TERM: 'SIGTERM',
    KILL: 'SIGKILL',
    ABRT: 'SIGABRT',
    QUIT: 'SIGQUIT',
    HUP: 'SIGHUP',
    '\\': 'SIGQUIT',
  }
  const stop = !stopRaw
    ? { type: 'signal' as const, value: 'SIGTERM' }
    : sig
      ? { type: 'signal' as const, value: signals[sig[2]!.toUpperCase()] ?? 'SIGTERM' }
      : { type: 'command' as const, value: stopRaw.replace(/^\//, (m) => m) }
  if (sig && !signals[sig[2]!.toUpperCase()]) warn('unknown_signal', 'config.stop', stopRaw)

  const configs: ImageSpec['configs'] = []
  for (const [file, c] of Object.entries<any>(part('files'))) {
    if (!c || typeof c !== 'object') continue
    const parser = c.parser === 'yml' ? 'yaml' : str(c.parser)
    if (!(configParsers as readonly string[]).includes(parser)) {
      warn('unknown_parser', `config.files.${file}`, parser)
      continue
    }
    const edits: ImageSpec['configs'][number]['edits'] = []
    for (const [match, value] of Object.entries<any>(c.find && typeof c.find === 'object' ? c.find : {})) {
      if (value && typeof value === 'object')
        for (const [onlyIf, v] of Object.entries<any>(value)) edits.push({ match, value: v, onlyIf })
      else edits.push({ match, value })
    }
    configs.push({ file: file.replace(/^\/+/, ''), parser: parser as 'file', edits })
  }

  const variables = list2(doc.variables).flatMap((v: any, i: number) => {
    const key = str(v.env_variable).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      warn('bad_variable_name', `variables.${i}`, key)
      return []
    }
    const rules = parseRules(v.rules)
    const bad = unsupportedRules(rules)
    if (bad.length) warn('unsupported_rule', `variables.${key}`, bad.join(' | '))
    return [
      {
        key,
        name: str(v.name) || key,
        description: str(v.description).replace(/\r\n/g, '\n'),
        default: str(v.default_value),
        viewable: !!v.user_viewable,
        editable: !!v.user_editable,
        rules,
      },
    ]
  })
  const seen = new Set<string>()
  const unique = variables.filter((v) => !seen.has(v.key) && seen.add(v.key))
  if (unique.length !== variables.length) warn('duplicate_variable', 'variables')

  const inst = doc.scripts?.installation
  const install = inst?.script
    ? {
        image: str(inst.container) || 'ghcr.io/pelican-eggs/installers:debian',
        entrypoint: str(inst.entrypoint) || 'bash',
        script: str(inst.script).replace(/\r\n/g, '\n'),
      }
    : null
  const features = list(doc.features)
  const minecraft = features.includes('eula') || configs.some((c) => c.file === 'server.properties')
  // Ports an egg keeps in a variable need their own allocation.
  const ports = unique
    .filter((v) => /_PORT$/.test(v.key) && !['SERVER_PORT', 'GAME_PORT'].includes(v.key))
    .map((v) => ({ name: v.name, variable: v.key }))

  const spec = imageSpec.parse({
    name: str(doc.name).slice(0, 191) || 'Unnamed egg',
    author: str(doc.author),
    description: str(doc.description).replace(/\r\n/g, '\n'),
    startup: str(starts[0]) || 'true',
    images,
    stop,
    done,
    configs,
    variables: unique,
    install,
    fileDenylist: list(doc.file_denylist),
    features,
    tags: list(doc.tags),
    ports,
    query: minecraft ? 'minecraft' : 'none',
    ...(minecraft
      ? {
          backupHooks: {
            before: ['save-off', 'save-all flush'],
            waitFor: 'Saved the game',
            after: ['save-on'],
          },
        }
      : {}),
  })
  return { format, spec, warnings, updateUrl: str(doc.meta?.update_url) || null, checksum }
}
const list2 = (v: unknown): any[] =>
  Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []

/** Airlink's own format. It is the only one eggs are written in. */
export const exportEgg = (spec: ImageSpec, updateUrl: string | null) => ({
  format: 'airlink/image@1',
  updateUrl,
  spec,
})

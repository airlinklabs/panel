import { parse as parseToml } from 'smol-toml'
import YAML from 'yaml'
import { invalid } from '../core/errors.ts'

export type Format = 'properties' | 'yaml' | 'toml'
export type Value = string | number | boolean | null | Value[]
export interface Field {
  path: string[]
  value: Value
  comment: string
}
/** Config files the visual editor knows. Everything else opens as text. */
export const known: { path: string; format: Format; name: string }[] = [
  { path: 'server.properties', format: 'properties', name: 'Minecraft' },
  { path: 'bukkit.yml', format: 'yaml', name: 'Bukkit' },
  { path: 'spigot.yml', format: 'yaml', name: 'Spigot' },
  { path: 'config/paper-global.yml', format: 'yaml', name: 'Paper' },
  { path: 'config/paper-world-defaults.yml', format: 'yaml', name: 'Paper worlds' },
  { path: 'paper.yml', format: 'yaml', name: 'Paper' },
  { path: 'purpur.yml', format: 'yaml', name: 'Purpur' },
  { path: 'velocity.toml', format: 'toml', name: 'Velocity' },
  { path: 'plugins/Geyser-Spigot/config.yml', format: 'yaml', name: 'Geyser' },
  { path: 'plugins/Geyser-Velocity/config.yml', format: 'yaml', name: 'Geyser' },
  { path: 'plugins/geyser/config.yml', format: 'yaml', name: 'Geyser' },
  { path: 'config/Geyser-Fabric/config.yml', format: 'yaml', name: 'Geyser' },
  { path: 'plugins/floodgate/config.yml', format: 'yaml', name: 'Floodgate' },
  { path: 'plugins/voicechat/voicechat-server.properties', format: 'properties', name: 'Simple Voice Chat' },
  { path: 'config/voicechat/voicechat-server.properties', format: 'properties', name: 'Simple Voice Chat' },
]
const PROP = /^([ \t]*)((?:\\.|[^\\=:\s#!])(?:\\.|[^\\=:\s])*)([ \t]*[=:][ \t]*|[ \t]+)(.*)$/
const unescape = (s: string) =>
  s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, c: string) =>
    c[0] === 'u' && c.length === 5
      ? String.fromCharCode(Number.parseInt(c.slice(1), 16))
      : ({ n: '\n', t: '\t', r: '\r' }[c] ?? c),
  )
const escape = (s: string) =>
  s
    .replaceAll('\\', '\\\\')
    .replaceAll('\r', '')
    .replaceAll('\n', '\\n')
    .replace(/^[ \t]/, '\\$&')
/** Values that look like numbers or switches are shown as such. The file only ever changes where a value changes. */
const typed = (s: string): Value =>
  s === 'true' ? true : s === 'false' ? false : /^-?\d{1,15}$/.test(s) ? Number(s) : s

function arrayEnd(text: string, i: number) {
  let depth = 0
  for (; i < text.length; i++) {
    const c = text[i]!
    if (c === '"' || c === "'") {
      for (i++; i < text.length && text[i] !== c; i++) if (c === '"' && text[i] === '\\') i++
    } else if (c === '#') {
      while (i < text.length && text[i] !== '\n') i++
    } else if (c === '[') depth++
    else if (c === ']' && !--depth) return i + 1
  }
  return 0
}
function tomlLines(text: string) {
  const out: { path: string[]; start: number; end: number; comment: string }[] = []
  let section: string[] = []
  let comment: string[] = []
  let offset = 0
  const keys = (s: string) =>
    [...s.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'|([\w-]+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!)
  let skip = 0
  for (const line of text.split('\n')) {
    // Lines inside an array that spans several lines.
    if (offset < skip) {
      offset += line.length + 1
      continue
    }
    const h = /^\s*\[([^[\]]+)\]\s*(#.*)?$/.exec(line)
    const kv = /^(\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[\w-]+)(?:\s*\.\s*(?:"[^"]*"|[\w-]+))*\s*=\s*)(.*)$/.exec(
      line,
    )
    if (h) {
      section = keys(h[1]!)
      comment = []
    } else if (/^\s*#/.test(line)) comment.push(line.replace(/^\s*#\s?/, ''))
    else if (kv) {
      const rest = kv[2]!.replace(/\r$/, '')
      // The value ends before a trailing comment that is not inside a string.
      const v = /^("""|'''|(?:"(?:\\.|[^"\\])*"|'[^']*'|\[(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\]"'])*\]|[^#])*)/
        .exec(rest)![0]
        .trimEnd()
      const open = v.startsWith('[') && !v.endsWith(']') ? arrayEnd(text, offset + kv[1]!.length) : 0
      if (open) {
        out.push({
          path: [...section, ...keys(kv[1]!.replace(/=\s*$/, ''))],
          start: offset + kv[1]!.length,
          end: open,
          comment: comment.join('\n'),
        })
        skip = open
        comment = []
        offset += line.length + 1
        continue
      }
      const complete =
        !v.startsWith('"""') && !v.startsWith("'''") && !(v.startsWith('[') && !v.endsWith(']'))
      if (complete)
        out.push({
          path: [...section, ...keys(kv[1]!.replace(/=\s*$/, ''))],
          start: offset + kv[1]!.length,
          end: offset + kv[1]!.length + v.length,
          comment: comment.join('\n'),
        })
      comment = []
    } else comment = []
    offset += line.length + 1
  }
  return out
}
export function parseConfig(text: string, format: Format): Field[] {
  if (format === 'properties') {
    const out: Field[] = []
    let comment: string[] = []
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*[#!]/.test(line)) {
        comment.push(line.replace(/^\s*[#!]\s?/, ''))
        continue
      }
      const m = PROP.exec(line) ?? /^([ \t]*)([^\s=:#!]+)()()$/.exec(line)
      if (m)
        out.push({ path: [unescape(m[2]!)], value: typed(unescape(m[4] ?? '')), comment: comment.join('\n') })
      comment = []
    }
    return out
  }
  if (format === 'toml') {
    let doc: any
    try {
      doc = parseToml(text)
    } catch (e) {
      throw invalid('invalid_config', { message: (e as Error).message })
    }
    return tomlLines(text)
      .map((l) => ({
        path: l.path,
        value: l.path.reduce((o, k) => o?.[k], doc) as Value,
        comment: l.comment,
      }))
      .filter((f) => f.value !== undefined && (typeof f.value !== 'object' || Array.isArray(f.value)))
  }
  const doc = YAML.parseDocument(text, { maxAliasCount: 0 } as any)
  if (doc.errors.length) throw invalid('invalid_config', { message: doc.errors[0]!.message.split('\n')[0] })
  const out: Field[] = []
  const walk = (node: any, path: string[]) => {
    for (const [i, p] of (node.items ?? []).entries()) {
      const key = [...path, String(p.key?.value ?? p.key)]
      if (YAML.isMap(p.value)) {
        if ((p.value as any).items.length) {
          walk(p.value, key)
          continue
        }
        continue
      }
      const v =
        p.value === null ? null : YAML.isSeq(p.value) ? (p.value as any).toJSON() : (p.value.value ?? null)
      if (Array.isArray(v) && v.some((x) => typeof x === 'object' && x !== null)) continue
      out.push({
        path: key,
        value: typeof v === 'bigint' ? String(v) : v,
        comment: String(p.key?.commentBefore ?? (i ? '' : node.commentBefore) ?? '')
          .split('\n')
          .map((l) => l.replace(/^ /, ''))
          .join('\n'),
      })
    }
  }
  if (YAML.isMap(doc.contents)) walk(doc.contents, [])
  return out
}
/** Changes single values and leaves every other character of the file alone, including comments and unknown keys. */
export function editConfig(
  text: string,
  format: Format,
  changes: { path: string[]; value: Value }[],
): string {
  if (format === 'properties') {
    const todo = new Map(changes.map((c) => [c.path[0]!, c.value === null ? '' : escape(String(c.value))]))
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const lines = text.split(/\r?\n/).map((line) => {
      const m = PROP.exec(line) ?? /^([ \t]*)([^\s=:#!]+)()()$/.exec(line)
      const k = m && unescape(m[2]!)
      if (!m || k === null || !todo.has(k)) return line
      const v = todo.get(k)
      todo.delete(k)
      return `${m[1]}${m[2]}${m[3] || '='}${v}`
    })
    if (todo.size && lines.at(-1) === '') lines.pop()
    for (const [k, v] of todo) lines.push(`${k.replace(/[\\=: #!]/g, '\\$&')}=${v}`)
    if (lines.at(-1) !== '') lines.push('')
    return lines.join(eol)
  }
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])
  if (format === 'toml') {
    const val = (v: Value): string =>
      v === null
        ? '""'
        : Array.isArray(v)
          ? `[${v.map(val).join(', ')}]`
          : typeof v === 'string'
            ? JSON.stringify(v)
            : String(v)
    for (const c of changes) {
      const l = tomlLines(text).find((x) => same(x.path, c.path))
      if (l) {
        text = text.slice(0, l.start) + val(c.value) + text.slice(l.end)
        continue
      }
      const key = (k: string) => (/^[\w-]+$/.test(k) ? k : JSON.stringify(k))
      const head = c.path.length > 1 ? `[${c.path.slice(0, -1).map(key).join('.')}]` : ''
      const i = head ? text.split('\n').findIndex((x) => x.trim() === head) : -1
      const line = `${key(c.path.at(-1)!)} = ${val(c.value)}`
      const all = text.split('\n')
      if (head && i >= 0) all.splice(i + 1, 0, line)
      else if (head) all.push(head, line, '')
      else all.unshift(line)
      text = all.join('\n')
    }
    parseToml(text)
    return text
  }
  for (const c of changes) {
    const doc = YAML.parseDocument(text)
    if (doc.errors.length) throw invalid('invalid_config', { message: doc.errors[0]!.message.split('\n')[0] })
    const node: any = doc.getIn(c.path, true)
    const flow = (v: Value): string =>
      Array.isArray(v)
        ? `[${v.map(flow).join(', ')}]`
        : v === null
          ? 'null'
          : typeof v === 'string'
            ? quote(v)
            : String(v)
    // Replacing only the characters of the value keeps spacing, order and comments exactly as they were.
    if (
      YAML.isScalar(node) &&
      node.range &&
      !['BLOCK_LITERAL', 'BLOCK_FOLDED'].includes(node.type as string) &&
      node.range[0] !== node.range[1]
    ) {
      const v =
        typeof c.value === 'string' && node.type === 'QUOTE_SINGLE'
          ? `'${c.value.replaceAll("'", "''")}'`
          : typeof c.value === 'string' && node.type === 'QUOTE_DOUBLE'
            ? JSON.stringify(c.value)
            : flow(c.value)
      text = text.slice(0, node.range[0]) + v + text.slice(node.range[1])
    } else {
      doc.setIn(c.path, c.value)
      text = doc.toString({ lineWidth: 0 })
    }
  }
  if (YAML.parseDocument(text).errors.length) throw invalid('invalid_config', {})
  return text
}
const quote = (s: string) => {
  try {
    if (YAML.parse(`x: ${s}`)?.x === s && !/[\n#]|: /.test(s)) return s
  } catch {
    /* needs quotes */
  }
  return JSON.stringify(s)
}

// Writes the pages that come from the source code: the API with its requests and rights, and the list of messages.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { adminPermissions, serverPermissions } from '../../packages/schemas/src/permissions.ts'

const out = new URL('src/content/docs/', import.meta.url)
const page = (path: string, title: string, description: string, body: string) =>
  writeFileSync(
    new URL(`${path}.md`, out),
    `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\neditUrl: false\n---\n\n${body}\n`,
  )
const cell = (s: unknown) => String(s).replaceAll('|', '\\|').replaceAll('\n', ' ').replaceAll('<', '&lt;')

/** A type as in TypeScript. With `lines`, objects are spread over several lines with their descriptions. */
const type = (s: any, lines = false, pad = ''): string => {
  if (!s) return 'any'
  if (s.const !== undefined) return JSON.stringify(s.const)
  if (s.enum) return s.enum.map((x: unknown) => JSON.stringify(x)).join(' | ')
  const any = s.anyOf ?? s.oneOf
  if (any) return [...new Set(any.map((x: any) => type(x, lines, pad)))].join(' | ')
  if (Array.isArray(s.type)) return s.type.join(' | ')
  if (s.type === 'array') {
    const t = type(s.items, lines, pad)
    return / \| /.test(t) && !t.startsWith('{') ? `(${t})[]` : `${t}[]`
  }
  if (s.type === 'object' && s.properties) {
    const l = Object.entries<any>(s.properties).map(
      ([k, v]) => [`${/^\w+$/.test(k) ? k : JSON.stringify(k)}${needed(s, k) ? '' : '?'}`, v] as const,
    )
    if (!l.length) return '{}'
    if (!lines) return `{ ${l.map(([k, v]) => `${k}: ${type(v)}`).join(', ')} }`
    const deep = `${pad}  `
    return `{\n${l
      .map(([k, v]) => `${deep}${k}: ${type(v, true, deep)}${note(v) ? ` // ${note(v)}` : ''}`)
      .join('\n')}\n${pad}}`
  }
  if (s.type === 'object' && s.additionalProperties?.type)
    return `Record<string, ${type(s.additionalProperties, lines, pad)}>`
  if (s.type === 'integer') return 'number'
  // In an answer the program sees text.
  return (lines ? s.type : (s.format ?? s.type)) ?? 'any'
}
const note = (s: any) =>
  s.description ??
  (JSON.stringify(s.anyOf ?? s).includes('"format":"date-time"') &&
  !/"(properties|items)"/.test(JSON.stringify(s))
    ? 'Time'
    : '')
const needed = (s: any, k: string) => !!s.required?.includes(k)
const limits = (s: any) =>
  [
    s.default !== undefined && `default \`${JSON.stringify(s.default)}\``,
    s.minimum > -9e15 && s.minimum !== undefined && `from ${s.minimum}`,
    s.maximum < 9e15 && `up to ${s.maximum}`,
    s.minLength && s.minLength > 1 && `at least ${s.minLength} characters`,
    s.maxLength && `at most ${s.maxLength} characters`,
    s.maxItems && `at most ${s.maxItems}`,
  ]
    .filter(Boolean)
    .join(', ')
type Row = [name: string, schema: any, needed: boolean]
const table = (l: Row[]) =>
  `| Name | Value |\n| :-- | :-- |\n${l
    .map(([n, s, need]) => {
      // The list of all rights has a page of its own.
      if ((s.items?.enum ?? []).includes('server.console.read'))
        return `| \`${n}\`${need ? ' *' : ''} | List of [rights](../../permissions/) |`
      const t = /^\{|\{ /.test(type(s)) && n.endsWith('[]') ? 'object[]' : type(s)
      const value = [`<code>${cell(t)}</code>`, cell(limits(s))].filter(Boolean).join(', ')
      return `| \`${n}\`${need ? ' *' : ''} | ${[value, s.description && cell(s.description)].filter(Boolean).join('. ')} |`
    })
    .join('\n')}\n`
/** Objects inside of objects get rows of their own: `limits.memory`, `items[].path`. */
const rows = (s: any, before = ''): Row[] =>
  Object.entries<any>(s.properties).flatMap(([k, v]) => {
    const name = `${before}${k}`
    if (v.type === 'object' && v.properties)
      return [[name, { ...v, properties: undefined }, needed(s, k)], ...rows(v, `${name}.`)]
    if (v.type === 'array' && v.items?.properties)
      return [[name, { ...v, items: { type: 'object' } }, needed(s, k)], ...rows(v.items, `${name}[].`)]
    return [[name, v, needed(s, k)]]
  })

const uuid = '0199f3c2-7d1e-7a40-9c55-2f6b8e0d4a11'
const samples: Record<string, unknown> = {
  name: 'Survival',
  username: 'anna',
  path: 'plugins/config.yml',
  memory: 2147483648,
  disk: 10737418240,
  url: 'https://example.com/file.zip',
  command: 'say hello',
  scopes: ['server.console.read'],
}
/** A value that fits, for the examples. Only what is required, or the first field if nothing is. */
const sample = (s: any, name = ''): unknown => {
  if (s.const !== undefined) return s.const
  if (s.enum) return s.enum[0]
  const any = s.anyOf ?? s.oneOf
  if (any) return sample(any.find((x: any) => x.type !== 'null') ?? any[0], name)
  if (s.type === 'object') {
    const all = Object.keys(s.properties ?? {})
    const must = all.filter((k) => needed(s, k))
    return Object.fromEntries(
      (must.length ? must : all.slice(0, 1)).map((k) => [k, sample(s.properties[k], k)]),
    )
  }
  const known = samples[name]
  if (
    known !== undefined &&
    (Array.isArray(known) ? 'array' : typeof known) === (s.type === 'integer' ? 'number' : s.type)
  )
    return known
  if (s.type === 'array') return [sample(s.items ?? {}, name.replace(/s$/, ''))]
  if (s.type === 'boolean') return !(s.default ?? false)
  if (s.type === 'integer' || s.type === 'number') return s.default ?? Math.max(1, s.minimum ?? 1)
  if (s.format === 'uuid') return uuid
  if (s.format === 'email') return 'anna@example.com'
  if (s.format === 'date-time') return '2027-01-31T12:00:00.000Z'
  if (s.format === 'uri') return samples.url
  return s.default || '…'
}
const constant = (n: string) => n.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()
const example = (method: string, path: string, o: any) => {
  const [kind, body] = Object.entries<any>(o.requestBody?.content ?? {})[0] ?? []
  const query = (o.parameters ?? [])
    .filter((p: any) => p.in === 'query' && p.required)
    .map((p: any) => `${p.name}=${encodeURIComponent(String(sample(p.schema, p.name)))}`)
  const url =
    path.replace(/\{(\w+)\}/g, (_, n) => `$${constant(n)}`) + (query.length ? `?${query.join('&')}` : '')
  return [
    `curl${method === 'get' ? '' : ` -X ${method.toUpperCase()}`} "$PANEL${url}"`,
    o.security?.length && '-H "Authorization: Bearer $KEY"',
    kind === 'application/json' &&
      `-H 'Content-Type: application/json' \\\n  -d '${JSON.stringify(sample(body.schema), null, 2).replaceAll("'", `'\\''`).replaceAll('\n', '\n  ')}'`,
    kind === 'application/octet-stream' && '--data-binary @file',
  ]
    .filter(Boolean)
    .join(' \\\n  ')
}

const all = JSON.parse(readFileSync(new URL('../../packages/client/openapi.json', import.meta.url), 'utf8'))
/** Requests between the panel and its own programs on a computer. Nobody else can use them. */
const internal = new Set(['Desktop'])
const api = {
  ...all,
  // Everybody has a panel of their own. Tools ask for its address.
  servers: [
    {
      url: '{panel}',
      description: 'Your panel',
      variables: { panel: { default: 'https://panel.example.com', description: 'Address of your panel' } },
    },
  ],
  paths: Object.fromEntries(
    Object.entries<any>(all.paths)
      .map(
        ([p, m]) =>
          [
            p,
            Object.fromEntries(Object.entries<any>(m).filter(([, o]) => !internal.has(o.tags?.[0]))),
          ] as const,
      )
      .filter(([, m]) => Object.keys(m).length),
  ),
}
writeFileSync(new URL('public/openapi.json', import.meta.url), JSON.stringify(api))

const file = (g: string) => g.toLowerCase().replaceAll(' ', '-')
const right = (o: any) => /Requires (`[\w.]+`)/.exec(o.description ?? '')?.[1]
const groups = new Map<string, { parts: string[]; list: string[] }>()
let count = 0
for (const [path, methods] of Object.entries<Record<string, any>>(api.paths))
  for (const [method, o] of Object.entries(methods)) {
    count++
    // What follows the first sentence of a summary is an explanation.
    const [, title, more] = /^(.+?)(?:\. (.+))?$/.exec(o.summary ?? path)!
    const [kind, sent] = Object.entries<any>(o.requestBody?.content ?? {})[0] ?? []
    const body = sent?.schema
    const [status, ok] = Object.entries<any>(o.responses).find(([k]) => k.startsWith('2')) ?? []
    const [given, answer] = Object.entries<any>(ok?.content ?? {})[0] ?? []
    const of = (where: string): Row[] =>
      (o.parameters ?? [])
        .filter((p: any) => p.in === where)
        .map((p: any) => [p.name, { description: p.description, ...p.schema }, p.required])
    const parts = [
      `<div id="${o.operationId}"></div>`,
      `## ${title!.replace(/\.$/, '')}`,
      `<code>${method.toUpperCase()} ${path}</code>`,
      [more, o.description].filter(Boolean).join(' '),
    ]
    const names = of('path').filter(([, s]) => s.enum)
    if (names.length) parts.push('**In the address**', table(names))
    if (of('query').length) parts.push('**Query**', table(of('query')))
    if (kind === 'application/octet-stream') parts.push('**Body**: the content itself')
    else if (body?.properties && Object.keys(body.properties).length)
      parts.push('**Body**', table(rows(body)))
    else if (body && type(body) !== '{}') parts.push('**Body**', `\`\`\`ts\n${type(body, true)}\n\`\`\``)
    if (!o.description?.includes('API keys are refused'))
      parts.push('**Example**', `\`\`\`bash\n${example(method, path, o)}\n\`\`\``)
    if (given === 'application/json') {
      const t = `\`\`\`ts\n${type(answer.schema, true)}\n\`\`\``
      parts.push(
        t.split('\n').length > 24
          ? `<details>\n<summary>Answer (${status})</summary>\n\n${t}\n\n</details>`
          : `**Answer** (${status})\n\n${t}`,
      )
    } else if (status === '204') parts.push('**Answer** (204): nothing')
    else parts.push(`**Answer**: ${given === 'text/plain' ? 'text' : 'a file, or a page to open'}`)
    const g = o.tags?.[0] ?? 'Other'
    const x = groups.get(g) ?? { parts: [], list: [] }
    x.parts.push(parts.filter(Boolean).join('\n\n'))
    x.list.push(
      `| [${cell(title)}](../reference/${file(g)}/#${o.operationId})<br><code>${method.toUpperCase()} ${path.replace('/api/v1', '')}</code> | ${right(o) ?? ''} |`,
    )
    groups.set(g, x)
  }
rmSync(new URL('reference', out), { recursive: true, force: true })
mkdirSync(new URL('reference', out), { recursive: true })
for (const [g, { parts }] of groups)
  page(
    `reference/${file(g)}`,
    g,
    `All requests of the API in the group ${g}.`,
    `Made from the source code. [How to use the API](../../api/). A star marks what is required, and a question mark what can be missing.\n\n${parts.join('\n\n')}`,
  )
page(
  'requests',
  'All requests',
  `The ${count} requests of the API at a glance, with the right that each one needs.`,
  `Made from the source code. All addresses begin with \`/api/v1\`. Where no right is named, the page of the request says who can use it. As a file for tools: [openapi.json](../openapi.json).\n\n${[
    ...groups,
  ]
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([g, { list }]) => `## ${g}\n\n| Request | Right |\n| :-- | :-- |\n${list.join('\n')}`)
    .join('\n\n')}`,
)

const labels = new Map(
  [
    ...readFileSync(new URL('../web/src/app/permissions.tsx', import.meta.url), 'utf8').matchAll(
      /^ {2}'([\w.]+)': msg\('(.*)'\),$/gm,
    ),
  ].map((m) => [m[1]!, m[2]!]),
)
const rights = (list: Record<string, { implies?: readonly string[] }>) =>
  `| Right | What it allows | Includes |\n| :-- | :-- | :-- |\n${Object.entries(list)
    .map(([k, v]) => {
      if (!labels.has(k)) throw new Error(`${k} has no name in permissions.tsx`)
      return `| \`${k}\` | ${cell(labels.get(k))} | ${(v.implies ?? []).map((x) => `\`${x}\``).join(', ')} |`
    })
    .join('\n')}`
page(
  'permissions',
  'Rights',
  'Every right that an API key, a role or a person on a server can have.',
  `Made from the source code. A key has the rights in \`scopes\`, but never more than its owner. [All requests](../requests/) shows which one needs what.\n\n## On a server\n\n${rights(serverPermissions)}\n\n## In the administration\n\nThese come from the roles of the account.\n\n${rights(adminPermissions)}`,
)

const code = readFileSync(new URL('../web/src/lib/errors.ts', import.meta.url), 'utf8')
const messages = [
  ...code.matchAll(/^ {2}(\w+): msg\(\s*(?:'((?:[^'\\]|\\.)*)'|"([^"]*)"|`([^`]*)`),?\s*\),?$/gm),
].map((m) => [m[1]!, (m[2] ?? m[3] ?? m[4])!.replaceAll('\\', '')])
if (messages.length < 100) throw new Error(`Only ${messages.length} messages found`)
page(
  'errors',
  'All messages',
  'Every code that the panel or a node can answer with, and what it means.',
  `Made from the source code. Programs find the code in \`code\` of an [error](../api/#errors).\n\n| Code | What the panel says |\n| :-- | :-- |\n${messages
    .toSorted((a, b) => (a[0]! < b[0]! ? -1 : 1))
    .map(([c, m]) => `| \`${c}\` | ${cell(m)} |`)
    .join('\n')}`,
)
console.log(`${count} requests in ${groups.size} groups, ${messages.length} messages`)

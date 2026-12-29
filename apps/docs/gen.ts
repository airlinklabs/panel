// Writes the pages that come from the source code: one per group of the API, and the list of messages.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const out = new URL('src/content/docs/', import.meta.url)
const page = (path: string, title: string, description: string, body: string) =>
  writeFileSync(
    new URL(`${path}.md`, out),
    `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\neditUrl: false\n---\n\n${body}\n`,
  )
const cell = (s: unknown) => String(s).replaceAll('|', '\\|').replaceAll('\n', ' ').replaceAll('<', '&lt;')

const type = (s: any, depth = 0): string => {
  if (!s) return 'any'
  if (s.const !== undefined) return JSON.stringify(s.const)
  if (s.enum) return s.enum.map((x: unknown) => JSON.stringify(x)).join(' | ')
  const any = s.anyOf ?? s.oneOf
  if (any) return [...new Set(any.map((x: any) => type(x, depth)))].join(' | ')
  if (Array.isArray(s.type)) return s.type.join(' | ')
  if (s.type === 'array')
    return `${/ \| /.test(type(s.items, depth)) ? `(${type(s.items, depth)})` : type(s.items, depth)}[]`
  if (s.type === 'object' && s.properties && depth < 2)
    return `{ ${Object.entries(s.properties)
      .map(
        ([k, v]) =>
          `${k}${s.required?.includes(k) && (v as any).default === undefined ? '' : '?'}: ${type(v, depth + 1)}`,
      )
      .join(', ')} }`
  return s.format ?? s.type ?? 'any'
}
const limits = (s: any) =>
  [
    s.default !== undefined && `Default \`${JSON.stringify(s.default)}\``,
    s.minimum > -9e15 && s.minimum !== undefined && `from ${s.minimum}`,
    s.maximum < 9e15 && `up to ${s.maximum}`,
    s.minLength && s.minLength > 1 && `at least ${s.minLength} characters`,
    s.maxLength && `at most ${s.maxLength} characters`,
    s.maxItems && `at most ${s.maxItems}`,
    s.description,
  ]
    .filter(Boolean)
    .join(', ')
const table = (l: [string, any, boolean][]) =>
  `| Name | Type | |\n| :-- | :-- | :-- |\n${l
    .map(([n, s, need]) => {
      const t = type(s)
      return `| \`${n}\`${need ? ' *' : ''} | <code>${cell(t.length > 400 ? `${t.slice(0, 400)}…` : t)}</code> | ${cell(limits(s))} |`
    })
    .join('\n')}\n`

const api = JSON.parse(readFileSync(new URL('../../packages/client/openapi.json', import.meta.url), 'utf8'))
const groups = new Map<string, string[]>()
for (const [path, methods] of Object.entries<Record<string, any>>(api.paths))
  for (const [method, o] of Object.entries(methods)) {
    const body = o.requestBody?.content?.['application/json']?.schema
    const ok = Object.entries<any>(o.responses).find(([k]) => k.startsWith('2'))
    const answer = ok?.[1].content?.['application/json']?.schema
    const query = (o.parameters ?? []).filter((p: any) => p.in === 'query')
    const parts = [
      `## ${o.summary ?? path}`,
      `<code>${method.toUpperCase()} ${path}</code>`,
      o.description ?? '',
    ]
    if (query.length) parts.push('**Query**', table(query.map((p: any) => [p.name, p.schema, p.required])))
    if (body?.properties)
      parts.push(
        '**Body**',
        table(
          Object.entries<any>(body.properties).map(([k, v]) => [
            k,
            v,
            !!body.required?.includes(k) && v.default === undefined,
          ]),
        ),
      )
    else if (body) parts.push('**Body**', `<code>${cell(type(body))}</code>`)
    if (answer) {
      const t = type(answer)
      parts.push(`**Answer** (${ok![0]})`, `<code>${cell(t.length > 900 ? `${t.slice(0, 900)}…` : t)}</code>`)
    } else if (ok) parts.push(`**Answer** (${ok[0]})`)
    const g = o.tags?.[0] ?? 'Other'
    groups.set(g, [...(groups.get(g) ?? []), parts.join('\n\n')])
  }
rmSync(new URL('reference', out), { recursive: true, force: true })
mkdirSync(new URL('reference', out), { recursive: true })
for (const [g, l] of groups)
  page(
    `reference/${g.toLowerCase().replaceAll(' ', '-')}`,
    g,
    `All requests of the API in the group ${g}.`,
    `Made from the source code. [How to use the API](../../api/). A star marks what is required.\n\n${l.join('\n\n')}`,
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
console.log(`${groups.size} pages about the API, ${messages.length} messages`)

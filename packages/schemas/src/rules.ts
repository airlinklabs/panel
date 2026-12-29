/** Laravel-style variable rules, as used by eggs. Unsupported rules are reported, never ignored silently. */
export interface Rule {
  name: string
  args: string[]
}

export function parseRules(input: string | string[] | null | undefined): Rule[] {
  const parts: string[] = []
  // YAML turns `- max:20` into text, but `- max: 20` into an object.
  const source = (Array.isArray(input) ? input : [input ?? '']).map((r: unknown) =>
    r && typeof r === 'object'
      ? Object.entries(r)
          .map(([k, v]) => `${k}:${v}`)
          .join('|')
      : String(r ?? ''),
  )
  for (let rest of source) {
    while (rest) {
      // A regex may itself contain "|", so it runs to its closing delimiter.
      const re = /^(not_)?regex:(.)(?:\\.|(?!\2).)*\2[a-zA-Z]*/s.exec(rest)
      const end = re ? re[0].length : rest.indexOf('|') < 0 ? rest.length : rest.indexOf('|')
      parts.push(rest.slice(0, end).trim())
      rest = rest.slice(end + 1)
    }
  }
  return parts.filter(Boolean).map((p) => {
    const i = p.indexOf(':')
    if (i < 0) return { name: p, args: [] }
    const name = p.slice(0, i)
    const arg = p.slice(i + 1)
    return {
      name,
      args: name.endsWith('regex') ? [arg] : arg.split(',').map((a) => a.replace(/^"(.*)"$/, '$1')),
    }
  })
}

function toRegExp(arg: string): RegExp | null {
  const d = arg[0]
  const end = d ? arg.lastIndexOf(d) : -1
  if (!d || end <= 0) return null
  try {
    const flags = [...arg.slice(end + 1)].filter((f) => 'imsu'.includes(f)).join('')
    return new RegExp(
      arg
        .slice(1, end)
        .replace(/\\A/g, '^')
        .replace(/\\[zZ]/g, '$'),
      flags,
    )
  } catch {
    return null
  }
}
const known = new Set([
  'required',
  'nullable',
  'string',
  'numeric',
  'integer',
  'int',
  'boolean',
  'bool',
  'in',
  'not_in',
  'max',
  'min',
  'between',
  'size',
  'digits',
  'digits_between',
  'alpha',
  'alpha_num',
  'alpha_dash',
  'url',
  'ip',
  'ipv4',
  'ipv6',
  'email',
  'regex',
  'not_regex',
  'gt',
  'gte',
  'lt',
  'lte',
  'present',
  'sometimes',
  'filled',
  'starts_with',
  'ends_with',
  'uuid',
  'json',
  'ascii',
  'lowercase',
  'uppercase',
  'port',
])

export function unsupportedRules(rules: Rule[]): string[] {
  return rules
    .filter((r) => !known.has(r.name) || (r.name.endsWith('regex') && !toRegExp(r.args[0] ?? '')))
    .map((r) => [r.name, ...r.args].join(':'))
}

export interface RuleError {
  rule: string
  args: string[]
}
/** Returns the first broken rule, or null. */
export function checkRules(rules: Rule[], value: string): RuleError | null {
  const has = (n: string) => rules.some((r) => r.name === n)
  if (value === '') return has('required') || has('filled') ? { rule: 'required', args: [] } : null
  const numeric = has('numeric') || has('integer') || has('int')
  const size = numeric ? Number(value) : [...value].length
  for (const { name, args } of rules) {
    const [a = '', b = ''] = args
    let ok = true
    switch (name) {
      case 'numeric':
        ok = /^[+-]?(\d+\.?\d*|\.\d+)$/.test(value)
        break
      case 'integer':
      case 'int':
        ok = /^[+-]?\d+$/.test(value)
        break
      case 'boolean':
      case 'bool':
        ok = ['0', '1', 'true', 'false'].includes(value.toLowerCase())
        break
      case 'in':
        ok = args.includes(value)
        break
      case 'not_in':
        ok = !args.includes(value)
        break
      case 'max':
      case 'lte':
        ok = size <= Number(a)
        break
      case 'min':
      case 'gte':
        ok = size >= Number(a)
        break
      case 'gt':
        ok = size > Number(a)
        break
      case 'lt':
        ok = size < Number(a)
        break
      case 'size':
        ok = size === Number(a)
        break
      case 'between':
        ok = size >= Number(a) && size <= Number(b)
        break
      case 'digits':
        ok = /^\d+$/.test(value) && value.length === Number(a)
        break
      case 'digits_between':
        ok = /^\d+$/.test(value) && value.length >= Number(a) && value.length <= Number(b)
        break
      case 'alpha':
        ok = /^[\p{L}\p{M}]+$/u.test(value)
        break
      case 'alpha_num':
        ok = /^[\p{L}\p{M}\p{N}]+$/u.test(value)
        break
      case 'alpha_dash':
        ok = /^[\p{L}\p{M}\p{N}_-]+$/u.test(value)
        break
      case 'ascii':
        ok = [...value].every((c) => c.charCodeAt(0) < 128)
        break
      case 'lowercase':
        ok = value === value.toLowerCase()
        break
      case 'uppercase':
        ok = value === value.toUpperCase()
        break
      case 'url':
        ok = URL.canParse(value)
        break
      case 'email':
        ok = /^[^\s@]+@[^\s@]+$/.test(value)
        break
      case 'ip':
        ok = /^(\d{1,3}\.){3}\d{1,3}$/.test(value) || /^[0-9a-f:]+$/i.test(value)
        break
      case 'ipv4':
        ok = /^(\d{1,3}\.){3}\d{1,3}$/.test(value)
        break
      case 'ipv6':
        ok = /^[0-9a-f:]+:[0-9a-f:.]*$/i.test(value)
        break
      case 'port':
        ok = /^\d+$/.test(value) && +value > 0 && +value < 65536
        break
      case 'uuid':
        ok = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
        break
      case 'starts_with':
        ok = args.some((x) => value.startsWith(x))
        break
      case 'ends_with':
        ok = args.some((x) => value.endsWith(x))
        break
      case 'json':
        try {
          JSON.parse(value)
        } catch {
          ok = false
        }
        break
      case 'regex':
        ok = value.length <= 4096 && (toRegExp(a)?.test(value) ?? true)
        break
      case 'not_regex':
        ok = !(toRegExp(a)?.test(value) ?? false)
        break
    }
    if (!ok) return { rule: name, args }
  }
  return null
}

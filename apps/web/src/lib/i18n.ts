import { useSyncExternalStore } from 'react'

/**
 * The English text is the key. `scripts/i18n.ts` collects every `t('…')` into locales/en.json and fails when a
 * language misses one. Placeholders: {name}, {n, number}, {n, plural, one {…} other {…}}, {x, select, a {…} other {…}}.
 */
type Params = Record<string, unknown>
type Node =
  | string
  | { arg: string; kind: 'value' | 'number' }
  | { arg: string; kind: 'plural' | 'select'; cases: Record<string, Node[]> }
const files = import.meta.glob<Record<string, string>>(['../../locales/*.json', '!../../locales/en.json'], {
  import: 'default',
})
export const languages: Record<string, string> = Object.fromEntries(
  ['en', ...Object.keys(files).map((f) => f.slice(14, -5))].map((l) => [
    l,
    new Intl.DisplayNames([l], { type: 'language' }).of(l) ?? l,
  ]),
)
let locale = 'en'
let texts: Record<string, string> = {}
let pseudo = false
const parsed = new Map<string, Node[]>()
const subs = new Set<() => void>()
const accents: Record<string, string> = {
  a: 'á',
  e: 'é',
  i: 'í',
  o: 'ó',
  u: 'ú',
  A: 'Á',
  E: 'É',
  I: 'Í',
  O: 'Ó',
  U: 'Ú',
  n: 'ñ',
  c: 'ç',
  s: 'š',
}

export function parse(text: string): Node[] {
  let i = 0
  const read = (inner: boolean): Node[] => {
    const out: Node[] = []
    let s = ''
    while (i < text.length && !(inner && text[i] === '}')) {
      if (text[i] !== '{') {
        s += text[i++]
        continue
      }
      if (s) {
        out.push(s)
        s = ''
      }
      const head = /^\{\s*(\w+)\s*(?:,\s*(\w+)\s*)?/.exec(text.slice(i))!
      i += head[0].length
      const [, arg = '', kind = 'value'] = head
      if (kind !== 'plural' && kind !== 'select') {
        i = text.indexOf('}', i) + 1
        out.push({ arg, kind: kind as 'value' | 'number' })
        continue
      }
      const cases: Record<string, Node[]> = {}
      if (text[i] === ',') i++
      for (;;) {
        const c = /^\s*([=\w]+)\s*\{/.exec(text.slice(i))
        if (!c) break
        i += c[0].length
        cases[c[1]!] = read(true)
        i++
      }
      i = text.indexOf('}', i) + 1
      out.push({ arg, kind, cases })
    }
    if (s) out.push(s)
    return out
  }
  return read(false)
}
const num = (v: unknown) => new Intl.NumberFormat(locale).format(Number(v))
function render(nodes: Node[], p: Params, n?: unknown): string {
  return nodes
    .map((x) => {
      if (typeof x === 'string')
        return (n === undefined ? x : x.replace(/#/g, num(n))).replace(/./g, (c) =>
          pseudo ? (accents[c] ?? c) : c,
        )
      const v = p[x.arg]
      if (x.kind === 'plural')
        return render(
          x.cases[`=${v}`] ?? x.cases[new Intl.PluralRules(locale).select(Number(v))] ?? x.cases.other ?? [],
          p,
          v,
        )
      if (x.kind === 'select') return render(x.cases[String(v)] ?? x.cases.other ?? [], p, n)
      return x.kind === 'number' || typeof v === 'number' ? num(v) : String(v ?? '')
    })
    .join('')
}
export function t(text: string, params: Params = {}): string {
  // A word with two meanings gets a note for translators: t('Open##state')
  const s = texts[text] ?? text.split('##')[0]!
  let n = parsed.get(s)
  if (!n) parsed.set(s, (n = parse(s)))
  const r = render(n, params)
  return pseudo ? `[${r}~~]` : r
}
/** Marks text for the collector where it is stored first and translated later with `t(variable)`. */
export const msg = (text: string) => text
export const getLocale = () => locale
export const pickLocale = (wanted: string | null | undefined) =>
  wanted === 'en-XA' && import.meta.env.DEV
    ? wanted
    : ([wanted, ...navigator.languages].map((l) => l?.split('-')[0] ?? '').find((l) => l in languages) ??
      'en')
export async function setLocale(l: string) {
  pseudo = l === 'en-XA'
  const next = pseudo ? 'en' : l
  if (next === locale && !pseudo) return
  const f = files[`../../locales/${next}.json`]
  texts = f ? await f() : {}
  locale = next
  document.documentElement.lang = locale
  document.documentElement.dir = /^(ar|he|fa|ur)$/.test(locale) ? 'rtl' : 'ltr'
  for (const s of subs) s()
}
export const useLocale = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => locale,
  )

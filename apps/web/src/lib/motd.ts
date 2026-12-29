/** Splits a server list message into colored parts, for the preview. */
export interface Part {
  text: string
  color?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
}
export const colors: Record<string, [string, string]> = {
  0: ['black', '#000000'],
  1: ['dark_blue', '#0000aa'],
  2: ['dark_green', '#00aa00'],
  3: ['dark_aqua', '#00aaaa'],
  4: ['dark_red', '#aa0000'],
  5: ['dark_purple', '#aa00aa'],
  6: ['gold', '#ffaa00'],
  7: ['gray', '#aaaaaa'],
  8: ['dark_gray', '#555555'],
  9: ['blue', '#5555ff'],
  a: ['green', '#55ff55'],
  b: ['aqua', '#55ffff'],
  c: ['red', '#ff5555'],
  d: ['light_purple', '#ff55ff'],
  e: ['yellow', '#ffff55'],
  f: ['white', '#ffffff'],
}
const byName = Object.fromEntries(Object.values(colors))
const styles: Record<string, keyof Part> = {
  l: 'bold',
  o: 'italic',
  n: 'underline',
  m: 'strike',
  bold: 'bold',
  b: 'bold',
  italic: 'italic',
  i: 'italic',
  em: 'italic',
  underlined: 'underline',
  u: 'underline',
  strikethrough: 'strike',
  st: 'strike',
}
export function legacy(s: string): Part[] {
  const out: Part[] = []
  let now: Omit<Part, 'text'> = {}
  for (const [, code, text] of ` ${s}`
    .replace(/^ /, '\u00a7r')
    .matchAll(/\u00a7(x(?:\u00a7[\da-f]){6}|.)([^\u00a7]*)/gi)) {
    const c = code!.toLowerCase()
    if (c[0] === 'x' && c.length > 1) now = { color: `#${c.replaceAll(/[x\u00a7]/g, '')}` }
    else if (colors[c]) now = { color: colors[c][1] }
    else if (c === 'r') now = {}
    else if (styles[c] && c !== 'b' && c !== 'i' && c !== 'u') now = { ...now, [styles[c]]: true }
    if (text) out.push({ ...now, text })
  }
  return out
}
export function mini(s: string): Part[] {
  const out: Part[] = []
  const stack: [string, Omit<Part, 'text'>][] = [['', {}]]
  const top = () => stack.at(-1)![1]
  let last = 0
  const put = (text: string) => {
    if (text) out.push({ ...top(), text })
  }
  for (const m of s.matchAll(/<(\/?)([#!?\w]+)(?::([^<>]*))?>/g)) {
    put(s.slice(last, m.index))
    last = m.index + m[0].length
    const tag = m[2]!.toLowerCase()
    if (tag === 'reset' || tag === 'r') {
      stack.length = 1
      continue
    }
    if (tag === 'newline' || tag === 'br') {
      out.push({ text: '\n' })
      continue
    }
    if (m[1]) {
      const i = stack.findLastIndex(([t]) => t === tag)
      if (i > 0) stack.length = i
      continue
    }
    const color =
      tag === 'color' || tag === 'c'
        ? m[3]
        : ['gradient', 'rainbow', 'transition'].includes(tag)
          ? (m[3]?.split(':')[0] ?? '#ffffff')
          : tag
    const hex = color && (/^#[\da-f]{6}$/i.test(color) ? color : byName[color])
    stack.push([tag, { ...top(), ...(styles[tag] ? { [styles[tag]]: true } : hex ? { color: hex } : {}) }])
  }
  put(s.slice(last))
  return out
}

export interface Span extends Omit<Part, 'text'> {
  from: number
  to: number
  /** The code itself, not the text it colors */
  code?: boolean
}
const mix = (stops: string[], at: number) => {
  const x = at * (stops.length - 1)
  const i = Math.min(Math.floor(x), stops.length - 2)
  const rgb = (h: string) => [1, 3, 5].map((k) => Number.parseInt(h.slice(k, k + 2), 16))
  const [a, b] = [rgb(stops[i]!), rgb(stops[i + 1]!)]
  return `#${a
    .map((v, k) =>
      Math.round(v + (b[k]! - v) * (x - i))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`
}
const rainbow = ['#ff5555', '#ffff55', '#55ff55', '#55ffff', '#5555ff', '#ff55ff', '#ff5555']
const hexOf = (c?: string) => (c && /^#[\da-f]{6}$/i.test(c) ? c : byName[c ?? ''])
const token =
  /https?:\/\/[^\s"']+|(?:&|\u00a7|\\u00a7)(?:x(?:(?:&|\u00a7|\\u00a7)[\da-f]){6}|#[\da-f]{6}|[\da-fk-or])|\{#[\da-f]{6}\}|<(\/?)([#!?\w]+)(?::([^<>]*))?>/gi
/** Finds colored text in one line of a config: &c, \u00a7c, &#ff0000, {#ff0000} and MiniMessage. */
export function spans(line: string): Span[] {
  const out: Span[] = []
  if (line.length > 5000 || !/[&\u00a7<{\\]/.test(line)) return out
  // A style ends with the text it is in, so quoted texts are looked at one by one.
  let at = 0
  for (const m of line.matchAll(/(?<=^|[\s:=,[{(])(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*')/g)) {
    part(line.slice(at, m.index), at, out)
    part(m[0].slice(1, -1), m.index + 1, out)
    at = m.index + m[0].length
  }
  part(line.slice(at), at, out)
  return out
}
function part(s: string, base: number, out: Span[]) {
  type Style = Omit<Part, 'text'> & { stops?: string[] | undefined; run?: Span[]; own?: boolean }
  const stack: [string, Style][] = [['', {}]]
  const top = () => stack.at(-1)![1]
  const fade = (x: Style) => {
    const all = x.run!.reduce((n, r) => n + r.to - r.from, 0)
    let n = 0
    for (const { from, to, ...rest } of x.run!)
      for (let i = from; i < to; i++)
        out.push({ ...rest, from: i, to: i + 1, color: mix(x.stops!, all > 1 ? n++ / (all - 1) : 0) })
  }
  const close = (n: number) => {
    for (const [, x] of stack.splice(n)) if (x.own) fade(x)
  }
  const put = (from: number, to: number, code = false, c = top()) => {
    const { stops, run, own: _, ...style } = c
    if (to <= from || !(Object.keys(style).length || stops)) return
    const x: Span = { ...style, from: base + from, to: base + to, ...(code ? { code } : {}) }
    if (stops && run && !code) run.push(x)
    else out.push(stops ? { ...x, color: stops[0]! } : x)
  }
  let last = 0
  for (const m of s.matchAll(token)) {
    const [raw] = m
    const end = m.index + raw.length
    if (/^https?:/i.test(raw)) continue
    if (raw[0] === '<') {
      const tag = m[2]!.toLowerCase()
      const reset = tag === 'reset' || tag === 'r'
      const fades = tag === 'gradient' || tag === 'transition' || tag === 'rainbow'
      const color = tag === 'color' || tag === 'colour' || tag === 'c' ? hexOf(m[3]) : hexOf(tag)
      if (!reset && !fades && !color && !styles[tag] && !(m[1] && /^colou?r$|^c$/.test(tag))) continue
      put(last, m.index)
      last = end
      if (reset) close(1)
      else if (m[1]) {
        const i = stack.findLastIndex(([x]) => x === tag)
        if (i > 0) {
          put(m.index, end, true)
          close(i)
        }
      } else {
        const list = (m[3] ?? '').split(':').flatMap((x) => hexOf(x) ?? [])
        const { run: _, own: _o, ...now } = top()
        stack.push([
          tag,
          fades
            ? {
                ...now,
                stops: tag === 'rainbow' ? rainbow : list.length > 1 ? list : ['#ffffff', '#000000'],
                run: [],
                own: true,
              }
            : styles[tag]
              ? { ...top(), own: false, [styles[tag]]: true }
              : { ...now, stops: undefined, color: color! },
        ])
        put(m.index, end, true)
      }
      continue
    }
    const c = raw.replace(/^(&|\u00a7|\\u00a7)/i, '').toLowerCase()
    if (raw[0] === '&') {
      // "R&D" is a word, and "key: &name" gives a part of a YAML file a name.
      if (/[A-Z]$/.test(raw) && raw.length === 2 && /\w$/.test(s.slice(0, m.index))) continue
      if (/(^|[:-])\s*$/.test(s.slice(0, m.index)) && /^&\w+\s*$/.test(s.slice(m.index)) && base === 0)
        continue
    }
    put(last, m.index)
    last = end
    close(1)
    const color =
      c[0] === 'x'
        ? `#${c.slice(1).replaceAll(/&|\u00a7|\\u00a7/g, '')}`
        : /#/.test(c)
          ? c.replaceAll(/[{}]/g, '')
          : colors[c]?.[1]
    const { stops: _s, run: _r, own: _o, ...old } = stack[0]![1]
    stack[0]![1] = color
      ? { color }
      : c === 'r' || c === 'k'
        ? c === 'k'
          ? old
          : {}
        : { ...old, [styles[c]!]: true }
    put(m.index, end, true)
  }
  put(last, s.length)
  close(0)
}

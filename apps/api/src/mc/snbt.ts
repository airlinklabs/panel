/** Reads the text form of NBT, which the server prints for `data get`. Numbers lose their type letters. */
export function parseSnbt(s: string): any {
  let i = 0
  const fail = () => new Error(`invalid snbt at ${i}`)
  const skip = () => {
    while (s[i] === ' ') i++
  }
  const quoted = () => {
    const q = s[i++]
    let r = ''
    for (; i < s.length && s[i] !== q; i++) {
      if (s[i] === '\\') i++
      r += s[i]
    }
    if (s[i++] !== q) throw fail()
    return r
  }
  const word = () => {
    const a = i
    while (i < s.length && /[\w+.-]/.test(s[i]!)) i++
    if (a === i) throw fail()
    return s.slice(a, i)
  }
  const read = (depth: number): any => {
    if (depth > 100) throw fail()
    skip()
    if (s[i] === '{') {
      const o: Record<string, any> = Object.create(null)
      i++
      for (skip(); s[i] !== '}'; skip()) {
        if (s[i] === ',') {
          i++
          skip()
        }
        const k = s[i] === '"' || s[i] === "'" ? quoted() : word()
        skip()
        if (s[i++] !== ':') throw fail()
        o[k] = read(depth + 1)
      }
      i++
      return o
    }
    if (s[i] === '[') {
      i++
      if (/^[BIL];/.test(s.slice(i, i + 2))) i += 2
      const l: any[] = []
      for (skip(); s[i] !== ']'; skip()) {
        if (i >= s.length) throw fail()
        if (s[i] === ',') i++
        else l.push(read(depth + 1))
      }
      i++
      return l
    }
    if (s[i] === '"' || s[i] === "'") return quoted()
    const w = word()
    if (w === 'true') return 1
    if (w === 'false') return 0
    return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?[bslfd]?$/i.test(w) ? Number.parseFloat(w) : w
  }
  return read(0)
}

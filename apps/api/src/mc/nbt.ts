import { gunzipSync, gzipSync } from 'node:zlib'
import { invalid } from '../core/errors.ts'

/** Values keep their type, so a file can be written back unchanged. */
export type Tag = { t: number; v: any; l?: number }
/** Reads the binary NBT format used for worlds and players. */
export function readNbt(data: Buffer): Tag {
  try {
    return parse(data)
  } catch {
    throw invalid('file_damaged')
  }
}
function parse(data: Buffer): Tag {
  const b = data[0] === 0x1f && data[1] === 0x8b ? gunzipSync(data, { maxOutputLength: 64_000_000 }) : data
  let o = 0
  const str = () => {
    const n = b.readUInt16BE(o)
    o += 2 + n
    return b.toString('utf8', o - n, o)
  }
  const list = <T>(size: number, f: (at: number) => T) => {
    const n = b.readInt32BE(o)
    o += 4
    if (n < 0 || n * size > b.length - o) throw new Error('invalid nbt')
    const r = Array.from({ length: n }, (_, i) => f(o + i * size))
    o += n * size
    return r
  }
  const read = (t: number, depth: number): Tag => {
    if (depth > 512) throw new Error('invalid nbt')
    switch (t) {
      case 1:
        return { t, v: b.readInt8(o++) }
      case 2:
        o += 2
        return { t, v: b.readInt16BE(o - 2) }
      case 3:
        o += 4
        return { t, v: b.readInt32BE(o - 4) }
      case 4:
        o += 8
        return { t, v: b.readBigInt64BE(o - 8) }
      case 5:
        o += 4
        return { t, v: b.readFloatBE(o - 4) }
      case 6:
        o += 8
        return { t, v: b.readDoubleBE(o - 8) }
      case 7:
        return { t, v: list(1, (i) => b.readInt8(i)) }
      case 8:
        return { t, v: str() }
      case 9: {
        const l = b.readUInt8(o++)
        const n = b.readInt32BE(o)
        o += 4
        if (n > b.length) throw new Error('invalid nbt')
        const v: Tag[] = []
        for (let i = 0; i < n; i++) v.push(read(l, depth + 1))
        return { t, l, v }
      }
      case 10: {
        const v: Record<string, Tag> = Object.create(null)
        for (;;) {
          const k = b.readUInt8(o++)
          if (!k) return { t, v }
          const name = str()
          v[name] = read(k, depth + 1)
        }
      }
      case 11:
        return { t, v: list(4, (i) => b.readInt32BE(i)) }
      case 12:
        return { t, v: list(8, (i) => b.readBigInt64BE(i)) }
      default:
        throw new Error('invalid nbt')
    }
  }
  const t = b.readUInt8(o++)
  if (t !== 10) throw new Error('invalid nbt')
  str()
  return read(t, 0)
}
export function writeNbt(root: Tag): Buffer {
  const out: Buffer[] = []
  const num = (n: number, f: (b: Buffer) => void) => {
    const b = Buffer.alloc(n)
    f(b)
    out.push(b)
  }
  const str = (s: string) => {
    const b = Buffer.from(s, 'utf8')
    num(2, (x) => x.writeUInt16BE(b.length))
    out.push(b)
  }
  const write = (x: Tag): void => {
    switch (x.t) {
      case 1:
        return num(1, (b) => b.writeInt8(x.v))
      case 2:
        return num(2, (b) => b.writeInt16BE(x.v))
      case 3:
        return num(4, (b) => b.writeInt32BE(x.v))
      case 4:
        return num(8, (b) => b.writeBigInt64BE(x.v))
      case 5:
        return num(4, (b) => b.writeFloatBE(x.v))
      case 6:
        return num(8, (b) => b.writeDoubleBE(x.v))
      case 7:
        num(4, (b) => b.writeInt32BE(x.v.length))
        return void out.push(Buffer.from(Int8Array.from(x.v).buffer))
      case 8:
        return str(x.v)
      case 9:
        num(1, (b) => b.writeUInt8(x.l ?? 0))
        num(4, (b) => b.writeInt32BE(x.v.length))
        return x.v.forEach(write)
      case 10:
        for (const [k, v] of Object.entries(x.v as Record<string, Tag>)) {
          num(1, (b) => b.writeUInt8(v.t))
          str(k)
          write(v)
        }
        return num(1, () => {})
      case 11:
        num(4, (b) => b.writeInt32BE(x.v.length))
        return x.v.forEach((n: number) => num(4, (b) => b.writeInt32BE(n)))
      case 12:
        num(4, (b) => b.writeInt32BE(x.v.length))
        return x.v.forEach((n: bigint) => num(8, (b) => b.writeBigInt64BE(n)))
    }
  }
  num(1, (b) => b.writeUInt8(10))
  str('')
  write(root)
  return gzipSync(Buffer.concat(out))
}
/** Plain values for display. 64-bit numbers become strings. */
export const plain = (x: Tag | undefined): any =>
  x === undefined
    ? undefined
    : x.t === 10
      ? Object.fromEntries(Object.entries(x.v as Record<string, Tag>).map(([k, v]) => [k, plain(v)]))
      : x.t === 9
        ? x.v.map(plain)
        : x.t === 4
          ? String(x.v)
          : x.t === 12
            ? x.v.map(String)
            : x.v
export const at = (x: Tag | undefined, ...path: string[]): Tag | undefined =>
  path.reduce<Tag | undefined>((y, k) => (y?.t === 10 ? y.v[k] : undefined), x)

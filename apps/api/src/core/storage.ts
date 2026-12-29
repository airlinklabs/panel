import { createHash, createHmac } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Client, type SFTPWrapper } from 'ssh2'
import { z } from 'zod'
import { sha256 } from './crypto.ts'
import { ApiError } from './errors.ts'

export const s3Config = z.object({
  endpoint: z.url({ protocol: /^https?$/ }),
  region: z.string().default('us-east-1'),
  bucket: z.string().min(1).max(63),
  prefix: z.string().max(200).default(''),
  accessKey: z.string().min(1),
  secretKey: z.string().min(1),
  pathStyle: z.boolean().default(true),
})
export const sftpConfig = z.object({
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().min(1),
  password: z.string().optional(),
  privateKey: z.string().optional(),
  path: z.string().min(1).default('airlink'),
  hostKey: z.string().default(''),
})
export type S3Config = z.output<typeof s3Config>
export type SftpConfig = z.output<typeof sftpConfig>
export interface Item {
  key: string
  size: number
}

const hmac = (k: string | Buffer, v: string) => createHmac('sha256', k).update(v).digest()
const enc = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
const join = (...p: string[]) =>
  p
    .map((x) => x.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/')
/** Signature Version 4 in the query string, so whoever holds the URL can do exactly this one thing for a limited time. */
export function presign(
  c: S3Config,
  method: string,
  key: string,
  query: Record<string, string> = {},
  seconds = 3600,
  now = new Date(),
): string {
  const u = new URL(c.endpoint)
  if (!c.pathStyle) u.hostname = `${c.bucket}.${u.hostname}`
  const path = `/${[...(c.pathStyle ? [c.bucket] : []), ...(key ? key.split('/') : [])].map(enc).join('/')}`
  const at = now.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const scope = `${at.slice(0, 8)}/${c.region}/s3/aws4_request`
  const q: Record<string, string> = {
    ...query,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${c.accessKey}/${scope}`,
    'X-Amz-Date': at,
    'X-Amz-Expires': String(seconds),
    'X-Amz-SignedHeaders': 'host',
  }
  const qs = Object.keys(q)
    .sort()
    .map((k) => `${enc(k)}=${enc(q[k]!)}`)
    .join('&')
  const canonical = [method, path, qs, `host:${u.host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const signKey = ['aws4_request'].reduce(
    (k, v) => hmac(k, v),
    hmac(hmac(hmac(`AWS4${c.secretKey}`, at.slice(0, 8)), c.region), 's3'),
  )
  const sig = createHmac('sha256', signKey)
    .update(['AWS4-HMAC-SHA256', at, scope, sha256(canonical).toString('hex')].join('\n'))
    .digest('hex')
  return `${u.origin}${path}?${qs}&X-Amz-Signature=${sig}`
}
const xml = (s: string) =>
  s.replace(
    /&(amp|lt|gt|quot|apos);/g,
    (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e as 'amp']!,
  )

export interface Storage {
  /** An address a node can use, or null when the panel has to pass the data through. */
  url(method: 'GET' | 'PUT' | 'DELETE', key: string): string | null
  list(prefix: string): Promise<Item[]>
  read(key: string, range: { start: number; end: number } | null, out: Writable): Promise<void>
  size(key: string): Promise<number>
  write(key: string, input: Readable): Promise<void>
  remove(key: string): Promise<void>
}
export function s3Storage(c: S3Config, base: string): Storage {
  const full = (k: string) => join(c.prefix, base, k)
  const call = async (method: string, key: string, init: RequestInit = {}) => {
    const r = await fetch(presign(c, method, key), {
      method,
      ...init,
      signal: init.signal ?? AbortSignal.timeout(60_000),
    }).catch((e) => {
      throw new ApiError(502, 'storage_unreachable', {
        message: String((e as Error & { cause?: Error }).cause?.message ?? e),
      })
    })
    if (!r.ok && !(method === 'DELETE' && r.status === 404))
      throw new ApiError(502, 'storage_error', {
        status: r.status,
        message: /<Code>([^<]+)/.exec(await r.text())?.[1] ?? '',
      })
    return r
  }
  return {
    url: (m, k) => presign(c, m, full(k), {}, 3600),
    async list(prefix) {
      const out: Item[] = []
      const root = `${full('')}/`
      let token = ''
      do {
        const q: Record<string, string> = {
          'list-type': '2',
          prefix: root + prefix,
          ...(token ? { 'continuation-token': token } : {}),
        }
        const r = await fetch(presign(c, 'GET', '', q), { signal: AbortSignal.timeout(60_000) }).catch(
          (e) => {
            throw new ApiError(502, 'storage_unreachable', {
              message: String((e as Error & { cause?: Error }).cause?.message ?? e),
            })
          },
        )
        const t = await r.text()
        if (!r.ok)
          throw new ApiError(502, 'storage_error', {
            status: r.status,
            message: /<Code>([^<]+)/.exec(t)?.[1] ?? '',
          })
        for (const m of t.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g))
          out.push({
            key: xml(/<Key>([\s\S]*?)<\/Key>/.exec(m[1]!)![1]!).slice(root.length),
            size: Number(/<Size>(\d+)/.exec(m[1]!)?.[1] ?? 0),
          })
        token = xml(/<NextContinuationToken>([\s\S]*?)<\//.exec(t)?.[1] ?? '')
      } while (token)
      return out
    },
    async read(k, range, out) {
      const r = await call('GET', full(k), {
        headers: range ? { range: `bytes=${range.start}-${range.end}` } : {},
        signal: AbortSignal.timeout(3_600_000),
      })
      await pipeline(r.body as any, out)
    },
    async size(k) {
      return Number((await call('HEAD', full(k))).headers.get('content-length'))
    },
    async write(k, input) {
      const b: Buffer[] = []
      for await (const x of input) b.push(x as Buffer)
      await call('PUT', full(k), { body: Buffer.concat(b) })
    },
    async remove(k) {
      await call('DELETE', full(k))
    },
  }
}

// Many small requests at once: one after the other would wait a full round trip for every 32 KB.
const CHUNK = 32_000
const WINDOW = 48
interface Conn {
  client: Client
  sftp: SFTPWrapper
  timer?: NodeJS.Timeout
}
const pool = new Map<string, Promise<Conn>>()
function connect(c: SftpConfig): Promise<Conn> {
  const id = createHash('sha256').update(JSON.stringify(c)).digest('hex')
  let p = pool.get(id)
  if (!p) {
    p = new Promise<Conn>((ok, no) => {
      const client = new Client()
      let seen = ''
      const fail = (e: Error) => {
        pool.delete(id)
        no(
          new ApiError(
            502,
            c.hostKey && seen && seen !== c.hostKey ? 'host_key_changed' : 'storage_unreachable',
            { message: e.message, hostKey: seen },
          ),
        )
      }
      client
        .on('ready', () => client.sftp((e, sftp) => (e ? fail(e) : ok({ client, sftp }))))
        .on('error', fail)
        .on('close', () => pool.delete(id))
      client.connect({
        host: c.host,
        port: c.port,
        username: c.username,
        password: c.password || undefined,
        privateKey: c.privateKey || undefined,
        readyTimeout: 15_000,
        keepaliveInterval: 30_000,
        hostVerifier: (key: Buffer) => {
          seen = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
          return !c.hostKey || seen === c.hostKey
        },
      })
    })
    pool.set(id, p)
  }
  // Idle connections are closed after two minutes.
  void p.then(
    (x) => {
      clearTimeout(x.timer)
      x.timer = setTimeout(() => x.client.end(), 120_000)
      x.timer.unref()
    },
    () => {},
  )
  return p
}
/** The key a server presents on first contact. It is stored and must not change afterwards. */
export const hostKeyOf = async (c: SftpConfig) => {
  const probe = { ...c, hostKey: 'probe' }
  try {
    await connect(probe)
  } catch (e) {
    const k = (e as ApiError).params?.hostKey
    if (k) return String(k)
    throw new ApiError(502, 'storage_unreachable', { message: (e as Error).message })
  }
  return ''
}
const p = <T>(f: (cb: (e: any, v?: T) => void) => void) =>
  new Promise<T>((ok, no) => f((e, v) => (e ? no(e) : ok(v as T))))
export function sftpStorage(c: SftpConfig, base: string): Storage {
  const full = (k: string) => `${c.path.startsWith('/') ? '/' : ''}${join(c.path, base, k)}`
  const missing = (e: any) => e?.code === 2
  const mkdirs = async (s: SFTPWrapper, file: string) => {
    const parts = file.split('/').slice(0, -1)
    let cur = ''
    for (const x of parts) {
      cur = cur ? `${cur}/${x}` : x || '/'
      if (cur === '/') {
        cur = ''
        continue
      }
      const d = file.startsWith('/') && !cur.startsWith('/') ? `/${cur}` : cur
      await p((cb) => s.mkdir(d, cb)).catch(() => {})
    }
  }
  const made = new Set<string>()
  return {
    url: () => null,
    async list(prefix) {
      const { sftp } = await connect(c)
      if (prefix === 'config') {
        const st = await p<any>((cb) => sftp.stat(full('config'), cb)).catch((e) => {
          if (missing(e)) return null
          throw e
        })
        return st ? [{ key: 'config', size: st.size }] : []
      }
      const out: Item[] = []
      const walk = async (dir: string) => {
        const l = await p<any[]>((cb) => sftp.readdir(full(dir), cb as any)).catch((e) => {
          if (missing(e)) return []
          throw e
        })
        for (const f of l) {
          if (f.attrs.isDirectory()) await walk(join(dir, f.filename))
          else if (!f.filename.endsWith('.tmp')) out.push({ key: join(dir, f.filename), size: f.attrs.size })
        }
      }
      await walk(prefix.replace(/\/$/, ''))
      return out
    },
    async read(k, range, out) {
      const { sftp } = await connect(c)
      const h = await p<Buffer>((cb) => sftp.open(full(k), 'r', cb))
      try {
        const start = range?.start ?? 0
        const end = range ? range.end + 1 : (await p<any>((cb) => sftp.fstat(h, cb))).size
        const part = async (at: number) => {
          const b = Buffer.allocUnsafe(Math.min(CHUNK, end - at))
          let n = 0
          while (n < b.length) {
            const got = await p<number>((cb) => sftp.read(h, b, n, b.length - n, at + n, cb as any))
            if (!got) throw new Error('unexpected end of file')
            n += got
          }
          return b
        }
        await pipeline(async function* () {
          const q: Promise<Buffer>[] = []
          for (let at = start; at < end || q.length; ) {
            while (at < end && q.length < WINDOW) {
              const x = part(at)
              x.catch(() => {})
              q.push(x)
              at += CHUNK
            }
            yield await q.shift()!
          }
        }, out)
      } finally {
        sftp.close(h, () => {})
      }
    },
    async size(k) {
      const { sftp } = await connect(c)
      return (await p<any>((cb) => sftp.stat(full(k), cb))).size
    },
    async write(k, input) {
      const { sftp } = await connect(c)
      const to = full(k)
      const dir = to.slice(0, to.lastIndexOf('/'))
      if (!made.has(dir)) {
        await mkdirs(sftp, to)
        made.add(dir)
      }
      const tmp = `${to}.tmp`
      const h = await p<Buffer>((cb) => sftp.open(tmp, 'w', cb))
      try {
        const busy = new Set<Promise<void>>()
        let at = 0
        let err: unknown
        for await (const big of input)
          for (let i = 0; i < big.length; i += CHUNK) {
            const b = (big as Buffer).subarray(i, i + CHUNK)
            const w: Promise<void> = p<void>((cb) => sftp.write(h, b, 0, b.length, at, cb))
              .catch((e) => {
                err ??= e
              })
              .finally(() => busy.delete(w))
            at += b.length
            busy.add(w)
            if (busy.size >= WINDOW) await Promise.race(busy)
            if (err) throw err
          }
        await Promise.all(busy)
        if (err) throw err
      } finally {
        await p((cb) => sftp.close(h, cb)).catch(() => {})
      }
      // Never visible under its real name before it is complete.
      await p((cb) => sftp.ext_openssh_rename(tmp, to, cb)).catch(() => p((cb) => sftp.rename(tmp, to, cb)))
    },
    async remove(k) {
      const { sftp } = await connect(c)
      await p((cb) => sftp.unlink(full(k), cb)).catch((e) => {
        if (!missing(e)) throw e
      })
    },
  }
}

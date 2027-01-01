import { lookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import ipaddr from 'ipaddr.js'

/** Only globally routable unicast addresses. Covers mapped, translated and tunnelled IPv6 forms. */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false
  let a = ipaddr.parse(address)
  if (a.kind() === 'ipv6' && (a as ipaddr.IPv6).isIPv4MappedAddress()) a = (a as ipaddr.IPv6).toIPv4Address()
  return a.range() === 'unicast'
}
export interface SafeResponse {
  status: number
  headers: http.IncomingHttpHeaders
  body: Buffer
  text(): string
  json(): any
}
export interface SafeOptions {
  method?: string
  headers?: Record<string, string>
  body?: string | Buffer
  /** Milliseconds without any data. The whole request may take six times as long. */
  timeout?: number
  maxBytes?: number
  redirects?: number
  allowPrivate?: boolean
  signal?: AbortSignal
  /** Gets a successful answer piece by piece. Its body is empty then. */
  onData?: (chunk: Buffer) => void
}

/**
 * Outbound request to a URL chosen by a user. The address is checked at connect time, so DNS answers
 * that change between check and use cannot reach private networks. Redirects repeat the check.
 */
export function safeFetch(url: string, o: SafeOptions = {}): Promise<SafeResponse> {
  return new Promise((resolve, reject) => {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      return reject(new Error('invalid_url'))
    }
    if (!['http:', 'https:'].includes(u.protocol) || u.username) return reject(new Error('invalid_url'))
    const host = u.hostname.replace(/^\[|\]$/g, '')
    if (ipaddr.isValid(host) && !o.allowPrivate && !isPublicAddress(host))
      return reject(new Error('blocked_address'))
    const max = o.maxBytes ?? 5_000_000
    const idle = o.timeout ?? 15_000
    const req = (u.protocol === 'https:' ? https : http).request(
      u,
      {
        method: o.method ?? 'GET',
        headers: { 'user-agent': 'Airlink', ...o.headers },
        timeout: idle,
        agent: false,
        ...(o.signal ? { signal: o.signal } : {}),
        lookup: (h, opts, cb) =>
          lookup(h, { ...opts, all: true }, (e, list) => {
            if (e) return cb(e, '', 0)
            const ok = o.allowPrivate ? list : list.filter((x) => isPublicAddress(x.address))
            if (!ok.length) return cb(new Error('blocked_address'), '', 0)
            if ((opts as { all?: boolean }).all) (cb as any)(null, ok)
            else cb(null, ok[0]!.address, ok[0]!.family)
          }),
      },
      (res) => {
        if (
          [301, 302, 303, 307, 308].includes(res.statusCode!) &&
          res.headers.location &&
          (o.redirects ?? 5) > 0
        ) {
          res.resume()
          const next = new URL(res.headers.location, u)
          const headers = { ...o.headers }
          if (next.origin !== u.origin)
            for (const k of Object.keys(headers)) if (/authorization|cookie|key/i.test(k)) delete headers[k]
          const get = res.statusCode === 303
          return resolve(
            safeFetch(next.href, {
              ...o,
              headers,
              redirects: (o.redirects ?? 5) - 1,
              ...(get ? { method: 'GET', body: undefined } : {}),
            }),
          )
        }
        const chunks: Buffer[] = []
        let n = 0
        res.on('data', (c: Buffer) => {
          n += c.length
          if (n > max) req.destroy(new Error('response_too_large'))
          else if (o.onData && res.statusCode! < 300) o.onData(c)
          else chunks.push(c)
        })
        res.on('end', () => {
          const body = Buffer.concat(chunks)
          resolve({
            status: res.statusCode!,
            headers: res.headers,
            body,
            text: () => body.toString('utf8'),
            json: () => JSON.parse(body.toString('utf8')),
          })
        })
        res.on('error', reject)
      },
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    // A server that sends one byte now and then must not hold the request forever.
    const deadline = setTimeout(() => req.destroy(new Error('timeout')), idle * 6)
    req.on('close', () => clearTimeout(deadline))
    req.on('error', reject)
    req.end(o.body)
  })
}

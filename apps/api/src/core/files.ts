import type http from 'node:http'
import { ApiError } from './errors.ts'
import { nodeJson, nodeRequest, nodeToken } from './gateway.ts'

export interface Entry {
  name: string
  kind: 'file' | 'dir' | 'link' | string
  size: number
  modified: number
  etag: string
  mode: string
}
/** File access for the panel's own tools. Limited to one server and one minute; the caller has already checked the permission. */
export function serverFiles(s: { id: string; node_id: string }, userId = '') {
  const scopes = ['server.files.read', 'server.files.write', 'server.files.delete']
  const call = <T = any>(
    method: string,
    path: string,
    query: Record<string, string> = {},
    body?: unknown,
    headers: http.OutgoingHttpHeaders = {},
  ) =>
    nodeJson<T>(
      s.node_id,
      method,
      `/v1/servers/${s.id}/files${path}?${new URLSearchParams(query)}`,
      nodeToken(s.node_id, { userId, serverId: s.id, permissions: scopes }),
      body,
      undefined,
      headers,
    )
  const missing = (e: unknown) => e instanceof ApiError && e.status === 404
  return {
    list: async (path = ''): Promise<Entry[]> => {
      try {
        return (await call<{ entries: Entry[] }>('GET', '', { path })).entries
      } catch (e) {
        if (missing(e)) return []
        throw e
      }
    },
    exists: async (path: string) => {
      try {
        await call('GET', '/stat', { path })
        return true
      } catch (e) {
        if (missing(e)) return false
        throw e
      }
    },
    stat: (path: string) => call<Entry>('GET', '/stat', { path }),
    async read(path: string, max = 5_000_000): Promise<Buffer | null> {
      const res = await new Promise<http.IncomingMessage>((ok, no) => {
        const r = nodeRequest(s.node_id, {
          method: 'GET',
          path: `/v1/servers/${s.id}/files/download?${new URLSearchParams({ path })}`,
          token: nodeToken(s.node_id, { userId, serverId: s.id, permissions: scopes }),
        })
        r.on('response', ok).on('error', no).end()
      })
      if (res.statusCode === 404) {
        res.resume()
        return null
      }
      if (res.statusCode !== 200) {
        res.resume()
        throw new ApiError(res.statusCode ?? 502, 'node_error')
      }
      const chunks: Buffer[] = []
      let n = 0
      for await (const c of res) {
        n += c.length
        if (n > max) {
          res.destroy()
          throw new ApiError(413, 'file_too_large', { max })
        }
        chunks.push(c)
      }
      return Buffer.concat(chunks)
    },
    text: async function (path: string) {
      return (await this.read(path))?.toString('utf8') ?? null
    },
    json: async function <T = any>(path: string): Promise<T | null> {
      const t = await this.text(path)
      if (t === null) return null
      try {
        return JSON.parse(t)
      } catch {
        return null
      }
    },
    /** Creates missing folders on the way. */
    write: async (path: string, data: string | Buffer) => {
      try {
        await call('PUT', '/content', { path }, data)
      } catch (e) {
        if (!missing(e) || !path.includes('/')) throw e
        await call('POST', '/mkdir', {}, { path: path.slice(0, path.lastIndexOf('/')) })
        await call('PUT', '/content', { path }, data)
      }
    },
    mkdir: (path: string) => call('POST', '/mkdir', {}, { path }),
    move: (from: string, to: string, overwrite = false) =>
      call('POST', '/move', {}, { items: [{ from, to }], overwrite }),
    remove: (paths: string[], permanent = false) => call('POST', '/delete', {}, { paths, permanent }),
    size: (path: string) => call<any>('GET', '/size', { path }),
  }
}
export type ServerFiles = ReturnType<typeof serverFiles>

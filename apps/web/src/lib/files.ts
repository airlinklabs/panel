import { useQuery } from '@tanstack/react-query'
import { ApiError, api, raw, refresh } from './api.ts'
import { go } from './place.ts'

export interface Entry {
  name: string
  kind: 'file' | 'dir' | 'link' | string
  size: number
  mode: string
  modified: number
  target: string | null
  etag: string
  protected?: boolean
}
export interface Listing {
  entries: Entry[]
  disk: { used: number; limit: number }
}
const base = (id: string) => `/servers/${id}/files`
export const join = (...p: string[]) => p.filter(Boolean).join('/').replace(/\/+/g, '/').replace(/^\//, '')
export const parent = (p: string) => p.split('/').slice(0, -1).join('/')
export const nameOf = (p: string) => p.split('/').at(-1)!
/** Keys start with `files:<server>`, so `changed(id)` reloads every open listing. */
export const useFiles = <T>(
  id: string,
  path: string | null,
  query: Record<string, unknown>,
  o: object = {},
) =>
  useQuery<T, ApiError>({
    queryKey: [`files:${id}`, path, query],
    queryFn: ({ signal }) => raw(`${base(id)}${path}`, { query, signal }),
    enabled: path !== null,
    ...o,
  })
export const changed = (id: string) => refresh(`files:${id}`)
const post = (id: string, op: string, body: unknown) => raw(`${base(id)}/${op}`, { method: 'POST', body })
export const files = {
  read: async (id: string, path: string) => {
    const r = await raw<Response>(`${base(id)}/content`, { query: { path }, as: 'response' })
    return { text: await r.text(), etag: r.headers.get('etag') ?? '' }
  },
  write: async (id: string, path: string, body: string, etag?: string | null) => {
    const r = await raw<Response>(`${base(id)}/content`, {
      method: 'PUT',
      query: { path },
      body,
      headers: {
        'content-type': 'text/plain',
        ...(etag ? { 'if-match': etag } : etag === null ? { 'if-none-match': '*' } : {}),
      },
      as: 'response',
    })
    return r.headers.get('etag') ?? ''
  },
  stat: (id: string, path: string) => raw<Entry>(`${base(id)}/stat`, { query: { path } }),
  size: (id: string, path: string) =>
    raw<{ bytes: number; entries: number }>(`${base(id)}/size`, { query: { path } }),
  mkdir: (id: string, path: string) => post(id, 'mkdir', { path }),
  move: (id: string, root: string, items: { from: string; to: string }[], overwrite = false) =>
    post(id, 'move', { root, items, overwrite }),
  chmod: (id: string, root: string, items: { path: string; mode: string }[]) =>
    post(id, 'chmod', { root, items }),
  remove: (id: string, root: string, paths: string[], permanent = false): Promise<{ trash: string[] }> =>
    post(id, 'delete', { root, paths, permanent }),
  restore: (id: string, ids: string[]): Promise<{ paths: string[] }> => post(id, 'trash/restore', { ids }),
  empty: (id: string, ids?: string[]) => post(id, 'trash/empty', ids ? { ids } : {}),
  version: (id: string, v: string) =>
    raw<string>(`${base(id)}/versions/content`, { query: { id: v }, as: 'text' }),
  /** With the version of the file, the browser keeps it for a while. */
  inline: (id: string, path: string, version?: string) =>
    `/api/v1${base(id)}/download?${new URLSearchParams({ path, inline: '1', ...(version ? { v: version } : {}) })}`,
  async download(id: string, body: { path?: string; paths?: string[]; root?: string }) {
    const { url } = await api.post('/servers/{serverId}/download-link', { path: { serverId: id }, body })
    if (__EMBED__) throw new ApiError(409, 'demo_unavailable', {})
    go(url)
  },
}
const ext = (n: string) => /\.([^.]+)$/.exec(n.toLowerCase())?.[1] ?? ''
export type Kind = 'image' | 'audio' | 'video' | 'archive' | 'markdown' | 'binary' | 'text'
export function kindOf(name: string): Kind {
  const e = ext(name)
  if (/^(png|jpe?g|gif|webp|avif|ico|bmp)$/.test(e)) return 'image'
  if (/^(mp3|ogg|oga|wav|flac|m4a)$/.test(e)) return 'audio'
  if (/^(mp4|webm)$/.test(e)) return 'video'
  if (/^(zip|jar|tar|gz|tgz|zst|xz|bz2|7z|mcpack|mrpack|war)$/.test(e)) return 'archive'
  if (/^(md|markdown)$/.test(e)) return 'markdown'
  if (
    /^(exe|dll|so|dat|mca|mcr|class|db|sqlite|ldb|bin|nbt|schem|schematic|pak|bsp|vpk|wld|ttf|otf|woff2?|pdf|dylib|o|a|dat_old|lock)$/.test(
      e,
    )
  )
    return 'binary'
  return 'text'
}
export const canExtract = (n: string) =>
  /\.(zip|jar|tar|tgz|tbz2|txz|tzst|7z|mrpack|mcpack|mcworld|gz|zst|xz|bz2)$/i.test(n)

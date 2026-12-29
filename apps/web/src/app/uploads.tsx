import { Pause, Play, RotateCcw, X } from 'lucide-react'
import { useEffect } from 'react'
import { ApiError, api, raw, refresh } from '../lib/api.ts'
import { bytes } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { Button, codeText, IconButton, Progress, store, toast } from '../ui/core.tsx'

export interface Upload {
  id: number
  serverId: string
  path: string
  size: number
  sent: number
  state: 'waiting' | 'running' | 'paused' | 'done' | 'failed' | 'exists' | 'asleep'
  error?: string
  file: File | null
  overwrite: boolean
  handle?: FileSystemFileHandle
  remote?: string
  abort?: AbortController
  endedAt?: number
}
const list = store<Upload[]>([])
export const useUploads = () => list.use()
let ids = 0
const change = (id: number, p: Partial<Upload>) =>
  list.set(list.get().map((u) => (u.id === id ? { ...u, ...p } : u)))

/** Large bodies go straight to the node when the browser can reach it. */
const routes = new Map<string, Promise<string | null>>()
const tokens = new Map<string, { token: string; until: number; base: string | null }>()
async function route(serverId: string) {
  const old = tokens.get(serverId)
  if (old && old.until > Date.now() + 15_000) return old
  const c = await api.post('/servers/{serverId}/connect', { path: { serverId } })
  const url = c.directUrl
  if (
    url &&
    !(location.protocol === 'https:' && url.startsWith('http:')) &&
    !routes.has(new URL(url).origin)
  ) {
    const o = new URL(url).origin
    routes.set(
      o,
      fetch(`${o}/v1/ping`, { signal: AbortSignal.timeout(2000) }).then(
        (r) => (r.ok ? o : null),
        () => null,
      ),
    )
  }
  const base = url && (await routes.get(new URL(url).origin)) ? url : null
  const r = { token: c.token, until: new Date(c.expiresAt).getTime(), base }
  tokens.set(serverId, r)
  return r
}
async function part(
  u: Upload,
  chunk: Blob,
  offset: number,
  signal: AbortSignal,
): Promise<{ offset: number; done: boolean }> {
  const r = await route(u.serverId)
  const headers = { 'upload-offset': String(offset), 'content-type': 'application/octet-stream' }
  if (!r.base)
    return raw(`/servers/${u.serverId}/files/uploads/${u.remote}`, {
      method: 'PATCH',
      body: chunk,
      headers,
      signal,
    })
  let res: Response
  try {
    res = await fetch(`${r.base}/files/uploads/${u.remote}`, {
      method: 'PATCH',
      body: chunk,
      headers: { ...headers, authorization: `Bearer ${r.token}` },
      signal,
    })
  } catch (e) {
    if (signal.aborted) throw e
    tokens.delete(u.serverId)
    throw new ApiError(0, 'offline')
  }
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, j.code ?? 'internal', j.params)
  return j
}
const print = (f: File) => `${f.name}:${f.lastModified}`
async function run(u: Upload) {
  const abort = new AbortController()
  const path = `/servers/${u.serverId}/files/uploads`
  change(u.id, { state: 'running', abort })
  let slow = 0
  try {
    for (;;) {
      try {
        const s = await raw(path, {
          method: 'POST',
          body: { path: u.path, size: u.size, overwrite: u.overwrite, fingerprint: print(u.file!) },
          signal: abort.signal,
        })
        u = { ...u, remote: s.id }
        change(u.id, { remote: s.id, sent: s.offset })
        let at: number = s.offset
        while (at < u.size) {
          const r = await part(u, u.file!.slice(at, at + Math.min(s.chunkSize, 8 << 20)), at, abort.signal)
          at = r.offset
          slow = 0
          change(u.id, { sent: at })
        }
        break
      } catch (e) {
        if (abort.signal.aborted) throw e
        const c = (e as ApiError).code
        // A lost connection is not an error: the node kept what arrived.
        if (
          !['offline', 'offset_mismatch', 'panel_unavailable', 'node_offline', 'invalid_token'].includes(c) ||
          slow++ > 8
        )
          throw e
        await new Promise((r) => setTimeout(r, Math.min(15_000, 500 * 2 ** slow)))
      }
    }
    change(u.id, { state: 'done', sent: u.size, endedAt: Date.now() })
    void refresh(`files:${u.serverId}`)
    void forget(u)
  } catch (e) {
    if (abort.signal.aborted) return
    const c = (e as ApiError).code ?? 'internal'
    change(u.id, {
      state: c === 'already_exists' ? 'exists' : 'failed',
      error: codeText(c, (e as ApiError).params),
    })
  } finally {
    next()
  }
}
function next() {
  const l = list.get()
  let free = 3 - l.filter((u) => u.state === 'running').length
  for (const u of l)
    if (free > 0 && u.state === 'waiting') {
      free--
      void run(u)
    }
}
export interface Picked {
  file: File
  path: string
  handle?: FileSystemFileHandle
}
export function upload(serverId: string, dir: string, files: Picked[]) {
  if (!files.length) return
  const l: Upload[] = files.map((f) => ({
    id: ++ids,
    serverId,
    path: [dir, f.path].filter(Boolean).join('/'),
    size: f.file.size,
    sent: 0,
    state: 'waiting',
    file: f.file,
    overwrite: false,
    ...(f.handle ? { handle: f.handle } : {}),
  }))
  list.set([...list.get().filter((u) => u.state !== 'done'), ...l])
  for (const u of l.slice(0, 200)) void remember(u)
  next()
}
const pause = (u: Upload) => {
  u.abort?.abort()
  change(u.id, { state: 'paused' })
  next()
}
const resume = async (u: Upload) => {
  if (!u.file && u.handle) {
    try {
      const h = u.handle as any
      if ((await h.requestPermission({ mode: 'read' })) !== 'granted') return
      const file: File = await h.getFile()
      change(u.id, { file, size: file.size })
    } catch {
      toast(t('The file is no longer there.'), { bad: true })
      return cancel(u)
    }
  }
  change(u.id, { state: 'waiting' })
  next()
}
function cancel(u: Upload) {
  u.abort?.abort()
  if (u.remote && u.state !== 'done')
    void raw(`/servers/${u.serverId}/files/uploads/${u.remote}`, { method: 'DELETE' }).catch(() => {})
  list.set(list.get().filter((x) => x.id !== u.id))
  void forget(u)
  next()
}
const replace = (u: Upload) => {
  change(u.id, { state: 'waiting', overwrite: true })
  next()
}

// Chromium lets a page keep a link to a file. After a reload the person only has to confirm it. Elsewhere, choosing the same file again continues it.
const db = () =>
  new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open('airlink', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('uploads')
    r.onsuccess = () => ok(r.result)
    r.onerror = () => no(r.error)
  })
const storeKey = (u: Upload) => `${u.serverId}/${u.path}`
async function remember(u: Upload) {
  if (!u.handle) return
  try {
    ;(await db())
      .transaction('uploads', 'readwrite')
      .objectStore('uploads')
      .put(
        { serverId: u.serverId, path: u.path, size: u.size, handle: u.handle, at: Date.now() },
        storeKey(u),
      )
  } catch {
    /* private window */
  }
}
async function forget(u: Upload) {
  if (!u.handle) return
  try {
    ;(await db()).transaction('uploads', 'readwrite').objectStore('uploads').delete(storeKey(u))
  } catch {
    /* private window */
  }
}
let loaded = false
export function useKeptUploads() {
  useEffect(() => {
    if (loaded) return
    loaded = true
    void (async () => {
      try {
        const r = (await db()).transaction('uploads').objectStore('uploads').getAll()
        r.onsuccess = () => {
          const l = (r.result as any[])
            .filter((x) => Date.now() - x.at < 86_400_000)
            .map(
              (x): Upload => ({
                id: ++ids,
                serverId: x.serverId,
                path: x.path,
                size: x.size,
                sent: 0,
                state: 'asleep',
                file: null,
                overwrite: true,
                handle: x.handle,
              }),
            )
          if (l.length) list.set([...list.get(), ...l])
        }
      } catch {
        /* private window */
      }
    })()
    addEventListener('beforeunload', (e) => {
      if (list.get().some((u) => u.state === 'running' || u.state === 'waiting')) e.preventDefault()
    })
  }, [])
}
/** Finished ones disappear after a few seconds. */
export function UploadRows() {
  const l = list.use()
  const show = l.filter((u) => u.state !== 'done' || Date.now() - (u.endedAt ?? 0) < 4000)
  useEffect(() => {
    if (!l.some((u) => u.state === 'done')) return
    const x = setTimeout(() => list.set(list.get().filter((u) => u.state !== 'done')), 4000)
    return () => clearTimeout(x)
  }, [l])
  const order = { exists: 0, failed: 1, asleep: 2, running: 3, paused: 4, waiting: 5, done: 6 }
  const top = [...show].sort((a, b) => order[a.state] - order[b.state]).slice(0, 5)
  const asleep = l.filter((u) => u.state === 'asleep')
  const clash = l.filter((u) => u.state === 'exists')
  return (
    <>
      {asleep.length > 1 && (
        <li className="px-3 py-2">
          <Button
            size="sm"
            onClick={async () => {
              for (const u of asleep) await resume(u)
            }}
          >
            {t('Continue {n} uploads', { n: asleep.length })}
          </Button>
        </li>
      )}
      {clash.length > 1 && (
        <li className="flex gap-2 px-3 py-2">
          <Button size="sm" onClick={() => clash.forEach(replace)}>
            {t('Replace all {n}', { n: clash.length })}
          </Button>
          <Button size="sm" onClick={() => clash.forEach(cancel)}>
            {t('Skip all')}
          </Button>
        </li>
      )}
      {top.map((u) => (
        <li key={u.id} className="grid gap-1 px-3 py-2">
          <span className="flex items-center gap-1">
            <span className="min-w-0 flex-1 truncate" title={u.path}>
              {t('Upload {name}', { name: u.path.split('/').at(-1)! })}
            </span>
            {u.state === 'exists' && (
              <Button size="sm" onClick={() => replace(u)}>
                {t('Replace')}
              </Button>
            )}
            {u.state === 'running' && (
              <IconButton
                size="sm"
                label={t('Pause')}
                icon={<Pause className="size-3.5" />}
                onClick={() => pause(u)}
              />
            )}
            {(u.state === 'paused' || u.state === 'asleep') && (
              <IconButton
                size="sm"
                label={t('Continue')}
                icon={<Play className="size-3.5" />}
                onClick={() => void resume(u)}
              />
            )}
            {u.state === 'failed' && (
              <IconButton
                size="sm"
                label={t('Try again')}
                icon={<RotateCcw className="size-3.5" />}
                onClick={() => void resume(u)}
              />
            )}
            {u.state !== 'done' && (
              <IconButton
                size="sm"
                label={t('Cancel')}
                icon={<X className="size-3.5" />}
                onClick={() => cancel(u)}
              />
            )}
          </span>
          {u.state === 'exists' ? (
            <span className="text-sm text-warn">{t('A file with this name exists.')}</span>
          ) : u.state === 'failed' ? (
            <span className="text-sm text-bad">{u.error}</span>
          ) : u.state === 'asleep' ? (
            <span className="text-sm text-dim">{t('Interrupted by a reload')}</span>
          ) : (
            <>
              <Progress value={u.sent} max={u.size || 1} label={u.path} />
              <span className="text-xs text-dim">
                {u.state === 'waiting'
                  ? t('Waiting')
                  : t('{done} of {total}', { done: bytes(u.sent), total: bytes(u.size) })}
              </span>
            </>
          )}
        </li>
      ))}
      {show.length > 5 && (
        <li className="px-3 py-1.5 text-sm text-dim">
          {t('{n, plural, one {# more upload} other {# more uploads}}', { n: show.length - 5 })}
        </li>
      )}
    </>
  )
}
/** Reads dropped files and whole folders. */
export async function dropped(d: DataTransfer): Promise<Picked[]> {
  const out: Picked[] = []
  const roots = [...d.items]
    .filter((i) => i.kind === 'file')
    .map((i) => ({
      entry: i.webkitGetAsEntry?.(),
      handle: (i as any).getAsFileSystemHandle?.() as Promise<FileSystemHandle> | undefined,
      file: i.getAsFile(),
    }))
  const walk = async (e: FileSystemEntry, base: string): Promise<void> => {
    if (e.isFile) {
      const file = await new Promise<File>((ok, no) => (e as FileSystemFileEntry).file(ok, no))
      out.push({ file, path: base + e.name })
      return
    }
    const r = (e as FileSystemDirectoryEntry).createReader()
    for (;;) {
      const l = await new Promise<FileSystemEntry[]>((ok, no) => r.readEntries(ok, no))
      if (!l.length) return
      for (const x of l) await walk(x, `${base}${e.name}/`)
    }
  }
  for (const r of roots) {
    if (r.entry?.isDirectory) await walk(r.entry, '')
    else if (r.file) {
      const h = await r.handle?.catch(() => undefined)
      out.push({
        file: r.file,
        path: r.file.name,
        ...(h?.kind === 'file' ? { handle: h as FileSystemFileHandle } : {}),
      })
    }
  }
  return out
}
export async function pickFiles(folder: boolean): Promise<Picked[]> {
  if (!folder && 'showOpenFilePicker' in window) {
    try {
      const h: FileSystemFileHandle[] = await (window as any).showOpenFilePicker({ multiple: true })
      return await Promise.all(
        h.map(async (x) => {
          const file = await x.getFile()
          return { file, path: file.name, handle: x }
        }),
      )
    } catch (e) {
      if ((e as Error).name === 'AbortError') return []
    }
  }
  return new Promise((ok) => {
    const i = document.createElement('input')
    i.type = 'file'
    i.multiple = true
    if (folder) (i as any).webkitdirectory = true
    i.onchange = () =>
      ok([...(i.files ?? [])].map((file) => ({ file, path: file.webkitRelativePath || file.name })))
    i.oncancel = () => ok([])
    i.click()
  })
}

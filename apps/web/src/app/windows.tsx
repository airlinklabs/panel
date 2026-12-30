import { useNavigate, useParams } from '@tanstack/react-router'
import { Download } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo } from 'react'
import { api, useApi } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { go, useQuery } from '../lib/place.ts'
import { ServerContext } from '../pages/server/context.tsx'
import { Button, buttonClass, Dialog, Load, Skeleton, store, useAction } from '../ui/core.tsx'
import { PowerButtons, StatusBadge, useServersLive } from './servers.tsx'

const Editor = lazy(() => import('../pages/server/editor.tsx'))
const Console = lazy(() => import('../pages/server/console.tsx'))

/** Windows, macOS and Linux open real windows. Phones and tablets stay in the page. */
export const canPop =
  !__EMBED__ &&
  !/Android|iPhone|iPad|iPod|Mobile/.test(navigator.userAgent) &&
  matchMedia('(pointer: fine)').matches
const size = (w: number, h: number) =>
  `popup,width=${Math.min(w, screen.availWidth)},height=${Math.min(h, screen.availHeight)},left=${Math.max(0, (screen.availWidth - w) / 2)},top=${Math.max(0, (screen.availHeight - h) / 2)}`
const blank = (w: Window) => w.location.href === 'about:blank'

export function popConsole(server: string): boolean {
  const w = canPop && window.open('', `airlink-console-${server}`, size(980, 620))
  if (!w) return false
  if (blank(w)) w.location.href = `/window/${server}/console`
  w.focus()
  return true
}
/** Every file has a window of its own. False when the browser blocks windows. */
export function popEditor(server: string, file: string, line?: number): boolean {
  const w = canPop && window.open('', `airlink-editor-${server}-${file}`, size(1080, 760))
  if (!w) return false
  if (blank(w))
    w.location.href = `/window/${server}/edit?${new URLSearchParams({ file, ...(line ? { line: String(line) } : {}) })}`
  else if (line) w.dispatchEvent(new CustomEvent('airlink-line', { detail: line }))
  w.focus()
  return true
}

// ── The app on this computer ────────────────────────────────────────────────
export const APP = 'https://github.com/airlinklabs/desktop-app/releases/latest'
/** What should open, while this person hears that the app is missing. */
const missing = store<{ again: () => Promise<unknown> } | null>(null)
/**
 * Hands a link to the app. A page cannot ask whether there is one, but opening it, or the question of the browser
 * about it, always takes the focus from the page. When nothing takes it, the app is offered for download.
 */
async function toApp(link: () => Promise<{ url: string }>) {
  const { url } = await link()
  let left = false
  const leave = () => {
    left = true
  }
  addEventListener('blur', leave)
  document.addEventListener('visibilitychange', leave)
  go(url)
  await new Promise((r) => setTimeout(r, 2000))
  removeEventListener('blur', leave)
  document.removeEventListener('visibilitychange', leave)
  if (!left && document.hasFocus()) missing.set({ again: () => toApp(link) })
}
/** Opens a file with the program that this computer uses for its kind. Saving there saves on the server. */
export const fileOnPc = (serverId: string, path: string) =>
  toApp(() => api.post('/servers/{serverId}/desktop/edit', { path: { serverId }, body: { path } }))
export const consoleOnPc = (serverId: string) =>
  toApp(() => api.post('/servers/{serverId}/desktop/console', { path: { serverId } }))
/** Opens the desktop app of this computer, which then connects itself. */
export const connectApp = () => toApp(() => api.post('/desktop/connect'))
export function MissingApp() {
  const x = missing.use()
  const act = useAction(async () => {
    missing.set(null)
    await x?.again()
  })
  if (!x) return null
  return (
    <Dialog
      open
      onClose={() => missing.set(null)}
      title={t('Get the Airlink app')}
      description={t(
        'It opens files with the programs of this PC and saves them on the server. It seems to be missing here.',
      )}
    >
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={() => act.run()}>{t('Try again')}</Button>
        <a
          className={buttonClass('primary')}
          href={APP}
          target="_blank"
          rel="noreferrer"
          onClick={() => missing.set(null)}
        >
          <Download aria-hidden className="size-4" />
          {t('Download')}
        </a>
      </div>
    </Dialog>
  )
}

export function ServerWindow() {
  const { server, view } = useParams({ strict: false }) as { server: string; view: string }
  const nav = useNavigate()
  const q = useApi('/servers/{serverId}', { path: { serverId: server } })
  const s = q.data
  useServersLive(s ? [s.id] : [])
  const can = useMemo(() => {
    const set = new Set(s?.permissions ?? [])
    return (p: string) => set.has(p)
  }, [s?.permissions])
  const sp = useQuery()
  const file = sp.get('file') ?? ''
  const open = (f: string) =>
    void nav({ to: `/window/${server}/edit`, search: { file: f } as any, replace: true })
  useEffect(() => {
    if (s)
      document.title =
        view === 'console' ? `${s.name} · ${t('Console')}` : `${file.split('/').at(-1)} · ${s.name}`
  }, [s?.name, file, view])
  if (!s) return <Load q={q}>{null}</Load>
  return (
    <ServerContext value={{ ...s, can }}>
      <main className="flex h-dvh flex-col">
        <Suspense fallback={<Skeleton rows={8} />}>
          {view === 'console' ? (
            <>
              <h1 className="sr-only">{s.name}</h1>
              <div className="flex items-center gap-3 border-b bg-panel ps-4 pe-2">
                <span className="truncate font-medium">{s.name}</span>
                <StatusBadge status={s.status} />
                <span className="ms-auto">
                  <PowerButtons id={s.id} status={s.status} can={can} />
                </span>
              </div>
              <Console full />
            </>
          ) : (
            <Editor
              full
              path={file}
              line={Number(sp.get('line')) || undefined}
              onOpen={open}
              onClose={() => window.close()}
            />
          )}
        </Suspense>
      </main>
    </ServerContext>
  )
}

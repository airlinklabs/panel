import { useNavigate, useParams } from '@tanstack/react-router'
import { Download } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo } from 'react'
import { api, useApi } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { go, place } from '../lib/place.ts'
import { ServerContext } from '../pages/server/context.tsx'
import {
  Button,
  Dialog,
  LinkButton,
  Load,
  Skeleton,
  store,
  toast,
  toastError,
  useAction,
} from '../ui/core.tsx'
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
export function popEditor(server: string, file: string): boolean {
  const w = canPop && window.open('', `airlink-editor-${server}-${file}`, size(1080, 760))
  if (!w) return false
  if (blank(w)) w.location.href = `/window/${server}/edit?${new URLSearchParams({ file })}`
  w.focus()
  return true
}

// ── Programs on this computer ───────────────────────────────────────────────
/** A small helper on the computer opens files in a real editor and the console in a terminal. It exists for Windows. */
export const canNative = canPop && !__DEMO__ && /Windows/.test(navigator.userAgent)
const native = store(canNative && localStorage.getItem('airlink.native') === '1')
export const useNative = () => native.use()
export function setNative(on: boolean) {
  localStorage.setItem('airlink.native', on ? '1' : '0')
  native.set(on)
}
const TOLD = 'airlink.native.told'
/** The file that waits while this person hears about the programs of the PC. */
const firstFile = store<{ s: { id: string; shortId: string }; file: string } | null>(null)
/** Asked once, with the first file. Later the choice is in the menus of the file manager and the console. */
export function FirstFile() {
  const x = firstFile.use()
  const nav = useNavigate()
  if (!x) return null
  const done = () => {
    localStorage.setItem(TOLD, '1')
    firstFile.set(null)
    if (!openText(x.s, x.file))
      void nav({ to: `/servers/${x.s.shortId}/files`, search: { file: x.file } as any })
  }
  return <NativeSetup first onClose={done} />
}
/** Opens a file where this person wants it. False when only the page itself is left. */
export function openText(s: { id: string; shortId: string }, file: string): boolean {
  if (canNative && !native.get() && !localStorage.getItem(TOLD)) {
    firstFile.set({ s, file })
    return true
  }
  if (!native.get()) return popEditor(s.shortId, file)
  api
    .post('/servers/{serverId}/desktop/edit', { path: { serverId: s.id }, body: { path: file } })
    .then((r) => go(r.url), toastError)
  return true
}
export function openConsole(s: { id: string; shortId: string }): boolean {
  if (!native.get()) return popConsole(s.shortId)
  api
    .post('/servers/{serverId}/desktop/console', { path: { serverId: s.id } })
    .then((r) => go(r.url), toastError)
  return true
}
/** Opens the desktop app of this computer, which then connects itself. */
export async function connectApp() {
  go((await api.post('/desktop/connect')).url)
  toast(t('The app opens now. If nothing happens, it is not installed on this computer.'))
}
export function NativeSetup({ onClose, first }: { onClose: () => void; first?: boolean }) {
  const app = useAction(async () => {
    await connectApp()
    setNative(true)
    onClose()
  })
  return (
    <Dialog
      open
      onClose={onClose}
      title={first ? t('Open files in the editor of this PC?') : t('Use the programs on this PC')}
      description={t(
        'Files open in VS Code, Notepad++ or Notepad, and the console in a terminal window. Saving in the editor saves on the server.',
      )}
    >
      <ol className="grid list-decimal gap-3 ps-5">
        <li>
          <p className="mb-2">{t('Download the setup for this panel. It is needed once on each PC.')}</p>
          <LinkButton href="/api/v1/desktop/setup" icon={<Download className="size-4" />}>
            {t('Download')}
          </LinkButton>
        </li>
        <li>{t('Open the file. If Windows warns about it, choose “More info” and “Run anyway”.')}</li>
        <li>{t('Turn it on here. The browser asks once whether it may open Airlink.')}</li>
      </ol>
      <p className="mt-4 text-dim">
        {t('With the Airlink app on this PC no setup is needed.')}{' '}
        <button type="button" className="link" disabled={app.busy} onClick={() => app.run()}>
          {t('Use the app')}
        </button>
      </p>
      {first && (
        <p className="mt-4 text-dim">
          {t('You can change this later under “More” in the file manager and in the console.')}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>{first ? t('Stay in the browser') : t('Cancel')}</Button>
        <Button
          variant="primary"
          onClick={() => {
            setNative(true)
            onClose()
          }}
        >
          {t('Turn on')}
        </Button>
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
  const file = new URLSearchParams(place.search).get('file') ?? ''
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
            <Editor full path={file} onOpen={open} onClose={() => window.close()} />
          )}
        </Suspense>
      </main>
    </ServerContext>
  )
}

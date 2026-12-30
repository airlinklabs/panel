import { Dialog as D } from '@base-ui/react/dialog'
import { AppWindow, ChevronLeft, ChevronRight, Download, LoaderCircle, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Markdown } from '../../app/markdown.tsx'
import { canPop, fileOnPc } from '../../app/windows.tsx'
import { type Entry, files, join, kindOf, nameOf, parent, useFiles } from '../../lib/files.ts'
import { bytes } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { Button, clsx, Dialog, EmptyState, IconButton, Load, toastError } from '../../ui/core.tsx'
import { useServer } from './context.tsx'

const OnPc = ({ id, path }: { id: string; path: string }) =>
  canPop &&
  !__DEMO__ && (
    <Button icon={<AppWindow className="size-4" />} onClick={() => void fileOnPc(id, path).catch(toastError)}>
      {t('Open on this PC')}
    </Button>
  )
/** An image over the whole window. The others of the folder are one key away and load ahead. */
function Picture({
  path,
  entries,
  onShow,
  onClose,
}: {
  path: string
  entries: Entry[] | undefined
  onShow: (p: string) => void
  onClose: () => void
}) {
  const s = useServer()
  const dir = parent(path)
  const l = (entries ?? []).filter((e) => e.kind !== 'dir' && !e.protected && kindOf(e.name) === 'image')
  const i = l.findIndex((e) => join(dir, e.name) === path)
  const e = l[i]
  const srcOf = (x: Entry) => files.inline(s.id, join(dir, x.name), x.etag)
  // Without the folder the version is unknown, and the image would load twice.
  const src = entries && (e ? srcOf(e) : files.inline(s.id, path))
  const [now, setNow] = useState<{ src: string; w: number; h: number; bad?: boolean } | null>(null)
  const [full, setFull] = useState(false)
  const ready = now && now.src === src ? now : null
  const near = [l[i - 1], l[i + 1]].filter((x) => i >= 0 && x) as Entry[]
  const step = (n: number) => {
    const x = l[i + n]
    if (i >= 0 && x) onShow(join(dir, x.name))
  }
  useEffect(() => setFull(false), [path])
  useEffect(() => {
    if (!ready) return
    for (const x of near) if (x.size < 10_000_000) new Image().src = srcOf(x)
  }, [ready?.src])
  // Textures and icons are tiny. They grow with sharp corners, as in the game.
  const tiny = !!ready && Math.max(ready.w, ready.h) <= 128
  const large = !!ready && (ready.w > innerWidth - 32 || ready.h > innerHeight - 90)
  const arrow = (n: number, label: string) => (
    <IconButton
      label={label}
      disabled={!l[i + n]}
      className={clsx(
        'absolute! top-1/2 z-10 -translate-y-1/2 rounded-full! border-line! bg-panel! shadow-float',
        n < 0 ? 'start-3' : 'end-3',
      )}
      icon={
        n < 0 ? (
          <ChevronLeft className="size-5 rtl:rotate-180" />
        ) : (
          <ChevronRight className="size-5 rtl:rotate-180" />
        )
      }
      onClick={() => step(n)}
    />
  )
  return (
    <D.Root
      open
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
    >
      <D.Portal>
        <D.Popup
          className="layer fixed inset-0 z-50 flex flex-col bg-bg outline-none"
          onKeyDown={(k) => {
            if (k.key === 'ArrowLeft') step(-1)
            if (k.key === 'ArrowRight') step(1)
          }}
        >
          <div className="flex items-center gap-2 border-b bg-panel px-4 py-2">
            <div className="me-auto min-w-0">
              <D.Title className="truncate font-medium">{nameOf(path)}</D.Title>
              <p className="truncate text-sm text-dim">
                {[
                  ready && !ready.bad && `${ready.w} × ${ready.h}`,
                  e && bytes(e.size),
                  l.length > 1 && i >= 0 && t('{n} of {total}', { n: i + 1, total: l.length }),
                ]
                  .filter(Boolean)
                  .join(' · ') || '…'}
              </p>
            </div>
            <span className="max-sm:hidden">
              <OnPc id={s.id} path={path} />
            </span>
            <IconButton
              label={t('Download')}
              icon={<Download className="size-4" />}
              onClick={() => void files.download(s.id, { path }).catch(toastError)}
            />
            <IconButton label={t('Close')} icon={<X className="size-4" />} onClick={onClose} />
          </div>
          <div className="relative min-h-0 flex-1">
            <div
              className="grid size-full overflow-auto p-4"
              onClick={(c) => {
                if (c.target === c.currentTarget) onClose()
              }}
              role="presentation"
            >
              {src && !ready?.bad && (
                <img
                  key={src}
                  src={src}
                  alt={nameOf(path)}
                  onLoad={(x) =>
                    setNow({ src, w: x.currentTarget.naturalWidth, h: x.currentTarget.naturalHeight })
                  }
                  onError={() => setNow({ src, w: 0, h: 0, bad: true })}
                  onClick={() => large && setFull(!full)}
                  style={tiny ? { width: Math.max(ready.w * 4, 160), imageRendering: 'pixelated' } : {}}
                  className={clsx(
                    'm-auto rounded bg-[repeating-conic-gradient(var(--raise)_0_25%,var(--panel)_0_50%)] bg-[length:16px_16px] transition-opacity duration-100',
                    full ? 'max-w-none' : 'max-h-[calc(100dvh-6rem)] max-w-full object-contain',
                    large && (full ? 'cursor-zoom-out' : 'cursor-zoom-in'),
                    !ready && 'opacity-0',
                  )}
                />
              )}
            </div>
            {!ready && (
              <span role="status" className="pointer-events-none absolute inset-0 grid place-items-center">
                <LoaderCircle aria-label={t('Loading')} className="size-6 animate-spin text-dim" />
              </span>
            )}
            {ready?.bad && (
              <div className="absolute inset-0 grid place-items-center">
                <EmptyState title={t('This image cannot be shown')} />
              </div>
            )}
            {l.length > 1 && i >= 0 && (
              <>
                {arrow(-1, t('Previous image'))}
                {arrow(1, t('Next image'))}
              </>
            )}
          </div>
        </D.Popup>
      </D.Portal>
    </D.Root>
  )
}
export default function Preview({
  path,
  entries,
  onShow,
  onClose,
  onText,
  canExtract,
  onExtract,
}: {
  path: string
  /** The folder that is open. Empty while it loads. */
  entries: Entry[] | undefined
  onShow: (p: string) => void
  onClose: () => void
  onText: () => void
  canExtract: boolean
  onExtract: () => void
}) {
  const s = useServer()
  const kind = kindOf(path)
  const src = files.inline(s.id, path)
  const name = nameOf(path)
  const zip = useFiles<{ entries: { name: string; size: number; dir: boolean }[]; truncated?: boolean }>(
    s.id,
    kind === 'archive' ? '/archive' : null,
    { path },
    { retry: false },
  )
  const [html, setHtml] = useState<string | null>(null)
  useEffect(() => {
    if (kind === 'markdown')
      files.read(s.id, path).then(
        (r) => setHtml(r.text),
        (e) => {
          toastError(e)
          setHtml('')
        },
      )
  }, [path])
  if (kind === 'image') return <Picture path={path} entries={entries} onShow={onShow} onClose={onClose} />
  return (
    <Dialog open wide onClose={onClose} title={name}>
      {kind === 'audio' ? (
        <audio controls src={src} className="w-full" />
      ) : kind === 'video' ? (
        <video controls src={src} className="max-h-[60dvh] w-full" />
      ) : kind === 'markdown' ? (
        <Load q={{ isLoading: html === null }}>
          <Markdown text={html ?? ''} />
        </Load>
      ) : kind === 'archive' ? (
        <Load q={zip}>
          <ul className="max-h-[50dvh] overflow-y-auto rounded border bg-term p-2 font-mono text-sm">
            {zip.data?.entries.slice(0, 2000).map((e) => (
              <li key={e.name} className="flex justify-between gap-4">
                <span>{e.name}</span>
                <span className="flex-none text-dim">{e.dir ? '' : bytes(e.size)}</span>
              </li>
            ))}
          </ul>
        </Load>
      ) : (
        <EmptyState title={t('There is no preview for this kind of file')} />
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {(kind === 'binary' || kind === 'markdown') && (
          <Button onClick={onText}>{kind === 'markdown' ? t('Edit') : t('Open as text')}</Button>
        )}
        {canExtract && <Button onClick={onExtract}>{t('Extract here')}</Button>}
        <OnPc id={s.id} path={path} />
        <Button variant="primary" onClick={() => void files.download(s.id, { path }).catch(toastError)}>
          {t('Download')}
        </Button>
      </div>
    </Dialog>
  )
}

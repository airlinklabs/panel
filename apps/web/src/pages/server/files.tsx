import { keepPreviousData } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useWindowVirtualizer } from '@tanstack/react-virtual'
import {
  AppWindow,
  Archive,
  ArchiveRestore,
  ChevronRight,
  ClipboardPaste,
  Copy,
  CornerUpLeft,
  Download,
  File,
  FileArchive,
  FileImage,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  HardDriveDownload,
  Info as InfoIcon,
  Link2,
  MoreHorizontal,
  Pencil,
  Scissors,
  Search,
  Shield,
  Trash2,
  Upload as Up,
  X,
} from 'lucide-react'
import { lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { showJob } from '../../app/jobs.tsx'
import { Slot } from '../../app/plugins.tsx'
import { SftpInfo } from '../../app/sftp.tsx'
import { dropped, pickFiles, upload } from '../../app/uploads.tsx'
import { canPop, fileOnPc, popEditor } from '../../app/windows.tsx'
import { ApiError, api } from '../../lib/api.ts'
import {
  canExtract,
  changed,
  type Entry,
  files,
  join,
  kindOf,
  type Listing,
  nameOf,
  parent,
  useFiles,
} from '../../lib/files.ts'
import { ago, bytes, dateTime, number } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { dragLink, useQuery } from '../../lib/place.ts'
import {
  Button,
  Checkbox,
  ContextMenu,
  CopyButton,
  clsx,
  confirm,
  copy,
  Definition,
  Dialog,
  EmptyState,
  Field,
  Form,
  IconButton,
  Input,
  Load,
  Menu,
  type MenuItem,
  Note,
  Select,
  Skeleton,
  store,
  toast,
  toastError,
  useDebounced,
} from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'

const Editor = lazy(() => import('./editor.tsx'))
const Preview = lazy(() => import('./preview.tsx'))
/** Cut and copied files. Kept while moving between folders. */
const clip = store<{ serverId: string; root: string; names: string[]; cut: boolean } | null>(null)
type Sort = { by: 'name' | 'size' | 'modified'; down: boolean }
const readSort = (): Sort => {
  try {
    return JSON.parse(localStorage.getItem('airlink.sort')!) ?? { by: 'name', down: false }
  } catch {
    return { by: 'name', down: false }
  }
}
const Icon = ({ e }: { e: Pick<Entry, 'name' | 'kind'> }) => {
  const k = kindOf(e.name)
  const X =
    e.kind === 'dir'
      ? Folder
      : k === 'archive'
        ? FileArchive
        : k === 'image'
          ? FileImage
          : k === 'text' || k === 'markdown'
            ? FileText
            : File
  return (
    <X
      aria-hidden
      className={clsx('size-4 flex-none', e.kind === 'dir' ? 'fill-current text-dim' : 'text-dim')}
    />
  )
}

/** Shows where a word is in a text. */
function Marked({ text, word }: { text: string; word: string }) {
  const i = text.toLowerCase().indexOf(word.toLowerCase())
  if (i < 0 || !word) return text
  return (
    <>
      {text.slice(0, i)}
      <mark className="rounded-sm bg-warn/30 text-ink">{text.slice(i, i + word.length)}</mark>
      {text.slice(i + word.length)}
    </>
  )
}
/**
 * The bar for chosen files. It floats below the list, because above it, it would push the rows away between the two
 * clicks of a double click. For the same reason it lets clicks through until a double click is over.
 */
function Chosen({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const x = setTimeout(() => setReady(true), 500)
    return () => clearTimeout(x)
  }, [])
  return (
    <div
      className={clsx(
        'panel sticky bottom-3 z-10 flex flex-wrap items-center gap-1 px-3 py-1.5 shadow-float max-md:bottom-[calc(4.75rem+env(safe-area-inset-bottom))]',
        !ready && 'pointer-events-none',
      )}
    >
      {children}
    </div>
  )
}

export default function Files() {
  const s = useServer()
  const go = useNavigate()
  const sp = useQuery()
  const path = sp.get('path') ?? ''
  const file = sp.get('file')
  const [write, del] = [s.can('server.files.write'), s.can('server.files.delete')]
  const q = useFiles<Listing>(s.id, '', { path })
  const [sort, setSort] = useState(readSort)
  const [term, setTerm] = useState('')
  const [deep, setDeep] = useState<'here' | 'names' | 'content'>('here')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [focus, setFocus] = useState(0)
  const [drag, setDrag] = useState(false)
  const [ask, setAsk] = useState<{
    kind: 'file' | 'folder' | 'fetch' | 'rename' | 'chmod' | 'archive' | 'info' | 'sftp' | 'bin'
    e?: Entry
  } | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const anchor = useRef(0)
  const box = useRef<HTMLDivElement>(null)
  const held = clip.use()
  const needle = useDebounced(term.trim())
  const found = useFiles<{
    matches: (Entry & { path: string; line?: number; text?: string })[]
    truncated?: boolean
  }>(
    s.id,
    deep !== 'here' && needle ? '/search' : null,
    { q: needle, root: path, content: deep === 'content' },
    { staleTime: 5000, placeholderData: keepPreviousData },
  )
  const open = (p: string, f?: string | null, o: { line?: number | undefined; replace?: boolean } = {}) =>
    void go({
      to: `/servers/${s.shortId}/files`,
      search: {
        ...(p ? { path: p } : {}),
        ...(f ? { file: f } : {}),
        ...(o.line ? { line: String(o.line) } : {}),
      } as any,
      replace: !!o.replace,
      // Looking at a file must not lose the place in a long folder.
      resetScroll: p !== path,
    })
  useEffect(() => {
    setPicked(new Set())
    setFocus(0)
    // What was searched is found now. The new folder shows everything.
    setTerm('')
    setDeep('here')
  }, [path])
  const list = useMemo(() => {
    const n = deep === 'here' ? term.trim().toLowerCase() : ''
    const c = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
    const l = (q.data?.entries ?? []).filter((e) => !n || e.name.toLowerCase().includes(n))
    const d = sort.down ? -1 : 1
    return l.sort(
      (a, b) =>
        Number(b.kind === 'dir') - Number(a.kind === 'dir') ||
        d * (sort.by === 'size' ? a.size - b.size : sort.by === 'modified' ? a.modified - b.modified : 0) ||
        (sort.by === 'name' ? d : 1) * c.compare(a.name, b.name),
    )
  }, [q.data, term, deep, sort])
  // The page itself scrolls. A box that scrolls inside of it would catch the wheel at the wrong moment.
  const [top, setTop] = useState(0)
  useLayoutEffect(() => {
    const now = box.current ? Math.round(box.current.getBoundingClientRect().top + scrollY) : top
    if (now !== top) setTop(now)
  })
  const rows = useWindowVirtualizer({
    count: list.length,
    estimateSize: () => (matchMedia('(pointer: coarse)').matches ? 48 : 34),
    overscan: 12,
    scrollMargin: top,
    // The bars at both edges of the window cover something.
    scrollPaddingStart: 130,
    scrollPaddingEnd: 80,
  })
  // Images open at once when the part that shows them is already here.
  useEffect(() => void import('./preview.tsx'), [])
  const hits = useMemo(() => {
    const c = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
    return [...(found.data?.matches ?? [])].sort(
      (a, b) => c.compare(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0),
    )
  }, [found.data])
  const sel = list.filter((e) => picked.has(e.name))
  const names = sel.map((e) => e.name)
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
      await changed(s.id)
    } catch (e) {
      toastError(e)
      void changed(s.id)
    }
  }
  const start = (e: Entry) => {
    const p = join(path, e.name)
    if (e.kind === 'dir') return open(p)
    if (e.protected) return toast(t('This file is protected by an administrator.'), { bad: true })
    show(p)
  }
  /** Text opens in a window of its own where the device has windows. What a search found opens above the results. */
  const show = (p: string, line?: number) => {
    const plain = p.replace(/\?text$/, '')
    const text = kindOf(p) === 'text' || p !== plain
    if (!text || !popEditor(s.shortId, plain, line)) open(path, p, { line })
  }
  const remove = (l: string[]) =>
    act(async () => {
      const r = await files.remove(s.id, path, l)
      setPicked(new Set())
      toast(
        l.length === 1
          ? t('{name} is in the recycle bin.', { name: l[0]! })
          : t('{n, plural, one {# item} other {# items}} moved to the recycle bin.', { n: l.length }),
        r.trash.length
          ? { action: { label: t('Undo'), run: () => void act(() => files.restore(s.id, r.trash)) } }
          : {},
      )
    })
  const forever = async (l: string[]) => {
    if (
      await confirm({
        title: t('Delete {n, plural, one {# item} other {# items}} forever?', { n: l.length }),
        body: t('They skip the recycle bin and cannot be restored.'),
        action: t('Delete forever'),
        danger: true,
      })
    )
      await act(async () => {
        showJobQuiet(
          await api.post('/servers/{serverId}/files/jobs/delete', {
            ...at(s),
            body: { root: path, paths: l, permanent: true },
          }),
        )
        setPicked(new Set())
      })
  }
  const showJobQuiet = (_: { jobId: string }) => toast(t('Started. You can follow it in the task list.'))
  const move = (l: string[], root: string, to: string) =>
    act(async () => {
      const items = l
        .map((n) => ({ from: join(root, n), to: join(to, n) }))
        .filter((i) => i.from !== i.to && !`${i.to}/`.startsWith(`${i.from}/`))
      if (!items.length) return
      try {
        await files.move(s.id, '', items)
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== 'already_exists') throw e
        if (
          !(await confirm({
            title: t('Replace existing files?'),
            body: t('The folder already has something with this name.'),
            action: t('Replace'),
          }))
        )
          return
        await files.move(s.id, '', items, true)
      }
      toast(t('{n, plural, one {# item} other {# items}} moved.', { n: items.length }), {
        action: {
          label: t('Undo'),
          run: () =>
            void act(() =>
              files.move(
                s.id,
                '',
                items.map((i) => ({ from: i.to, to: i.from })),
              ),
            ),
        },
      })
    })
  const paste = () => {
    const c = clip.get()
    if (!c || c.serverId !== s.id) return
    if (c.cut) {
      clip.set(null)
      void move(c.names, c.root, path)
    } else
      void act(async () =>
        showJobQuiet(
          await api.post('/servers/{serverId}/files/jobs/copy', {
            ...at(s),
            body: { root: c.root, paths: c.names, target: path },
          }),
        ),
      )
  }
  const hold = (l: string[], cut: boolean) => {
    clip.set({ serverId: s.id, root: path, names: l, cut })
    toast(cut ? t('Open a folder and paste to move.') : t('Open a folder and paste to copy.'))
  }
  const add = async (folder: boolean) => upload(s.id, path, await pickFiles(folder))
  const extract = (p: string) =>
    act(async () => {
      showJobQuiet(
        await api.post('/servers/{serverId}/files/jobs/extract', {
          ...at(s),
          body: { path: p, target: parent(p) },
        }),
      )
    })
  const menuFor = (l: Entry[]): (MenuItem | false | '-')[] => {
    const one = l.length === 1 ? l[0]! : null
    const n = l.map((e) => e.name)
    if (!l.length)
      return [
        write && { label: t('New file'), icon: <FilePlus />, onClick: () => setAsk({ kind: 'file' }) },
        write && { label: t('New folder'), icon: <FolderPlus />, onClick: () => setAsk({ kind: 'folder' }) },
        write && held?.serverId === s.id && { label: t('Paste'), icon: <ClipboardPaste />, onClick: paste },
      ]
    return [
      !!one && { icon: <FolderOpen />, label: t('Open'), onClick: () => start(one) },
      !!one &&
        one.kind !== 'dir' &&
        kindOf(one.name) !== 'text' && {
          icon: <FileText />,
          label: t('Open as text'),
          onClick: () => show(`${join(path, one.name)}?text`),
        },
      canPop &&
        !__DEMO__ &&
        !!one &&
        one.kind !== 'dir' &&
        !one.protected && {
          icon: <AppWindow />,
          label: t('Open on this PC'),
          onClick: () => void fileOnPc(s.id, join(path, one.name)).catch(toastError),
        },
      {
        label: t('Download'),
        icon: <Download />,
        onClick: () =>
          void files
            .download(
              s.id,
              one && one.kind !== 'dir' ? { path: join(path, one.name) } : { root: path, paths: n },
            )
            .catch(toastError),
      },
      '-',
      write &&
        !!one && { label: t('Rename'), icon: <Pencil />, onClick: () => setAsk({ kind: 'rename', e: one }) },
      write && { label: t('Cut'), icon: <Scissors />, onClick: () => hold(n, true) },
      write && { label: t('Copy'), icon: <Copy />, onClick: () => hold(n, false) },
      write && { label: t('Create archive'), icon: <Archive />, onClick: () => setAsk({ kind: 'archive' }) },
      write &&
        !!one &&
        canExtract(one.name) && {
          label: t('Extract here'),
          icon: <ArchiveRestore />,
          onClick: () => void extract(join(path, one.name)),
        },
      '-',
      !!one && {
        label: t('Copy path'),
        icon: <Link2 />,
        onClick: () => void copy(`/${join(path, one.name)}`),
      },
      !!one && { icon: <InfoIcon />, label: t('Details'), onClick: () => setAsk({ kind: 'info', e: one }) },
      write && {
        icon: <Shield />,
        label: t('Permissions'),
        onClick: () => setAsk({ kind: 'chmod', e: l[0]! }),
      },
      del && '-',
      del && { label: t('Delete'), icon: <Trash2 />, danger: true, onClick: () => void remove(n) },
      del && { icon: <Trash2 />, label: t('Delete forever'), danger: true, onClick: () => void forever(n) },
    ]
  }
  const pick = (
    i: number,
    e: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean },
    toggle?: boolean,
  ) => {
    const n = list[i]!.name
    if (e.shiftKey) {
      const [a, b] = [Math.min(anchor.current, i), Math.max(anchor.current, i)]
      setPicked(new Set(list.slice(a, b + 1).map((x) => x.name)))
    } else if (toggle || e.ctrlKey || e.metaKey) {
      const c = new Set(picked)
      if (!c.delete(n)) c.add(n)
      setPicked(c)
      anchor.current = i
    } else {
      setPicked(new Set([n]))
      anchor.current = i
    }
    setFocus(i)
  }
  const keys = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, button, a')) return
    const mod = e.ctrlKey || e.metaKey
    const to = (i: number) => {
      e.preventDefault()
      const n = Math.max(0, Math.min(list.length - 1, i))
      if (!list[n]) return
      pick(n, { shiftKey: e.shiftKey })
      rows.scrollToIndex(n)
    }
    if (e.key === 'ArrowDown') to(focus + (picked.size ? 1 : 0))
    else if (e.key === 'ArrowUp') to(focus - 1)
    else if (e.key === 'Home') to(0)
    else if (e.key === 'End') to(list.length - 1)
    else if (e.key === 'Enter' && sel[0]) {
      e.preventDefault()
      start(sel[0])
    } else if (e.key === 'Backspace' && path) {
      e.preventDefault()
      open(parent(path))
    } else if (mod && e.key === 'a') {
      e.preventDefault()
      setPicked(new Set(list.map((x) => x.name)))
    } else if (e.key === 'Escape') setPicked(new Set())
    else if (e.key === 'F2' && sel.length === 1 && write) setAsk({ kind: 'rename', e: sel[0]! })
    else if (e.key === 'Delete' && names.length && del) void (e.shiftKey ? forever(names) : remove(names))
    else if (mod && e.key === 'c' && names.length && write) hold(names, false)
    else if (mod && e.key === 'x' && names.length && write) hold(names, true)
    else if (mod && e.key === 'v' && write) paste()
    else if (e.key.length === 1 && !mod) {
      const i = list.findIndex((x) => x.name.toLowerCase().startsWith(e.key.toLowerCase()))
      if (i >= 0) to(i)
    }
  }
  const crumbs = path.split('/').filter(Boolean)
  const dropTo = (dir: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!write) return
      e.preventDefault()
      e.stopPropagation()
      setOver(dir)
      if (e.dataTransfer.types.includes('Files')) setDrag(true)
    },
    onDragLeave: () => setOver(null),
    onDrop: async (e: React.DragEvent) => {
      if (!write) return
      e.preventDefault()
      e.stopPropagation()
      setOver(null)
      setDrag(false)
      const x = e.dataTransfer.getData('text/x-airlink')
      if (x) {
        const v = JSON.parse(x)
        void move(v.names, v.root, dir)
      } else upload(s.id, dir, await dropped(e.dataTransfer))
    },
  })
  const head = (by: Sort['by'], label: string, className: string) => (
    <button
      type="button"
      className={clsx('text-start hover:text-ink', className)}
      aria-label={t('Sort by {column}', { column: label })}
      onClick={() => {
        const n = { by, down: sort.by === by ? !sort.down : by !== 'name' }
        setSort(n)
        localStorage.setItem('airlink.sort', JSON.stringify(n))
      }}
    >
      {label}
      {sort.by === by && (sort.down ? ' ↓' : ' ↑')}
    </button>
  )
  const view = file && kindOf(file) !== 'text' && !file.endsWith('?text') ? file : null
  if (file && !view)
    return (
      <Suspense fallback={<Skeleton rows={8} />}>
        <Editor
          path={file.replace(/\?text$/, '')}
          line={Number(sp.get('line')) || undefined}
          onOpen={(p) => open(path, p)}
          onClose={() => open(path)}
        />
      </Suspense>
    )
  return (
    <section aria-label={t('Files')} className="grid gap-3">
      <div className="z-10 flex flex-wrap items-center gap-2 bg-bg py-1 md:sticky md:top-(--topbar)">
        <nav aria-label={t('Folder')} className="me-auto flex min-w-0 flex-wrap items-center text-dim">
          {path && (
            <IconButton
              size="sm"
              label={t('Up')}
              icon={<CornerUpLeft className="size-4" />}
              onClick={() => open(parent(path))}
            />
          )}
          <button
            type="button"
            className={clsx(
              'min-h-7 rounded px-1.5 hover:bg-raise hover:text-ink',
              !path && 'text-ink',
              over === '' && 'bg-raise',
            )}
            onClick={() => open('')}
            {...dropTo('')}
          >
            {t('Files')}
          </button>
          {crumbs.map((c, i) => {
            const p = crumbs.slice(0, i + 1).join('/')
            return (
              <span key={p} className="flex min-w-0 items-center">
                <ChevronRight aria-hidden className="size-3.5 rtl:rotate-180" />
                <button
                  type="button"
                  aria-current={i === crumbs.length - 1 ? 'page' : undefined}
                  className={clsx(
                    'min-h-7 truncate rounded px-1.5 hover:bg-raise hover:text-ink',
                    i === crumbs.length - 1 && 'text-ink',
                    over === p && 'bg-raise',
                  )}
                  onClick={() => open(p)}
                  {...dropTo(p)}
                >
                  {c}
                </button>
              </span>
            )
          })}
        </nav>
        <Slot name="server.files.toolbar" server={s} path={path} />
        <span className="relative max-sm:w-full">
          <Search
            aria-hidden
            className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-dim"
          />
          <Input
            type="search"
            aria-label={t('Search files')}
            placeholder={t('Search')}
            className="w-52! ps-8! max-sm:w-full!"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </span>
        {term && (
          <Select
            aria-label={t('Where to search')}
            className="w-40"
            value={deep}
            onChange={(e) => setDeep(e.target.value as typeof deep)}
            options={[
              { value: 'here', label: t('This folder') },
              { value: 'names', label: t('All folders') },
              { value: 'content', label: t('File contents') },
            ]}
          />
        )}
        {write && held?.serverId === s.id && (
          <Button icon={<ClipboardPaste className="size-4" />} onClick={paste}>
            {t('Paste {n}', { n: held.names.length })}
          </Button>
        )}
        {write && (
          <Menu
            trigger={<Button>{t('New')}</Button>}
            items={[
              { label: t('File'), icon: <FilePlus />, onClick: () => setAsk({ kind: 'file' }) },
              { label: t('Folder'), icon: <FolderPlus />, onClick: () => setAsk({ kind: 'folder' }) },
            ]}
          />
        )}
        {write && (
          <Menu
            trigger={
              <Button variant="primary" icon={<Up className="size-4" />}>
                {t('Upload')}
              </Button>
            }
            items={[
              { label: t('Files'), icon: <File />, onClick: () => void add(false).catch(toastError) },
              { label: t('Folder'), icon: <Folder />, onClick: () => void add(true).catch(toastError) },
              {
                label: t('Download from an address'),
                icon: <Globe />,
                onClick: () => setAsk({ kind: 'fetch' }),
              },
            ]}
          />
        )}
        <Menu
          items={[
            { label: t('Recycle bin'), icon: <Trash2 />, onClick: () => setAsk({ kind: 'bin' }) },
            {
              label: t('Download this folder'),
              icon: <Download />,
              onClick: () =>
                void files
                  .download(s.id, { root: parent(path), paths: [nameOf(path) || '.'] })
                  .catch(toastError),
            },
            s.sftp && {
              label: t('Connect with SFTP'),
              icon: <HardDriveDownload />,
              onClick: () => setAsk({ kind: 'sftp' }),
            },
          ]}
        />
      </div>
      {deep !== 'here' && needle ? (
        <div className={clsx('panel', found.isPlaceholderData && 'opacity-60')}>
          <Load
            q={found}
            empty={hits.length === 0 && <EmptyState title={t('Nothing found for “{q}”.', { q: needle })} />}
          >
            <ul className="rows">
              {hits.map((m, i) => (
                <li key={`${m.path}:${m.line ?? ''}:${i}`}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-3 px-4 py-2 text-start hover:bg-raise"
                    onClick={() => (m.kind === 'dir' ? open(m.path) : show(m.path, m.line))}
                  >
                    <Icon e={m} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">
                        <Marked text={m.name} word={needle} />
                        {m.line ? <span className="text-dim">:{m.line}</span> : ''}
                        <span className="ms-1 text-sm text-dim"> /{parent(m.path)}</span>
                      </span>
                      {m.text && (
                        <span className="block truncate font-mono text-sm text-dim">
                          <Marked text={m.text} word={needle} />
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {found.data?.truncated && (
              <p className="border-t px-4 py-2 text-sm text-dim">
                {t('There are more results. Search for something more exact.')}
              </p>
            )}
          </Load>
        </div>
      ) : (
        // The whole area takes dropped files, also the empty part below a short list.
        <div
          className="relative min-h-[calc(100dvh-240px)]"
          {...dropTo(path)}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setDrag(false)
              setOver(null)
            }
          }}
        >
          <div className="panel overflow-hidden">
            <div className="flex items-center gap-3 border-b px-4 py-1.5 text-sm text-dim">
              <input
                type="checkbox"
                aria-label={t('Select everything')}
                className="size-4 accent-(--ink)"
                checked={!!list.length && picked.size === list.length}
                ref={(x) => {
                  if (x) x.indeterminate = picked.size > 0 && picked.size < list.length
                }}
                onChange={() =>
                  setPicked(picked.size === list.length ? new Set() : new Set(list.map((e) => e.name)))
                }
              />
              {head('name', t('Name'), 'flex-1')}
              {head('size', t('Size'), 'w-20 max-sm:hidden')}
              {head('modified', t('Changed'), 'w-32 max-md:hidden')}
              <span className="w-7" />
            </div>
            <Load
              q={q}
              rows={8}
              empty={
                list.length === 0 && (
                  <EmptyState
                    title={term ? t('Nothing found for “{q}”.', { q: term }) : t('This folder is empty')}
                    hint={write && !term ? t('Drop files here to upload them.') : undefined}
                    action={
                      term && <Button onClick={() => setDeep('names')}>{t('Search all folders')}</Button>
                    }
                  />
                )
              }
            >
              <ContextMenu items={menuFor(sel)}>
                <div
                  ref={box}
                  tabIndex={0}
                  role="grid"
                  aria-label={t('Files')}
                  aria-multiselectable
                  aria-rowcount={list.length}
                  onKeyDown={keys}
                  className="outline-offset-[-2px]"
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setPicked(new Set())
                  }}
                >
                  <div style={{ height: rows.getTotalSize() }} className="relative">
                    {rows.getVirtualItems().map((v) => {
                      const e = list[v.index]!
                      const on = picked.has(e.name)
                      return (
                        <div
                          key={e.name}
                          role="row"
                          aria-rowindex={v.index + 1}
                          aria-selected={on}
                          draggable
                          style={{ height: v.size, transform: `translateY(${v.start - top}px)` }}
                          className={clsx(
                            'absolute inset-x-0 top-0 flex items-center gap-3 px-4 select-none',
                            on ? 'bg-raise' : 'hover:bg-raise/60',
                            over === join(path, e.name) && 'outline-2 -outline-offset-2 outline-info',
                            held?.cut &&
                              held.serverId === s.id &&
                              held.root === path &&
                              held.names.includes(e.name) &&
                              'opacity-50',
                          )}
                          onDragStart={(d) => {
                            const l = on ? names : [e.name]
                            if (write)
                              d.dataTransfer.setData(
                                'text/x-airlink',
                                JSON.stringify({ root: path, names: l }),
                              )
                            dragLink(d.dataTransfer, `/servers/${s.shortId}/files`, { root: path, names: l })
                          }}
                          {...(e.kind === 'dir' ? dropTo(join(path, e.name)) : {})}
                          onClick={(c) => {
                            if ((c.target as HTMLElement).closest('input, button')) return
                            pick(v.index, c)
                          }}
                          onDoubleClick={() => start(e)}
                          onContextMenu={() => {
                            if (!on) pick(v.index, {})
                          }}
                        >
                          <span role="gridcell" className="flex">
                            <input
                              type="checkbox"
                              tabIndex={-1}
                              aria-label={t('Select {name}', { name: e.name })}
                              checked={on}
                              onChange={(c) => pick(v.index, c.nativeEvent as unknown as MouseEvent, true)}
                              className="size-4 flex-none accent-(--ink)"
                            />
                          </span>
                          <span role="gridcell" className="flex min-w-0 flex-1 items-center gap-2.5">
                            <Icon e={e} />
                            <button
                              type="button"
                              tabIndex={-1}
                              className="min-w-0 truncate text-start hover:underline"
                              onClick={() => start(e)}
                            >
                              {e.name}
                            </button>
                            {e.target && <span className="truncate text-sm text-dim">→ {e.target}</span>}
                            {e.protected && <span className="text-sm text-dim">{t('protected')}</span>}
                          </span>
                          <span role="gridcell" className="w-20 text-sm text-dim max-sm:hidden">
                            {e.kind === 'dir' ? '' : bytes(e.size)}
                          </span>
                          <span
                            role="gridcell"
                            className="w-32 truncate text-sm text-dim max-md:hidden"
                            title={dateTime(e.modified)}
                          >
                            {ago(e.modified)}
                          </span>
                          <span role="gridcell" className="w-7">
                            <Menu
                              label={t('Actions for {name}', { name: e.name })}
                              trigger={
                                <button
                                  type="button"
                                  tabIndex={-1}
                                  aria-label={t('Actions for {name}', { name: e.name })}
                                  className="grid size-7 place-items-center rounded text-dim hover:bg-panel hover:text-ink pointer-coarse:size-11 pointer-coarse:-ms-2"
                                  onClick={() => {
                                    if (!on) pick(v.index, {})
                                  }}
                                >
                                  <MoreHorizontal className="size-4" />
                                </button>
                              }
                              items={menuFor(on ? sel : [e])}
                            />
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </ContextMenu>
            </Load>
            {q.data && (
              <p className="border-t px-4 py-1.5 text-sm text-dim">
                {t('{n, plural, one {# item} other {# items}}', { n: list.length })},{' '}
                {q.data.disk.limit
                  ? t('{used} of {limit} used', {
                      used: bytes(q.data.disk.used),
                      limit: bytes(q.data.disk.limit),
                    })
                  : t('{used} used', { used: bytes(q.data.disk.used) })}
              </p>
            )}
          </div>
          {drag && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center rounded-lg border border-info bg-panel/85">
              <p className="text-lg">{t('Drop to upload to {folder}', { folder: `/${over ?? path}` })}</p>
            </div>
          )}
        </div>
      )}
      {names.length > 0 && (
        <Chosen>
          <span className="me-auto">
            {t('{n, plural, one {# item} other {# items}} selected', { n: names.length })}{' '}
            <span className="text-dim">
              {bytes(sel.reduce((n, e) => n + (e.kind === 'dir' ? 0 : e.size), 0))}
            </span>
          </span>
          <Button
            size="sm"
            variant="ghost"
            icon={<Download className="size-4" />}
            onClick={() =>
              void files
                .download(
                  s.id,
                  sel.length === 1 && sel[0]!.kind !== 'dir'
                    ? { path: join(path, sel[0]!.name) }
                    : { root: path, paths: names },
                )
                .catch(toastError)
            }
          >
            {t('Download')}
          </Button>
          {write && (
            <>
              <Button
                size="sm"
                variant="ghost"
                icon={<Scissors className="size-4" />}
                onClick={() => hold(names, true)}
              >
                {t('Cut')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Copy className="size-4" />}
                onClick={() => hold(names, false)}
              >
                {t('Copy')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Archive className="size-4" />}
                onClick={() => setAsk({ kind: 'archive' })}
              >
                {t('Archive')}
              </Button>
            </>
          )}
          {del && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 className="size-4" />}
              onClick={() => void remove(names)}
            >
              {t('Delete')}
            </Button>
          )}
          <IconButton
            size="sm"
            label={t('Clear selection')}
            icon={<X className="size-4" />}
            onClick={() => setPicked(new Set())}
          />
        </Chosen>
      )}
      {ask && (
        <Ask ask={ask} path={path} names={names} onClose={() => setAsk(null)} onOpen={(p) => open(path, p)} />
      )}
      {view && (
        <Suspense fallback={null}>
          <Preview
            path={view}
            entries={parent(view) === path || q.error ? (q.data ? list : q.error ? [] : undefined) : []}
            onShow={(p) => open(path, p, { replace: true })}
            onClose={() => open(path)}
            onText={() => open(path, `${view}?text`)}
            canExtract={write && canExtract(view)}
            onExtract={() => {
              void extract(view)
              open(path)
            }}
          />
        </Suspense>
      )}
    </section>
  )
}
function Ask({
  ask,
  path,
  names,
  onClose,
  onOpen,
}: {
  ask: { kind: string; e?: Entry }
  path: string
  names: string[]
  onClose: () => void
  onOpen: (p: string) => void
}) {
  const s = useServer()
  const [name, setName] = useState(
    ask.kind === 'rename'
      ? ask.e!.name
      : ask.kind === 'archive'
        ? `${(names.length === 1 ? names[0]! : nameOf(path) || 'files').replace(/\.[^.]*$/, '')}-${new Date().toISOString().slice(0, 10)}`
        : '',
  )
  const [mode, setMode] = useState(ask.e?.mode ?? '644')
  const [format, setFormat] = useState<'zip' | 'tar.gz' | 'tar.zst'>('zip')
  const [extract, setExtract] = useState(false)
  const done = async () => {
    await changed(s.id)
    onClose()
  }
  const field = (label: string, p: object = {}) => (
    <Field label={label} name="name">
      <Input
        autoFocus
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
        onFocus={(e) => {
          const i = name.lastIndexOf('.')
          e.target.setSelectionRange(0, i > 0 ? i : name.length)
        }}
        {...p}
      />
    </Field>
  )
  if (ask.kind === 'bin') return <Bin onClose={onClose} />
  if (ask.kind === 'sftp')
    return (
      <Dialog
        open
        onClose={onClose}
        title={t('Connect with SFTP')}
        description={t('Use a password for this server or an SSH key from your account.')}
      >
        <SftpInfo open />
      </Dialog>
    )
  if (ask.kind === 'info') return <Info e={ask.e!} path={path} onClose={onClose} />
  if (ask.kind === 'chmod')
    return (
      <Dialog
        open
        onClose={onClose}
        title={t('Permissions')}
        description={
          names.length > 1
            ? t('{n, plural, one {# item} other {# items}} selected', { n: names.length })
            : (ask.e?.name ?? '')
        }
      >
        <Form
          submit={t('Save')}
          cancel={onClose}
          onSubmit={async () => {
            await files.chmod(
              s.id,
              path,
              (names.length ? names : [ask.e!.name]).map((p) => ({ path: p, mode })),
            )
            await done()
          }}
        >
          <table className="w-full">
            <thead>
              <tr className="text-start text-sm text-dim">
                <th />
                <th className="font-normal">{t('Read')}</th>
                <th className="font-normal">{t('Write')}</th>
                <th className="font-normal">{t('Run')}</th>
              </tr>
            </thead>
            <tbody>
              {[t('Owner'), t('Group'), t('Everyone')].map((l, i) => (
                <tr key={l}>
                  <th className="py-1 text-start font-normal">{l}</th>
                  {[4, 2, 1].map((b) => (
                    <td key={b} className="text-center">
                      <input
                        type="checkbox"
                        className="size-4 accent-(--ink)"
                        aria-label={`${l}: ${b === 4 ? t('Read') : b === 2 ? t('Write') : t('Run')}`}
                        checked={!!(Number(mode[i] ?? 0) & b)}
                        onChange={() =>
                          setMode(
                            [0, 1, 2]
                              .map((k) => String(k === i ? Number(mode[k] ?? 0) ^ b : (mode[k] ?? 0)))
                              .join(''),
                          )
                        }
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <Field label={t('As a number')}>
            <Input
              className="font-mono"
              required
              pattern="[0-7]{3}"
              value={mode}
              onChange={(e) => setMode(e.target.value)}
            />
          </Field>
        </Form>
      </Dialog>
    )
  const forms: Record<string, [string, string, ReactNode, () => Promise<unknown>]> = {
    file: [
      t('New file'),
      t('Create'),
      field(t('Name'), { placeholder: 'config.yml' }),
      async () => {
        const p = join(path, name)
        await files.write(s.id, p, '', null)
        await done()
        onOpen(p)
      },
    ],
    folder: [
      t('New folder'),
      t('Create'),
      field(t('Name')),
      async () => {
        await files.mkdir(s.id, join(path, name))
        await done()
      },
    ],
    rename: [
      t('Rename'),
      t('Rename'),
      field(t('Name')),
      async () => {
        await files.move(s.id, path, [{ from: ask.e!.name, to: name }])
        await done()
      },
    ],
    archive: [
      t('Create archive'),
      t('Create'),
      <>
        {field(t('Name'))}
        <Field label={t('Format')}>
          <Select
            value={format}
            onChange={(e) => setFormat(e.target.value as typeof format)}
            options={[
              { value: 'zip', label: 'zip' },
              { value: 'tar.gz', label: 'tar.gz' },
              { value: 'tar.zst', label: t('tar.zst (smallest and fastest)') },
            ]}
          />
        </Field>
      </>,
      async () => {
        const r = await api.post('/servers/{serverId}/files/jobs/archive', {
          ...at(s),
          body: { root: path, paths: names, target: join(path, `${name}.${format}`), format },
        })
        onClose()
        showJob(r.jobId)
      },
    ],
    fetch: [
      t('Download from an address'),
      t('Download'),
      <>
        <Field
          label={t('Address')}
          name="url"
          hint={t('The server downloads the file itself, so your own connection does not matter.')}
        >
          <Input
            type="url"
            autoFocus
            required
            placeholder="https://"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Checkbox
          label={t('Extract it afterwards')}
          checked={extract}
          onChange={(e) => setExtract(e.target.checked)}
        />
      </>,
      async () => {
        const r = await api.post('/servers/{serverId}/files/jobs/fetch', {
          ...at(s),
          body: { url: name, target: path, extract },
        })
        onClose()
        showJob(r.jobId)
      },
    ],
  }
  const [title, submit, body, run] = forms[ask.kind]!
  return (
    <Dialog open onClose={onClose} title={title}>
      <Form submit={submit} cancel={onClose} onSubmit={run}>
        {body}
      </Form>
    </Dialog>
  )
}
function Info({ e, path, onClose }: { e: Entry; path: string; onClose: () => void }) {
  const s = useServer()
  const p = join(path, e.name)
  const size = useFiles<{ bytes: number; entries: number }>(s.id, e.kind === 'dir' ? '/size' : null, {
    path: p,
  })
  return (
    <Dialog open onClose={onClose} title={e.name}>
      <Definition
        items={[
          [
            t('Path'),
            <span key="p" className="flex items-center gap-1 font-mono text-sm">
              /{p}
              <CopyButton text={`/${p}`} />
            </span>,
          ],
          [
            t('Size'),
            e.kind === 'dir'
              ? size.data
                ? `${bytes(size.data.bytes)}, ${t('{n, plural, one {# item} other {# items}}', { n: size.data.entries })}`
                : '…'
              : `${bytes(e.size)} (${number(e.size)} B)`,
          ],
          [t('Changed'), dateTime(e.modified)],
          [t('Permissions'), e.mode],
          !!e.target && [t('Points to'), e.target],
        ]}
      />
    </Dialog>
  )
}
interface Trash {
  items: { id: string; path: string; size: number; kind: string; deletedAt: number }[]
  retentionHours: number
}
function Bin({ onClose }: { onClose: () => void }) {
  const s = useServer()
  const q = useFiles<Trash>(s.id, '/trash', {})
  const [busy, setBusy] = useState(false)
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
      await changed(s.id)
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  const l = q.data?.items ?? []
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={t('Recycle bin')}
      description={
        q.data
          ? t('Deleted files stay here for {n, plural, one {# hour} other {# hours}} and use disk space.', {
              n: q.data.retentionHours,
            })
          : undefined
      }
    >
      <Load q={q} empty={!l.length && <EmptyState title={t('The recycle bin is empty')} />}>
        <ul className="rows">
          {l.slice(0, 500).map((i) => (
            <li key={i.id} className="flex items-center gap-3 py-1.5">
              <Icon e={{ name: i.path, kind: i.kind }} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{i.path}</span>
                <span className="text-sm text-dim">
                  {bytes(i.size)}, {ago(i.deletedAt * 1000)}
                </span>
              </span>
              {s.can('server.files.write') && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const r = await files.restore(s.id, [i.id])
                      toast(t('Restored as {path}', { path: r.paths[0] ?? i.path }))
                    })
                  }
                >
                  {t('Restore')}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {s.can('server.files.delete') && (
          <div className="flex justify-end pt-3">
            <Button
              variant="danger"
              disabled={busy}
              onClick={async () => {
                if (
                  await confirm({
                    title: t('Empty the recycle bin?'),
                    body: t('The files are deleted forever.'),
                    action: t('Empty'),
                    danger: true,
                  })
                )
                  await act(() => files.empty(s.id))
              }}
            >
              {t('Empty the bin')}
            </Button>
          </div>
        )}
      </Load>
      {!s.can('server.files.write') && <Note>{t('You cannot restore files on this server.')}</Note>}
    </Dialog>
  )
}

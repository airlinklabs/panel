import { redo, undo } from '@codemirror/commands'
import { MergeView } from '@codemirror/merge'
import { openSearchPanel } from '@codemirror/search'
import { Compartment, EditorState, Transaction } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { ArrowLeft, Columns2, History, Redo2, Save, Search, Undo2, WrapText, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../../lib/api.ts'
import { changed, files, nameOf, useFiles } from '../../lib/files.ts'
import { ago, bytes, dateTime } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { colors, modes, setup, theme } from '../../ui/code.tsx'
import {
  Button,
  clsx,
  confirm,
  Dialog,
  EmptyState,
  IconButton,
  Load,
  Note,
  toast,
  toastError,
} from '../../ui/core.tsx'
import { useServer } from './context.tsx'

interface Tab {
  path: string
  state: EditorState
  base: string
  etag: string
  lang: Compartment
  wrap: Compartment
  crlf: boolean
}
/** The part of a text that is different. The rest stays as it is, and with it the place where somebody reads. */
export function change(old: string, now: string) {
  const max = Math.min(old.length, now.length)
  let from = 0
  while (from < max && old[from] === now[from]) from++
  let same = 0
  while (same < max - from && old[old.length - 1 - same] === now[now.length - 1 - same]) same++
  return { from, to: old.length - same, insert: now.slice(from, now.length - same) }
}
/** Tabs stay while the page is open, also when another part of the server is shown. */
const sessions = new Map<string, { tabs: Tab[] }>()
const textOf = (x: Tab, s = x.state) => {
  const v = s.doc.toString()
  return x.crlf ? v.replaceAll('\n', '\r\n') : v
}
export default function Editor({
  full,
  path,
  line,
  onOpen,
  onClose,
}: {
  full?: boolean
  path: string
  /** Where to start reading, for example a line that a search found. */
  line?: number | undefined
  onOpen: (p: string) => void
  onClose: () => void
}) {
  const s = useServer()
  const write = s.can('server.files.write')
  const mem = sessions.get(s.id) ?? { tabs: [] }
  sessions.set(s.id, mem)
  const box = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const active = useRef<Tab | null>(null)
  const [, tick] = useState(0)
  const redraw = () => tick((n) => n + 1)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [diff, setDiff] = useState<{ title: string; left: string; restore?: string } | null>(null)
  const [past, setPast] = useState(false)
  const [wrap, setWrap] = useState(localStorage.getItem('airlink.wrap') === '1')
  const dirty = (x: Tab) => textOf(x) !== x.base
  const tab = mem.tabs.find((x) => x.path === path)
  const make = (p: string, text: string, etag: string): Tab => {
    const lang = new Compartment()
    const wr = new Compartment()
    const crlf = /\r\n/.test(text)
    const state = EditorState.create({
      doc: text.replaceAll('\r\n', '\n'),
      extensions: [
        setup(nameOf(p), !write, lang, wr),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              void save()
              return true
            },
          },
        ]),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged) return
          const x = active.current
          if (x) {
            const was = dirty(x)
            x.state = u.state
            if (was !== dirty(x)) redraw()
          }
        }),
      ],
    })
    return { path: p, state, base: text, etag, lang, wrap: wr, crlf }
  }
  const load = async (p: string, again = false) => {
    setError(null)
    try {
      const r = await files.read(s.id, p)
      if (r.text.slice(0, 8000).includes('\0')) throw new ApiError(415, 'file_is_binary')
      const old = again && mem.tabs.find((y) => y.path === p)
      if (old) {
        const mine = dirty(old)
        old.base = r.text
        old.etag = r.etag
        old.crlf = /\r\n/.test(r.text)
        const v = active.current === old ? view.current : null
        const box = v?.scrollDOM
        const end = !!box && box.scrollTop > 0 && box.scrollHeight - box.scrollTop - box.clientHeight < 30
        const next = {
          changes: change((v?.state ?? old.state).doc.toString(), r.text.replaceAll('\r\n', '\n')),
          // Undo brings back what this person wrote, but not what the server did.
          ...(mine ? {} : { annotations: Transaction.addToHistory.of(false) }),
        }
        if (v) {
          v.dispatch(next)
          old.state = v.state
          // Whoever reads the end of a log keeps reading the end.
          if (end) v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.length, { y: 'end' }) })
        } else old.state = old.state.update(next).state
        redraw()
        return old
      }
      const x = make(p, r.text, r.etag)
      if (!mem.tabs.some((y) => y.path === p)) mem.tabs = [...mem.tabs, x]
      redraw()
      return x
    } catch (e) {
      setError(e)
    }
  }
  useEffect(() => {
    if (!tab) void load(path)
    else setError(null)
    setStale(false)
  }, [path])
  useEffect(() => {
    const x = new EditorView({ parent: box.current!, state: EditorState.create({}) })
    view.current = x
    return () => {
      if (active.current) active.current.state = x.state
      active.current = null
      x.destroy()
      view.current = null
    }
  }, [])
  useEffect(() => {
    const v = view.current
    if (!v || active.current === (tab ?? null)) return
    if (active.current) active.current.state = v.state
    active.current = tab ?? null
    v.setState(tab?.state ?? EditorState.create({}))
    if (!tab) return
    v.dispatch({ effects: tab.wrap.reconfigure(wrap ? EditorView.lineWrapping : []) })
    const m = modes.find(([re]) => re.test(nameOf(tab.path)))
    void m?.[1]().then((l) => {
      if (active.current === tab) v.dispatch({ effects: tab.lang.reconfigure(l) })
    })
    v.focus()
  })
  useEffect(() => {
    view.current &&
      tab &&
      view.current.dispatch({ effects: tab.wrap.reconfigure(wrap ? EditorView.lineWrapping : []) })
    localStorage.setItem('airlink.wrap', wrap ? '1' : '0')
  }, [wrap])
  const jump = (n: number) => {
    const v = view.current
    if (!v) return
    const at = v.state.doc.line(Math.min(Math.max(1, n), v.state.doc.lines))
    v.dispatch({
      selection: { anchor: at.from, head: at.to },
      effects: EditorView.scrollIntoView(at.from, { y: 'center' }),
    })
    v.focus()
  }
  useEffect(() => {
    if (tab && line) jump(line)
  }, [tab, line])
  useEffect(() => {
    const on = (e: Event) => jump((e as CustomEvent<number>).detail)
    addEventListener('airlink-line', on)
    return () => removeEventListener('airlink-line', on)
  }, [])
  // Notices changes made elsewhere before anything is overwritten.
  useEffect(() => {
    const look = async () => {
      const x = active.current
      if (!x || document.hidden) return
      const e = await files.stat(s.id, x.path).catch(() => null)
      if (!e || active.current !== x || e.etag === x.etag) return setStale(false)
      if (dirty(x)) setStale(true)
      else await load(x.path, true)
    }
    const i = setInterval(look, 10_000)
    addEventListener('focus', look)
    const leave = (e: BeforeUnloadEvent) => {
      if (mem.tabs.some(dirty)) e.preventDefault()
    }
    addEventListener('beforeunload', leave)
    return () => {
      clearInterval(i)
      removeEventListener('focus', look)
      removeEventListener('beforeunload', leave)
    }
  }, [])
  const save = async (force = false) => {
    const x = active.current
    if (!x || !write) return
    setBusy(true)
    try {
      const text = textOf(x)
      x.etag = await files.write(s.id, x.path, text, force ? undefined : x.etag)
      x.base = text
      setStale(false)
      toast(t('Saved.'))
      void changed(s.id)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'file_changed') setStale(true)
      else toastError(e)
    } finally {
      setBusy(false)
    }
  }
  const compare = async () => {
    if (!tab) return
    if (stale) {
      try {
        setDiff({ title: t('On the server'), left: (await files.read(s.id, tab.path)).text })
      } catch (e) {
        toastError(e)
      }
    } else setDiff({ title: t('Before your changes'), left: tab.base })
  }
  const close = async (x: Tab) => {
    if (
      dirty(x) &&
      !(await confirm({
        title: t('Discard your changes to {name}?', { name: nameOf(x.path) }),
        action: t('Discard'),
        danger: true,
      }))
    )
      return
    if (active.current === x) active.current = null
    mem.tabs = mem.tabs.filter((y) => y !== x)
    if (x.path !== path) return redraw()
    const n = mem.tabs.at(-1)
    if (n) onOpen(n.path)
    else onClose()
  }
  const put = (text: string) => {
    const v = view.current
    if (v) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text.replaceAll('\r\n', '\n') } })
  }
  return (
    <section
      aria-label={t('Editor')}
      className={clsx(
        'flex flex-col overflow-hidden',
        full
          ? 'min-h-0 flex-1'
          : 'h-[calc(100dvh-210px)] min-h-96 rounded-lg border max-md:h-[calc(100dvh-210px)]',
      )}
    >
      <div className="flex items-center border-b bg-panel ps-1 pe-2 max-sm:flex-wrap">
        {!full && (
          <IconButton
            size="sm"
            label={t('Back to the files')}
            icon={<ArrowLeft className="size-4 rtl:rotate-180" />}
            onClick={onClose}
          />
        )}
        <div role="tablist" aria-label={t('Open files')} className="flex min-w-0 flex-1 overflow-x-auto">
          {mem.tabs.map((x) => (
            <span
              key={x.path}
              className={clsx('flex flex-none items-center border-e', x.path === path && 'bg-term')}
            >
              <button
                type="button"
                role="tab"
                aria-selected={x.path === path}
                title={x.path}
                className={clsx('min-h-10 ps-3 pe-1', x.path !== path && 'text-dim')}
                onClick={() => onOpen(x.path)}
                onAuxClick={(e) => {
                  if (e.button === 1) void close(x)
                }}
              >
                {nameOf(x.path)}
                {dirty(x) && (
                  <span
                    role="img"
                    aria-label={t('Not saved')}
                    className="ms-1.5 inline-block size-2 rounded-full bg-warn"
                  />
                )}
              </button>
              <IconButton
                size="sm"
                label={t('Close {name}', { name: nameOf(x.path) })}
                icon={<X className="size-3.5" />}
                onClick={() => void close(x)}
              />
            </span>
          ))}
        </div>
        <div className="flex flex-none items-center gap-0.5 ps-2 max-sm:w-full max-sm:justify-end max-sm:border-t">
          <span className="flex max-sm:hidden">
            <IconButton
              size="sm"
              label={t('Undo')}
              icon={<Undo2 className="size-4" />}
              onClick={() => view.current && undo(view.current)}
            />
            <IconButton
              size="sm"
              label={t('Redo')}
              icon={<Redo2 className="size-4" />}
              onClick={() => view.current && redo(view.current)}
            />
          </span>
          <IconButton
            size="sm"
            label={t('Find and replace')}
            icon={<Search className="size-4" />}
            onClick={() => {
              if (view.current) {
                view.current.focus()
                openSearchPanel(view.current)
              }
            }}
          />
          <IconButton
            size="sm"
            label={t('Wrap long lines')}
            aria-pressed={wrap}
            icon={<WrapText className={clsx('size-4', wrap && 'text-info')} />}
            onClick={() => setWrap(!wrap)}
          />
          <IconButton
            size="sm"
            label={t('Show changes')}
            disabled={!tab || (!dirty(tab) && !stale)}
            icon={<Columns2 className="size-4" />}
            onClick={() => void compare()}
          />
          <IconButton
            size="sm"
            label={t('Earlier versions')}
            icon={<History className="size-4" />}
            onClick={() => setPast(true)}
          />
          {write && (
            <Button
              size="sm"
              variant="primary"
              className="ms-1"
              busy={busy}
              disabled={!tab || !dirty(tab)}
              icon={<Save className="size-4" />}
              onClick={() => void save()}
            >
              {t('Save')}
            </Button>
          )}
        </div>
      </div>
      {stale && (
        <Note
          kind="warn"
          title={t('This file changed on the server')}
          actions={
            <>
              <Button size="sm" onClick={() => void compare()}>
                {t('Compare')}
              </Button>
              <Button size="sm" onClick={() => void load(path, true).then(() => setStale(false))}>
                {t('Load it')}
              </Button>
              <Button size="sm" onClick={() => void save(true)}>
                {t('Overwrite')}
              </Button>
            </>
          }
        >
          {t('Someone else or the server itself wrote it after you opened it.')}
        </Note>
      )}
      {error ? (
        <div className="bg-term p-8">
          <EmptyState
            title={
              (error as ApiError).code === 'file_too_large'
                ? t('This file is too large for the editor')
                : (error as ApiError).code === 'file_is_binary'
                  ? t('This is not a text file')
                  : t('This file cannot be opened')
            }
            hint={t('You can still download it.')}
            action={
              <Button onClick={() => void files.download(s.id, { path }).catch(toastError)}>
                {t('Download')}
              </Button>
            }
          />
        </div>
      ) : null}
      <div ref={box} className={clsx('min-h-0 flex-1 overflow-hidden bg-term', !!error && 'hidden')} />
      {diff && tab && (
        <Compare
          name={nameOf(tab.path)}
          title={diff.title}
          left={diff.left}
          right={textOf(tab)}
          onClose={() => setDiff(null)}
          onUse={() => {
            put(diff.left)
            setDiff(null)
          }}
        />
      )}
      {past && (
        <Versions
          path={path}
          onClose={() => setPast(false)}
          onPick={(text, title) => {
            setPast(false)
            setDiff({ title, left: text })
          }}
        />
      )}
    </section>
  )
}
function Compare({
  name,
  title,
  left,
  right,
  onClose,
  onUse,
}: {
  name: string
  title: string
  left: string
  right: string
  onClose: () => void
  onUse: () => void
}) {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!box) return
    const ext = [basicSetup, theme, colors, EditorState.readOnly.of(true), EditorView.lineWrapping]
    const m = new MergeView({
      a: { doc: left.replaceAll('\r\n', '\n'), extensions: ext },
      b: { doc: right.replaceAll('\r\n', '\n'), extensions: ext },
      parent: box,
      collapseUnchanged: { margin: 3, minSize: 6 },
      gutter: true,
    })
    return () => m.destroy()
  }, [box, left, right])
  return (
    <Dialog open wide onClose={onClose} title={name}>
      <div className="mb-1 grid grid-cols-2 text-sm text-dim">
        <span>{title}</span>
        <span>{t('Yours')}</span>
      </div>
      <div ref={setBox} className="max-h-[60dvh] overflow-auto rounded border" />
      {left === right ? (
        <p className="mt-2 text-dim">{t('Both are the same.')}</p>
      ) : (
        <div className="mt-3 flex justify-end">
          <Button onClick={onUse}>{t('Put the left side into the editor')}</Button>
        </div>
      )}
    </Dialog>
  )
}
function Versions({
  path,
  onClose,
  onPick,
}: {
  path: string
  onClose: () => void
  onPick: (text: string, title: string) => void
}) {
  const s = useServer()
  const q = useFiles<{ id: string; size: number; at: number }[]>(s.id, '/versions', { path })
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Earlier versions')}
      description={t('Every time you save, the previous text is kept here.')}
    >
      <Load q={q} empty={q.data?.length === 0 && <EmptyState title={t('No earlier versions yet')} />}>
        <ul className="rows">
          {q.data?.map((v) => (
            <li key={v.id} className="flex items-center gap-3 py-1.5">
              <span className="flex-1" title={dateTime(v.at * 1000)}>
                {ago(v.at * 1000)} <span className="text-sm text-dim">{bytes(v.size)}</span>
              </span>
              <Button
                size="sm"
                onClick={() =>
                  files.version(s.id, v.id).then((x) => onPick(x, dateTime(v.at * 1000)), toastError)
                }
              >
                {t('Compare')}
              </Button>
            </li>
          ))}
        </ul>
      </Load>
    </Dialog>
  )
}

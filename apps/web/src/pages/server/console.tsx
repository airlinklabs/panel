import { Link } from '@tanstack/react-router'
import {
  AlignLeft,
  AppWindow,
  ArrowDown,
  ChevronDown,
  ChevronUp,
  CircleX,
  Clock,
  Copy,
  Download,
  Ellipsis,
  Eraser,
  ListFilter,
  Pause,
  Pencil,
  PictureInPicture2,
  Play,
  Search,
  Send,
  Share2,
  Terminal,
  TriangleAlert,
  X,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { TrafficNote } from '../../app/inputs.tsx'
import { Slot } from '../../app/plugins.tsx'
import { isOn } from '../../app/servers.tsx'
import { canNative, canPop, NativeSetup, openConsole, setNative, useNative } from '../../app/windows.tsx'
import { api, type Result, raw, refresh, useApi } from '../../lib/api.ts'
import { suggest, treeFor } from '../../lib/commands.ts'
import { ConsoleSocket, type Line, type Link as State, type Stats } from '../../lib/console.ts'
import { type Cause, explain } from '../../lib/explain.ts'
import { bytes, duration, number, percent } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import {
  Button,
  Code,
  clsx,
  codeText,
  copy,
  Dialog,
  Field,
  Form,
  IconButton,
  Input,
  Load,
  Menu,
  Note,
  Panel,
  Segmented,
  Select,
  toast,
  toastError,
} from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'
import type { TerminalHandle, View } from './terminal.tsx'

const TerminalView = lazy(() => import('./terminal.tsx'))
const Chart = lazy(() => import('../../ui/chart.tsx').then((m) => ({ default: m.Chart })))
const Spark = lazy(() => import('../../ui/chart.tsx').then((m) => ({ default: m.Spark })))
const saved = (id: string): string[] => {
  try {
    return JSON.parse(localStorage.getItem(`airlink.history.${id}`) ?? '[]')
  } catch {
    return []
  }
}

export default function Console({ full }: { full?: boolean }) {
  const s = useServer()
  const term = useRef<TerminalHandle | null>(null)
  const buffer = useRef<Line[]>([])
  const socket = useRef<ConsoleSocket | null>(null)
  const [stats, setStats] = useState<Stats | null>(null)
  const [past, setPast] = useState<Stats[]>([])
  const [link, setLink] = useState<State>('connecting')
  const [cause, setCause] = useState<Cause | null>(null)
  const [view, setView] = useState<View>({
    level: 'all',
    times: localStorage.getItem('airlink.times') === '1',
    paused: false,
  })
  const [find, setFind] = useState('')
  const [end, setEnd] = useState(true)
  const [share, setShare] = useState(false)
  const native = useNative()
  const [setup, setSetup] = useState(false)
  const read = s.can('server.console.read')
  useEffect(() => {
    if (!read) return
    const c = new ConsoleSocket(s.id, {
      lines: (l, f) => {
        if (f) buffer.current = []
        buffer.current.push(...l)
        if (buffer.current.length > 12_000) buffer.current = buffer.current.slice(-10_000)
        term.current?.push(l, f)
      },
      partial: (x) => term.current?.partial(x),
      stats: (x) => {
        setStats(x)
        setPast((p) => [...p.slice(-59), x])
      },
      link: setLink,
      state: (x) => {
        setStats((o) => (o ? { ...o, state: x } : o))
        if (x === 'crashed') setTimeout(() => setCause(explain(buffer.current.map((l) => l.x))), 300)
        else if (x === 'starting' || x === 'running') setCause(null)
      },
      error: (c) => {
        if (c !== 'node_offline' && c !== 'offline') toast(codeText(c), { bad: true })
      },
    })
    socket.current = c
    return () => c.close()
  }, [s.id, read])
  const on = isOn(s.status)
  const l = s.limits
  const tiles: [string, string, string, number[], number?][] = [
    [
      'CPU',
      on && stats ? percent(stats.cpu, stats.cpu < 10 ? 1 : 0) : '–',
      l.cpu ? t('of {max}', { max: percent(l.cpu) }) : '',
      past.map((p) => p.cpu),
      l.cpu || 100,
    ],
    [
      t('Memory'),
      on && stats ? bytes(stats.memory) : '–',
      l.memory ? t('of {max}', { max: bytes(l.memory) }) : '',
      past.map((p) => p.memory),
      l.memory,
    ],
    [
      t('Disk'),
      stats ? bytes(stats.disk) : '–',
      l.disk ? t('of {max}', { max: bytes(l.disk) }) : '',
      past.map((p) => p.disk),
      l.disk,
    ],
    [
      t('Network'),
      on && stats ? `↓ ${bytes(stats.netRx)}` : '–',
      on && stats ? `↑ ${bytes(stats.netTx)}` : '',
      past.map((p) => p.netRx + p.netTx),
    ],
    stats?.players !== null && stats?.players !== undefined && on
      ? [
          t('Players'),
          number(stats.players),
          stats.maxPlayers ? t('of {max}', { max: number(stats.maxPlayers) }) : '',
          past.map((p) => p.players ?? 0),
          stats.maxPlayers ?? undefined,
        ]
      : [t('Uptime'), on && stats?.startedAt ? duration(Date.now() / 1000 - stats.startedAt) : '–', '', []],
  ]
  if (!read) return <Note kind="warn">{codeText('forbidden')}</Note>
  const levels = { all: t('Everything'), warn: t('Warnings'), error: t('Errors') }
  const set = (p: Partial<View>) => setView({ ...view, ...p })
  return (
    <div className={full ? 'flex min-h-0 flex-1 flex-col' : 'grid gap-4'}>
      <TrafficNote use={s.traffic} limit={s.limits.traffic} />
      {cause && (
        <Note
          kind="bad"
          title={t(cause.title, cause.params)}
          actions={
            cause.page && (
              <Link to={`/servers/${s.shortId}/${cause.page}` as string} className="link">
                {
                  {
                    startup: t('Open startup'),
                    files: t('Open files'),
                    content: t('Open plugins and mods'),
                    network: t('Open network'),
                    worlds: t('Open worlds'),
                  }[cause.page]
                }
              </Link>
            )
          }
        >
          {t(cause.help, cause.params)}
        </Note>
      )}
      {!full && (
        <div className="grid grid-cols-5 gap-3 max-lg:grid-cols-3 max-sm:grid-cols-2">
          {tiles.map(([label, value, sub, data, max]) => (
            <div key={label} className="panel min-w-0 px-4 py-3">
              <p className="text-sm text-dim">{label}</p>
              <p className="truncate text-lg font-semibold">
                {value} <span className="text-sm font-normal text-dim">{sub}</span>
              </p>
              <Suspense fallback={<div className="h-9" />}>
                <Spark data={on ? data : []} {...(max ? { max } : {})} />
              </Suspense>
            </div>
          ))}
        </div>
      )}
      <section
        aria-label={t('Console')}
        className={clsx(
          'flex flex-col overflow-hidden bg-term',
          full
            ? 'min-h-0 flex-1'
            : 'h-[clamp(340px,calc(100dvh-380px),1000px)] rounded-lg border max-md:h-[calc(100dvh-250px)]',
        )}
      >
        <div className="flex min-h-10 items-center gap-1 border-b bg-panel px-2">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search aria-hidden className="pointer-events-none absolute start-2.5 size-4 text-dim" />
            <Input
              aria-label={t('Search in the console')}
              placeholder={t('Search')}
              className="min-h-7! ps-8! pe-24!"
              value={find}
              onChange={(e) => {
                setFind(e.target.value)
                term.current?.search(e.target.value)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') term.current?.search(find, !e.shiftKey)
                if (e.key === 'Escape') {
                  setFind('')
                  term.current?.search('')
                }
              }}
            />
            {find && (
              <span className="absolute end-1 flex">
                <IconButton
                  size="sm"
                  label={t('Previous match')}
                  icon={<ChevronUp className="size-4" />}
                  onClick={() => term.current?.search(find, true)}
                />
                <IconButton
                  size="sm"
                  label={t('Next match')}
                  icon={<ChevronDown className="size-4" />}
                  onClick={() => term.current?.search(find)}
                />
                <IconButton
                  size="sm"
                  label={t('Close search')}
                  icon={<X className="size-4" />}
                  onClick={() => {
                    setFind('')
                    term.current?.search('')
                  }}
                />
              </span>
            )}
          </div>
          {(link === 'connecting' || link === 'offline') && (
            <span role="status" className="truncate px-1 text-sm text-dim">
              {link === 'connecting' ? t('Connecting') : t('Connection lost. Trying again.')}
            </span>
          )}
          <Slot name="server.console.toolbar" server={s} />
          <Menu
            label={t('Filter')}
            trigger={
              <Button size="sm" variant="ghost">
                <ListFilter className={clsx('size-4', view.level !== 'all' && 'text-info')} />
                <span className="max-sm:sr-only">{levels[view.level]}</span>
                <ChevronDown className="size-3.5" />
              </Button>
            }
            items={[
              { icon: <AlignLeft />, value: 'all' as const },
              { icon: <TriangleAlert />, value: 'warn' as const },
              { icon: <CircleX />, value: 'error' as const },
            ].map(({ icon, value }) => ({
              icon,
              label: levels[value],
              checked: view.level === value,
              onClick: () => set({ level: value }),
            }))}
          />
          <IconButton
            size="sm"
            label={view.paused ? t('Continue') : t('Pause output')}
            icon={view.paused ? <Play className="size-4" /> : <Pause className="size-4" />}
            onClick={() => set({ paused: !view.paused })}
          />
          {canPop && !full && (
            <IconButton
              size="sm"
              label={native ? t('Open in a terminal on this PC') : t('Open in its own window')}
              icon={<PictureInPicture2 className="size-4" />}
              onClick={() => {
                if (!openConsole(s))
                  toast(t('The browser blocked the window. Allow pop-ups for this page.'), { bad: true })
              }}
            />
          )}
          <Menu
            trigger={
              <button
                type="button"
                aria-label={t('More')}
                className="grid size-7 place-items-center rounded hover:bg-raise pointer-coarse:size-11"
              >
                <Ellipsis className="size-4" />
              </button>
            }
            items={[
              {
                icon: <Clock />,
                label: t('Show times'),
                checked: view.times,
                onClick: () => {
                  localStorage.setItem('airlink.times', view.times ? '0' : '1')
                  set({ times: !view.times })
                },
              },
              {
                label: t('Copy output'),
                icon: <Copy />,
                onClick: () => void copy(term.current?.copy() ?? ''),
              },
              {
                label: t('Download log'),
                icon: <Download />,
                onClick: () => void saveLog(s.id, s.name).catch(toastError),
              },
              { label: t('Share log'), icon: <Share2 />, onClick: () => setShare(true) },
              canNative &&
                !full && {
                  label: t('Open windows as programs of this PC'),
                  icon: <AppWindow />,
                  checked: native,
                  onClick: () => (native ? setNative(false) : setSetup(true)),
                },
              native &&
                !full && {
                  label: t('Install the PC program again'),
                  icon: <Download />,
                  onClick: () => setSetup(true),
                },
              '-',
              {
                icon: <Eraser />,
                label: t('Clear the view'),
                onClick: () => {
                  buffer.current = []
                  term.current?.clear()
                },
              },
            ]}
          />
        </div>
        <div className="relative min-h-0 flex-1">
          <Suspense fallback={null}>
            <TerminalView handle={term} buffer={buffer} view={view} onScroll={setEnd} />
          </Suspense>
          {!end && (
            <Button
              size="sm"
              className="absolute end-5 bottom-3 shadow-float"
              icon={<ArrowDown className="size-4" />}
              onClick={() => {
                term.current?.bottom()
                setEnd(true)
              }}
            >
              {t('Newest lines')}
            </Button>
          )}
          {view.paused && (
            <p className="absolute start-1/2 top-2 -translate-x-1/2 rounded border bg-panel px-2 py-0.5 text-sm">
              {t('Paused')}
            </p>
          )}
        </div>
        {!s.site && s.can('server.console.send') && (
          <Command on={on} send={(x) => socket.current?.send(x) ?? false} />
        )}
      </section>
      {!full && <History />}
      {!full && <Slot name="server.overview" server={s} />}
      {setup && <NativeSetup onClose={() => setSetup(false)} />}
      {share && <Share onClose={() => setShare(false)} />}
    </div>
  )
}
async function saveLog(id: string, name: string) {
  const text = await raw<string>(`/servers/${id}/console/log`, {
    query: { format: 'text', lines: 10_000 },
    as: 'text',
  })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  a.download = `${name.replace(/[^\w.-]+/g, '-')}.log`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
function Command({ on, send }: { on: boolean; send: (x: string) => boolean }) {
  const s = useServer()
  const [text, setText] = useState('')
  const [history, setHistory] = useState(() => saved(s.id))
  const [at_, setAt] = useState(-1)
  const [pick, setPick] = useState(-1)
  const [open, setOpen] = useState(false)
  const [edit, setEdit] = useState(false)
  const mc = useApi('/servers/{serverId}/minecraft', s.can('server.files.read') ? at(s) : null, {
    staleTime: 60_000,
  }).data
  const plugins =
    useApi('/servers/{serverId}/minecraft/commands', mc?.supported && open ? at(s) : null, {
      staleTime: 300_000,
      retry: false,
    }).data ?? []
  const players = useApi(
    '/servers/{serverId}/minecraft/players',
    mc?.supported && mc.tools.players && open ? at(s) : null,
    { staleTime: 30_000, retry: false },
  ).data
  const favorites = useApi('/servers/{serverId}/commands', at(s)).data ?? []
  const tree = useMemo(() => treeFor((mc?.info as any)?.software), [mc])
  const sug = useMemo(
    () =>
      open && text
        ? suggest(text, tree, { players: players?.online ?? [], history, plugins })
        : { from: 0, list: [] },
    [open, text, tree, players, history, plugins],
  )
  const use = (i: number) => {
    setText(
      text.slice(0, sug.from) + sug.list[i]!.text + (sug.from || !sug.list[i]!.text.includes(' ') ? ' ' : ''),
    )
    setPick(-1)
  }
  const run = (x: string) => {
    const c = x.trim()
    if (!c) return
    if (!send(c)) return toast(t('There is no connection right now.'), { bad: true })
    const h = [c, ...history.filter((y) => y !== c)].slice(0, 100)
    setHistory(h)
    localStorage.setItem(`airlink.history.${s.id}`, JSON.stringify(h))
    setAt(-1)
  }
  return (
    <form
      className="relative flex items-center gap-2 border-t bg-panel px-3 py-2"
      onSubmit={(e) => {
        e.preventDefault()
        run(text)
        setText('')
      }}
    >
      {sug.list.length > 0 && (
        <ul
          id="cmd"
          role="listbox"
          aria-label={t('Suggestions')}
          className="absolute start-8 bottom-full z-10 mb-1 min-w-60 max-w-[calc(100%-3rem)] rounded-lg border bg-panel p-1 shadow-float"
        >
          {sug.list.map((x, i) => (
            <li
              key={x.text}
              id={`cmd-${i}`}
              role="option"
              aria-selected={i === pick}
              onPointerDown={(e) => {
                e.preventDefault()
                use(i)
              }}
              className={clsx(
                'flex min-h-7 items-center gap-4 rounded px-2 font-console text-sm',
                i === pick ? 'bg-raise' : 'hover:bg-raise',
              )}
            >
              <span className="flex-1">{x.text}</span>
              <span className="truncate font-sans text-dim">{x.hint}</span>
            </li>
          ))}
        </ul>
      )}
      <span aria-hidden className="font-console text-dim">
        &gt;
      </span>
      <input
        role="combobox"
        aria-expanded={sug.list.length > 0}
        aria-controls="cmd"
        aria-activedescendant={pick >= 0 ? `cmd-${pick}` : undefined}
        aria-label={t('Command')}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        enterKeyHint="send"
        disabled={!on}
        placeholder={on ? t('Type a command') : t('Start the server to send commands')}
        value={text}
        className="min-h-7 min-w-0 flex-1 bg-transparent font-console text-base outline-none disabled:opacity-60 pointer-coarse:text-[16px]"
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false)
          setPick(-1)
        }}
        onChange={(e) => {
          setText(e.target.value)
          setPick(-1)
          setAt(-1)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Tab' && sug.list.length && !e.shiftKey) {
            e.preventDefault()
            use(Math.max(0, pick))
          } else if (e.key === 'Enter' && pick >= 0) {
            e.preventDefault()
            use(pick)
          } else if (e.key === 'Escape') {
            setPick(-1)
            setOpen(false)
          } else if (e.key === 'ArrowDown' && sug.list.length && at_ < 0) {
            e.preventDefault()
            setPick((pick + 1) % sug.list.length)
          } else if (e.key === 'ArrowUp' && pick >= 0) {
            e.preventDefault()
            setPick(pick - 1)
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            const n = Math.min(history.length - 1, at_ + 1)
            setAt(n)
            if (history[n]) setText(history[n]!)
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            const n = at_ - 1
            setAt(Math.max(-1, n))
            setText(n >= 0 ? history[n]! : '')
          }
        }}
      />
      <Menu
        trigger={
          <Button size="sm" variant="ghost">
            {t('Saved')}
            <ChevronDown className="size-3.5" />
          </Button>
        }
        items={[
          ...favorites.map((f) => ({
            icon: <Terminal />,
            label: f.name,
            disabled: !on,
            onClick: () => run(f.command),
          })),
          favorites.length > 0 && '-',
          s.can('server.console.send') && {
            icon: <Pencil />,
            label: t('Edit saved commands'),
            onClick: () => setEdit(true),
          },
          !favorites.length &&
            !s.can('server.console.send') && { label: t('No saved commands'), disabled: true },
        ]}
      />
      <IconButton
        size="sm"
        type="submit"
        label={t('Send')}
        disabled={!on || !text.trim()}
        icon={<Send className="size-4" />}
      />
      {edit && <SavedCommands list={favorites} onClose={() => setEdit(false)} />}
    </form>
  )
}
function SavedCommands({
  list,
  onClose,
}: {
  list: Result<'/servers/{serverId}/commands'>
  onClose: () => void
}) {
  const s = useServer()
  const [rows, setRows] = useState(
    list.length ? list.map(({ name, command }) => ({ name, command })) : [{ name: '', command: '' }],
  )
  const put = (i: number, p: Partial<(typeof rows)[0]>) =>
    setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r)))
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Saved commands')}
      description={t('Everyone with access to this console can run them.')}
    >
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          await api.put('/servers/{serverId}/commands', {
            ...at(s),
            body: { commands: rows.filter((r) => r.name && r.command) },
          })
          await refresh('/servers/{serverId}/commands')
          onClose()
        }}
      >
        <div className="grid gap-2">
          {rows.map((r, i) => (
            <div key={i} className="flex gap-2">
              <Input
                aria-label={t('Name')}
                placeholder={t('Name')}
                className="w-40!"
                value={r.name}
                onChange={(e) => put(i, { name: e.target.value })}
              />
              <Input
                aria-label={t('Command')}
                placeholder={t('Command')}
                className="font-mono"
                value={r.command}
                onChange={(e) => put(i, { command: e.target.value })}
              />
              <IconButton
                label={t('Remove')}
                icon={<X className="size-4" />}
                onClick={() => setRows(rows.filter((_, k) => k !== i))}
              />
            </div>
          ))}
          <Button
            className="justify-self-start"
            onClick={() => setRows([...rows, { name: '', command: '' }])}
          >
            {t('Add command')}
          </Button>
        </div>
      </Form>
    </Dialog>
  )
}
function Share({ onClose }: { onClose: () => void }) {
  const s = useServer()
  const [hours, setHours] = useState('24')
  const [url, setUrl] = useState('')
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Share log')}
      description={t(
        'Creates a public link. IP addresses, emails, passwords and tokens are removed, but check the text before you pass it on.',
      )}
    >
      {url ? (
        <>
          <Code copyText={url}>{url}</Code>
          <a className="link mt-3 inline-block" href={url} target="_blank" rel="noreferrer">
            {t('Open')}
          </a>
        </>
      ) : (
        <Form
          submit={t('Create link')}
          cancel={onClose}
          onSubmit={async () =>
            setUrl(
              (
                await api.post('/servers/{serverId}/console/share', {
                  ...at(s),
                  body: { hours: Number(hours) },
                })
              ).url,
            )
          }
        >
          <Field label={t('Delete after')}>
            <Select
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              options={[
                { value: '1', label: t('1 hour') },
                { value: '24', label: t('1 day') },
                { value: '168', label: t('7 days') },
              ]}
            />
          </Field>
        </Form>
      )}
    </Dialog>
  )
}
function History() {
  const s = useServer()
  const [range, setRange] = useState('1h')
  const span = { '1h': 3600, '24h': 86_400, '7d': 604_800, '30d': 2_592_000 }[range]!
  const q = useApi(
    '/servers/{serverId}/metrics',
    { ...at(s), query: { range } as any },
    { refetchInterval: 30_000, keep: true },
  )
  const d = q.data ?? []
  const x = useMemo(() => d.map((p) => new Date(p.at).getTime() / 1000), [q.data])
  const some = d.some((p) => p.players !== null)
  const one = (label: string, k: 'cpu' | 'mem' | 'disk') => [{ label, data: d.map((p) => p[k]) }]
  return (
    <Panel
      title={t('History')}
      actions={
        <Segmented
          label={t('Period')}
          value={range}
          onChange={setRange}
          options={[
            { value: '1h', label: t('Hour') },
            { value: '24h', label: t('Day') },
            { value: '7d', label: t('Week') },
            { value: '30d', label: t('Month') },
          ]}
        />
      }
    >
      <Load
        q={q}
        empty={
          d.length < 2 && (
            <p className="py-6 text-center text-dim">
              {t('There is no history yet. It fills while the server runs.')}
            </p>
          )
        }
      >
        <Suspense fallback={<div className="h-80" />}>
          <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
            <Chart
              label="CPU"
              at={x}
              span={span}
              series={one('CPU', 'cpu')}
              format={(n) => percent(n)}
              {...(s.limits.cpu ? { max: s.limits.cpu } : {})}
            />
            <Chart
              label={t('Memory')}
              at={x}
              span={span}
              steps="bytes"
              series={one(t('Memory'), 'mem')}
              format={(n) => bytes(n)}
              {...(s.limits.memory ? { max: s.limits.memory } : {})}
            />
            <Chart
              label={t('Network')}
              steps="bytes"
              at={x}
              span={span}
              series={[
                { label: t('Received'), data: d.map((p) => p.netRx) },
                { label: t('Sent'), data: d.map((p) => p.netTx) },
              ]}
              format={(n) => `${bytes(n)}/s`}
            />
            {some ? (
              <Chart
                label={t('Players')}
                steps="whole"
                at={x}
                span={span}
                series={[{ label: t('Players'), data: d.map((p) => p.players) }]}
                format={(n) => number(n)}
              />
            ) : (
              <Chart
                label={t('Disk')}
                at={x}
                span={span}
                steps="bytes"
                series={one(t('Disk'), 'disk')}
                format={(n) => bytes(n)}
              />
            )}
          </div>
        </Suspense>
      </Load>
    </Panel>
  )
}

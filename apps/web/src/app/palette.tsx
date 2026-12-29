import { useNavigate } from '@tanstack/react-router'
import { ChevronRight, Globe, Monitor, Play, RotateCw, Server as ServerCog, Square, User } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { api, useApi } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { clsx, Dialog, toast, toastError, useDebounced } from '../ui/core.tsx'
import { both, pageWords, places, pointOut, score } from './search.ts'
import type { Server } from './servers.tsx'
import { useCan, useLook, useMe } from './session.tsx'
import {
  accountNav,
  currentServer,
  type Group,
  paletteOpen,
  useAdminNav,
  useGlobalNav,
  useNav,
} from './shell.tsx'

interface Hit {
  id: string
  label: string
  hint?: string
  icon: ReactNode
  score: number
  run: () => void
}
interface Section {
  id: string
  name: string
  hits: Hit[]
}
/** Best first. What fits much worse than the best one only gets in the way. */
const best = (l: Hit[], n: number) => {
  const s = [...l].sort((a, b) => b.score - a.score)
  return s.filter((h) => h.score >= (s[0]?.score ?? 0) * 0.45).slice(0, n)
}
export default function Palette() {
  const go = useNavigate()
  const can = useCan()
  const me = useMe()
  const look = useLook()
  const nav = useNav()
  const admin = useAdminNav()
  const own = nav.title ? nav.server : []
  const pages = [
    ...useGlobalNav().map((g) => ({ ...g, label: null })),
    // The area is the hint, so that people learn where a page is.
    ...(me.adminPermissions.length ? admin : []).flatMap((g) =>
      g.items.map((e) => (e.tabs ? { label: e.label, items: e.tabs } : { label: g.label, items: [e] })),
    ),
    ...accountNav(),
  ]
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const search = useDebounced(q.trim(), 150)
  const [more, setMore] = useState(false)
  const servers = useApi('/servers', { query: { search, limit: 12, kind: 'all' } as any }, { keep: true })
  const wide = can('admin.servers.read') || can('admin.tickets.read')
  const others = useApi(
    '/servers',
    wide && search ? { query: { search, limit: 8, scope: 'others', kind: 'all' } as any } : null,
    { keep: true },
  )
  const vms = useApi('/vms', { query: { search, all: String(can('admin.vms.read')) as any } }, { keep: true })
  const users = useApi(
    '/admin/users',
    search.length > 1 && can('admin.users.read') ? { query: { search, limit: 4 } as any } : null,
  )
  const s = currentServer.get()
  const close = () => paletteOpen.set(false)
  const to = (x: string) => () => {
    close()
    void go({ to: x })
  }
  const power = (a: 'start' | 'stop' | 'restart') => () => {
    close()
    void api
      .post(`/servers/{serverId}/power/${a}`, { path: { serverId: s!.id } })
      .then(() => toast(t('Sent')), toastError)
  }
  const n = q.trim()
  const show = (x: string, text: string) => () => {
    to(x)()
    pointOut(text)
  }
  /** Lists come from the panel, which also looks into descriptions and ids. */
  const fits = (name: string, ...rest: (string | number | null | undefined)[]) =>
    !n
      ? 1
      : score(n, name, rest.join(' ')) ||
        (`${name} ${rest.join(' ')}`.toLowerCase().includes(n.toLowerCase()) ? 4 : 0)
  const found = (l: Server[] = []): Hit[] =>
    l
      .map((x) => ({
        id: x.id,
        label: x.name,
        hint: x.relation === 'owner' ? (x.site?.host ?? x.image.name) : x.owner.username,
        icon: x.kind === 'site' ? <Globe /> : <ServerCog />,
        score: fits(x.name, x.shortId, x.address?.port, x.site?.host, x.owner.username, x.description),
        run: to(`/servers/${x.shortId}`),
      }))
      .filter((x) => x.score)
  const list = servers.data?.items ?? []
  const foreign = n && wide ? found(others.data?.items) : []
  const base = s ? `/${s.vm ? 'vms' : 'servers'}/${s.id}` : ''
  const allowed = (need: string) =>
    need === 'owner'
      ? s?.relation === 'owner' && look.selfService
      : need.startsWith('admin.')
        ? can(need)
        : !!s?.can(need)
  /** Pages and the settings on them. Settings show only when their page does, so rights need no second list. */
  const known = (groups: Group[], here: boolean): Hit[] => {
    const all = groups.flatMap((g) => g.items.map((e) => ({ e, g })))
    const short = (x: string) => (here ? x.replace(base, '~') : x)
    const seen = new Set<string>()
    const kind = s?.vm ? 'vm' : s?.site ? 'site' : 'server'
    return [
      ...all.map(({ e, g }) => ({
        id: e.to,
        label: e.label,
        hint: here || g.label === e.label ? '' : (g.label ?? ''),
        icon: <e.icon />,
        score: score(n, e.label, pageWords[short(e.to)], here ? '' : (g.label ?? '')) * 1.1,
        run: to(e.to),
      })),
      ...places
        .filter(
          (x) =>
            x.to.startsWith('~') === here &&
            (!x.on || x.on === kind) &&
            (!x.need || allowed(x.need)) &&
            (!x.minecraft || s?.minecraft),
        )
        .flatMap((x) => {
          const path = here ? x.to.replace('~', base) : x.to
          const page = all
            .filter(({ e }) => path === e.to || (path.startsWith(`${e.to}/`) && !e.exact))
            .sort((a, b) => b.e.to.length - a.e.to.length)[0]
          if (!page) return []
          const { e, g } = page
          return {
            id: `${path}#${x.label}`,
            label: t(x.label),
            hint: [!here && g.label !== e.label && g.label, e.label].filter(Boolean).join(' › '),
            icon: <e.icon />,
            score: score(n, both(x.label), x.words, `${e.label} ${g.label ?? ''}`),
            run: show(path, t(x.label)),
          }
        }),
    ].filter((h) => h.score && !seen.has(`${h.label} ${h.hint}`) && seen.add(`${h.label} ${h.hint}`))
  }
  const actions: Hit[] =
    s && !s.vm && own.length && n
      ? (
          [
            ['start', t('Start {name}', { name: s.name }), <Play key="a" />],
            ['restart', t('Restart {name}', { name: s.name }), <RotateCw key="b" />],
            ['stop', t('Stop {name}', { name: s.name }), <Square key="c" />],
          ] as const
        )
          .filter(([a]) => s.can(`server.power.${a}`))
          .map(([a, l, icon]) => ({ id: a, label: l, icon, score: score(n, l), run: power(a) }))
          .filter((x) => x.score)
      : []
  const tabs = own.flatMap((g) => g.items).filter((e) => e.to !== nav.path)
  const sections: Section[] = [
    {
      id: 'here',
      name: t('In {name}', { name: s?.name ?? '' }),
      hits: n
        ? best([...known(own, true), ...actions], 6)
        : tabs
            .slice(0, 5)
            .map((e) => ({ id: e.to, label: e.label, icon: <e.icon />, score: 1, run: to(e.to) })),
    },
    { id: 'servers', name: t('Servers'), hits: found(list.filter((x) => x.kind === 'server')).slice(0, 6) },
    { id: 'sites', name: t('Websites'), hits: found(list.filter((x) => x.kind === 'site')).slice(0, 6) },
    {
      id: 'vms',
      name: t('Virtual machines'),
      hits: (vms.data ?? [])
        .map((v) => ({
          id: v.id,
          label: v.name,
          hint: v.owner.id === me.id ? (v.image ?? '') : v.owner.username,
          icon: <Monitor />,
          score: fits(v.name, v.host, v.owner.username),
          run: to(`/vms/${v.id}`),
        }))
        .filter((x) => x.score)
        .slice(0, 6),
    },
    { id: 'pages', name: t('Pages and settings'), hits: n ? best(known(pages, false), 8) : [] },
    {
      id: 'people',
      name: t('People'),
      hits: (users.data?.items ?? []).map((u) => ({
        id: u.id,
        label: u.username,
        hint: u.email,
        icon: <User />,
        score: fits(u.username, u.email) || 4,
        run: to(`/admin/users/${u.id}`),
      })),
    },
  ].filter((x) => x.hits.length)
  // The best result is on top, so Enter opens it. What is open right now nearly always wins.
  const top = (x: Section) => Math.max(...x.hits.map((h) => h.score)) + (x.id === 'here' ? 5 : 0)
  if (n) sections.sort((a, b) => top(b) - top(a))
  const unfold = more || !sections.length
  if (foreign.length)
    sections.push({
      id: 'others',
      name: '',
      hits: [
        {
          id: 'others',
          label: t('Servers of others'),
          hint: `${foreign.length}${others.data?.nextCursor ? '+' : ''}`,
          icon: <ChevronRight className={clsx('transition-transform', unfold && 'rotate-90')} />,
          score: 0,
          run: () => setMore(!more),
        },
        ...(unfold ? foreign : []),
      ],
    })
  const hits = sections.flatMap((x) => x.hits)
  const i = Math.min(at, hits.length - 1)
  return (
    <Dialog open bare onClose={close} title={t('Search')}>
      <input
        role="combobox"
        aria-expanded
        aria-controls="palette"
        aria-activedescendant={hits[i] ? `p-${i}` : undefined}
        autoFocus
        value={q}
        placeholder={t('Servers, pages and settings')}
        className="control text-lg"
        onChange={(e) => {
          setQ(e.target.value)
          setAt(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setAt((i + 1) % Math.max(1, hits.length))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setAt((i - 1 + hits.length) % Math.max(1, hits.length))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            hits[i]?.run()
          }
        }}
      />
      <div
        id="palette"
        role="listbox"
        aria-label={t('Results')}
        className="-mx-2 mt-3 max-h-[60dvh] overflow-y-auto px-2"
      >
        {sections.map((x) => (
          <div key={x.id} role="group" aria-label={x.name || t('Servers of others')} className="mb-2">
            {x.name && <p className="truncate px-2.5 pt-1 pb-1 text-xs font-medium text-dim">{x.name}</p>}
            {x.hits.map((h) => {
              const k = hits.indexOf(h)
              return (
                <div
                  key={h.id}
                  id={`p-${k}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={k === i}
                  ref={k === i ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                  onPointerMove={() => setAt(k)}
                  onClick={h.run}
                  className={clsx(
                    'flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-2.5 [&>svg]:size-4 [&>svg]:flex-none [&>svg]:text-dim',
                    k === i && 'bg-raise',
                    h.id === 'others' && 'text-dim',
                  )}
                >
                  {h.icon}
                  <span className="min-w-0 flex-1 truncate">{h.label}</span>
                  <span className="max-w-1/2 truncate text-sm text-dim">{h.hint}</span>
                </div>
              )
            })}
          </div>
        ))}
      </div>
      {!hits.length && !servers.isLoading && !others.isLoading && (
        <p className="py-6 text-center text-dim">{t('Nothing found for “{q}”.', { q })}</p>
      )}
    </Dialog>
  )
}

import { useMatch, useParams } from '@tanstack/react-router'
import * as React from 'react'
import * as jsx from 'react/jsx-runtime'
import * as ReactDOM from 'react-dom'
import { raw } from '../lib/api.ts'
import { ago, bytes, dateTime, number } from '../lib/format.ts'
import { t, useLocale } from '../lib/i18n.ts'
import { type Area, findPage, pluginPath } from '../lib/plugin-path.ts'
import * as ui from '../ui/core.tsx'
import { label, type PluginUi, useConfig, useLook, useMaybeMe, useMe } from './session.tsx'

const { Component, Suspense, use } = React
export type SlotName =
  | 'server.tab'
  | 'server.top'
  | 'server.overview'
  | 'server.console.toolbar'
  | 'server.settings'
  | 'server.files.toolbar'
  | 'vm.top'
  | 'dashboard.top'
  | 'dashboard.card'
  | 'admin.overview'
  | 'account.section'
interface Part {
  component: React.ComponentType<any>
  label?: string | Record<string, string>
}
interface Module {
  slots?: Record<string, Part>
  pages?: Record<string, React.ComponentType<any>>
  broken?: boolean
}

/** What `@airlink/plugin-sdk/ui` hands to extensions. */
const sdk = {
  ...ui,
  usePluginApi: (id: string) =>
    React.useCallback(
      <T,>(method: string, path: string, body?: unknown) => raw<T>(`/plugins/${id}${path}`, { method, body }),
      [id],
    ),
  useMessages: (m: Record<string, Record<string, string>>) => {
    const l = useLocale()
    return { ...m.en, ...m[l] }
  },
  useAccount: () => {
    const me = useMe()
    return { id: me.id, username: me.username, locale: me.locale, permissions: me.adminPermissions }
  },
  usePanel: () => {
    const look = useLook()
    return { name: look.name, registration: useConfig().registration, signedIn: !!useMaybeMe().data }
  },
  formatDate: dateTime,
  formatBytes: bytes,
  formatNumber: number,
  formatRelative: ago,
}
/** Fails to compile when the types that plugins see no longer fit. */
type Promised = Omit<typeof import('@airlink/plugin-sdk/ui'), 'PluginInterface'>
sdk satisfies Pick<Promised, Exclude<keyof Promised, 'useMessages'>>
export const share = () => {
  ;(globalThis as any).__airlink = {
    react: React,
    'jsx-runtime': jsx,
    'react-dom': ReactDOM,
    ui: sdk,
    theme: { defineTheme: (c: unknown) => c },
  }
}

const report = (id: string, e: unknown) =>
  void raw('/extensions/report', {
    method: 'POST',
    body: { kind: 'plugin', id, message: String((e as Error)?.message ?? e).slice(0, 900) },
  }).catch(() => {})
const modules = new Map<string, Promise<Module>>()
const load = (p: PluginUi) => {
  let m = modules.get(p.module!)
  if (!m) {
    m = import(/* @vite-ignore */ p.module!).then(
      (x) => x.default ?? {},
      (e) => {
        report(p.id, e)
        return { broken: true }
      },
    )
    modules.set(p.module!, m)
  }
  return m
}
/** A broken plugin leaves a small message, never a blank page. */
class Guard extends Component<{ id: string; name: string; children: React.ReactNode }, { bad: boolean }> {
  override state = { bad: false }
  static getDerivedStateFromError() {
    return { bad: true }
  }
  override componentDidCatch(e: Error) {
    report(this.props.id, e)
  }
  override render() {
    return this.state.bad ? (
      <ui.Note kind="warn">
        {t('The plugin {name} has a problem and is hidden here.', { name: this.props.name })}
      </ui.Note>
    ) : (
      this.props.children
    )
  }
}
function Inner({
  p,
  pick,
  props,
}: {
  p: PluginUi
  pick: (m: Module) => React.ComponentType<any> | undefined
  props: object
}) {
  const m = use(load(p))
  if (m.broken) throw new Error('The module could not be loaded.')
  const C = pick(m)
  return C ? <C {...props} pluginId={p.id} /> : null
}
const One = ({
  p,
  pick,
  props,
  fallback,
}: {
  p: PluginUi
  pick: (m: Module) => React.ComponentType<any> | undefined
  props: object
  fallback?: React.ReactNode
}) => (
  <Guard id={p.id} name={p.name}>
    <Suspense fallback={fallback ?? null}>
      <Inner p={p} pick={pick} props={props} />
    </Suspense>
  </Guard>
)
export const slotPlugins = (list: PluginUi[], name: SlotName) =>
  list.filter((p) => p.module && p.slots.includes(name))
export function Slot({ name, ...props }: { name: SlotName; [k: string]: unknown }) {
  const list = slotPlugins(useLook().plugins, name)
  return list.map((p) => <One key={p.id} p={p} pick={(m) => m.slots?.[name]?.component} props={props} />)
}
/** Names of server tabs. They come from the module, because plugins translate them there. */
export function useTabs(name: SlotName): { id: string; label: string }[] {
  const list = slotPlugins(useLook().plugins, name)
  const locale = useLocale()
  const [names, setNames] = React.useState<Record<string, string>>({})
  React.useEffect(() => {
    for (const p of list)
      void load(p).then((m) => {
        const l = m.slots?.[name]?.label
        setNames((n) => ({ ...n, [p.id]: l ? label(l, locale) : p.name }))
      })
  }, [list.map((p) => p.id).join(), locale])
  return list.map((p) => ({ id: p.id, label: names[p.id] ?? p.name }))
}
export function PluginTab({ plugin, ...props }: { plugin: string; [k: string]: unknown }) {
  const p = useLook().plugins.find((x) => x.id === plugin)
  return p ? (
    <One p={p} pick={(m) => m.slots?.['server.tab']?.component} props={props} fallback={<ui.Skeleton />} />
  ) : (
    <ui.EmptyState title={t('Not found')} />
  )
}
/** The page of a plugin that the address means, and `to` when it has a shorter or newer address. */
export function usePluginPlace(kind?: 'public') {
  const { plugins } = useLook()
  const { plugin, page, server } = useParams({ strict: false }) as Record<string, string | undefined>
  // The address of this page, not of the router: while the next page loads, that one is already the next address, and
  // leading back from there would keep people here.
  const path = useMatch({ strict: false, select: (m) => m.pathname }) as string
  const area: Area =
    kind ?? (path.startsWith('/servers/') ? 'server' : path.startsWith('/admin/') ? 'admin' : 'user')
  const at = plugin ? findPage(plugins, area, plugin, page) : null
  const best = at && pluginPath(plugins, at.plugin, at.area, at.page, server)
  return { at, area, to: best && best !== path.replace(/\/+$/, '') ? best : null }
}
export function PluginPage({
  plugin,
  page,
  ...props
}: {
  plugin: string
  page: string
  [k: string]: unknown
}) {
  const p = useLook().plugins.find((x) => x.id === plugin)
  return p?.pages.some((x) => x.path === page) ? (
    <One p={p} pick={(m) => m.pages?.[page]} props={props} fallback={<ui.Skeleton />} />
  ) : (
    <ui.EmptyState title={t('Not found')} />
  )
}

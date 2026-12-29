import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { api, client, type Result, raw, refresh, session, useApi } from '../lib/api.ts'
import { pickLocale, setLocale, t } from '../lib/i18n.ts'
import { refreshSoon, startLive, stopLive, useLive } from '../lib/live.ts'
import { go, place } from '../lib/place.ts'
import { getPrefs, setPrefs } from '../lib/prefs.ts'
import { applyTokens, dropParts, loadParts, type ThemeInfo } from '../lib/theme.ts'
import { Button, EmptyState, store } from '../ui/core.tsx'

export type Me = Result<'/account'>
export type Config = Result<'/auth/config'>
type Label = string | Record<string, string>
export interface PluginUi {
  id: string
  name: string
  version: string
  slots: string[]
  pages: {
    path: string
    label: Label
    scope: 'server' | 'admin' | 'user' | 'public'
    permission?: string
    start?: boolean
  }[]
  actions: { name: string; label: Label; fields: any[] }[]
  module: string | null
}
export interface Appearance {
  name: string
  locale: string
  timezone: string
  legal: Record<string, string>
  branding: {
    logoUrl: string
    faviconUrl: string
    brandColor: string
    loginBackground: string
    footer: boolean
  }
  features: Record<string, boolean>
  statuspage: boolean
  selfService: boolean
  logSharing: boolean
  safeMode: boolean
  theme: ThemeInfo | null
  plugins: PluginUi[]
}

const boot = store<{ config: Config; look: Appearance } | null>(null)
export const useConfig = () => boot.use()!.config
export const useLook = () => boot.use()!.look
/** The signed-in account. Pages behind the login can rely on it. */
export function useMe(): Me {
  return useApi('/account', {}, { staleTime: 60_000 }).data!
}
export const useMaybeMe = () => useApi('/account', {}, { retry: false, staleTime: 60_000 })
export const useCan = () => {
  const me = useMe()
  return (p: string) => me.adminPermissions.includes('*') || me.adminPermissions.includes(p)
}

export const previewTheme = () => sessionStorage.getItem('airlink.preview') ?? ''
export async function loadLook() {
  const [config, look] = await Promise.all([
    api.get('/auth/config'),
    raw<Appearance>('/appearance', { query: { preview: previewTheme() } }),
  ])
  document.documentElement.dataset.name = look.name
  applyTokens(look.theme, look.branding.brandColor)
  const icon = document.querySelector<HTMLLinkElement>('link[rel=icon]')
  if (icon) {
    icon.type = look.branding.faviconUrl ? '' : 'image/svg+xml'
    icon.href = look.branding.faviconUrl || '/icon.svg'
  }
  if (look.safeMode || new URLSearchParams(place.search).has('safe')) dropParts()
  else
    await loadParts(look.theme?.components).catch((e) => {
      dropParts()
      void raw('/extensions/report', {
        method: 'POST',
        body: { kind: 'theme', id: look.theme!.id, message: String(e?.message ?? e).slice(0, 900) },
      }).catch(() => {})
    })
  boot.set({ config, look })
}
/** Loads name, colors and language before anything is drawn. */
export function Boot({ children }: { children: ReactNode }) {
  const ready = boot.use()
  const [error, setError] = useState(false)
  const start = () => {
    setError(false)
    void (async () => {
      await setLocale(pickLocale(localStorage.getItem('airlink.locale')))
      await loadLook()
    })().catch(() => setError(true))
  }
  useEffect(start, [])
  if (error)
    return (
      <main className="grid min-h-dvh place-items-center">
        <EmptyState
          title={t('The panel cannot be reached')}
          hint={t('Your servers keep running. Try again in a moment.')}
          action={<Button onClick={start}>{t('Try again')}</Button>}
        />
      </main>
    )
  return ready ? children : null
}
/** Keeps preferences of the account, live updates and expired sessions in step with the interface. */
export function SignedIn({ me, children }: { me: Me; children: ReactNode }) {
  const seen = useRef('')
  useEffect(() => {
    startLive()
    return stopLive
  }, [])
  useEffect(() => {
    const s = JSON.stringify([me.locale, me.timezone, me.preferences])
    if (s === seen.current) return
    seen.current = s
    const p = me.preferences
    setPrefs({
      ...(p.colorMode ? { mode: p.colorMode } : {}),
      ...(p.density ? { density: p.density } : {}),
      ...(p.units ? { units: p.units } : {}),
      ...(p.privacyBlur === undefined ? {} : { blur: p.privacyBlur }),
      ...(p.taskTray === undefined ? {} : { tray: p.taskTray }),
      timezone: me.timezone,
    })
    localStorage.setItem('airlink.locale', me.locale)
    void setLocale(me.locale)
  }, [me])
  useLive(`user:${me.id}`, (e) => {
    if (e.type === 'notification') void refresh('/notifications')
    if (e.type === 'ticket') refreshSoon('/tickets')
  })
  return children
}
export async function savePrefs(p: Partial<Me['preferences']>) {
  const me = client.getQueryData<Me>(['/account', null, null])
  setPrefs({
    ...getPrefs(),
    ...(p.colorMode ? { mode: p.colorMode } : {}),
    ...(p.density ? { density: p.density } : {}),
    ...(p.units ? { units: p.units } : {}),
    ...(p.privacyBlur === undefined ? {} : { blur: p.privacyBlur }),
    ...(p.taskTray === undefined ? {} : { tray: p.taskTray }),
  })
  if (!me) return
  const preferences = { ...me.preferences, ...p }
  client.setQueryData(['/account', null, null], { ...me, preferences })
  await api.patch('/account', { body: { preferences } })
}
session.expired = () => {
  if (client.getQueryData(['/account', null, null])) {
    client.setQueryData(['/account', null, null], undefined)
    client.removeQueries()
    void client.invalidateQueries({ queryKey: ['/account'] })
  }
}
export async function signedIn() {
  client.removeQueries()
  await client.fetchQuery({ queryKey: ['/account', null, null], queryFn: () => raw('/account') })
  await loadLook()
}
export async function signOut() {
  await api.post('/auth/logout').catch(() => {})
  stopLive()
  sessionStorage.removeItem('airlink.server')
  client.clear()
  await loadLook()
  go('/login')
}
export const label = (l: Label, locale: string) =>
  typeof l === 'string' ? l : (l[locale] ?? l.en ?? Object.values(l)[0] ?? '')

import { Link, Navigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { getLocale, languages, setLocale, t, useLocale } from '../lib/i18n.ts'
import { go, place } from '../lib/place.ts'
import { pluginPath } from '../lib/plugin-path.ts'
import { EmptyState, LinkButton, Logo, Select } from '../ui/core.tsx'
import { PoweredBy } from './footer.tsx'
import { PluginPage, usePluginPlace } from './plugins.tsx'
import { label, useConfig, useLook, useMaybeMe } from './session.tsx'

/** The address where visitors without a login land, when a plugin brings such a page. */
export function useStartPage() {
  const { plugins } = useLook()
  for (const p of plugins)
    for (const x of p.pages)
      if (p.module && x.scope === 'public' && x.start) return pluginPath(plugins, p, 'public', x.path)
  return null
}
/** Pages of plugins that open without a login. The frame belongs to the panel, so signing in always works. */
export function PublicPage() {
  const { at, to } = usePluginPlace('public')
  const look = useLook()
  const config = useConfig()
  const me = useMaybeMe()
  const locale = useLocale()
  const found = at?.plugin.pages.find((x) => x.path === at.page && x.scope === 'public')
  useEffect(() => {
    document.title = found ? `${label(found.label, locale)} · ${look.name}` : look.name
  }, [found, locale, look.name])
  // The start page of a plugin that is gone must not keep people from signing in.
  if (!found && !look.plugins.length && !place.search) return <Navigate to="/login" replace />
  if (to) return <Navigate to={to} search hash replace />
  const legal = Object.entries({
    terms: t('Terms'),
    privacy: t('Privacy'),
    imprint: t('Legal notice'),
  }).filter(([k]) => look.legal[k])
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center gap-3 px-5 py-4">
        <span className="flex min-w-0 items-center gap-3 text-lg font-semibold">
          {look.branding.logoUrl ? (
            <img src={look.branding.logoUrl} alt="" className="h-7 max-w-32 object-contain" />
          ) : (
            <Logo />
          )}
          <span className="truncate">{look.name}</span>
        </span>
        <nav className="ms-auto flex items-center gap-2">
          {me.data ? (
            <LinkButton to="/" variant="primary">
              {t('Dashboard')}
            </LinkButton>
          ) : (
            <>
              <LinkButton to="/login" variant={config.registration ? 'ghost' : 'primary'}>
                {t('Sign in')}
              </LinkButton>
              {config.registration && (
                <LinkButton to="/register" variant="primary">
                  {t('Create account')}
                </LinkButton>
              )}
            </>
          )}
        </nav>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-5 pb-12">
        {found ? (
          <PluginPage plugin={at!.plugin.id} page={found.path} skip={() => go('/login')} />
        ) : (
          <EmptyState title={t('Page not found')} />
        )}
      </main>
      <footer className="border-t border-line">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 text-sm text-dim">
          {legal.map(([k, l]) => (
            <a key={k} href={look.legal[k]} target="_blank" rel="noreferrer" className="hover:text-ink">
              {l}
            </a>
          ))}
          {look.statuspage && (
            <Link to="/status" className="hover:text-ink">
              {t('Status')}
            </Link>
          )}
          <PoweredBy />
          <Select
            aria-label={t('Language')}
            className="ms-auto w-36"
            value={getLocale()}
            onChange={(e) => {
              localStorage.setItem('airlink.locale', e.target.value)
              void setLocale(e.target.value)
            }}
            options={Object.entries(languages).map(([value, label]) => ({ value, label }))}
          />
        </div>
      </footer>
    </div>
  )
}

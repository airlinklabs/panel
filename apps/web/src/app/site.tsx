import { Atom, Braces, FileCode, FileType, Sparkles } from 'lucide-react'
import type { ReactNode } from 'react'
import { t } from '../lib/i18n.ts'
import { clsx, Field, Input, Segmented, Select } from '../ui/core.tsx'

export type SiteType = 'auto' | 'static' | 'build' | 'php' | 'wordpress' | 'node' | 'python'
/** What each kind of website is called, in everyday words. */
export const siteKinds = (): Record<SiteType, { name: string; about: string; icon: ReactNode }> => ({
  auto: { name: t('Automatic'), about: t('Airlink looks at the files and decides.'), icon: <Sparkles /> },
  static: { name: t('Static pages'), about: t('HTML, CSS and pictures.'), icon: <FileCode /> },
  build: {
    name: t('React, Vue and others'),
    about: t('Is built first, then served as files. Also Vite, Astro, Svelte and Angular.'),
    icon: <Atom />,
  },
  php: { name: 'PHP', about: t('Own scripts, Laravel, forums and shops.'), icon: <FileType /> },
  wordpress: { name: 'WordPress', about: t('Installed and ready to log in.'), icon: <WordPress /> },
  node: {
    name: 'Node.js',
    about: t('Sites with an own program, like Next.js or Express.'),
    icon: <Braces />,
  },
  python: {
    name: 'Python',
    about: t('Sites with an own program, like Django, Flask or FastAPI.'),
    icon: <Braces />,
  },
})
export const siteName = (x: string) => siteKinds()[x as SiteType]?.name ?? x
function WordPress() {
  return (
    <span
      aria-hidden
      className="grid size-5 place-items-center rounded-full border-2 border-current text-[10px] font-bold"
    >
      W
    </span>
  )
}
export function KindPicker({ value, onChange }: { value: SiteType; onChange: (v: SiteType) => void }) {
  return (
    <div
      role="radiogroup"
      aria-label={t('Kind of website')}
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-2"
    >
      {Object.entries(siteKinds()).map(([k, x]) => (
        <button
          key={k}
          type="button"
          role="radio"
          aria-checked={k === value}
          onClick={() => onChange(k as SiteType)}
          className={clsx(
            'flex items-start gap-3 rounded-lg border px-3 py-2.5 text-start hover:border-ctl [&_svg]:size-5 [&_svg]:flex-none',
            k === value && 'border-ink bg-raise',
          )}
        >
          <span className="mt-0.5 text-dim">{x.icon}</span>
          <span className="min-w-0">
            <span className="block font-medium">{x.name}</span>
            <span className="block text-sm text-dim">{x.about}</span>
          </span>
        </button>
      ))}
    </div>
  )
}

export type Draft = { own: boolean; name: string; domainId: string; host: string }
export const emptyAddress = (domains: { id: string }[]): Draft => ({
  own: !domains.length,
  name: '',
  domainId: domains[0]?.id ?? '',
  host: '',
})
export const addressBody = (a: Draft) =>
  a.own ? { host: a.host.trim().toLowerCase() } : { name: a.name, domainId: a.domainId }
/** A name below a connected domain, or a domain of one's own. */
export function AddressFields({
  value: a,
  onChange,
  domains,
  hint,
  required = true,
}: {
  value: Draft
  onChange: (a: Draft) => void
  domains: { id: string; name: string }[]
  hint?: string
  required?: boolean
}) {
  const set = (p: Partial<Draft>) => onChange({ ...a, ...p })
  return (
    <div className="grid gap-4">
      {domains.length > 0 && (
        <Segmented
          label={t('Address')}
          value={a.own ? 'own' : 'sub'}
          onChange={(v) => set({ own: v === 'own' })}
          options={[
            { value: 'sub', label: t('Subdomain') },
            { value: 'own', label: t('Own domain') },
          ]}
        />
      )}
      {a.own ? (
        <Field label={t('Domain')} name="address.host" {...(hint ? { hint } : {})}>
          <Input
            required={required}
            placeholder="www.example.com"
            value={a.host}
            onChange={(e) => set({ host: e.target.value.trim().toLowerCase() })}
          />
        </Field>
      ) : (
        <Field label={t('Name')} name="address.name" hint={t('The DNS record is created for you.')}>
          <span className="flex items-center gap-2">
            <Input
              required={required}
              pattern="[a-z0-9]([a-z0-9\-]*[a-z0-9])?"
              value={a.name}
              onChange={(e) => set({ name: e.target.value.toLowerCase() })}
            />
            <span className="flex-none text-dim">.</span>
            <Select
              aria-label={t('Domain')}
              value={a.domainId}
              onChange={(e) => set({ domainId: e.target.value })}
              options={domains.map((d) => ({ value: d.id, label: d.name }))}
            />
          </span>
        </Field>
      )}
    </div>
  )
}

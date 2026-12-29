import { t } from '../lib/i18n.ts'
import { clsx } from '../ui/core.tsx'
import { useLook } from './session.tsx'

const source = 'https://github.com/airlinklabs/panel'
const site = 'https://airlinklabs.xyz'
const link = 'hover:text-ink'

/** Tells people which software the panel is. Administrators can turn it off. */
export function AirlinkFooter({ className }: { className?: string }) {
  if (!useLook().branding.footer) return null
  return (
    <footer
      className={clsx('flex flex-wrap items-center gap-x-4 gap-y-1 border-t text-sm text-dim', className)}
    >
      <p className="min-w-0 flex-1 basis-72">
        {t('This panel runs on Airlink, free software for servers, websites and virtual machines.')}
      </p>
      <p className="flex gap-4">
        <a href={site} target="_blank" rel="noreferrer" className={link}>
          {t('Website')}
        </a>
        <a href={source} target="_blank" rel="noreferrer" className={link}>
          GitHub
        </a>
      </p>
    </footer>
  )
}
/** The short form for pages without a login. */
export function PoweredBy() {
  if (!useLook().branding.footer) return null
  return (
    <a href={source} target="_blank" rel="noreferrer" className={link}>
      {t('Powered by Airlink')}
    </a>
  )
}

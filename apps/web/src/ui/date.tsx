import { Popover as P } from '@base-ui/react/popover'
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { useState } from 'react'
import { date } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { usePrefs } from '../lib/prefs.ts'
import { clsx, IconButton, useField } from './core.tsx'

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const day = (v: string) => new Date(`${v}T12:00:00`)
/** Picks a day from a calendar. The value is written like 2026-12-28, empty for none. */
export function DateInput({
  value,
  onChange,
  placeholder,
  className = 'w-full',
  min,
  ...p
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  className?: string
  min?: string
  'aria-label'?: string
}) {
  usePrefs()
  const field = useField()
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => day(value || iso(new Date())))
  const [y, m] = [month.getFullYear(), month.getMonth()]
  const lang = document.documentElement.lang || 'en'
  // Weeks start on Monday, except where people expect Sunday.
  const first = lang.startsWith('en') ? 0 : 1
  const start = new Date(y, m, 1 - ((new Date(y, m, 1).getDay() - first + 7) % 7), 12)
  const days = Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start)
    d.setDate(d.getDate() + i)
    return d
  })
  const move = (n: number) => setMonth(new Date(y, m + n, 1, 12))
  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
  }
  return (
    <P.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) setMonth(day(value || iso(new Date())))
      }}
    >
      <span className={clsx('relative inline-flex min-w-0', className)}>
        <P.Trigger
          {...field}
          {...p}
          className="control inline-flex! w-full cursor-default items-center gap-2 text-start hover:bg-raise data-popup-open:border-ink"
        >
          <CalendarDays aria-hidden className="size-4 flex-none text-dim" />
          <span className={clsx('min-w-0 flex-1 truncate', !value && 'text-dim')}>
            {value ? date(day(value)) : (placeholder ?? t('Choose a day'))}
          </span>
          {value && <span className="w-4" />}
        </P.Trigger>
        {value && (
          <button
            type="button"
            aria-label={t('Remove the date')}
            onClick={() => onChange('')}
            className="absolute inset-y-0 end-0 grid w-8 place-items-center text-dim hover:text-ink"
          >
            <X className="size-4" />
          </button>
        )}
      </span>
      <P.Portal>
        <P.Positioner sideOffset={6} align="start" className="z-50 outline-none">
          <P.Popup className="layer w-72 rounded-xl border bg-panel p-3 shadow-float outline-none">
            <div className="mb-2 flex items-center gap-1">
              <P.Title className="flex-1 ps-2 text-base font-medium">
                {month.toLocaleDateString(lang, { month: 'long', year: 'numeric' })}
              </P.Title>
              <IconButton
                size="sm"
                label={t('Previous month')}
                icon={<ChevronLeft className="size-4 rtl:rotate-180" />}
                onClick={() => move(-1)}
              />
              <IconButton
                size="sm"
                label={t('Next month')}
                icon={<ChevronRight className="size-4 rtl:rotate-180" />}
                onClick={() => move(1)}
              />
            </div>
            <div className="grid grid-cols-7 gap-0.5 text-center text-sm">
              {days.slice(0, 7).map((d) => (
                <span key={d.getDay()} aria-hidden className="py-1 text-xs text-dim">
                  {d.toLocaleDateString(lang, { weekday: 'short' }).slice(0, 2)}
                </span>
              ))}
              {days.map((d) => {
                const v = iso(d)
                return (
                  <button
                    key={v}
                    type="button"
                    disabled={!!min && v < min}
                    aria-label={d.toLocaleDateString(lang, { dateStyle: 'full' })}
                    aria-pressed={v === value}
                    onClick={() => pick(v)}
                    className={clsx(
                      'grid aspect-square place-items-center rounded-lg hover:bg-raise disabled:opacity-40',
                      d.getMonth() !== m && 'text-dim opacity-60',
                      v === iso(new Date()) && 'border border-edge',
                      v === value && 'bg-brand! font-medium text-brand-ink!',
                    )}
                  >
                    {d.getDate()}
                  </button>
                )
              })}
            </div>
          </P.Popup>
        </P.Positioner>
      </P.Portal>
    </P.Root>
  )
}

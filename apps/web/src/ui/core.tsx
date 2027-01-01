import { ContextMenu as C } from '@base-ui/react/context-menu'
import { Dialog as D } from '@base-ui/react/dialog'
import { Menu as M } from '@base-ui/react/menu'
import { Select as S } from '@base-ui/react/select'
import { Switch as Sw } from '@base-ui/react/switch'
import { Tooltip as T } from '@base-ui/react/tooltip'
import { Link, useRouterState } from '@tanstack/react-router'
import clsx from 'clsx'
import { Check, ChevronDown, Copy, Eye, EyeOff, LoaderCircle, MoreHorizontal, X } from 'lucide-react'
import {
  Children,
  type ComponentProps,
  createContext,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { ApiError } from '../lib/api.ts'
import { codeText, errorText, fieldErrors } from '../lib/errors.ts'
import { t } from '../lib/i18n.ts'
import { usePrefs } from '../lib/prefs.ts'
import { part } from '../lib/theme.ts'

export { clsx }
export type Variant = 'primary' | 'default' | 'ghost' | 'danger'
const variants: Record<Variant, string> = {
  primary: 'bg-brand text-brand-ink border-brand font-medium hover:opacity-90',
  default: 'bg-panel border-edge hover:bg-raise',
  ghost: 'border-transparent hover:bg-raise',
  danger: 'bg-bad/10 border-transparent text-bad hover:bg-bad/20',
}
export const buttonClass = (variant: Variant = 'default', size: 'sm' | 'md' = 'md', extra?: string) =>
  clsx(
    'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border transition-colors duration-100 disabled:opacity-50 disabled:cursor-not-allowed',
    size === 'sm' ? 'min-h-8 px-3 text-sm pointer-coarse:min-h-11' : 'min-h-(--control) px-4',
    variants[variant],
    extra,
  )
export interface ButtonProps extends Omit<ComponentProps<'button'>, 'ref'> {
  variant?: Variant
  size?: 'sm' | 'md'
  busy?: boolean
  icon?: ReactNode
  ref?: React.Ref<HTMLButtonElement>
}
export function Button({
  variant = 'default',
  size = 'md',
  busy,
  icon,
  children,
  className,
  disabled,
  type = 'button',
  ...p
}: ButtonProps) {
  const Themed = part('Button')
  const cls = buttonClass(variant, size, className)
  const inner = (
    <>
      {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </>
  )
  if (Themed)
    return (
      <Themed {...p} type={type} disabled={disabled || busy} variant={variant} size={size} className={cls}>
        {inner}
      </Themed>
    )
  return (
    <button {...p} type={type} disabled={disabled || busy} aria-busy={busy || undefined} className={cls}>
      {inner}
    </button>
  )
}
/** A link that looks like a button. */
export function LinkButton({
  variant,
  size,
  className,
  icon,
  children,
  ...p
}: { variant?: Variant; size?: 'sm' | 'md'; className?: string; icon?: ReactNode; children?: ReactNode } & (
  | { to: string }
  | { href: string; download?: boolean | string; target?: string }
)) {
  const cls = buttonClass(variant, size, className)
  return 'to' in p ? (
    <Link to={p.to} className={cls}>
      {icon}
      {children}
    </Link>
  ) : (
    <a {...p} rel="noreferrer" className={cls}>
      {icon}
      {children}
    </a>
  )
}
export function Tip({ text, children }: { text: ReactNode; children: ReactElement }) {
  return (
    <T.Root>
      <T.Trigger render={children} />
      <T.Portal>
        <T.Positioner sideOffset={6} className="z-60">
          <T.Popup className="layer max-w-64 rounded-md border bg-raise px-2 py-1 text-sm shadow-float">
            {text}
          </T.Popup>
        </T.Positioner>
      </T.Portal>
    </T.Root>
  )
}
export function IconButton({
  label,
  icon,
  ...p
}: { label: string; icon: ReactNode } & Omit<ButtonProps, 'icon'>) {
  return (
    <Tip text={label}>
      <Button variant="ghost" {...p} aria-label={label} className={clsx('w-(--control) px-0!', p.className)}>
        {icon}
      </Button>
    </Tip>
  )
}

// ── Forms ───────────────────────────────────────────────────────────────
const FieldId = createContext<{ id: string; hint?: string | undefined; bad: boolean } | null>(null)
const Errors = createContext<Record<string, string>>({})
export const useField = () => {
  const f = use(FieldId)
  return f ? { id: f.id, 'aria-describedby': f.hint, 'aria-invalid': f.bad || undefined } : {}
}
export function Field({
  label,
  hint,
  error,
  name,
  children,
  optional,
  className,
}: {
  label: ReactNode
  hint?: ReactNode
  error?: string | undefined
  name?: string
  children: ReactNode
  optional?: boolean
  className?: string
}) {
  const id = useId()
  const all = use(Errors)
  const bad = error ?? (name ? all[name] : undefined)
  return (
    <div className={clsx('grid content-start gap-1', className)}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
        {optional && <span className="font-normal text-dim"> {t('(optional)')}</span>}
      </label>
      <FieldId value={{ id, hint: hint || bad ? `${id}-h` : undefined, bad: !!bad }}>{children}</FieldId>
      {(hint || bad) && (
        <p id={`${id}-h`} className={clsx('text-sm', bad ? 'text-bad' : 'text-dim')}>
          {bad ?? hint}
        </p>
      )}
    </div>
  )
}
export const Input = ({ className, ...p }: ComponentProps<'input'>) => (
  <input {...useField()} {...p} className={clsx('control', className)} />
)
export const Textarea = ({ className, ...p }: ComponentProps<'textarea'>) => (
  <textarea rows={4} {...useField()} {...p} className={clsx('control py-1.5', className)} />
)
interface Option {
  value: string
  label: ReactNode
  disabled?: boolean
}
const optionsOf = (nodes: ReactNode): Option[] =>
  Children.toArray(nodes).flatMap((n) => {
    if (!isValidElement<{ value?: string; children?: ReactNode; disabled?: boolean }>(n)) return []
    const { value, children, disabled } = n.props
    if (n.type === Fragment) return optionsOf(children)
    return [{ value: String(value ?? children ?? ''), label: children, ...(disabled ? { disabled } : {}) }]
  })
/** Takes options as a list or as <option> elements, and reports a choice like the element of the browser. */
export function Select({
  className,
  children,
  options = [],
  value,
  onChange,
  disabled,
  required,
  id,
  ...p
}: {
  className?: string | undefined
  children?: ReactNode
  options?: { value: string; label: string }[]
  value: string | number | undefined
  onChange?: (e: { target: { value: string } }) => void
  disabled?: boolean | undefined
  required?: boolean | undefined
  id?: string
  title?: string
  'aria-label'?: string
}) {
  const field = useField()
  const list: Option[] = [...options, ...optionsOf(children)]
  const now = String(value ?? '')
  return (
    <S.Root
      value={now}
      disabled={disabled ?? false}
      required={required ?? false}
      onValueChange={(v) => onChange?.({ target: { value: String(v ?? '') } })}
    >
      <S.Trigger
        {...field}
        {...(id ? { id } : {})}
        {...p}
        className={clsx(
          'control inline-flex! min-w-0 cursor-default items-center gap-2 text-start hover:bg-raise data-popup-open:border-ink',
          className ?? 'w-full',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{list.find((o) => o.value === now)?.label ?? now}</span>
        <ChevronDown
          aria-hidden
          className="size-4 flex-none text-dim transition-transform duration-150 in-data-popup-open:rotate-180"
        />
      </S.Trigger>
      <S.Portal>
        <S.Positioner alignItemWithTrigger={false} sideOffset={6} className="z-50 outline-none">
          <S.Popup className="layer max-h-[min(22rem,var(--available-height))] min-w-[max(var(--anchor-width),9rem)] max-w-[min(26rem,var(--available-width))] overflow-y-auto overscroll-contain rounded-xl border bg-panel p-1.5 shadow-float outline-none">
            {list.map((o) => (
              <S.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled ?? false}
                className="flex min-h-9 cursor-default items-center gap-3 rounded-lg px-2.5 outline-none select-none data-disabled:opacity-50 data-highlighted:bg-raise data-selected:font-medium pointer-coarse:min-h-11"
              >
                <S.ItemText className="min-w-0 flex-1">{o.label}</S.ItemText>
                <S.ItemIndicator className="flex-none">
                  <Check className="size-4" />
                </S.ItemIndicator>
              </S.Item>
            ))}
          </S.Popup>
        </S.Positioner>
      </S.Portal>
    </S.Root>
  )
}
export function PasswordInput(p: ComponentProps<'input'>) {
  const [show, setShow] = useState(false)
  return (
    <span className="relative block">
      <Input {...p} type={show ? 'text' : 'password'} className="pe-10" />
      <button
        type="button"
        onClick={() => setShow(!show)}
        aria-label={show ? t('Hide password') : t('Show password')}
        className="absolute inset-y-0 end-0 grid w-9 place-items-center text-dim hover:text-ink"
      >
        {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </span>
  )
}
export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: ReactNode
  hint?: ReactNode
  disabled?: boolean
}) {
  const id = useId()
  return (
    <div className="flex items-start gap-3">
      <Sw.Root
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled ?? false}
        aria-labelledby={id}
        className="mt-0.5 h-5 w-9 flex-none rounded-full border border-ctl bg-raise p-px transition-colors data-checked:border-ink data-checked:bg-ink data-disabled:opacity-50"
      >
        <Sw.Thumb className="block size-4 rounded-full bg-ctl transition-transform data-checked:translate-x-4 data-checked:bg-bg rtl:data-checked:-translate-x-4" />
      </Sw.Root>
      <div className="min-w-0">
        <span id={id}>{label}</span>
        {hint && <p className="text-sm text-dim">{hint}</p>}
      </div>
    </div>
  )
}
export function Checkbox({
  label,
  hint,
  className,
  ...p
}: Omit<ComponentProps<'input'>, 'type'> & { label: ReactNode; hint?: ReactNode }) {
  return (
    <label
      className={clsx(
        'flex items-start gap-2 pointer-coarse:min-h-11 pointer-coarse:items-center',
        className,
      )}
    >
      <input type="checkbox" {...p} className="mt-[3px] size-4 flex-none accent-(--ink)" />
      <span className="min-w-0">
        {label}
        {hint && <span className="block text-sm text-dim">{hint}</span>}
      </span>
    </label>
  )
}
/** Runs an action, keeps its state, and shows the reason when it fails. */
export function useAction<A extends unknown[], R>(
  fn: (...a: A) => Promise<R>,
  o: { done?: string | ((r: R) => string | undefined); quiet?: boolean } = {},
) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const run = async (...a: A): Promise<R | undefined> => {
    setBusy(true)
    setError(null)
    try {
      const r = await fn(...a)
      const m = typeof o.done === 'function' ? o.done(r) : o.done
      if (m) toast(m)
      return r
    } catch (e) {
      if ((e as any)?.code !== 'elevation_required') {
        if (o.quiet) setError(e)
        else toast(errorText(e), { bad: true })
      }
      return undefined
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  return { run, busy, error, setError }
}
/** A form that sends itself, shows messages next to the fields, and never submits twice. */
export function Form({
  onSubmit,
  children,
  className,
  submit,
  cancel,
  danger,
  disabled,
  footer,
}: {
  onSubmit: () => Promise<unknown>
  children: ReactNode
  className?: string
  submit?: ReactNode
  cancel?: () => void
  danger?: boolean
  disabled?: boolean
  footer?: ReactNode
}) {
  const a = useAction(
    async () => {
      await onSubmit()
      return true
    },
    { quiet: true },
  )
  const fields = a.error ? fieldErrors(a.error) : {}
  return (
    <form
      noValidate={false}
      className={clsx('grid gap-4', className)}
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!a.busy) void a.run()
      }}
    >
      <Errors value={fields}>{children}</Errors>
      {!!a.error && (
        <Note kind="bad">
          {Object.keys(fields).length > 0
            ? codeText((a.error as ApiError).code, (a.error as ApiError).params)
            : errorText(a.error)}
          {Object.keys(fields).length > 0 && (
            <ul className="mt-1 list-disc ps-5 text-sm">
              {Object.entries(fields)
                .slice(0, 5)
                .map(([k, v]) => (
                  <li key={k}>
                    <code className="font-mono">{k}</code> {v}
                  </li>
                ))}
            </ul>
          )}
        </Note>
      )}
      {(submit || cancel || footer) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {footer}
          {cancel && <Button onClick={cancel}>{t('Cancel')}</Button>}
          {submit && (
            <Button type="submit" variant={danger ? 'danger' : 'primary'} busy={a.busy} disabled={disabled}>
              {submit}
            </Button>
          )}
        </div>
      )}
    </form>
  )
}

// ── Layers ──────────────────────────────────────────────────────────────
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  wide,
  bare,
  plain,
}: {
  bare?: boolean
  /** Without a close button: the question has its own buttons. */
  plain?: boolean
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  wide?: boolean
}) {
  return (
    <D.Root
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
    >
      <D.Portal>
        <D.Backdrop forceRender className="layer fixed inset-0 z-40 bg-black/55 backdrop-blur-[3px]" />
        <D.Popup
          className={clsx(
            'fixed z-50 flex flex-col border bg-panel shadow-float outline-none',
            'layer inset-x-3 top-1/2 mx-auto max-h-[86dvh] -translate-y-1/2 rounded-2xl max-sm:top-auto max-sm:bottom-3 max-sm:translate-y-0',
            wide ? 'max-w-3xl' : 'max-w-md',
          )}
        >
          {bare ? (
            <D.Title className="sr-only">{title}</D.Title>
          ) : (
            <div className="flex items-start gap-3 px-6 pt-5 pb-3">
              <div className="min-w-0 flex-1">
                <D.Title className="text-lg font-semibold">{title}</D.Title>
                {description && <D.Description className="mt-0.5 text-dim">{description}</D.Description>}
              </div>
              {!plain && (
                <D.Close
                  aria-label={t('Close')}
                  className="-me-2 -mt-1 grid size-8 flex-none place-items-center rounded-md text-dim hover:bg-raise hover:text-ink pointer-coarse:size-11"
                >
                  <X className="size-4" />
                </D.Close>
              )}
            </div>
          )}
          {children && (
            <div className={clsx('min-h-0 overflow-y-auto', bare ? 'p-3' : 'px-6 pt-1 pb-6')}>{children}</div>
          )}
        </D.Popup>
      </D.Portal>
    </D.Root>
  )
}
export interface MenuItem {
  label: ReactNode
  icon?: ReactNode
  onClick?: () => void
  to?: string
  href?: string
  danger?: boolean
  disabled?: boolean
  checked?: boolean
}
const row =
  'flex min-h-9 w-full cursor-default items-center gap-2.5 rounded-lg px-2.5 text-start outline-none data-highlighted:bg-raise data-disabled:opacity-50 pointer-coarse:min-h-11'
export function Menu({
  trigger,
  items,
  label,
}: {
  trigger?: ReactElement
  items: (MenuItem | false | null | undefined | '-')[]
  label?: string
}) {
  const list = items.filter((i): i is MenuItem | '-' => !!i)
  if (!list.some((i) => i !== '-')) return null
  return (
    <M.Root>
      <M.Trigger
        render={
          trigger ?? (
            <button
              type="button"
              aria-label={label ?? t('More actions')}
              className={buttonClass('ghost', 'md', 'w-(--control) px-0!')}
            >
              <MoreHorizontal className="size-4" />
            </button>
          )
        }
      />
      <M.Portal>
        <M.Positioner sideOffset={4} align="end" className="z-50 outline-none">
          <M.Popup className="layer max-h-[70dvh] min-w-48 max-w-80 overflow-y-auto rounded-xl border bg-panel p-1.5 shadow-float outline-none">
            <Rows items={list} />
          </M.Popup>
        </M.Positioner>
      </M.Portal>
    </M.Root>
  )
}
const Rows = ({ items }: { items: (MenuItem | '-')[] }) => {
  const icons = items.some((i) => i !== '-' && (i.icon || i.checked !== undefined))
  return items.map((i, n) =>
    i === '-' ? (
      <M.Separator key={n} className="my-1 h-px bg-line" />
    ) : (
      <M.Item
        key={n}
        disabled={i.disabled ?? false}
        onClick={i.onClick ?? (() => {})}
        className={clsx(row, i.danger && 'text-bad')}
        render={i.to ? <Link to={i.to} /> : i.href ? <a href={i.href} /> : <div />}
      >
        {icons && (
          <span className="grid size-4 flex-none place-items-center text-dim [&>svg]:size-4">
            {i.checked ? <Check /> : i.icon}
          </span>
        )}
        <span className="min-w-0 flex-1">{i.label}</span>
      </M.Item>
    ),
  )
}
/** The same items on a right click or a long press. */
export function ContextMenu({
  items,
  children,
  className,
}: {
  items: (MenuItem | false | null | undefined | '-')[]
  children: ReactNode
  className?: string
}) {
  const list = items.filter((i): i is MenuItem | '-' => !!i)
  return (
    <C.Root>
      <C.Trigger className={className ?? ''}>{children}</C.Trigger>
      {list.length > 0 && (
        <C.Portal>
          <C.Positioner className="z-50 outline-none">
            <C.Popup className="layer min-w-48 max-w-80 rounded-xl border bg-panel p-1.5 shadow-float outline-none">
              <Rows items={list} />
            </C.Popup>
          </C.Positioner>
        </C.Portal>
      )}
    </C.Root>
  )
}

// ── Messages and questions, callable from anywhere ──────────────────────
interface Toast {
  id: number
  text: string
  bad?: boolean
  action?: { label: string; run: () => void }
}
function store<T>(value: T) {
  const subs = new Set<() => void>()
  return {
    get: () => value,
    set: (v: T) => {
      value = v
      for (const s of subs) s()
    },
    use: () =>
      useSyncExternalStore(
        (f) => {
          subs.add(f)
          return () => subs.delete(f)
        },
        () => value,
      ),
  }
}

export { store }

const toasts = store<Toast[]>([])
let next = 1
export function toast(text: string, o: { bad?: boolean; action?: Toast['action'] } = {}) {
  const id = next++
  toasts.set([...toasts.get().slice(-3), { id, text, ...o }])
  setTimeout(() => toasts.set(toasts.get().filter((x) => x.id !== id)), o.bad || o.action ? 9000 : 4500)
}
export const toastError = (e: unknown) =>
  toast(errorText(e), { bad: (e as { code?: string })?.code !== 'held_by_plugin' })
interface Question {
  title: string
  body?: ReactNode
  action: string
  danger?: boolean
  typed?: string
  resolve: (v: boolean) => void
}
const question = store<Question | null>(null)
/** Only for what cannot be undone or affects other people. `typed` asks to type a name first. */
export const confirm = (q: Omit<Question, 'resolve'>) =>
  new Promise<boolean>((resolve) => question.set({ ...q, resolve }))
export function Messages() {
  const list = toasts.use()
  const q = question.use()
  const [typed, setTyped] = useState('')
  const done = (v: boolean) => {
    q?.resolve(v)
    question.set(null)
    setTyped('')
  }
  return (
    <>
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-3 bottom-4 z-60 grid justify-items-center gap-2 max-md:bottom-20"
      >
        {list.map((x) => (
          <div
            key={x.id}
            className={clsx(
              'pointer-events-auto flex max-w-xl items-center gap-3 rounded-lg border bg-raise px-4 py-2.5 shadow-float',
              x.bad && 'border-bad',
            )}
          >
            <span className="min-w-0">{x.text}</span>
            {x.action && (
              <button
                type="button"
                className="link font-medium"
                onClick={() => {
                  x.action!.run()
                  toasts.set(toasts.get().filter((y) => y !== x))
                }}
              >
                {x.action.label}
              </button>
            )}
            <button
              type="button"
              aria-label={t('Dismiss')}
              className="text-dim hover:text-ink"
              onClick={() => toasts.set(toasts.get().filter((y) => y !== x))}
            >
              <X className="size-4" />
            </button>
          </div>
        ))}
      </div>
      <Dialog open={!!q} onClose={() => done(false)} title={q?.title} plain>
        {q && (
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              done(true)
            }}
          >
            {q.body && <div className="text-dim">{q.body}</div>}
            {q.typed && (
              <Field label={t('Type {name} to confirm', { name: q.typed })}>
                <Input
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  autoFocus
                  autoComplete="off"
                />
              </Field>
            )}
            <div className="flex justify-end gap-2">
              <Button onClick={() => done(false)}>{t('Cancel')}</Button>
              <Button
                type="submit"
                autoFocus={!q.typed}
                variant={q.danger ? 'danger' : 'primary'}
                disabled={!!q.typed && typed !== q.typed}
              >
                {q.action}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  )
}

// ── Content ─────────────────────────────────────────────────────────────
export function PageHeader({
  title,
  icon,
  description,
  actions,
}: {
  title: string
  icon?: ReactNode
  description?: ReactNode
  actions?: ReactNode
}) {
  const Themed = part('PageHeader')
  useEffect(() => {
    document.title = `${title} · ${document.documentElement.dataset.name ?? 'Airlink'}`
  }, [title])
  if (Themed) return <Themed title={title} {...(description ? { description } : {})} actions={actions} />
  return (
    <header className="col-span-full mb-6 flex flex-wrap items-center gap-x-4 gap-y-3">
      {icon}
      <div className="min-w-0 flex-1">
        <h1>{title}</h1>
        {description && <p className="mt-0.5 text-dim">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}
export function Panel({
  title,
  description,
  actions,
  children,
  className,
  flush,
}: {
  title?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  className?: string
  flush?: boolean
}) {
  return (
    <section className={clsx('panel min-w-0', className)}>
      {(title || actions) && (
        <div
          className={clsx(
            'flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-4',
            (flush || children === undefined) && children !== undefined && 'border-b',
          )}
        >
          <div className="min-w-0 flex-1">
            <h2>{title}</h2>
            {description && <p className="text-sm text-dim">{description}</p>}
          </div>
          {actions}
        </div>
      )}
      {children !== undefined &&
        children !== null &&
        (flush ? (
          children
        ) : (
          <div className={clsx('px-5 pb-5', !title && !actions && 'pt-5')}>{children}</div>
        ))}
    </section>
  )
}
export function Note({
  kind = 'info',
  title,
  children,
  actions,
}: {
  kind?: 'info' | 'warn' | 'bad' | 'ok'
  title?: ReactNode
  children?: ReactNode
  actions?: ReactNode
}) {
  const c = {
    info: 'bg-info/8 border-info/25',
    warn: 'bg-warn/8 border-warn/25',
    bad: 'bg-bad/8 border-bad/30',
    ok: 'bg-ok/8 border-ok/25',
  }[kind]
  return (
    <div
      role={kind === 'bad' ? 'alert' : 'note'}
      className={clsx('flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-3', c)}
    >
      <div className="min-w-0 flex-1 basis-60">
        {title && <p className="font-medium">{title}</p>}
        <div>{children}</div>
      </div>
      {actions}
    </div>
  )
}
export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string
  hint?: string | undefined
  action?: ReactNode
}) {
  const Themed = part('EmptyState')
  if (Themed) return <Themed title={title} {...(hint ? { hint } : {})} action={action} />
  return (
    <div className="grid justify-items-center gap-1 px-6 py-14 text-center">
      <p className="font-medium">{title}</p>
      {hint && <p className="max-w-md text-dim">{hint}</p>}
      {action && <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  )
}
export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="late grid gap-3 p-4" role="status" aria-label={t('Loading')}>
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="h-4 animate-pulse rounded bg-raise"
          style={{ width: `${90 - ((i * 17) % 45)}%` }}
        />
      ))}
    </div>
  )
}
/** The states every view has: loading, no permission, node offline, other errors, empty. */
export function Load({
  q,
  empty,
  children,
  rows,
}: {
  q: { isLoading?: boolean; error?: unknown; refetch?: () => unknown }
  empty?: ReactNode | false
  children: ReactNode
  rows?: number
}) {
  if (q.error) {
    const code = (q.error as any).code
    return (
      <EmptyState
        title={
          code === 'forbidden'
            ? t('You have no access to this')
            : code === 'not_found'
              ? t('Not found')
              : code === 'node_offline'
                ? t('The node is offline')
                : t('This could not be loaded')
        }
        hint={errorText(q.error)}
        action={
          q.refetch && code !== 'forbidden' && <Button onClick={() => q.refetch!()}>{t('Try again')}</Button>
        }
      />
    )
  }
  if (q.isLoading) return <Skeleton {...(rows ? { rows } : {})} />
  return empty ? empty : children
}
export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'off'
/** Each tone has its own shape, so the state is readable without color. */
export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  const shape = {
    ok: 'rounded-full bg-current',
    warn: 'rounded-full bg-current',
    bad: 'rounded-full bg-current',
    info: 'rounded-full border-2 border-current border-t-transparent animate-spin',
    off: 'rounded-full border-2 border-current',
  }[tone]
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 whitespace-nowrap text-sm',
        { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad', info: 'text-info', off: 'text-dim' }[tone],
      )}
    >
      <i aria-hidden className={clsx('size-2 flex-none', shape)} />
      {children}
    </span>
  )
}
export const Tag = ({ children }: { children: ReactNode }) => (
  <span className="inline-block max-w-full truncate rounded-full bg-raise px-2 py-0.5 text-xs text-dim">
    {children}
  </span>
)
export function Progress({ value, max, label }: { value: number; max: number; label: string }) {
  const known = max > 0
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      {...(known ? { 'aria-valuemax': max, 'aria-valuenow': Math.min(value, max) } : {})}
      className="h-1 w-full overflow-hidden rounded-full bg-raise"
    >
      <div
        className={clsx('h-full rounded-full bg-info', known ? 'transition-[width]' : 'w-1/3 animate-pulse')}
        style={known ? { width: `${Math.min(100, (value / max) * 100)}%` } : undefined}
      />
    </div>
  )
}
/** How much of a limit is used. Turns amber near the limit; the number next to it says the same. */
export function Meter({
  value,
  max,
  label,
  plain,
}: {
  value: number
  max: number
  label: string
  /** A full bar is nothing to worry about. */
  plain?: boolean
}) {
  const p = max > 0 ? Math.min(100, (value / max) * 100) : 0
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(p)}
      className="h-[3px] rounded-full bg-raise"
    >
      <div
        className={clsx('h-full rounded-full', p > 90 && !plain ? 'bg-warn' : 'bg-dim')}
        style={{ width: `${p}%` }}
      />
    </div>
  )
}
export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Without HTTPS browsers offer no clipboard, so select and copy the old way.
    const a = document.createElement('textarea')
    a.value = text
    a.style.position = 'fixed'
    a.style.opacity = '0'
    ;(document.activeElement?.closest('[role=dialog]') ?? document.body).append(a)
    a.select()
    document.execCommand('copy')
    a.remove()
  }
  toast(t('Copied'))
}
export const CopyButton = ({ text, label = t('Copy') }: { text: string; label?: string }) => (
  <IconButton
    size="sm"
    label={label}
    icon={<Copy className="size-3.5" />}
    onClick={(e) => {
      e.preventDefault()
      e.stopPropagation()
      void copy(text)
    }}
  />
)
/** With privacy blur on, the value is not in the page at all. Copying still works. */
export function Sensitive({ children, copyable }: { children: string; copyable?: boolean }) {
  const { blur } = usePrefs()
  const [shown, setShown] = useState(false)
  const hidden = blur && !shown
  return (
    <span className="inline-flex max-w-full items-center gap-0.5">
      {hidden ? (
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault()
            setShown(true)
          }}
          className="font-mono text-dim"
          aria-label={t('Show hidden value')}
        >
          ••••••
        </button>
      ) : (
        <span className="min-w-0 break-all">{children}</span>
      )}
      {copyable && <CopyButton text={children} />}
    </span>
  )
}
export const Code = ({ children, copyText }: { children: string; copyText?: string }) => (
  <div className="flex items-start gap-2 rounded-md border bg-term p-3">
    <code className="min-w-0 flex-1 font-mono text-sm break-all whitespace-pre-wrap">{children}</code>
    <CopyButton text={copyText ?? children} />
  </div>
)
interface Tab {
  to: string
  label: ReactNode
  icon?: ReactNode
  exact?: boolean
}
export function Tabs({
  items,
  end,
}: {
  items: Tab[]
  /** Stays on the far side, also when there is no room for the others. */
  end?: Tab | false | undefined
}) {
  const row = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(items.length)
  const path = useRouterState({ select: (s) => s.location.pathname })
  // What does not fit wraps into a hidden second line and moves into a menu.
  useLayoutEffect(() => {
    const el = row.current!
    const f = () => {
      const l = [...el.children] as HTMLElement[]
      const n = l.findIndex((x) => x.offsetTop > l[0]!.offsetTop)
      setFit(n < 0 ? l.length : n)
    }
    f()
    void document.fonts?.ready.then(f)
    const o = new ResizeObserver(f)
    o.observe(el)
    return () => o.disconnect()
  }, [items.map((i) => `${i.to} ${i.label}`).join()])
  const rest = items.slice(fit)
  const on = rest.find((i) => path === i.to || (!i.exact && path.startsWith(`${i.to}/`)))
  const tab =
    'flex h-10 flex-none items-center gap-2 whitespace-nowrap px-2.5 text-dim hover:text-ink aria-[current=page]:text-ink aria-[current=page]:shadow-[inset_0_-2px_var(--ink)]'
  return (
    <nav className="col-span-full mb-6 flex border-b">
      <div ref={row} className="relative flex h-10 min-w-0 flex-1 flex-wrap gap-x-1 overflow-hidden">
        {items.map((i, n) => (
          <Link
            key={i.to}
            to={i.to}
            activeOptions={{ exact: i.exact ?? false, includeSearch: false }}
            className={clsx(tab, n >= fit && 'invisible')}
          >
            {i.icon}
            {i.label}
          </Link>
        ))}
      </div>
      {rest.length > 0 && (
        <Menu
          trigger={
            <button type="button" className={tab} {...(on ? { 'aria-current': 'page' as const } : {})}>
              {on ? on.label : t('More')}
              <ChevronDown aria-hidden className="size-4" />
            </button>
          }
          items={rest.map((i) => ({ label: i.label, icon: i.icon, to: i.to }))}
        />
      )}
      {end && (
        <Link to={end.to} className={clsx(tab, 'ms-2')}>
          {end.icon}
          {end.label}
        </Link>
      )}
    </nav>
  )
}
/** Cards in two columns on wide screens. Each column has its own height, so short cards leave no holes. */
export function Cards({ children }: { children: ReactNode }) {
  const list = Children.toArray(children)
  const column = (odd: number) => (
    <div className="grid min-w-0 content-start gap-5 max-2xl:contents">
      {list.map(
        (c, i) =>
          i % 2 === odd && (
            <div key={i} className="min-w-0 empty:hidden" style={{ order: i }}>
              {c}
            </div>
          ),
      )}
    </div>
  )
  return (
    <div className="grid items-start gap-5 2xl:grid-cols-2">
      {column(0)}
      {column(1)}
    </div>
  )
}
/** Switches a view without changing the address. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: ReactNode }[]
  label: string
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex w-fit max-w-full overflow-x-auto rounded-md border border-edge bg-field p-1"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={clsx(
            'min-h-7 whitespace-nowrap rounded-[7px] px-3 text-sm pointer-coarse:min-h-10',
            value === o.value ? 'bg-raise font-medium' : 'text-dim hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
export const More = ({ q }: { q: { more: (() => void) | null; loadingMore: boolean } }) =>
  q.more && (
    <div className="flex justify-center border-t p-3">
      <Button size="sm" onClick={q.more} busy={q.loadingMore}>
        {t('Show more')}
      </Button>
    </div>
  )
export const Definition = ({ items }: { items: ([ReactNode, ReactNode] | false | null | undefined)[] }) => (
  <dl className="rows">
    {items
      .filter((i) => !!i)
      .map(([k, v], n) => (
        <div key={n} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-2">
          <dt className="text-dim">{k}</dt>
          <dd className="min-w-0 text-end">{v}</dd>
        </div>
      ))}
  </dl>
)
export const useDebounced = <V,>(v: V, ms = 250) => {
  const [d, set] = useState(v)
  useEffect(() => {
    const x = setTimeout(() => set(v), ms)
    return () => clearTimeout(x)
  }, [v, ms])
  return d
}
export { codeText, errorText }
/** The Airlink logo in the color of the text around it, so it works on light and dark. */
export const Logo = ({ className = 'h-5' }: { className?: string }) => (
  <svg viewBox="0 0 141 77" className={`w-auto flex-none ${className}`} fill="currentColor" aria-hidden>
    <path d="M47.6 7.8 57.8 2.5l45.4 20.1 18-7.1c6-2.2 11-.8 15 3.1L106 30 81.5 41.2 48 51.1c-2.3 0-4-.6-6.2-2.1L23.1 35l14.4-6L54 38.8l22.9-8.2z" />
    <path d="M136.2 18.6c4.3 3.7 3 6.5-.6 7.9L83.1 46.9 48 51.1l33.5-9.9L106 30z" opacity=".75" />
    <path
      d="M5.7 45.2 16.2 41M7.5 62.5l22-8.2M26.8 70.9l22-8.4"
      stroke="currentColor"
      strokeWidth="5.4"
      strokeLinecap="round"
      opacity=".45"
    />
  </svg>
)

// Interface parts that the panel hands to plugins and themes. They follow the theme, the language and the density.
import type { ComponentProps, ComponentType, ReactElement, ReactNode, Ref } from 'react'

type Text = string | Record<string, string>
export type Variant = 'primary' | 'default' | 'ghost' | 'danger'
export interface ButtonProps extends Omit<ComponentProps<'button'>, 'ref'> {
  variant?: Variant
  size?: 'sm' | 'md'
  /** Shows that something is running and ignores more clicks. */
  busy?: boolean
  icon?: ReactNode
  ref?: Ref<HTMLButtonElement>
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
type Progressing = (p: { value: number; max: number; label: string }) => ReactElement

export const Button: (p: ButtonProps) => ReactNode
export const LinkButton: (
  p: { variant?: Variant; size?: 'sm' | 'md'; className?: string; icon?: ReactNode; children?: ReactNode } & (
    | { to: string }
    | { href: string; download?: boolean | string; target?: string }
  ),
) => ReactNode
/** Connects a label, a hint and an error with the control inside. */
export const Field: (p: {
  label: ReactNode
  hint?: ReactNode
  error?: string | undefined
  name?: string
  children: ReactNode
  optional?: boolean
  className?: string
}) => ReactNode
export const Input: (p: ComponentProps<'input'>) => ReactNode
export const Textarea: (p: ComponentProps<'textarea'>) => ReactNode
export const Select: (p: {
  value: string | number | undefined
  onChange?: (e: { target: { value: string } }) => void
  options?: { value: string; label: string }[]
  /** <option> elements work too */
  children?: ReactNode
  disabled?: boolean
  required?: boolean
  id?: string
  className?: string
  'aria-label'?: string
}) => ReactNode
export const Toggle: (p: {
  checked: boolean
  onChange: (v: boolean) => void
  label: ReactNode
  hint?: ReactNode
  disabled?: boolean
}) => ReactNode
export const Checkbox: (
  p: Omit<ComponentProps<'input'>, 'type'> & { label: ReactNode; hint?: ReactNode },
) => ReactNode
/** Has its own buttons, shows errors and blocks a second submit. */
export const Form: (p: {
  onSubmit: () => Promise<unknown>
  children: ReactNode
  className?: string
  submit?: ReactNode
  cancel?: () => void
  danger?: boolean
  disabled?: boolean
  footer?: ReactNode
}) => ReactNode
export const Dialog: (p: {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  wide?: boolean
}) => ReactNode
export const Menu: (p: {
  trigger?: ReactElement
  items: (MenuItem | false | null | undefined | '-')[]
  label?: string
}) => ReactNode
export const Panel: (p: {
  title?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  className?: string
  /** Without inner space, for lists and tables. */
  flush?: boolean
}) => ReactNode
export const PageHeader: (p: { title: string; description?: ReactNode; actions?: ReactNode }) => ReactNode
export const Note: (p: {
  kind?: 'info' | 'warn' | 'bad' | 'ok'
  title?: ReactNode
  children?: ReactNode
  actions?: ReactNode
}) => ReactNode
export const EmptyState: (p: { title: string; hint?: string | undefined; action?: ReactNode }) => ReactNode
export const Skeleton: (p: { rows?: number }) => ReactNode
export const Badge: (p: { tone: 'ok' | 'warn' | 'bad' | 'info' | 'off'; children: ReactNode }) => ReactNode
export const Tag: (p: { children: ReactNode }) => ReactNode
export const Progress: Progressing
export const Meter: Progressing
export const Code: (p: { children: string; copyText?: string }) => ReactNode
export const CopyButton: (p: { text: string; label?: string }) => ReactNode
/** Hides addresses and emails when the person turned on privacy blur. */
export const Sensitive: (p: { children: string; copyable?: boolean }) => ReactNode
export const Tabs: (p: { items: { to: string; label: ReactNode; exact?: boolean }[] }) => ReactNode

/** Calls the routes of the plugin itself. Throws with a message for people when the answer is an error. */
export const usePluginApi: (
  pluginId: string,
) => <T = any>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
) => Promise<T>
/** Texts in the language of the person. Missing ones are shown in English. */
export const useMessages: <T extends Record<string, string>>(
  messages: { en: T } & Record<string, Partial<T>>,
) => T
/** The person who is signed in. Not on public pages: use `usePanel` there. */
export const useAccount: () => { id: string; username: string; locale: string; permissions: string[] }
/** What visitors may know, also on public pages. `registration`: people can create an account themselves. */
export const usePanel: () => { name: string; registration: boolean; signedIn: boolean }
export const toast: (text: string, options?: { bad?: boolean }) => void
/** The message for an error of `usePluginApi`, in the language of the person. */
export const errorText: (error: unknown) => string
/** Asks before something that cannot be undone. `typed` has to be typed first. */
export const confirm: (question: {
  title: string
  body?: ReactNode
  action: string
  danger?: boolean
  typed?: string
}) => Promise<boolean>
export const formatDate: (v: string | number | Date, options?: Intl.DateTimeFormatOptions) => string
export const formatBytes: (n: number | null | undefined, digits?: number) => string
export const formatNumber: (n: number, digits?: number) => string
export const formatRelative: (v: string | number | Date) => string

/** What `src/ui.tsx` exports as default. */
export interface PluginInterface {
  slots?: Record<string, { component: ComponentType<any>; label?: Text }>
  /** By `path` in the manifest. Public pages also get `skip()`, which leads on to the login. */
  pages?: Record<string, ComponentType<any>>
}

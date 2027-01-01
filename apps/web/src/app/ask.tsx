import { ArrowUp, Sparkles } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useApi } from '../lib/api.ts'
import { msg, t } from '../lib/i18n.ts'
import { Button, IconButton, store, Textarea } from '../ui/core.tsx'
import { useCan } from './session.tsx'

/** Where the chat with the assistant stands. Small, because every page loads it. The chat itself comes when it is opened. */
interface State {
  open: boolean
  /** The open conversation, or null for a new one. */
  chat: string | null
  /** Sent as soon as the chat is there. */
  send: string | null
}
const KEY = 'airlink.assistant'
const saved = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Pick<State, 'open' | 'chat'> | null
  } catch {
    return null
  }
})()
const state = store<State>({ open: !!saved?.open, chat: saved?.chat ?? null, send: null })
export const assistant = {
  use: state.use,
  get: state.get,
  set(p: Partial<State>) {
    const s = { ...state.get(), ...p }
    state.set(s)
    sessionStorage.setItem(KEY, JSON.stringify({ open: s.open, chat: s.chat }))
  },
}
/** Opens the chat with a new conversation and sends this. */
export const ask = (text: string) => assistant.set({ open: true, chat: null, send: text })
export const useAssistant = () => useApi('/assistant', {}, { staleTime: 30_000, retry: false }).data
export const AssistantIcon = Sparkles

/** A button that hands a task to the assistant. Shows nothing where there is none. */
export function AskButton({ text, children }: { text: string; children: ReactNode }) {
  if (!useAssistant()?.available) return null
  return (
    <Button icon={<Sparkles className="size-4" />} onClick={() => ask(text)}>
      {children}
    </Button>
  )
}
/** Examples of what can be created. Only what this panel can really do, and this person may do. */
export function useExamples(kind: 'server' | 'website' | 'vm' | null) {
  const can = useCan()
  const eggs = useApi('/servers/images', kind === 'server' ? {} : null, { retry: false }).data
  const systems = useApi('/vms/images', kind === 'server' && can('admin.vms.manage') ? {} : null).data
  if (kind === 'website')
    return [
      msg('A website for my sports club with opening hours and directions'),
      msg('A portfolio with my projects and a contact page'),
      msg('The website from my public Git repository'),
    ]
  if (kind === 'vm')
    return [
      msg('A Debian machine with Docker'),
      msg('Ubuntu with 4 GB of memory and a web server'),
      msg('A small machine to try out Linux'),
    ]
  if (!kind) return []
  const egg = (x: RegExp) => !!eggs?.some((e) => x.test(`${e.name} ${e.tags.join(' ')}`))
  return [
    egg(/python/i) && msg('A Discord bot in Python'),
    egg(/node\.?js/i) && msg('A Node.js app from my Git repository'),
    egg(/minecraft|paper/i) &&
      msg('A Minecraft server for me and five friends with homes, claims and a shop'),
    can('admin.servers.create') && msg('A website for my sports club with opening hours and directions'),
    !!systems?.length && msg('A Debian machine with Docker'),
  ].filter((x) => x !== false)
}
/** Above the form of a page that creates something. */
export function CreatePrompt({ kind }: { kind: 'server' | 'website' | 'vm' }) {
  const ideas = useExamples(kind)
  if (!useAssistant()?.available) return null
  const [title, hint] =
    kind === 'website'
      ? [
          t('Describe the website you want'),
          t('The assistant creates and publishes it. Or choose everything yourself below.'),
        ]
      : kind === 'vm'
        ? [
            t('Describe the machine you want'),
            t(
              'The assistant creates it with the SSH keys of your account. Or choose everything yourself below.',
            ),
          ]
        : [
            t('Describe what you want to run'),
            t('A game server, a bot, an app or something else. Or choose everything yourself below.'),
          ]
  return (
    <div className="mb-5">
      <SetupPrompt title={title} hint={hint} prefix={createPrefix(kind)} ideas={ideas} />
    </div>
  )
}
export const createPrefix = (kind: 'server' | 'website' | 'vm') =>
  kind === 'website'
    ? t('Create a website:')
    : kind === 'vm'
      ? t('Create a virtual machine:')
      : t('Create this for me:')
/** A field that describes a whole server in words. */
export function SetupPrompt({
  title,
  hint,
  prefix,
  ideas,
  children,
}: {
  title: string
  hint: string
  /** What the assistant reads before the words of the person. */
  prefix: string
  ideas: string[]
  children?: ReactNode
}) {
  const [text, setText] = useState('')
  const send = () => {
    if (!text.trim()) return
    ask(`${prefix} ${text.trim()}`)
    setText('')
  }
  return (
    <section className="panel grid gap-3 p-5">
      <div>
        <h2 className="flex items-center gap-2">
          <Sparkles aria-hidden className="size-4" />
          {title}
        </h2>
        <p className="text-sm text-dim">{hint}</p>
      </div>
      <form
        className="relative"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <Textarea
          aria-label={title}
          rows={3}
          maxLength={10_000}
          value={text}
          placeholder={ideas[0] && t('For example: {idea}', { idea: t(ideas[0]) })}
          className="pe-14!"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
            e.preventDefault()
            send()
          }}
        />
        <span className="absolute end-2 bottom-3">
          <IconButton
            type="submit"
            variant="primary"
            label={t('Set up')}
            disabled={!text.trim()}
            icon={<ArrowUp className="size-4" />}
          />
        </span>
      </form>
      <div className="flex flex-wrap gap-2">
        {ideas.map((x) => (
          <Button
            key={x}
            size="sm"
            className="h-auto whitespace-normal! py-1 text-start"
            onClick={() => setText(t(x))}
          >
            {t(x)}
          </Button>
        ))}
        {children}
      </div>
    </section>
  )
}

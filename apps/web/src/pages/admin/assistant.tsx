import { Pencil, Plus, Trash2, Zap } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { NumberInput, ServerPicker } from '../../app/inputs.tsx'
import { useCan } from '../../app/session.tsx'
import { api, type Item, type Result, refresh, useApi } from '../../lib/api.ts'
import { number } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import {
  Badge,
  Button,
  codeText,
  confirm,
  Dialog,
  EmptyState,
  Field,
  Form,
  IconButton,
  Input,
  Load,
  Menu,
  Panel,
  PasswordInput,
  Select,
  Tag,
  Textarea,
  Toggle,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { Group, type Settings } from './system.tsx'

type Model = Item<Result<'/admin/assistant/models'>>
type Rule = { type: 'server' | 'node' | 'image' | 'role'; id: string; model: string | null }
/** Addresses of services that speak the same language. The model is up to the administrator, because they change often. */
const services: [name: string, url: string][] = [
  ['OpenAI', 'https://api.openai.com/v1'],
  ['Anthropic', 'https://api.anthropic.com/v1'],
  ['Google Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  ['Mistral', 'https://api.mistral.ai/v1'],
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ['Ollama', 'http://127.0.0.1:11434/v1'],
]

export function AssistantSettings({ s }: { s: Settings }) {
  const models = useApi('/admin/assistant/models')
  const list = models.data ?? []
  const choice = (none: string) => [
    { value: '', label: none },
    ...list.map((m) => ({ value: m.id, label: m.enabled ? m.name : `${m.name} (${t('off')})` })),
  ]
  return (
    <div className="grid gap-5">
      <Models q={models} />
      <Group
        s={s}
        name="assistant"
        title={t('What it may do')}
        description={t(
          'The assistant works with the rights of the person who writes to it. It never reaches passwords, keys or these settings.',
        )}
      >
        {(g, set) => {
          const pick = (k: string, label: string, none: string, hint?: string) => (
            <Field label={label} hint={hint}>
              <Select
                value={g[k] ?? ''}
                onChange={(e) => set({ [k]: e.target.value || null })}
                options={choice(none)}
              />
            </Field>
          )
          return (
            <>
              <Toggle
                label={t('Assistant is on')}
                hint={!list.some((m) => m.enabled) ? t('It needs at least one model.') : undefined}
                checked={g.enabled}
                onChange={(enabled) => set({ enabled })}
              />
              <Toggle
                label={t('Do at once what people ask for')}
                hint={t(
                  'A second request to the model checks each change. Changes that nobody mentioned wait for a click. Off: every change waits.',
                )}
                checked={g.auto}
                onChange={(auto) => set({ auto })}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('Who can use it')}>
                  <Select
                    value={g.audience}
                    onChange={(e) => set({ audience: e.target.value })}
                    options={[
                      { value: 'everyone', label: t('Everyone') },
                      { value: 'admins', label: t('Only people with an administrator role') },
                    ]}
                  />
                </Field>
                <Field label={t('After a crash')} hint={t('Each server can choose something else.')}>
                  <Select
                    value={g.repair}
                    onChange={(e) => set({ repair: e.target.value })}
                    options={[
                      { value: 'off', label: t('Nothing') },
                      { value: 'suggest', label: t('Find the cause and suggest a repair') },
                      { value: 'fix', label: t('Find the cause and repair it') },
                    ]}
                  />
                </Field>
                {pick('model', t('Model'), t('The first one'))}
                {pick('adminModel', t('Model for administrators'), t('The same'))}
                {pick('repairModel', t('Model for crashes'), t('The same'))}
                {pick(
                  'checkModel',
                  t('Model for the check of changes'),
                  t('The same'),
                  t('A small, fast one is often enough.'),
                )}
              </div>
              <Rules value={g.rules} onChange={(rules) => set({ rules })} models={choice(t('Off'))} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label={t('Messages per person and day')}
                  hint={t('0 means no limit. Administrators have none.')}
                >
                  <NumberInput
                    min={0}
                    value={g.dailyMessages}
                    onChange={(dailyMessages) => set({ dailyMessages })}
                  />
                </Field>
                <Field label={t('Tokens per person and day')} hint={t('0 means no limit.')}>
                  <NumberInput
                    min={0}
                    value={g.dailyTokens}
                    onChange={(dailyTokens) => set({ dailyTokens })}
                  />
                </Field>
                <Field label={t('Repairs per server and day')}>
                  <NumberInput
                    min={1}
                    max={50}
                    value={g.repairsPerDay}
                    onChange={(repairsPerDay) => set({ repairsPerDay })}
                  />
                </Field>
                <Field
                  label={t('Versions per server')}
                  hint={t('How often its changes can be undone. They take storage like backups. 0: never.')}
                >
                  <NumberInput
                    min={0}
                    max={100}
                    value={g.versions}
                    onChange={(versions) => set({ versions })}
                  />
                </Field>
                <Field label={t('Keep chats for')} hint={t('days')}>
                  <NumberInput
                    min={1}
                    max={3650}
                    value={g.keepDays}
                    onChange={(keepDays) => set({ keepDays })}
                  />
                </Field>
              </div>
              <Field
                label={t('What it should know')}
                optional
                hint={t(
                  'For example your rules, prices or how people reach you. Everyone can find out what is here.',
                )}
              >
                <Textarea
                  rows={4}
                  maxLength={10_000}
                  value={g.instructions}
                  onChange={(e) => set({ instructions: e.target.value })}
                />
              </Field>
            </>
          )
        }}
      </Group>
      <Usage />
    </div>
  )
}

function Models({ q }: { q: ReturnType<typeof useApi<'/admin/assistant/models'>> }) {
  const can = useCan()('admin.settings.manage')
  const [edit, setEdit] = useState<Partial<Model> | null>(null)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/assistant', '/assistant')
  })
  const test = useAction(async (m: Model) => {
    const r = await api.post('/admin/assistant/models/{modelId}/test', { path: { modelId: m.id } })
    await refresh('/admin/assistant/models')
    if (!r.ok)
      toast(`${codeText(r.code ?? 'internal', r.params)} ${String(r.params.message ?? '')}`.trim(), {
        bad: true,
      })
    else if (!r.tools)
      toast(t('It answers, but it cannot use tools. The assistant needs a model with tools.'), { bad: true })
    else toast(t('Works. It answered in {s} s.', { s: number(r.ms / 1000, 1) }))
  })
  return (
    <Panel
      flush
      title={t('Models')}
      description={t(
        'Any service with an OpenAI compatible API works, also one on your own computer. What people write and what the assistant reads goes there.',
      )}
      actions={
        can && (
          <Menu
            trigger={<Button icon={<Plus className="size-4" />}>{t('Add')}</Button>}
            items={[
              ...services.map(([name, url]) => ({ label: name, onClick: () => setEdit({ name, url }) })),
              { label: t('Another service'), onClick: () => setEdit({ name: '', url: '' }) },
            ]}
          />
        )
      }
    >
      <Load
        q={q}
        empty={
          q.data &&
          !q.data.length && <EmptyState title={t('No models')} hint={t('Add one to use the assistant.')} />
        }
      >
        <ul className="rows">
          {q.data?.map((m) => (
            <li key={m.id} className="flex items-center gap-4 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2 font-medium">
                  {m.name} <Tag>{m.model}</Tag>
                  {m.lastError && <Badge tone="bad">{t('Last test failed')}</Badge>}
                </span>
                <span className="block truncate text-sm text-dim">{m.lastError ?? m.url}</span>
              </span>
              {can && (
                <>
                  <Button
                    size="sm"
                    busy={test.busy}
                    icon={<Zap className="size-4" />}
                    onClick={() => void test.run(m)}
                  >
                    {t('Test')}
                  </Button>
                  <Toggle
                    label={<span className="sr-only">{t('{name} is on', { name: m.name })}</span>}
                    checked={m.enabled}
                    onChange={(enabled) =>
                      void act.run(() =>
                        api.patch('/admin/assistant/models/{modelId}', {
                          path: { modelId: m.id },
                          body: { enabled },
                        }),
                      )
                    }
                  />
                  <Menu
                    label={t('Actions for {name}', { name: m.name })}
                    items={[
                      { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(m) },
                      {
                        label: t('Delete'),
                        danger: true,
                        icon: <Trash2 />,
                        onClick: async () => {
                          if (
                            await confirm({
                              title: t('Delete {name}?', { name: m.name }),
                              action: t('Delete'),
                              danger: true,
                            })
                          )
                            void act.run(() =>
                              api.delete('/admin/assistant/models/{modelId}', { path: { modelId: m.id } }),
                            )
                        },
                      },
                    ]}
                  />
                </>
              )}
            </li>
          ))}
        </ul>
      </Load>
      {edit && <ModelForm m={edit} onClose={() => setEdit(null)} />}
    </Panel>
  )
}
function ModelForm({ m, onClose }: { m: Partial<Model>; onClose: () => void }) {
  const [f, setF] = useState({
    name: m.name ?? '',
    url: m.url ?? '',
    model: m.model ?? '',
    key: '',
    context: m.context ?? 128_000,
    choice: !!m.choice,
    effort: !!m.effort,
    extra: m.extra && Object.keys(m.extra).length ? JSON.stringify(m.extra) : '',
  })
  const [bad, setBad] = useState(false)
  const set = (x: Partial<typeof f>) => setF({ ...f, ...x })
  const moved = !!m.id && m.hasKey && f.url !== m.url
  return (
    <Dialog open onClose={onClose} title={m.id ? t('Change {name}', { name: m.name! }) : t('Add a model')}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          const { key, extra, ...b } = f
          let more: Record<string, unknown> = {}
          try {
            more = extra.trim() ? JSON.parse(extra) : {}
            if (!more || typeof more !== 'object' || Array.isArray(more)) throw new Error()
          } catch {
            return setBad(true)
          }
          const body = { ...b, extra: more }
          await (m.id
            ? api.patch('/admin/assistant/models/{modelId}', {
                path: { modelId: m.id },
                body: { ...body, ...(key ? { key } : {}) },
              })
            : api.post('/admin/assistant/models', { body: { ...body, key: key || null } }))
          await refresh('/admin/assistant', '/assistant')
          onClose()
        }}
      >
        <Field label={t('Name')} name="name">
          <Input required maxLength={60} value={f.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label={t('Address of the API')} name="url">
          <Input
            type="url"
            required
            placeholder="https://api.example.com/v1"
            value={f.url}
            onChange={(e) => set({ url: e.target.value })}
          />
        </Field>
        <Field
          label={t('Model')}
          name="model"
          hint={t('The name the service uses. It has to support tools, also called function calling.')}
        >
          <Input
            required
            autoComplete="off"
            className="font-mono text-sm"
            value={f.model}
            onChange={(e) => set({ model: e.target.value })}
          />
        </Field>
        <Field
          label={t('API key')}
          name="key"
          optional
          hint={
            moved
              ? t('The address changed, so the key has to be entered again.')
              : m.hasKey
                ? t('Empty keeps the current one.')
                : undefined
          }
        >
          <PasswordInput autoComplete="off" value={f.key} onChange={(e) => set({ key: e.target.value })} />
        </Field>
        <Toggle
          label={t('Everyone can choose it in the chat')}
          hint={t('Administrators always can. Exceptions for a server or role count more.')}
          checked={f.choice}
          onChange={(choice) => set({ choice })}
        />
        <Toggle
          label={t('The effort can be chosen')}
          hint={t('For models that understand “reasoning_effort”. More effort thinks longer and costs more.')}
          checked={f.effort}
          onChange={(effort) => set({ effort })}
        />
        <details>
          <summary className="text-dim">{t('Advanced')}</summary>
          <div className="mt-3 grid gap-4">
            <Field
              label={t('Context in tokens')}
              name="context"
              hint={t('How much the model reads at once. Older results of a long chat are left out.')}
            >
              <NumberInput min={8000} value={f.context} onChange={(context) => set({ context })} />
            </Field>
            <Field
              label={t('More fields for each request')}
              optional
              error={bad ? t('This is not a JSON object.') : undefined}
            >
              <Input
                className="font-mono text-sm"
                placeholder='{"temperature": 0.3}'
                value={f.extra}
                onChange={(e) => {
                  setBad(false)
                  set({ extra: e.target.value })
                }}
              />
            </Field>
          </div>
        </details>
      </Form>
    </Dialog>
  )
}

/** Exceptions: another model or none for a server, node, egg or role. */
function Rules({
  value,
  onChange,
  models,
}: {
  value: Rule[]
  onChange: (v: Rule[]) => void
  models: { value: string; label: string }[]
}) {
  const can = useCan()
  const [add, setAdd] = useState(false)
  const nodes = useApi('/admin/nodes', can('admin.nodes.read') ? {} : null).data ?? []
  const eggs = useApi('/servers/images', {}).data ?? []
  const roles = useApi('/admin/roles', can('admin.roles.read') ? {} : null).data ?? []
  const kinds = { server: t('Server'), node: t('Node'), image: t('Egg'), role: t('Role') }
  const names = (x: Rule['type']): { id: string; name: string }[] =>
    x === 'node' ? nodes : x === 'image' ? eggs : x === 'role' ? roles : []
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h3>{t('Exceptions')}</h3>
          <p className="text-sm text-dim">
            {t(
              'Another model, or no assistant, for a server, node, egg or role. The first one that fits counts. Single servers can also lose it in their features.',
            )}
          </p>
        </div>
        <Button size="sm" onClick={() => setAdd(true)}>
          {t('Add')}
        </Button>
      </div>
      {value.length > 0 && (
        <ul className="rows rounded-lg border">
          {value.map((r, i) => (
            <li key={`${r.type}${r.id}`} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <Tag>{kinds[r.type]}</Tag>
              <span className="min-w-0 flex-1 truncate">
                {r.type === 'server' ? (
                  <ServerName id={r.id} />
                ) : (
                  (names(r.type).find((x) => x.id === r.id)?.name ?? r.id.slice(0, 8))
                )}
              </span>
              <Select
                aria-label={t('Model')}
                className="w-48"
                value={r.model ?? ''}
                onChange={(e) =>
                  onChange(value.map((x, n) => (n === i ? { ...x, model: e.target.value || null } : x)))
                }
                options={models}
              />
              <IconButton
                label={t('Remove')}
                icon={<Trash2 className="size-4" />}
                onClick={() => onChange(value.filter((_, n) => n !== i))}
              />
            </li>
          ))}
        </ul>
      )}
      {add && (
        <AddRule
          kinds={kinds}
          names={names}
          models={models}
          onClose={() => setAdd(false)}
          onAdd={(r) => {
            onChange([...value.filter((x) => x.type !== r.type || x.id !== r.id), r])
            setAdd(false)
          }}
        />
      )}
    </div>
  )
}
const ServerName = ({ id }: { id: string }): ReactNode =>
  useApi('/servers/{serverId}', { path: { serverId: id } }, { retry: false }).data?.name ?? id.slice(0, 8)
function AddRule({
  kinds,
  names,
  models,
  onAdd,
  onClose,
}: {
  kinds: Record<Rule['type'], string>
  names: (x: Rule['type']) => { id: string; name: string }[]
  models: { value: string; label: string }[]
  onAdd: (r: Rule) => void
  onClose: () => void
}) {
  const [type, setType] = useState<Rule['type']>('server')
  const [id, setId] = useState('')
  const [server, setServer] = useState<{ id: string; name: string } | null>(null)
  const [model, setModel] = useState('')
  const on = type === 'server' ? (server?.id ?? '') : id
  return (
    <Dialog open onClose={onClose} title={t('Add an exception')}>
      <Form
        submit={t('Add')}
        cancel={onClose}
        disabled={!on}
        onSubmit={async () => onAdd({ type, id: on, model: model || null })}
      >
        <Field label={t('For')}>
          <Select
            value={type}
            onChange={(e) => {
              setType(e.target.value as Rule['type'])
              setId('')
            }}
            options={Object.entries(kinds).map(([value, label]) => ({ value, label }))}
          />
        </Field>
        <Field label={kinds[type]}>
          {type === 'server' ? (
            <ServerPicker all value={server} onChange={setServer} />
          ) : (
            <Select
              value={id}
              onChange={(e) => setId(e.target.value)}
              options={[
                { value: '', label: t('Choose') },
                ...names(type).map((x) => ({ value: x.id, label: x.name })),
              ]}
            />
          )}
        </Field>
        <Field label={t('Model')}>
          <Select value={model} onChange={(e) => setModel(e.target.value)} options={models} />
        </Field>
      </Form>
    </Dialog>
  )
}
function Usage() {
  const q = useApi('/admin/assistant/usage', { query: { days: 30 } as any })
  const d = q.data
  if (!d?.models.length) return null
  const cell = 'py-1.5 pe-4 text-start font-normal'
  return (
    <Panel title={t('Used in the last 30 days')}>
      <div className="grid gap-6 lg:grid-cols-2">
        <table className="w-full">
          <thead className="text-sm text-dim">
            <tr>
              <th className={cell}>{t('Model')}</th>
              <th className={cell}>{t('Requests')}</th>
              <th className={cell}>{t('Tokens read')}</th>
              <th className={cell}>{t('Tokens written')}</th>
            </tr>
          </thead>
          <tbody>
            {d.models.map((m) => (
              <tr key={m.name} className="border-t">
                <td className={cell}>{m.name}</td>
                <td className={cell}>{number(m.requests)}</td>
                <td className={cell}>{number(m.input)}</td>
                <td className={cell}>{number(m.output)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table className="w-full">
          <thead className="text-sm text-dim">
            <tr>
              <th className={cell}>{t('Person')}</th>
              <th className={cell}>{t('Messages')}</th>
              <th className={cell}>{t('Tokens')}</th>
            </tr>
          </thead>
          <tbody>
            {d.people.map((p) => (
              <tr key={p.id} className="border-t">
                <td className={cell}>{p.username}</td>
                <td className={cell}>{number(p.messages)}</td>
                <td className={cell}>{number(p.tokens)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  )
}

import { Pencil, Send, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api, type Result, refresh, useApi, usePages } from '../lib/api.ts'
import { ago } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import {
  Badge,
  Button,
  Checkbox,
  Code,
  confirm,
  Dialog,
  EmptyState,
  Field,
  Form,
  Input,
  Load,
  Menu,
  More,
  PageHeader,
  Panel,
  Toggle,
  useAction,
} from '../ui/core.tsx'

type Hook = Result<'/admin/webhooks'>['items'][number]
type Path = '/admin/webhooks'
/** The same screens serve the whole panel and a single server. Both APIs have the same shape. */
const at = (server?: string) => ({
  root: (server ? '/servers/{serverId}/webhooks' : '/admin/webhooks') as Path,
  params: { ...(server ? { serverId: server } : {}) } as object,
})
export function Webhooks({ server }: { server?: string }) {
  const { root, params } = at(server)
  const q = useApi(root, { path: params } as {})
  const [edit, setEdit] = useState<Partial<Hook> | null>(null)
  const [log, setLog] = useState<Hook | null>(null)
  const [secret, setSecret] = useState('')
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh(root)
  })
  const add = (
    <Button {...(server ? {} : { variant: 'primary' as const })} onClick={() => setEdit({ events: [] })}>
      {t('Add webhook')}
    </Button>
  )
  const text = t('Tell other programs what happens here. Every request is signed.')
  const list = (
    <Load q={q} empty={q.data && !q.data.items.length && <EmptyState title={t('No webhooks')} />}>
      <ul className="rows">
        {q.data?.items.map((h) => {
          const p = { path: { ...params, webhookId: h.id } }
          return (
            <li key={h.id} className="flex items-center gap-4 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{h.name}</span>
                <span className="block truncate text-sm text-dim">
                  {h.disabledReason ? (
                    <span className="text-bad">
                      {t('Turned off after too many errors: {reason}', { reason: h.disabledReason })}
                    </span>
                  ) : (
                    `${h.url} · ${t('{n, plural, one {# event} other {# events}}', { n: h.events.length })}`
                  )}
                </span>
              </span>
              <Toggle
                label={<span className="sr-only">{t('{name} is on', { name: h.name })}</span>}
                checked={h.enabled}
                onChange={(enabled) =>
                  void act.run(() => api.patch(`${root}/{webhookId}`, { ...p, body: { enabled } }))
                }
              />
              <Button size="sm" onClick={() => setLog(h)}>
                {t('Deliveries')}
              </Button>
              <Menu
                label={t('Actions for {name}', { name: h.name })}
                items={[
                  {
                    icon: <Send />,
                    label: t('Send a test'),
                    onClick: () =>
                      void act.run(async () => {
                        await api.post(`${root}/{webhookId}/test`, p)
                        setLog(h)
                      }),
                  },
                  { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(h) },
                  {
                    label: t('Delete'),
                    danger: true,
                    icon: <Trash2 />,
                    onClick: async () => {
                      if (
                        await confirm({
                          title: t('Delete {name}?', { name: h.name }),
                          body: t('This cannot be undone.'),
                          action: t('Delete'),
                          danger: true,
                        })
                      )
                        void act.run(() => api.delete(`${root}/{webhookId}`, p))
                    },
                  },
                ]}
              />
            </li>
          )
        })}
      </ul>
    </Load>
  )
  return (
    <div>
      {server ? (
        <Panel flush title={t('Webhooks')} description={text} actions={add}>
          {list}
        </Panel>
      ) : (
        <>
          <PageHeader title={t('Webhooks')} description={text} actions={add} />
          <div className="panel">{list}</div>
        </>
      )}
      {edit && (
        <HookForm
          h={edit}
          {...(server ? { server } : {})}
          events={q.data?.events ?? []}
          onClose={() => setEdit(null)}
          onSecret={setSecret}
        />
      )}
      {log && <Deliveries h={log} {...(server ? { server } : {})} onClose={() => setLog(null)} />}
      {secret && (
        <Dialog open onClose={() => setSecret('')} title={t('Signing secret')}>
          <p className="mb-3">
            {t('Your program needs it to check the header Airlink-Signature. It is shown only once.')}
          </p>
          <Code>{secret}</Code>
        </Dialog>
      )}
    </div>
  )
}
function HookForm({
  h,
  server,
  events,
  onClose,
  onSecret,
}: {
  h: Partial<Hook>
  server?: string
  events: string[]
  onClose: () => void
  onSecret: (s: string) => void
}) {
  const { root, params } = at(server)
  const [f, setF] = useState({ name: h.name ?? '', url: h.url ?? '', events: h.events ?? [] })
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={h.id ? t('Change {name}', { name: h.name! }) : t('Add webhook')}
    >
      <Form
        submit={t('Save')}
        cancel={onClose}
        disabled={!f.events.length}
        onSubmit={async () => {
          const body = f as any
          if (h.id) await api.patch(`${root}/{webhookId}`, { path: { ...params, webhookId: h.id }, body })
          else onSecret((await api.post(root, { path: params, body } as { body: typeof body })).secret)
          await refresh(root)
          onClose()
        }}
      >
        <Field label={t('Name')} name="name">
          <Input required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label={t('Address')} name="url">
          <Input
            type="url"
            required
            placeholder="https://"
            value={f.url}
            onChange={(e) => setF({ ...f, url: e.target.value })}
          />
        </Field>
        <fieldset>
          <legend className="mb-2 flex w-full justify-between font-medium">
            {t('Events')}
            <button
              type="button"
              className="link text-sm font-normal"
              onClick={() => setF({ ...f, events: f.events.length === events.length ? [] : events })}
            >
              {f.events.length === events.length ? t('None') : t('All')}
            </button>
          </legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {events.map((e) => (
              <Checkbox
                key={e}
                label={<code className="font-mono text-sm">{e}</code>}
                checked={f.events.includes(e)}
                onChange={(x) =>
                  setF({
                    ...f,
                    events: x.target.checked ? [...f.events, e] : f.events.filter((y) => y !== e),
                  })
                }
              />
            ))}
          </div>
        </fieldset>
      </Form>
    </Dialog>
  )
}
function Deliveries({ h, server, onClose }: { h: Hook; server?: string; onClose: () => void }) {
  const { root, params } = at(server)
  const q = usePages(`${root}/{webhookId}/deliveries`, {
    path: { ...params, webhookId: h.id },
    query: { limit: 20 },
  } as any)
  const l = q.items as Result<'/admin/webhooks/{webhookId}/deliveries'>['items']
  const again = useAction(
    async (id: string) => {
      await api.post(`${root}/{webhookId}/deliveries/{deliveryId}/retry`, {
        path: { ...params, webhookId: h.id, deliveryId: id },
      })
      await refresh(`${root}/{webhookId}/deliveries`)
    },
    { done: t('Sent again.') },
  )
  return (
    <Dialog open wide onClose={onClose} title={t('Deliveries of {name}', { name: h.name })}>
      <Load q={q} empty={!l.length && <EmptyState title={t('Nothing sent yet')} />}>
        <ul className="rows rounded-md border">
          {l.map((d) => (
            <li key={d.id} className="px-3 py-2">
              <details>
                <summary className="flex cursor-pointer flex-wrap items-center gap-3">
                  <Badge tone={d.status === 'succeeded' ? 'ok' : d.status === 'failed' ? 'bad' : 'warn'}>
                    {d.status === 'succeeded'
                      ? t('Received')
                      : d.status === 'failed'
                        ? t('Failed')
                        : t('Waiting')}
                  </Badge>
                  <code className="font-mono text-sm">{d.event}</code>
                  <span className="ms-auto text-sm text-dim">{ago(d.createdAt)}</span>
                </summary>
                <div className="mt-2 grid gap-2">
                  <p className="text-sm text-dim">
                    {[
                      d.responseStatus && `HTTP ${d.responseStatus}`,
                      t('{n, plural, one {# attempt} other {# attempts}}', { n: d.attempts }),
                      d.error,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <pre className="max-h-60 overflow-auto rounded border bg-term p-2 font-mono text-xs">
                    {JSON.stringify(d.payload, null, 2)}
                  </pre>
                  {d.responseBody && (
                    <pre className="max-h-40 overflow-auto rounded border bg-term p-2 font-mono text-xs">
                      {d.responseBody}
                    </pre>
                  )}
                  <Button
                    size="sm"
                    className="justify-self-start"
                    busy={again.busy}
                    onClick={() => again.run(d.id)}
                  >
                    {t('Send again')}
                  </Button>
                </div>
              </details>
            </li>
          ))}
        </ul>
        <More q={q} />
      </Load>
    </Dialog>
  )
}

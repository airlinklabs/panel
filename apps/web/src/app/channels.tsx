import { Pencil, Send, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api, refresh, useApi } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import {
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  Field,
  Form,
  Input,
  Load,
  Menu,
  PageHeader,
  Tag,
  Toggle,
  toast,
  useAction,
} from '../ui/core.tsx'
import { kindNames } from './notifications.ts'
import { useMe } from './session.tsx'

const bytesOf = (s: string) =>
  Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
export async function browserPush(name: string, kinds: string[]) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window))
    throw new Error(
      t('This browser does not support push messages. On iPhones, add the panel to the Home Screen first.'),
    )
  if ((await Notification.requestPermission()) !== 'granted')
    throw new Error(t('The browser did not allow notifications.'))
  const { key } = await api.get('/notifications/push-key')
  const w = await navigator.serviceWorker.register(policy ? policy.createScriptURL('/sw.js') : '/sw.js')
  await navigator.serviceWorker.ready
  const sub = await w.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesOf(key) })
  await api.post('/notifications/channels', {
    body: {
      name,
      kinds: kinds as any,
      channel: { kind: 'push', config: { subscription: sub.toJSON() as any } },
    },
  })
}
const policy: any = (globalThis as any).trustedTypes?.createPolicy('airlink', {
  createScriptURL: (x: string) => {
    if (x !== '/sw.js') throw new Error('blocked')
    return x
  },
})
interface Channel {
  id: string
  kind: string
  name: string
  kinds: string[]
  enabled: boolean
  lastError: string | null
}
const channelNames = () =>
  ({ email: t('Email'), push: t('This browser'), discord: 'Discord', webhook: 'Webhook' }) as Record<
    string,
    string
  >
type Base = '/notifications/channels' | '/admin/notification-channels'
const baseOf = (admin?: boolean) =>
  (admin ? '/admin/notification-channels' : '/notifications/channels') as Base & '/notifications/channels'
export function Channels({ admin }: { admin?: boolean }) {
  const base = baseOf(admin)
  const one = `${base}/{channelId}` as '/notifications/channels/{channelId}'
  const q = useApi(base)
  const [edit, setEdit] = useState<Partial<Channel> | null>(null)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh(base)
  })
  const p = (id: string) => ({ path: { channelId: id } })
  return (
    <div>
      <PageHeader
        title={admin ? t('Notifications of the panel') : t('Notifications')}
        description={
          admin
            ? t('For everyone who runs this panel, for example a Discord channel of your team.')
            : t('You always see them in the panel. Channels send them elsewhere too.')
        }
        actions={
          <Menu
            trigger={<Button variant="primary">{t('Add channel')}</Button>}
            items={Object.entries(channelNames())
              .filter(([k]) => !admin || k !== 'push')
              .map(([kind, label]) => ({
                label,
                onClick: () =>
                  setEdit({
                    kind,
                    name: label,
                    kinds: admin
                      ? adminKinds
                      : [
                          'server.crash',
                          'backup.failed',
                          'automation.failed',
                          'automation.message',
                          'ticket.reply',
                          'security',
                        ],
                  }),
              }))}
          />
        }
      />
      <div className="panel">
        <Load
          q={q}
          empty={
            q.data &&
            !q.data.length && (
              <EmptyState
                title={t('No channels')}
                hint={t(
                  'Get an email, a push message or a Discord message when a server crashes or a backup fails.',
                )}
              />
            )
          }
        >
          <ul className="rows">
            {(q.data as Channel[] | undefined)?.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                <span className="min-w-0 flex-1 basis-48">
                  <span className="flex items-center gap-2 font-medium">
                    {c.name}
                    <Tag>{channelNames()[c.kind]}</Tag>
                  </span>
                  <span className="block text-sm text-dim">
                    {c.lastError ? (
                      <span className="text-bad">{c.lastError}</span>
                    ) : (
                      c.kinds.map((k) => t(kindNames[k] ?? k)).join(', ')
                    )}
                  </span>
                </span>
                <Toggle
                  label={<span className="sr-only">{t('{name} is on', { name: c.name })}</span>}
                  checked={c.enabled}
                  disabled={act.busy}
                  onChange={(enabled) =>
                    void act.run(() => api.patch(one, { ...p(c.id), body: { enabled } }))
                  }
                />
                <Menu
                  label={t('Actions for {name}', { name: c.name })}
                  items={[
                    {
                      icon: <Send />,
                      label: t('Send a test'),
                      onClick: () =>
                        void act.run(async () => {
                          await api.post(`${one}/test`, p(c.id))
                          toast(t('Test sent.'))
                        }),
                    },
                    { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(c) },
                    {
                      label: t('Delete'),
                      danger: true,
                      icon: <Trash2 />,
                      onClick: () => void act.run(() => api.delete(one, p(c.id))),
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        </Load>
      </div>
      {edit && <ChannelForm admin={!!admin} c={edit} onClose={() => setEdit(null)} />}
    </div>
  )
}
const adminKinds = [
  'ticket.new',
  'alert.opened',
  'alert.resolved',
  'panel.update',
  'node.update.failed',
  'panel.backup.failed',
  'scan.finding',
]
function ChannelForm({ c, admin, onClose }: { c: Partial<Channel>; admin: boolean; onClose: () => void }) {
  const me = useMe()
  const base = baseOf(admin)
  const [name, setName] = useState(c.name ?? '')
  const [kinds, setKinds] = useState(c.kinds ?? [])
  const [url, setUrl] = useState('')
  const [address, setAddress] = useState('')
  const all = Object.keys(kindNames).filter((k) =>
    admin ? adminKinds.includes(k) : me.adminPermissions.length || !adminKinds.includes(k),
  )
  return (
    <Dialog open wide onClose={onClose} title={c.id ? c.name! : channelNames()[c.kind!]!}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        disabled={!kinds.length}
        onSubmit={async () => {
          if (c.id)
            await api.patch(`${base}/{channelId}`, {
              path: { channelId: c.id },
              body: { name, kinds: kinds as any },
            })
          else if (c.kind === 'push') await browserPush(name, kinds)
          else
            await api.post(base, {
              body: {
                name,
                kinds: kinds as any,
                channel: (c.kind === 'email'
                  ? { kind: 'email', config: address ? { address } : {} }
                  : { kind: c.kind, config: { url } }) as any,
              },
            })
          await refresh(base)
          onClose()
        }}
      >
        <Field label={t('Name')} name="name">
          <Input required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {!c.id && c.kind === 'email' && (
          <Field
            label={t('Address')}
            optional={!admin}
            hint={admin ? undefined : t('Empty uses the address of your account.')}
          >
            <Input
              type="email"
              required={admin}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </Field>
        )}
        {!c.id && (c.kind === 'discord' || c.kind === 'webhook') && (
          <Field
            label={t('Webhook address')}
            hint={
              c.kind === 'discord'
                ? t('In Discord: channel settings, Integrations, Webhooks.')
                : t('Receives a POST request with JSON.')
            }
          >
            <Input
              type="url"
              required
              placeholder={c.kind === 'discord' ? 'https://discord.com/api/webhooks/…' : 'https://'}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </Field>
        )}
        <fieldset>
          <legend className="mb-2 flex w-full items-center justify-between font-medium">
            {t('Tell me about')}
            <button
              type="button"
              className="link text-sm font-normal"
              onClick={() => setKinds(kinds.length === all.length ? [] : all)}
            >
              {kinds.length === all.length ? t('None') : t('All')}
            </button>
          </legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {all.map((k) => (
              <Checkbox
                key={k}
                label={t(kindNames[k]!)}
                checked={kinds.includes(k)}
                onChange={(e) => setKinds(e.target.checked ? [...kinds, k] : kinds.filter((x) => x !== k))}
              />
            ))}
          </div>
        </fieldset>
      </Form>
    </Dialog>
  )
}

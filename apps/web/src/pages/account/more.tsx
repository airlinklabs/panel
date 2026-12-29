import { useParams } from '@tanstack/react-router'
import { Bot, KeyRound, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { ActivityList } from '../../app/activity.tsx'
import { Channels } from '../../app/channels.tsx'
import { Lines } from '../../app/inputs.tsx'
import { JobTable } from '../../app/job-table.tsx'
import { Permissions } from '../../app/permissions.tsx'
import { useCan, useMe } from '../../app/session.tsx'
import { canPop, connectApp } from '../../app/windows.tsx'
import { api, refresh, useApi } from '../../lib/api.ts'
import { ago, date } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import {
  Badge,
  Button,
  Code,
  confirm,
  Dialog,
  EmptyState,
  Field,
  Form,
  IconButton,
  Input,
  Load,
  Note,
  PageHeader,
  Segmented,
  Tag,
  Textarea,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { DateInput } from '../../ui/date.tsx'

export function ApiKeys() {
  const q = useApi('/account/api-keys')
  const [make, setMake] = useState(false)
  const app = useAction(connectApp)
  const act = useAction(async (id: string) => {
    await api.delete('/account/api-keys/{id}', { path: { id } })
    await refresh('/account/api-keys')
  })
  return (
    <div>
      <PageHeader
        title={t('API keys')}
        description={t('For scripts, hosting software and AI clients.')}
        actions={
          <>
            {canPop && !__DEMO__ && (
              <Button busy={app.busy} onClick={() => app.run()}>
                {t('Connect the desktop app')}
              </Button>
            )}
            <Button variant="primary" onClick={() => setMake(true)}>
              {t('Create key')}
            </Button>
          </>
        }
      />
      <div className="panel">
        <Load
          q={q}
          empty={
            q.data &&
            !q.data.length && (
              <EmptyState
                title={t('No API keys')}
                hint={t('A key can only do what you choose, and never more than you.')}
              />
            )
          }
        >
          <ul className="rows">
            {q.data?.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                {k.mcp ? <Bot className="size-4 text-dim" /> : <KeyRound className="size-4 text-dim" />}
                <span className="min-w-0 flex-1 basis-48">
                  <span className="flex items-center gap-2 font-medium">
                    {k.name}
                    {k.mcp && <Tag>MCP</Tag>}
                  </span>
                  <span className="text-sm text-dim">
                    <code className="font-mono">{k.prefix}…</code> ·{' '}
                    {t('{n, plural, one {# right} other {# rights}}', { n: k.scopes.length })}
                    {k.ipAllow.length ? ` · ${k.ipAllow.join(', ')}` : ''}
                  </span>
                </span>
                <span className="text-sm text-dim">
                  {k.lastUsedAt ? t('used {time}', { time: ago(k.lastUsedAt) }) : t('never used')}
                  {k.expiresAt && (
                    <span className="block">
                      {new Date(k.expiresAt) < new Date()
                        ? t('expired')
                        : t('until {date}', { date: date(k.expiresAt) })}
                    </span>
                  )}
                </span>
                <IconButton
                  label={t('Delete {name}', { name: k.name })}
                  icon={<Trash2 className="size-4" />}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: t('Delete {name}?', { name: k.name }),
                        body: t('Programs that use it stop working at once.'),
                        action: t('Delete'),
                        danger: true,
                      })
                    )
                      void act.run(k.id)
                  }}
                />
              </li>
            ))}
          </ul>
        </Load>
      </div>
      <p className="mt-4 text-dim">
        <a className="link" href="/api/docs" target="_blank" rel="noreferrer">
          {t('API reference')}
        </a>
      </p>
      {make && <NewKey onClose={() => setMake(false)} />}
    </div>
  )
}
function NewKey({ onClose }: { onClose: () => void }) {
  const me = useMe()
  const can = useCan()
  const [kind, setKind] = useState<'api' | 'mcp'>('api')
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<string[]>([])
  const [ips, setIps] = useState<string[]>([])
  const [until, setUntil] = useState('')
  const [key, setKey] = useState('')
  const url = `${location.origin}/mcp`
  if (key)
    return (
      <Dialog open wide onClose={onClose} title={t('Your new key')}>
        <div className="grid gap-4">
          <Note kind="warn">{t('Copy it now. It is shown only once.')}</Note>
          <Code>{key}</Code>
          {kind === 'mcp' && (
            <>
              <p>{t('Add this to the configuration of your AI client:')}</p>
              <Code>
                {JSON.stringify(
                  {
                    mcpServers: {
                      airlink: { type: 'http', url, headers: { Authorization: `Bearer ${key}` } },
                    },
                  },
                  null,
                  2,
                )}
              </Code>
              <p className="text-dim">
                {t('Actions that change something wait until you approve them here.')}
              </p>
            </>
          )}
          <Button variant="primary" className="justify-self-end" onClick={onClose}>
            {t('Done')}
          </Button>
        </div>
      </Dialog>
    )
  return (
    <Dialog open wide onClose={onClose} title={t('Create key')}>
      <Form
        submit={t('Create')}
        cancel={onClose}
        disabled={!scopes.length}
        onSubmit={async () => {
          const r = await api.post('/account/api-keys', {
            body: {
              name,
              scopes,
              ipAllow: ips.map((x) => x.trim()).filter(Boolean),
              expiresAt: until ? new Date(`${until}T23:59:59`).toISOString() : null,
              mcp: kind === 'mcp',
            },
          })
          await refresh('/account/api-keys')
          setKey(r.key)
        }}
      >
        <Segmented
          label={t('Used by')}
          value={kind}
          onChange={setKind}
          options={[
            { value: 'api', label: t('Script or program') },
            { value: 'mcp', label: t('AI client (MCP)') },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} name="name">
            <Input autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('Valid until')} optional>
            <DateInput
              min={new Date().toISOString().slice(0, 10)}
              value={until}
              onChange={(v) => setUntil(v)}
            />
          </Field>
        </div>
        <Field
          label={t('Only from these IP addresses')}
          name="ipAllow"
          optional
          hint={t('One address or network per line')}
        >
          <Lines mono rows={2} value={ips} onChange={setIps} />
        </Field>
        <div>
          <p className="mb-2 font-medium">{t('What it may do')}</p>
          <Permissions
            scope={me.adminPermissions.length ? 'both' : 'server'}
            value={scopes}
            onChange={setScopes}
            allowed={(p) => p.startsWith('server.') || can(p)}
          />
        </div>
      </Form>
    </Dialog>
  )
}
export function SshKeys() {
  const q = useApi('/account/ssh-keys')
  const [make, setMake] = useState(false)
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const act = useAction(async (id: string) => {
    await api.delete('/account/ssh-keys/{id}', { path: { id } })
    await refresh('/account/ssh-keys')
  })
  return (
    <div>
      <PageHeader
        title={t('SSH keys')}
        description={t('Connect to your server files with SFTP without a password.')}
        actions={
          <Button variant="primary" onClick={() => setMake(true)}>
            {t('Add key')}
          </Button>
        }
      />
      <div className="panel">
        <Load q={q} empty={q.data && !q.data.length && <EmptyState title={t('No SSH keys')} />}>
          <ul className="rows">
            {q.data?.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center gap-x-4 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{k.name}</span>
                  <code className="block truncate font-mono text-sm text-dim">{k.fingerprint}</code>
                </span>
                <span className="text-sm text-dim">
                  {k.lastUsedAt ? t('used {time}', { time: ago(k.lastUsedAt) }) : t('never used')}
                </span>
                <IconButton
                  label={t('Remove {name}', { name: k.name })}
                  icon={<Trash2 className="size-4" />}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: t('Remove {name}?', { name: k.name }),
                        body: t('You cannot connect with it anymore.'),
                        action: t('Remove'),
                        danger: true,
                      })
                    )
                      void act.run(k.id)
                  }}
                />
              </li>
            ))}
          </ul>
        </Load>
      </div>
      {make && (
        <Dialog open onClose={() => setMake(false)} title={t('Add SSH key')}>
          <Form
            submit={t('Add')}
            cancel={() => setMake(false)}
            onSubmit={async () => {
              await api.post('/account/ssh-keys', { body: { publicKey: key, ...(name ? { name } : {}) } })
              await refresh('/account/ssh-keys')
              setMake(false)
              setKey('')
              setName('')
            }}
          >
            <Field
              label={t('Public key')}
              name="publicKey"
              hint={t('The content of a file such as ~/.ssh/id_ed25519.pub')}
            >
              <Textarea
                autoFocus
                required
                spellCheck={false}
                className="font-mono text-sm"
                placeholder="ssh-ed25519 AAAA…"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </Field>
            <Field label={t('Name')} name="name" optional>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </Form>
        </Dialog>
      )}
    </div>
  )
}

export const NotificationSettings = () => <Channels />
export const MyTasks = () => <JobTable title={t('Tasks')} />
export const MyActivity = () => <ActivityList path="/account/activity" title={t('My activity')} />
export function Approvals() {
  const { approval } = useParams({ strict: false }) as { approval?: string }
  const q = useApi('/account/approvals', {}, { refetchInterval: 10_000 })
  const act = useAction(async (approvalId: string, decision: 'approve' | 'deny') => {
    const r = await api.post('/account/approvals/{approvalId}/{decision}', { path: { approvalId, decision } })
    await refresh('/account/approvals')
    if (decision === 'approve')
      toast(r.message || (r.ok ? t('Done.') : t('It did not work.')), { bad: !r.ok })
  })
  const l = [...(q.data ?? [])].sort((a, b) => Number(b.id === approval) - Number(a.id === approval))
  const names: Record<string, [string, 'ok' | 'bad' | 'off' | 'info']> = {
    denied: [t('Denied'), 'off'],
    approved: [t('Approved'), 'ok'],
    running: [t('Running'), 'info'],
    expired: [t('Expired'), 'off'],
  }
  return (
    <div>
      <PageHeader
        title={t('Approvals')}
        description={t('AI clients wait here before they change something.')}
      />
      <Load
        q={q}
        empty={
          q.data &&
          !l.length && (
            <div className="panel">
              <EmptyState
                title={t('Nothing is waiting')}
                hint={t('Actions of an MCP client that change something appear here.')}
              />
            </div>
          )
        }
      >
        <div className="grid gap-3">
          {l.map((a) => {
            const waiting = a.status === 'waiting'
            return (
              <section key={a.id} className="panel grid gap-3 p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="flex-1">{a.title}</h2>
                  <span className="text-sm text-dim">{ago(a.createdAt)}</span>
                  {!waiting && (
                    <Badge tone={names[a.status]?.[1] ?? 'off'}>{names[a.status]?.[0] ?? a.status}</Badge>
                  )}
                </div>
                {Object.keys(a.names).length > 0 && (
                  <p className="font-medium">{Object.values(a.names).join(' · ')}</p>
                )}
                <Code>{JSON.stringify(a.input, null, 2)}</Code>
                {waiting && (
                  <div className="flex justify-end gap-2">
                    <Button busy={act.busy} onClick={() => act.run(a.id, 'deny')}>
                      {t('Deny')}
                    </Button>
                    <Button variant="primary" busy={act.busy} onClick={() => act.run(a.id, 'approve')}>
                      {t('Approve')}
                    </Button>
                  </div>
                )}
              </section>
            )
          })}
        </div>
      </Load>
    </div>
  )
}

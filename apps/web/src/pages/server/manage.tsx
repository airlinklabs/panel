import { Navigate, useNavigate } from '@tanstack/react-router'
import { ArrowDown, ArrowUp, Globe, Plus, ScrollText, Settings, Shield, Star, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { ActivityList } from '../../app/activity.tsx'
import { useAssistant } from '../../app/ask.tsx'
import { Avatar } from '../../app/avatar.tsx'
import {
  Lines,
  NumberInput,
  TrafficNote,
  TrafficUse,
  type Variable,
  VariableField,
} from '../../app/inputs.tsx'
import { JobStatus, showJob } from '../../app/jobs.tsx'
import { Permissions } from '../../app/permissions.tsx'
import { PluginPage, PluginTab, Slot, usePluginPlace } from '../../app/plugins.tsx'
import { isOn, power } from '../../app/servers.tsx'
import { useLook, useMe } from '../../app/session.tsx'
import { SftpInfo } from '../../app/sftp.tsx'
import { Webhooks } from '../../app/webhooks.tsx'
import { api, type Result, refresh, useApi, usePages } from '../../lib/api.ts'
import { ago, dateTime } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { refreshSoon, useLive } from '../../lib/live.ts'
import {
  Badge,
  Button,
  Cards,
  Checkbox,
  Code,
  CopyButton,
  confirm,
  Definition,
  Dialog,
  EmptyState,
  Field,
  Form,
  IconButton,
  Input,
  LinkButton,
  Load,
  Menu,
  More,
  PageHeader,
  Panel,
  Segmented,
  Select,
  Sensitive,
  Tag,
  Textarea,
  Toggle,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { DateInput } from '../../ui/date.tsx'
import { at, useServer } from './context.tsx'
import { SiteSettings } from './site.tsx'

/** Changes that a running server only sees after a restart. */
const restartHint = (s: { id: string; status: string; can: (p: string) => boolean }) =>
  toast(
    t('Saved. It applies after a restart.'),
    isOn(s.status) && s.can('server.power.restart')
      ? { action: { label: t('Restart now'), run: () => void power(s.id, 'restart') } }
      : {},
  )

export function Startup() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/startup', at(s))
  return (
    <>
      <PageHeader title={t('Startup')} description={t('What runs when you press start.')} />
      <Load q={q}>
        {q.data && (
          <StartupForm
            key={JSON.stringify(q.data.variables.map((v) => v.value)) + q.data.command + q.data.dockerImage}
            d={q.data}
          />
        )}
      </Load>
    </>
  )
}
function StartupForm({ d }: { d: Result<'/servers/{serverId}/startup'> }) {
  const s = useServer()
  const [vars, setVars] = useState<Record<string, string>>({})
  const [image, setImage] = useState(d.dockerImage)
  const [command, setCommand] = useState(d.command)
  const [preview, setPreview] = useState(d.preview)
  const write = s.can('server.startup.update')
  const dirty =
    Object.entries(vars).some(([k, v]) => d.variables.find((x) => x.key === k)?.value !== v) ||
    image !== d.dockerImage ||
    command !== d.command
  useEffect(() => {
    if (!dirty) return setPreview(d.preview)
    const x = setTimeout(
      () =>
        void api
          .post('/servers/{serverId}/startup/preview', {
            ...at(s),
            body: { ...(d.commandEditable ? { command } : {}), variables: vars },
          })
          .then(
            (r) => setPreview(r.preview),
            () => {},
          ),
      400,
    )
    return () => clearTimeout(x)
  }, [vars, command])
  const images = d.images.some((i) => i.ref === d.dockerImage)
    ? d.images
    : [{ name: d.dockerImage, ref: d.dockerImage }, ...d.images]
  return (
    <Form
      className=""
      submit={write ? t('Save') : undefined}
      disabled={!dirty}
      onSubmit={async () => {
        const changed = Object.fromEntries(
          Object.entries(vars).filter(([k, v]) => d.variables.find((x) => x.key === k)?.value !== v),
        )
        await api.patch('/servers/{serverId}/startup', {
          ...at(s),
          body: {
            variables: changed,
            ...(image !== d.dockerImage ? { dockerImage: image } : {}),
            ...(d.commandEditable && command !== d.command ? { command } : {}),
          },
        })
        await refresh('/servers/{serverId}')
        restartHint(s)
      }}
    >
      <Panel title={t('Start command')}>
        <div className="grid gap-4">
          {d.commandEditable && (
            <Field
              label={t('Command')}
              name="command"
              hint={
                command !== d.defaultCommand && (
                  <button type="button" className="link" onClick={() => setCommand(d.defaultCommand)}>
                    {t('Use the command of the egg')}
                  </button>
                )
              }
            >
              <Textarea
                rows={3}
                disabled={!write}
                spellCheck={false}
                className="font-mono text-sm"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
              />
            </Field>
          )}
          <div>
            <p className="mb-1 text-sm text-dim">{t('This is what runs')}</p>
            <Code>{preview}</Code>
          </div>
          <Field label={t('Runtime')} hint={t('For Minecraft, this chooses the Java version.')}>
            <Select
              disabled={!write}
              value={image}
              onChange={(e) => setImage(e.target.value)}
              options={images.map((i) => ({ value: i.ref, label: i.name }))}
            />
          </Field>
        </div>
      </Panel>
      {d.variables.length > 0 && (
        <Panel title={t('Settings of {name}', { name: s.image.name })}>
          <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
            {d.variables.map((v) => (
              <VariableField
                key={v.key}
                v={v as Variable}
                value={vars[v.key] ?? v.value}
                disabled={!write || !v.editable}
                onChange={(x) => setVars({ ...vars, [v.key]: x })}
              />
            ))}
          </div>
        </Panel>
      )}
    </Form>
  )
}

export function NetworkPage() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/network', at(s))
  const names = useApi('/servers/{serverId}/subdomains', at(s))
  const manage = s.can('server.network.manage')
  const [note, setNote] = useState<{ id: string; notes: string } | null>(null)
  const [claim, setClaim] = useState(false)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/servers/{serverId}')
  })
  const p = (id: string) => ({ path: { serverId: s.id, allocationId: id } })
  const d = q.data
  const n = names.data
  return (
    <div className="grid gap-5">
      <PageHeader title={t('Network')} />
      <TrafficNote use={s.traffic} limit={s.limits.traffic} />
      <Panel title={t('Usage')}>
        <TrafficUse use={s.traffic} limit={s.limits.traffic} />
      </Panel>
      <Panel
        flush
        title={t('Ports')}
        description={
          d &&
          t('{used} of {limit} used. Each port works with TCP and UDP.', {
            used: d.allocations.length,
            limit: Math.max(d.limit, d.allocations.length),
          })
        }
        actions={
          manage && (
            <Button
              busy={act.busy}
              disabled={!d || d.allocations.length >= d.limit}
              onClick={() =>
                act.run(async () => {
                  const a = await api.post('/servers/{serverId}/network', { ...at(s), body: {} })
                  toast(t('Port {port} is yours after a restart.', { port: String(a.port) }))
                })
              }
            >
              {t('Add port')}
            </Button>
          )
        }
      >
        <Load q={q}>
          <ul className="rows">
            {d?.allocations.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                <span className="font-mono">
                  <Sensitive copyable>{`${a.host}:${a.port}`}</Sensitive>
                </span>
                {a.primary && <Tag>{t('main port')}</Tag>}
                <span className="min-w-0 flex-1 truncate text-dim">{a.notes}</span>
                {manage && (
                  <Menu
                    label={t('Actions for {name}', { name: String(a.port) })}
                    items={[
                      {
                        icon: <ScrollText />,
                        label: t('Note'),
                        onClick: () => setNote({ id: a.id, notes: a.notes }),
                      },
                      !a.primary && {
                        label: t('Make it the main port'),
                        icon: <Star />,
                        onClick: () =>
                          void act.run(async () => {
                            await api.patch('/servers/{serverId}/network/{allocationId}', {
                              ...p(a.id),
                              body: { primary: true },
                            })
                            restartHint(s)
                          }),
                      },
                      !a.primary && {
                        label: t('Give up'),
                        icon: <Trash2 />,
                        danger: true,
                        onClick: async () => {
                          if (
                            await confirm({
                              title: t('Give up port {port}?', { port: String(a.port) }),
                              body: t('Someone else may get it, so you might not get the same port back.'),
                              action: t('Give up'),
                              danger: true,
                            })
                          )
                            void act.run(() =>
                              api.delete('/servers/{serverId}/network/{allocationId}', p(a.id)),
                            )
                        },
                      },
                    ]}
                  />
                )}
              </li>
            ))}
          </ul>
        </Load>
      </Panel>
      {n && (n.domains.length > 0 || n.items.length > 0) && (
        <Panel
          flush
          title={t('Names')}
          description={
            n.limit
              ? t('{used} of {limit} used. Players can use a name instead of an address.', {
                  used: n.items.length,
                  limit: n.limit,
                })
              : t('Names are turned off for this server.')
          }
          actions={
            manage &&
            n.domains.length > 0 && (
              <Button disabled={n.items.length >= n.limit} onClick={() => setClaim(true)}>
                {t('Add name')}
              </Button>
            )
          }
        >
          {n.items.length > 0 ? (
            <ul className="rows">
              {n.items.map((x) => (
                <li key={x.id} className="flex items-center gap-3 px-4 py-2.5">
                  <Globe className="size-4 text-dim" />
                  <span className="min-w-0 flex-1">
                    {x.url ? (
                      <a className="link" href={x.url} target="_blank" rel="noreferrer">
                        {x.host}
                      </a>
                    ) : (
                      x.host
                    )}
                    {x.port && <span className="text-dim"> → {x.port}</span>}
                  </span>
                  <CopyButton text={x.url ?? x.host} />
                  {manage && (
                    <IconButton
                      size="sm"
                      label={t('Give up {name}', { name: x.host })}
                      icon={<Trash2 className="size-4" />}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: t('Give up {name}?', { name: x.host }),
                            body: t('Players can no longer connect with it.'),
                            action: t('Give up'),
                            danger: true,
                          })
                        )
                          void act.run(() =>
                            api.delete('/servers/{serverId}/subdomains/{subdomainId}', {
                              path: { serverId: s.id, subdomainId: x.id },
                            }),
                          )
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-4 text-dim">{t('No names yet')}</p>
          )}
        </Panel>
      )}
      <Firewall />
      {note && (
        <Dialog open onClose={() => setNote(null)} title={t('Note')}>
          <Form
            submit={t('Save')}
            cancel={() => setNote(null)}
            onSubmit={async () => {
              await api.patch('/servers/{serverId}/network/{allocationId}', {
                ...p(note.id),
                body: { notes: note.notes },
              })
              await refresh('/servers/{serverId}/network')
              setNote(null)
            }}
          >
            <Field label={t('What is this port for?')} name="notes">
              <Input
                autoFocus
                value={note.notes}
                onChange={(e) => setNote({ ...note, notes: e.target.value })}
              />
            </Field>
          </Form>
        </Dialog>
      )}
      {claim && n && d && <Claim domains={n.domains} ports={d.allocations} onClose={() => setClaim(false)} />}
    </div>
  )
}
function Claim({
  domains,
  ports,
  onClose,
}: {
  domains: { id: string; name: string }[]
  ports: { id: string; port: number; primary: boolean }[]
  onClose: () => void
}) {
  const s = useServer()
  const [name, setName] = useState('')
  const [domain, setDomain] = useState(domains[0]!.id)
  const [kind, setKind] = useState<'game' | 'web'>('game')
  const [port, setPort] = useState(ports.find((p) => p.primary)?.id ?? '')
  const [web, setWeb] = useState(8080)
  return (
    <Dialog open onClose={onClose} title={t('Add name')}>
      <Form
        submit={t('Add')}
        cancel={onClose}
        onSubmit={async () => {
          await api.post('/servers/{serverId}/subdomains', {
            ...at(s),
            body: {
              name,
              domainId: domain,
              kind,
              ...(kind === 'game' ? { allocationId: port } : { webPort: web }),
            },
          })
          await refresh('/servers/{serverId}/subdomains')
          toast(t('It can take a few minutes until the name works everywhere.'))
          onClose()
        }}
      >
        <Segmented
          label={t('What for')}
          value={kind}
          onChange={setKind}
          options={[
            { value: 'game', label: t('Players') },
            { value: 'web', label: t('Website or live map') },
          ]}
        />
        <Field label={t('Name')} name="name">
          <span className="flex items-center gap-2">
            <Input
              autoFocus
              required
              value={name}
              pattern="[a-z0-9]([a-z0-9\-]*[a-z0-9])?"
              onChange={(e) => setName(e.target.value.toLowerCase())}
            />
            <span className="flex-none text-dim">.</span>
            <Select
              aria-label={t('Domain')}
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              options={domains.map((d) => ({ value: d.id, label: d.name }))}
            />
          </span>
        </Field>
        {kind === 'game' ? (
          <Field label={t('Port')}>
            <Select
              value={port}
              onChange={(e) => setPort(e.target.value)}
              options={ports.map((p) => ({ value: p.id, label: String(p.port) }))}
            />
          </Field>
        ) : (
          <Field
            label={t('Port of the web server')}
            hint={t('It only needs to be open inside the server. Airlink adds HTTPS.')}
          >
            <NumberInput min={1} max={65535} required value={web} onChange={setWeb} />
          </Field>
        )}
      </Form>
    </Dialog>
  )
}
type Rule = Result<'/servers/{serverId}/firewall'>[number]
function Firewall() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/firewall', at(s))
  const [rules, setRules] = useState<Rule[] | null>(null)
  const l = rules ?? q.data ?? []
  const manage = s.can('server.network.manage')
  const put = (i: number, p: Partial<Rule>) => setRules(l.map((r, k) => (k === i ? { ...r, ...p } : r)))
  const swap = (i: number, d: number) => {
    const n = [...l]
    const [x] = n.splice(i, 1)
    n.splice(i + d, 0, x!)
    setRules(n)
  }
  return (
    <Panel
      title={t('Firewall')}
      description={t(
        'Rules are checked from top to bottom, and the first match counts. Without a match, everyone may connect.',
      )}
      actions={
        manage && (
          <Button
            icon={<Plus className="size-4" />}
            onClick={() =>
              setRules([...l, { action: 'deny', cidr: '', port: null, protocol: 'any', note: '' }])
            }
          >
            {t('Add rule')}
          </Button>
        )
      }
    >
      <Load q={q}>
        {l.length === 0 && !rules ? (
          <p className="text-dim">{t('No rules. Everyone can connect to the ports above.')}</p>
        ) : (
          <Form
            submit={manage ? t('Save') : undefined}
            disabled={!rules}
            {...(rules ? { cancel: () => setRules(null) } : {})}
            onSubmit={async () => {
              await api.put('/servers/{serverId}/firewall', { ...at(s), body: { rules: l } })
              await refresh('/servers/{serverId}/firewall')
              setRules(null)
              toast(t('Saved. The rules are active now.'))
            }}
          >
            <div className="grid gap-2">
              {l.map((r, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label={t('Action')}
                    className="w-28"
                    value={r.action}
                    onChange={(e) => put(i, { action: e.target.value as 'allow' })}
                    options={[
                      { value: 'allow', label: t('Allow') },
                      { value: 'deny', label: t('Block') },
                    ]}
                  />
                  <Input
                    aria-label={t('Address or network')}
                    required
                    className="w-44! font-mono"
                    placeholder="203.0.113.0/24"
                    value={r.cidr}
                    onChange={(e) => put(i, { cidr: e.target.value })}
                  />
                  <Input
                    aria-label={t('Port')}
                    type="number"
                    min={1}
                    max={65535}
                    className="w-28!"
                    placeholder={t('Every port')}
                    value={r.port ?? ''}
                    onChange={(e) => put(i, { port: e.target.value ? Number(e.target.value) : null })}
                  />
                  <Select
                    aria-label={t('Protocol')}
                    className="w-24"
                    value={r.protocol}
                    onChange={(e) => put(i, { protocol: e.target.value as 'any' })}
                    options={[
                      { value: 'any', label: t('Both') },
                      { value: 'tcp', label: 'TCP' },
                      { value: 'udp', label: 'UDP' },
                    ]}
                  />
                  <Input
                    aria-label={t('Note')}
                    placeholder={t('Note')}
                    className="w-40! flex-1"
                    value={r.note}
                    onChange={(e) => put(i, { note: e.target.value })}
                  />
                  <span className="flex">
                    {i > 0 && (
                      <IconButton
                        label={t('Move up')}
                        icon={<ArrowUp className="size-4" />}
                        onClick={() => swap(i, -1)}
                      />
                    )}
                    {i < l.length - 1 && (
                      <IconButton
                        label={t('Move down')}
                        icon={<ArrowDown className="size-4" />}
                        onClick={() => swap(i, 1)}
                      />
                    )}
                    <IconButton
                      label={t('Remove')}
                      icon={<X className="size-4" />}
                      onClick={() => setRules(l.filter((_, k) => k !== i))}
                    />
                  </span>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="link justify-self-start text-sm"
              onClick={() =>
                setRules([
                  ...l,
                  {
                    action: 'deny',
                    cidr: '0.0.0.0/0',
                    port: null,
                    protocol: 'any',
                    note: t('Everyone else'),
                  },
                ])
              }
            >
              {t('Block everyone else')}
            </button>
          </Form>
        )}
      </Load>
    </Panel>
  )
}

export function People() {
  const s = useServer()
  const me = useMe()
  const go = useNavigate()
  const q = useApi('/servers/{serverId}/users', at(s))
  const [edit, setEdit] = useState<{
    id?: string
    name?: string
    permissions: string[]
    expiresAt: string | null
  } | null>(null)
  const manage = s.can('server.users.manage')
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/servers/{serverId}/users')
  })
  const d = q.data
  const until = (x: string | null) => (x ? t('until {date}', { date: dateTime(x) }) : '')
  const mine = d?.users.find((u) => u.userId === me.id)
  return (
    <>
      <PageHeader
        title={t('People')}
        description={t('Give others access without sharing your account.')}
        actions={
          <>
            {mine && (
              <Button
                onClick={async () => {
                  if (
                    await confirm({
                      title: t('Leave this server?'),
                      body: t('Only its owner can give you access again.'),
                      action: t('Leave'),
                      danger: true,
                    })
                  ) {
                    await api.delete('/servers/{serverId}/users/{subuserId}', {
                      path: { serverId: s.id, subuserId: mine.id },
                    })
                    await go({ to: '/' })
                    void refresh('/servers')
                  }
                }}
              >
                {t('Leave')}
              </Button>
            )}
            {manage && (
              <Button
                variant="primary"
                onClick={() =>
                  setEdit({ permissions: d?.presets.viewer ?? ['server.console.read'], expiresAt: null })
                }
              >
                {t('Invite someone')}
              </Button>
            )}
          </>
        }
      />
      <div className="panel">
        <Load
          q={q}
          empty={
            d &&
            !d.users.length &&
            !d.invites.length && (
              <EmptyState title={t('Only {owner} has access', { owner: s.owner.username })} />
            )
          }
        >
          <ul className="rows">
            {d?.users.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2.5 font-medium">
                    <Avatar id={u.userId} /> {u.username}
                  </span>
                  <span className="block text-sm text-dim">
                    <Sensitive>{u.email}</Sensitive>
                  </span>
                </span>
                <span className="text-sm text-dim">
                  {t('{n, plural, one {# right} other {# rights}}', { n: u.permissions.length })}{' '}
                  {until(u.expiresAt)}
                </span>
                {manage && u.userId !== me.id && (
                  <Menu
                    label={t('Actions for {name}', { name: u.username })}
                    items={[
                      {
                        icon: <Shield />,
                        label: t('Change rights'),
                        onClick: () =>
                          setEdit({
                            id: u.id,
                            name: u.username,
                            permissions: u.permissions,
                            expiresAt: u.expiresAt,
                          }),
                      },
                      {
                        label: t('Remove'),
                        danger: true,
                        icon: <Trash2 />,
                        onClick: async () => {
                          if (
                            await confirm({
                              title: t('Remove {name}?', { name: u.username }),
                              body: t('Their access ends at once, also in open windows.'),
                              action: t('Remove'),
                              danger: true,
                            })
                          )
                            void act.run(() =>
                              api.delete('/servers/{serverId}/users/{subuserId}', {
                                path: { serverId: s.id, subuserId: u.id },
                              }),
                            )
                        },
                      },
                    ]}
                  />
                )}
              </li>
            ))}
            {d?.invites.map((i) => (
              <li key={i.id} className="flex items-center gap-4 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <Sensitive>{i.email}</Sensitive>
                </span>
                <Badge tone="warn">{t('Invited')}</Badge>
                {manage && (
                  <Button
                    size="sm"
                    busy={act.busy}
                    onClick={() =>
                      act.run(() =>
                        api.delete('/servers/{serverId}/users/invites/{inviteId}', {
                          path: { serverId: s.id, inviteId: i.id },
                        }),
                      )
                    }
                  >
                    {t('Withdraw')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Load>
      </div>
      {edit && d && <Access start={edit} presets={d.presets} onClose={() => setEdit(null)} />}
    </>
  )
}
function Access({
  start,
  presets,
  onClose,
}: {
  start: { id?: string; name?: string; permissions: string[]; expiresAt: string | null }
  presets: Record<string, string[]>
  onClose: () => void
}) {
  const s = useServer()
  const [email, setEmail] = useState('')
  const [perms, setPerms] = useState(start.permissions)
  const [until, setUntil] = useState(start.expiresAt?.slice(0, 10) ?? '')
  const [link, setLink] = useState<{ link: string; mailed: boolean } | null>(null)
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))
  const preset = Object.entries(presets).find(([, p]) => same(p.filter(s.can), perms))?.[0] ?? 'custom'
  const labels: Record<string, string> = {
    viewer: t('Viewer'),
    operator: t('Operator'),
    moderator: t('Moderator'),
    developer: t('Developer'),
    manager: t('Manager'),
    admin: t('Everything'),
    full: t('Everything'),
  }
  if (link)
    return (
      <Dialog
        open
        onClose={onClose}
        title={t('Invitation created')}
        description={
          link.mailed
            ? t('It was sent by email. You can also pass on this link.')
            : t('Send this link to the person. It works once.')
        }
      >
        <Code>{link.link}</Code>
      </Dialog>
    )
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={start.id ? t('Rights of {name}', { name: start.name! }) : t('Invite someone')}
    >
      <Form
        submit={start.id ? t('Save') : t('Invite')}
        cancel={onClose}
        disabled={!perms.length}
        onSubmit={async () => {
          const expiresAt = until ? new Date(`${until}T23:59:59`).toISOString() : null
          if (start.id) {
            await api.patch('/servers/{serverId}/users/{subuserId}', {
              path: { serverId: s.id, subuserId: start.id },
              body: { permissions: perms, expiresAt },
            })
            onClose()
          } else
            setLink(
              await api.post('/servers/{serverId}/users', {
                ...at(s),
                body: { email, permissions: perms, expiresAt },
              }),
            )
          await refresh('/servers/{serverId}/users')
        }}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          {!start.id && (
            <Field label={t('Email')} name="email" className="sm:col-span-1">
              <Input
                type="email"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
          )}
          <Field label={t('Role')}>
            <Select
              value={preset}
              onChange={(e) => {
                const p = presets[e.target.value]
                if (p) setPerms(p.filter(s.can))
              }}
              options={[
                ...Object.keys(presets).map((k) => ({ value: k, label: labels[k] ?? k })),
                { value: 'custom', label: t('My own choice') },
              ]}
            />
          </Field>
          <Field label={t('Access ends')} optional>
            <DateInput
              min={new Date().toISOString().slice(0, 10)}
              value={until}
              onChange={(v) => setUntil(v)}
            />
          </Field>
        </div>
        <Permissions scope="server" value={perms} onChange={setPerms} allowed={s.can} />
      </Form>
    </Dialog>
  )
}

export function ActivityPage() {
  const s = useServer()
  return (
    <ActivityList
      path="/servers/{serverId}/activity"
      params={{ serverId: s.id }}
      title={t('Activity')}
      download={`/servers/${s.id}/activity/export`}
    />
  )
}

function Git() {
  const s = useServer()
  const q = useApi('/servers/{serverId}/git', at(s))
  const deploys = usePages(
    '/servers/{serverId}/git/deploys',
    q.data?.link ? { ...at(s), query: { limit: 20 } as any } : null,
  )
  const [edit, setEdit] = useState(false)
  const manage = s.can('server.git.manage')
  const l = q.data?.link
  useLive(`server:${s.id}`, (e) => {
    if (e.type === 'job') refreshSoon('/servers/{serverId}/git/deploys')
  })
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/servers/{serverId}/git')
  })
  const deploy = (commit?: string) =>
    act.run(async () => {
      const r = await api.post('/servers/{serverId}/git/deploy', { ...at(s), body: commit ? { commit } : {} })
      showJob(r.jobId)
    })
  return (
    <>
      <Panel
        flush
        title="Git"
        description={t('Copies files from a repository to the server.')}
        actions={
          manage &&
          (l ? (
            <>
              <Button icon={<Settings className="size-4" />} onClick={() => setEdit(true)}>
                {t('Settings')}
              </Button>
              <Button variant="primary" busy={act.busy} onClick={() => deploy()}>
                {t('Deploy now')}
              </Button>
            </>
          ) : (
            <Button onClick={() => setEdit(true)}>{t('Connect repository')}</Button>
          ))
        }
      >
        <Load
          q={q}
          empty={
            q.data &&
            !l && (
              <p className="px-5 py-4 text-dim">
                {t(
                  'Keep configs or your own plugin in Git, and bring changes here with one click or on every push.',
                )}
              </p>
            )
          }
        >
          {l && (
            <>
              <div className="border-b px-5 py-3">
                <Definition
                  items={[
                    [
                      t('Address'),
                      <span key="u" className="font-mono text-sm">
                        {l.url}
                      </span>,
                    ],
                    [t('Branch'), l.branch || t('default')],
                    !!l.subfolder && [t('Only this folder'), l.subfolder],
                    [t('Goes to'), `/${l.target}`],
                    [
                      t('If a file changed on the server'),
                      l.conflict === 'keep' ? t('Keep it') : t('Overwrite it'),
                    ],
                    !!l.hookUrl && [
                      t('Address for push events'),
                      <span key="h" className="flex items-center gap-1">
                        <Sensitive>{l.hookUrl}</Sensitive>
                        <CopyButton text={l.hookUrl} />
                      </span>,
                    ],
                  ]}
                />
              </div>
              <Load
                q={deploys}
                empty={!deploys.items.length && <EmptyState title={t('Nothing deployed yet')} />}
              >
                <ul className="rows">
                  {deploys.items.map((d, i) => (
                    <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">
                          {d.message ?? (d.status === 'failed' ? t('Failed') : '…')}
                        </span>
                        <span className="text-sm text-dim">
                          {d.commit && <code className="font-mono">{d.commit.slice(0, 8)}</code>} {d.author}{' '}
                          {ago(d.createdAt)}
                        </span>
                      </span>
                      <JobStatus job={{ status: d.status as 'queued', phase: '' }} />
                      {d.jobId && (
                        <Button size="sm" onClick={() => showJob(d.jobId!)}>
                          {t('Log')}
                        </Button>
                      )}
                      {manage && i > 0 && d.commit && d.status === 'succeeded' && (
                        <Button
                          size="sm"
                          onClick={async () => {
                            if (
                              await confirm({
                                title: t('Go back to this commit?'),
                                body: d.message ?? '',
                                action: t('Go back'),
                              })
                            )
                              void deploy(d.commit!)
                          }}
                        >
                          {t('Go back')}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                <More q={deploys} />
              </Load>
            </>
          )}
        </Load>
      </Panel>
      {edit && <GitForm l={l ?? null} onClose={() => setEdit(false)} />}
    </>
  )
}
function GitForm({
  l,
  onClose,
}: {
  l: NonNullable<Result<'/servers/{serverId}/git'>['link']> | null
  onClose: () => void
}) {
  const s = useServer()
  const [f, setF] = useState({
    url: l?.url ?? '',
    branch: l?.branch ?? '',
    subfolder: l?.subfolder ?? '',
    target: l?.target ?? '',
    username: l?.username ?? '',
    conflict: l?.conflict ?? ('keep' as const),
    ignore: l?.ignore ?? [],
    restart: l?.restart ?? false,
    backup: l?.backup ?? true,
  })
  const [secret, setSecret] = useState('')
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  return (
    <Dialog open wide onClose={onClose} title={l ? t('Git settings') : t('Connect repository')}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          await api.put('/servers/{serverId}/git', {
            ...at(s),
            body: { ...f, ...(secret ? { secret } : {}) },
          })
          await refresh('/servers/{serverId}/git')
          onClose()
        }}
        footer={
          l && (
            <Button
              variant="danger"
              onClick={async () => {
                if (
                  await confirm({
                    title: t('Disconnect the repository?'),
                    body: t('The files on the server stay.'),
                    action: t('Disconnect'),
                  })
                ) {
                  await api.delete('/servers/{serverId}/git', at(s))
                  await refresh('/servers/{serverId}/git')
                  onClose()
                }
              }}
            >
              {t('Disconnect')}
            </Button>
          )
        }
      >
        <Field
          label={t('Address of the repository')}
          name="url"
          hint={t('Starts with https:// or is an SSH address such as git@github.com:name/project.git.')}
        >
          <Input
            autoFocus
            required
            className="font-mono"
            value={f.url}
            onChange={(e) => set({ url: e.target.value })}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('Branch')} name="branch" optional>
            <Input
              value={f.branch}
              placeholder={t('default')}
              onChange={(e) => set({ branch: e.target.value })}
            />
          </Field>
          <Field label={t('Only this folder')} name="subfolder" optional>
            <Input value={f.subfolder} onChange={(e) => set({ subfolder: e.target.value })} />
          </Field>
          <Field label={t('Goes to')} name="target" optional>
            <Input value={f.target} placeholder="/" onChange={(e) => set({ target: e.target.value })} />
          </Field>
        </div>
        <details open={!!l?.hasSecret}>
          <summary className="text-dim">{t('Private repository')}</summary>
          <div className="mt-3 grid gap-4">
            <Field label={t('Username')} optional hint={t('Leave it empty for GitHub tokens and SSH keys.')}>
              <Input
                value={f.username}
                autoComplete="off"
                onChange={(e) => set({ username: e.target.value })}
              />
            </Field>
            <Field
              label={t('Access token or private SSH key')}
              hint={
                l?.hasSecret
                  ? t('One is saved. Enter a new one to replace it.')
                  : t('Use a token or deploy key that can only read this repository.')
              }
            >
              <Textarea
                rows={3}
                className="font-mono text-sm"
                autoComplete="off"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
            </Field>
          </div>
        </details>
        <Field label={t('If a file changed on the server')}>
          <Select
            value={f.conflict}
            onChange={(e) => set({ conflict: e.target.value as 'keep' })}
            options={[
              { value: 'keep', label: t('Keep the version on the server') },
              { value: 'overwrite', label: t('Use the version from Git') },
            ]}
          />
        </Field>
        <Field
          label={t('Never touch')}
          optional
          hint={t('One pattern per line, for example logs/ or *.zip.')}
        >
          <Lines mono rows={2} value={f.ignore} onChange={(ignore) => set({ ignore })} />
        </Field>
        <Checkbox
          label={t('Create a backup first')}
          checked={f.backup}
          onChange={(e) => set({ backup: e.target.checked })}
        />
        <Checkbox
          label={t('Restart the server afterwards')}
          checked={f.restart}
          onChange={(e) => set({ restart: e.target.checked })}
        />
      </Form>
    </Dialog>
  )
}

export function SettingsPage() {
  const s = useServer()
  const go = useNavigate()
  const [name, setName] = useState(s.name)
  const [description, setDescription] = useState(s.description)
  const [crash, setCrash] = useState(s.crashPolicy)
  const [repair, setRepair] = useState<string>(s.crashRepair ?? '')
  const helper = useAssistant()?.available && s.can('server.assistant.use')
  const first = {
    enabled: !!(s.features as any)?.sleep,
    minutes: Number((s.features as any)?.sleepMinutes ?? 15),
  }
  const [sleep, setSleep] = useState<{ enabled: boolean; minutes: number }>(first)
  const [owner, setOwner] = useState('')
  const [keep, setKeep] = useState(true)
  const [wipe, setWipe] = useState(false)
  // What an administrator has fixed is not a choice, so it is not shown.
  const mounts = useApi('/servers/{serverId}/mounts', at(s)).data?.filter((m) => m.userMountable)
  const mount = useAction(async (id: string, mounted: boolean) => {
    await api.put('/servers/{serverId}/mounts/{mountId}', {
      path: { serverId: s.id, mountId: id },
      body: { mounted },
    })
    await refresh('/servers/{serverId}/mounts')
    restartHint(s)
  })
  const look = useLook()
  // Where only administrators create servers, only they delete them and give them away.
  const mine = s.relation === 'owner' && look.selfService
  const update = s.can('server.settings.update')
  const save = async (body: object) => {
    await api.patch('/servers/{serverId}', { ...at(s), body: body as any })
    await refresh('/servers')
    toast(t('Saved.'))
  }
  return (
    <>
      <PageHeader title={t('Settings')} />
      <Cards>
        {s.site && s.can('server.startup.update') && <SiteSettings />}
        <Panel title={t('General')}>
          <Form
            submit={update ? t('Save') : undefined}
            disabled={name === s.name && description === s.description}
            onSubmit={() => save({ name, description })}
          >
            <Field label={t('Name')} name="name">
              <Input
                required
                maxLength={100}
                disabled={!update}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label={t('Description')} name="description" optional>
              <Input
                disabled={!update}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
          </Form>
        </Panel>
        {s.sftp && (
          <Panel
            title="SFTP"
            description={t('Use a password for this server or an SSH key from your account.')}
          >
            <SftpInfo />
          </Panel>
        )}
        <Panel title={t('After a crash')}>
          <Form
            submit={update ? t('Save') : undefined}
            disabled={
              JSON.stringify(crash) === JSON.stringify(s.crashPolicy) && repair === (s.crashRepair ?? '')
            }
            onSubmit={() => save({ crashPolicy: crash, crashRepair: repair || null })}
          >
            {helper && (
              <Field
                label={t('What the assistant does')}
                hint={
                  repair === 'fix'
                    ? t('It creates a backup first and never deletes worlds or player data.')
                    : undefined
                }
              >
                <Select
                  disabled={!update}
                  value={repair}
                  onChange={(e) => setRepair(e.target.value)}
                  options={[
                    { value: '', label: t('As set for the whole panel') },
                    { value: 'off', label: t('Nothing') },
                    { value: 'suggest', label: t('Find the cause and suggest a repair') },
                    { value: 'fix', label: t('Find the cause and repair it') },
                  ]}
                />
              </Field>
            )}
            <Checkbox
              label={s.site ? t('Restart the website') : t('Restart the server')}
              disabled={!update}
              checked={crash.restart}
              onChange={(e) => setCrash({ ...crash, restart: e.target.checked })}
            />
            {crash.restart && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('At most')} hint={t('restarts')}>
                  <NumberInput
                    min={1}
                    max={20}
                    value={crash.maxRestarts}
                    onChange={(maxRestarts) => setCrash({ ...crash, maxRestarts })}
                  />
                </Field>
                <Field label={t('Within')} hint={t('minutes')}>
                  <NumberInput
                    min={1}
                    max={1440}
                    value={Math.round(crash.windowSeconds / 60)}
                    onChange={(m) => setCrash({ ...crash, windowSeconds: m * 60 })}
                  />
                </Field>
              </div>
            )}
            <Checkbox
              label={t('Also when it stops by itself without an error')}
              disabled={!update}
              checked={crash.cleanExitIsCrash}
              onChange={(e) => setCrash({ ...crash, cleanExitIsCrash: e.target.checked })}
            />
          </Form>
        </Panel>
        {/minecraft/i.test(s.image.name) || s.image.features.includes('eula') ? (
          <Panel
            title={t('Sleep when empty')}
            description={t(
              'The server stops while nobody plays and starts when someone joins. The first player waits until it is ready.',
            )}
          >
            <Form
              submit={update ? t('Save') : undefined}
              disabled={JSON.stringify(sleep) === JSON.stringify(first)}
              onSubmit={() => save({ sleep })}
            >
              <Checkbox
                label={t('Let it sleep')}
                disabled={!update}
                checked={sleep.enabled}
                onChange={(e) => setSleep({ ...sleep, enabled: e.target.checked })}
              />
              {sleep.enabled && (
                <Field label={t('After minutes without players')} className="max-w-60">
                  <NumberInput
                    min={1}
                    max={1440}
                    value={sleep.minutes}
                    onChange={(minutes) => setSleep({ ...sleep, minutes })}
                  />
                </Field>
              )}
            </Form>
          </Panel>
        ) : null}
        {mounts && mounts.length > 0 && (
          <Panel title={t('Shared folders')} flush>
            <ul className="rows">
              {mounts.map((m) => (
                <li key={m.id} className="px-4 py-3">
                  <Toggle
                    checked={m.mounted}
                    disabled={!s.can('server.mounts.manage') || mount.busy}
                    label={
                      <>
                        {m.name} <span className="font-mono text-sm text-dim">{m.target}</span>{' '}
                        {m.readOnly && <Tag>{t('read-only')}</Tag>}
                      </>
                    }
                    hint={m.description}
                    onChange={(v) => void mount.run(m.id, v)}
                  />
                </li>
              ))}
            </ul>
          </Panel>
        )}
        {update && <Webhooks server={s.id} />}
        {s.can('server.git.read') && <Git />}
        <Slot name="server.settings" server={s} />
        {!s.site && s.can('server.settings.reinstall') && (
          <Panel
            title={t('Reinstall')}
            description={t(
              'Runs the installer of the egg again. Worlds and configs normally stay, but some eggs overwrite files, so create a backup first.',
            )}
          >
            <div className="grid gap-3">
              <Checkbox
                label={t('Delete all files first')}
                checked={wipe}
                onChange={(e) => setWipe(e.target.checked)}
              />
              <Button
                className="justify-self-start"
                onClick={async () => {
                  if (
                    await confirm({
                      title: t('Reinstall {name}?', { name: s.name }),
                      body: wipe
                        ? t('The server stops and all its files are deleted. This cannot be undone.')
                        : t('The server stops until the installation is done.'),
                      action: t('Reinstall'),
                      danger: true,
                      ...(wipe ? { typed: s.name } : {}),
                    })
                  ) {
                    const r = await api
                      .post('/servers/{serverId}/reinstall', { ...at(s), body: { wipe } })
                      .catch((e) => {
                        toast(String(e.message), { bad: true })
                        return null
                      })
                    if (r) {
                      await refresh('/servers/{serverId}')
                      showJob(r.jobId)
                    }
                  }
                }}
              >
                {t('Reinstall')}
              </Button>
            </div>
          </Panel>
        )}
        {mine && (
          <Panel title={t('Give it to someone else')} description={t('The new owner has full control.')}>
            <Form
              submit={t('Transfer')}
              danger
              disabled={!owner}
              onSubmit={async () => {
                if (
                  !(await confirm({
                    title: t('Give {name} to {owner}?', { name: s.name, owner }),
                    body: keep ? t('You keep access as an invited person.') : t('You lose access to it.'),
                    action: t('Transfer'),
                    danger: true,
                    typed: s.name,
                  }))
                )
                  return
                await api.post('/servers/{serverId}/transfer-ownership', {
                  ...at(s),
                  body: { username: owner, keepAccess: keep },
                })
                await refresh('/servers')
                void go({ to: '/' })
              }}
            >
              <Field label={t('Username')} name="username">
                <Input value={owner} onChange={(e) => setOwner(e.target.value)} />
              </Field>
              <Checkbox
                label={t('Keep my access')}
                checked={keep}
                onChange={(e) => setKeep(e.target.checked)}
              />
            </Form>
          </Panel>
        )}
        {mine && (
          <Panel
            title={s.site ? t('Delete website') : t('Delete server')}
            description={t(
              'It stops at once. You can restore it for a while, then its files and databases are gone. Backups are deleted with it.',
            )}
          >
            <Button
              variant="danger"
              onClick={async () => {
                if (
                  await confirm({
                    title: t('Delete {name}?', { name: s.name }),
                    body: s.site
                      ? t('Nobody can open it any more, and its domains are free again later.')
                      : t('The server stops and disappears for everyone.'),
                    action: t('Delete'),
                    danger: true,
                    typed: s.name,
                  })
                ) {
                  try {
                    await api.delete('/servers/{serverId}', at(s))
                    await go({ to: '/' })
                    void refresh('/servers', '/deleted-servers')
                  } catch (e) {
                    toast(String((e as Error).message), { bad: true })
                  }
                }
              }}
            >
              {s.site ? t('Delete website') : t('Delete server')}
            </Button>
          </Panel>
        )}
      </Cards>
    </>
  )
}
export function PluginView() {
  const { at, area, to } = usePluginPlace()
  if (to) return <Navigate to={to} search hash replace />
  if (!at)
    return (
      <EmptyState
        title={t('Page not found')}
        hint={t('Check the address, or go back to your servers.')}
        action={<LinkButton to="/">{t('Servers')}</LinkButton>}
      />
    )
  return area === 'server' ? (
    <ServerPlugin plugin={at.plugin.id} page={at.page} />
  ) : (
    <PluginPage plugin={at.plugin.id} page={at.page!} />
  )
}
function ServerPlugin({ plugin, page }: { plugin: string; page: string | undefined }) {
  const s = useServer()
  return page ? (
    <PluginPage plugin={plugin} page={page} server={s} />
  ) : (
    <PluginTab plugin={plugin} server={s} />
  )
}

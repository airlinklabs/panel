import { Copy, Eye, EyeOff } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { api } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import {
  Button,
  Code,
  copy,
  Definition,
  Dialog,
  Field,
  Form,
  IconButton,
  Input,
  Note,
  Panel,
  PasswordInput,
  Sensitive,
  toast,
  useAction,
} from '../ui/core.tsx'
import { useMe } from './session.tsx'
import { isPrivate, type VmDetail } from './vm.tsx'

// Without signs that look alike, because people also type it into the console.
const signs = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const random = (length = 20) => {
  let out = ''
  while (out.length < length)
    // Leaving out the rest keeps every sign equally likely.
    for (const b of crypto.getRandomValues(new Uint8Array(length)))
      if (b < 256 - (256 % signs.length) && out.length < length) out += signs[b % signs.length]
  return out
}

/** Address, user and password of a machine. The password is only fetched when somebody asks for it. */
export function VmLogin({ v }: { v: VmDetail }) {
  const me = useMe()
  const [edit, setEdit] = useState(false)
  const [saved, setSaved] = useState(0)
  const forward = v.forwards.find((f) => f.protocol === 'tcp' && f.target === 22)
  // Only addresses that work from outside.
  const open = v.networks.filter((n) => !n.nat && !isPrivate(n.ip))
  const shared = v.sharedIpv4 && !isPrivate(v.sharedIpv4) ? v.sharedIpv4 : null
  const direct = open[0]
  // An IPv4 address or a name that works over IPv4 comes first, so that everybody can sign in.
  const entry = v.ssh && !isPrivate(v.ssh.host) ? v.ssh : null
  const host = entry?.host ?? [v.host, direct?.ip, shared].find((x) => !!x && !isPrivate(x))
  const port = entry ? entry.port : direct ? null : (forward?.port ?? null)
  const l = v.login
  const restart = useAction(() =>
    api.post('/vms/{vmId}/power', { path: { vmId: v.id }, body: { action: 'restart' } }),
  )
  const value = (x: string) => (
    <Sensitive key={x} copyable>
      {x}
    </Sensitive>
  )
  return (
    <Panel
      title={t('Access')}
      actions={
        l &&
        (v.admin || v.owner.id === me.id) && (
          <Button size="sm" onClick={() => setEdit(true)}>
            {t('Change')}
          </Button>
        )
      }
    >
      <Definition
        items={[
          !!entry && [t('Address for SSH'), value(entry.host)],
          !!port && port !== 22 && [t('Port for SSH'), value(String(port))],
          !!shared && [t('Public IPv4'), value(shared)],
          ...open.map((n): [ReactNode, ReactNode] => [n.ip.includes(':') ? 'IPv6' : 'IPv4', value(n.ip)]),
          !!shared &&
            v.forwards.length > 0 && [
              t('Ports on the IPv4'),
              <span key="ports" className="font-mono">
                {v.forwards
                  .map(
                    (f) =>
                      `${f.port}${f.protocol === 'udp' ? '/UDP' : ''}${f.target === 22 && f.protocol === 'tcp' ? ' (SSH)' : f.target === f.port ? '' : ` → ${f.target}`}`,
                  )
                  .join(', ')}
              </span>,
            ],
          !!l && [t('User name'), value(l.username)],
          !!l && [t('Password'), <Password key={`${v.id} ${l.password} ${saved}`} v={v} />],
        ]}
      />
      {!host && (
        <p className="mt-2 text-sm text-dim">
          {t('It has no public address yet. Ask an administrator for one.')}
        </p>
      )}
      {!l && (
        <p className="mt-2 text-sm text-dim">
          {t('This system was installed by hand, so the panel does not know its login.')}
        </p>
      )}
      {l && host && (entry || forward || direct) && (
        <div className="mt-3">
          <Code>{`ssh ${port && port !== 22 ? `-p ${port} ` : ''}${l.username}@${host}`}</Code>
        </div>
      )}
      {l?.pending && (
        <div className="mt-3">
          <Note
            kind="warn"
            actions={
              <Button size="sm" busy={restart.busy} onClick={() => void restart.run()}>
                {t('Restart now')}
              </Button>
            }
          >
            {t('The old login works until the machine is restarted here.')}
          </Note>
        </div>
      )}
      {edit && <Change v={v} onSaved={() => setSaved(saved + 1)} onClose={() => setEdit(false)} />}
    </Panel>
  )
}
function Password({ v }: { v: VmDetail }) {
  const [shown, setShown] = useState<string | null>(null)
  const get = async () => {
    const { password } = await api.get('/vms/{vmId}/credentials', { path: { vmId: v.id } })
    return password ?? ''
  }
  const show = useAction(async () => setShown(await get()))
  const take = useAction(async () => copy(shown ?? (await get())))
  // It does not stay on a screen that somebody left.
  useEffect(() => {
    if (shown === null) return
    const hide = setTimeout(() => setShown(null), 60_000)
    return () => clearTimeout(hide)
  }, [shown])
  if (v.login!.password !== 'shown')
    return (
      <span className="text-dim">
        {v.login!.password === 'none'
          ? t('None, only SSH keys')
          : v.login!.password === 'kept'
            ? t('Only the owner can see it')
            : t('Not known. Set a new one to see it here.')}
      </span>
    )
  return (
    <span className="inline-flex max-w-full items-center gap-0.5">
      <span className="min-w-0 font-mono break-all">{shown ?? '••••••••'}</span>
      <IconButton
        size="sm"
        label={shown === null ? t('Show password') : t('Hide password')}
        icon={shown === null ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        disabled={show.busy}
        onClick={() => (shown === null ? void show.run() : setShown(null))}
      />
      <IconButton
        size="sm"
        label={t('Copy password')}
        icon={<Copy className="size-3.5" />}
        disabled={take.busy}
        onClick={() => void take.run()}
      />
    </span>
  )
}
function Change({ v, onSaved, onClose }: { v: VmDetail; onSaved: () => void; onClose: () => void }) {
  const [username, setUsername] = useState(v.login!.username)
  const [password, setPassword] = useState('')
  const renamed = username !== v.login!.username
  return (
    <Dialog open onClose={onClose} title={t('Change login')}>
      <Form
        submit={t('Save')}
        cancel={onClose}
        disabled={!renamed && !password}
        onSubmit={async () => {
          await api.put('/vms/{vmId}/login', {
            path: { vmId: v.id },
            body: { ...(renamed ? { username } : {}), ...(password ? { password } : {}) },
          })
          onSaved()
          toast(v.state === 'offline' ? t('Saved. It is applied at the next start.') : t('Saved.'))
          onClose()
        }}
      >
        <Field
          label={t('User name')}
          name="username"
          hint={t('Small letters, digits, - and _. The files of the user stay.')}
        >
          <Input
            required
            autoComplete="off"
            maxLength={32}
            pattern="[a-z_][a-z0-9_\-]*"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field
          label={t('New password')}
          name="password"
          hint={
            v.login!.password === 'none'
              ? t('At least 10 characters. Empty: sign in only with an SSH key.')
              : t('At least 10 characters. Empty keeps the current one.')
          }
        >
          <PasswordInput
            autoComplete="new-password"
            minLength={10}
            maxLength={200}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <div>
          <Button size="sm" onClick={() => setPassword(random())}>
            {t('Generate password')}
          </Button>
        </div>
      </Form>
    </Dialog>
  )
}

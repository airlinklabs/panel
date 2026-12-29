import { Check, KeyRound, Monitor, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { encode } from 'uqr'
import { Avatar, newPicture } from '../../app/avatar.tsx'
import { Brand } from '../../app/brands.tsx'
import { ImagePick } from '../../app/image-pick.tsx'
import { addPasskey, passkeysPossible } from '../../app/passkey.ts'
import { Slot } from '../../app/plugins.tsx'
import { savePrefs, signOut, useConfig, useMe } from '../../app/session.tsx'
import { api, elevation, refresh, useApi } from '../../lib/api.ts'
import { ago, country, date } from '../../lib/format.ts'
import { languages, t } from '../../lib/i18n.ts'
import { go } from '../../lib/place.ts'
import {
  Badge,
  Button,
  Cards,
  Checkbox,
  Code,
  confirm,
  Dialog,
  Field,
  Form,
  IconButton,
  Input,
  Load,
  Note,
  PageHeader,
  Panel,
  PasswordInput,
  Segmented,
  Select,
  Sensitive,
  Tag,
  toast,
  useAction,
} from '../../ui/core.tsx'

export function Profile() {
  const me = useMe()
  const [name, setName] = useState(me.username)
  const [email, setEmail] = useState(me.email)
  const p = me.preferences
  const look = useAction(savePrefs)
  const patch = useAction(async (b: { locale?: 'en' | 'de'; timezone?: string }) => {
    await api.patch('/account', { body: b })
    await refresh('/account')
  })
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone
  return (
    <>
      <PageHeader title={t('Profile')} />
      <Cards>
        <Panel title={t('Account')}>
          <div className="grid gap-5">
            <Picture id={me.id} />
            <Form
              submit={t('Save')}
              disabled={name === me.username}
              onSubmit={async () => {
                await api.patch('/account', { body: { username: name } })
                await refresh('/account')
                toast(t('Saved.'))
              }}
            >
              <Field label={t('Username')} name="username" hint={t('Also part of your SFTP username.')}>
                <Input required value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
            </Form>
            <Form
              submit={t('Change email')}
              disabled={email === me.email}
              onSubmit={async () => {
                await api.post('/account/email', { body: { email } })
                toast(t('Open the link that was sent to the new address.'))
              }}
            >
              <Field label={t('Email')} name="email">
                <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
            </Form>
          </div>
        </Panel>
        <Panel title={t('Language and time')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Language')}>
              <Select
                value={me.locale}
                disabled={patch.busy}
                onChange={(e) => void patch.run({ locale: e.target.value as 'en' })}
                options={Object.entries(languages).map(([value, label]) => ({ value, label }))}
              />
            </Field>
            <Field
              label={t('Time zone')}
              {...(own !== me.timezone
                ? {
                    hint: (
                      <button
                        type="button"
                        className="link"
                        onClick={() => void patch.run({ timezone: own })}
                      >
                        {t('Use {zone}', { zone: own })}
                      </button>
                    ),
                  }
                : {})}
            >
              <Select
                value={me.timezone}
                disabled={patch.busy}
                onChange={(e) => void patch.run({ timezone: e.target.value })}
              >
                {[...new Set([me.timezone, 'UTC', ...Intl.supportedValuesOf('timeZone')])].map((z) => (
                  <option key={z}>{z}</option>
                ))}
              </Select>
            </Field>
          </div>
        </Panel>
        <Panel title={t('Appearance')}>
          <div className="grid gap-4">
            <Field label={t('Colors')}>
              <Segmented
                label={t('Colors')}
                value={p.colorMode ?? 'system'}
                onChange={(colorMode) => void look.run({ colorMode })}
                options={[
                  { value: 'system', label: t('Like the device') },
                  { value: 'dark', label: t('Dark') },
                  { value: 'light', label: t('Light') },
                ]}
              />
            </Field>
            <Field label={t('Density')}>
              <Segmented
                label={t('Density')}
                value={p.density ?? 'comfortable'}
                onChange={(density) => void look.run({ density })}
                options={[
                  { value: 'comfortable', label: t('Comfortable') },
                  { value: 'compact', label: t('Compact') },
                ]}
              />
            </Field>
            <Field label={t('Sizes')}>
              <Segmented
                label={t('Sizes')}
                value={p.units ?? 'binary'}
                onChange={(units) => void look.run({ units })}
                options={[
                  { value: 'binary', label: 'GiB (1024)' },
                  { value: 'decimal', label: 'GB (1000)' },
                ]}
              />
            </Field>
            <Checkbox
              label={t('Blur addresses and emails until I point at them')}
              hint={t('Useful for streams and screenshots.')}
              checked={!!p.privacyBlur}
              onChange={(e) => void look.run({ privacyBlur: e.target.checked })}
            />
          </div>
        </Panel>
        <Slot name="account.section" />
        <Panel
          title={t('Your data')}
          description={t('Everything the panel stores about you, as a JSON file.')}
        >
          <Button
            onClick={async () => {
              const r = await api.get('/account/export').catch((e) => {
                toast(e.message, { bad: true })
                return null
              })
              if (!r) return
              const a = document.createElement('a')
              a.href = URL.createObjectURL(
                new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }),
              )
              a.download = `airlink-${me.username}.json`
              a.click()
              setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
            }}
          >
            {t('Download')}
          </Button>
        </Panel>
        <Panel title={t('Delete account')} description={t('Delete or give away your servers first.')}>
          <Button
            variant="danger"
            onClick={async () => {
              if (
                await confirm({
                  title: t('Delete your account?'),
                  body: t('Your keys, devices and settings are deleted. This cannot be undone.'),
                  action: t('Delete account'),
                  danger: true,
                  typed: me.username,
                })
              )
                await api
                  .delete('/account', { body: { confirm: me.username } })
                  .then(signOut, (e) => toast(e.message, { bad: true }))
            }}
          >
            {t('Delete account')}
          </Button>
        </Panel>
      </Cards>
    </>
  )
}
function Picture({ id }: { id: string }) {
  return (
    <div className="flex items-center gap-4">
      <ImagePick
        label={t('Change picture')}
        value={null}
        canRemove
        store="none"
        size={[256, 256]}
        className="size-16"
        onChange={async (image) => {
          if (image) await api.put('/account/avatar', { body: { image } })
          else await api.delete('/account/avatar')
          newPicture()
        }}
      >
        <Avatar id={id} className="size-full" />
      </ImagePick>
    </div>
  )
}
const Qr = ({ text }: { text: string }) => {
  const q = encode(text, { border: 2 })
  return (
    <svg
      viewBox={`0 0 ${q.size} ${q.size}`}
      role="img"
      aria-label={t('QR code')}
      className="size-48 rounded-md bg-white"
      shapeRendering="crispEdges"
    >
      <path
        fill="#000"
        d={q.data.flatMap((r, y) => r.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('')}
      />
    </svg>
  )
}
const Codes = ({ codes, onClose }: { codes: string[]; onClose: () => void }) => (
  <Dialog
    open
    onClose={onClose}
    title={t('Your recovery codes')}
    description={t(
      'Each code works once if you lose your device. Keep them in a safe place. They are not shown again.',
    )}
  >
    <div className="grid gap-4">
      <Code>{codes.join('\n')}</Code>
      <Button variant="primary" className="justify-self-end" onClick={onClose}>
        {t('I saved them')}
      </Button>
    </div>
  </Dialog>
)
export function Security() {
  const me = useMe()
  const cfg = useConfig()
  const keys = useApi('/account/passkeys')
  const sessions = useApi('/account/sessions')
  const links = useApi('/account/identities')
  const [totp, setTotp] = useState<{ secret: string; uri: string } | null>(null)
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [old, setOld] = useState('')
  const [next, setNext] = useState('')
  const again = () => refresh('/account')
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await again()
  })
  const remove = (title: string, fn: () => Promise<unknown>) => async () => {
    if (
      await confirm({
        title,
        body: t('You cannot sign in with it anymore.'),
        action: t('Remove'),
        danger: true,
      })
    )
      void act.run(fn)
  }
  return (
    <>
      <PageHeader title={t('Security')} />
      {me.twoFactorRequired && (
        <Note kind="warn" title={t('This panel requires a second factor')}>
          {t('Add a passkey or an authenticator app to continue.')}
        </Note>
      )}
      <Cards>
        <Panel title={t('Password')}>
          <Form
            submit={me.hasPassword ? t('Change password') : t('Set password')}
            disabled={!next}
            onSubmit={async () => {
              await api.post('/account/password', {
                body: { newPassword: next, ...(me.hasPassword ? { currentPassword: old } : {}) },
              })
              setOld('')
              setNext('')
              await again()
              toast(t('Password changed. Other devices were signed out.'))
            }}
          >
            <input type="text" hidden readOnly autoComplete="username" value={me.username} />
            {me.hasPassword && (
              <Field label={t('Current password')} name="currentPassword">
                <PasswordInput
                  required
                  autoComplete="current-password"
                  value={old}
                  onChange={(e) => setOld(e.target.value)}
                />
              </Field>
            )}
            <Field label={t('New password')} name="newPassword" hint={t('At least 12 characters')}>
              <PasswordInput
                required
                minLength={12}
                autoComplete="new-password"
                value={next}
                onChange={(e) => setNext(e.target.value)}
              />
            </Field>
          </Form>
        </Panel>
        <Panel
          title={t('Passkeys')}
          description={t('Sign in with your fingerprint, face or a security key.')}
          flush
          actions={
            <Button
              disabled={!passkeysPossible()}
              busy={act.busy}
              onClick={() =>
                act.run(() =>
                  addPasskey(
                    /iPhone|iPad|Android|Mac|Windows|Linux/.exec(navigator.userAgent)?.[0] ?? t('Passkey'),
                  ),
                )
              }
            >
              {t('Add passkey')}
            </Button>
          }
        >
          <Load q={keys}>
            {keys.data?.length ? (
              <ul className="rows">
                {keys.data.map((k) => (
                  <li key={k.id} className="flex items-center gap-3 px-4 py-2.5">
                    <KeyRound className="size-4 text-dim" />
                    <span className="flex-1">{k.name}</span>
                    <span className="text-sm text-dim">
                      {k.lastUsedAt ? t('used {time}', { time: ago(k.lastUsedAt) }) : t('never used')}
                    </span>
                    <IconButton
                      label={t('Remove {name}', { name: k.name })}
                      icon={<Trash2 className="size-4" />}
                      onClick={remove(t('Remove {name}?', { name: k.name }), () =>
                        api.delete('/account/passkeys/{id}', { path: { id: k.id } }),
                      )}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-4 text-dim">
                {passkeysPossible() ? t('No passkeys yet') : t('Passkeys need HTTPS and a domain name.')}
              </p>
            )}
          </Load>
        </Panel>
        <Panel
          title={t('Authenticator app')}
          description={t('Asks for a code from your phone after the password.')}
          actions={
            me.totp ? (
              <Button
                busy={act.busy}
                onClick={async () => {
                  if (
                    await confirm({
                      title: t('Turn off the authenticator app?'),
                      body: t('Your account is then only as safe as your password.'),
                      action: t('Turn off'),
                      danger: true,
                    })
                  )
                    void act.run(() => api.delete('/account/totp'))
                }}
              >
                {t('Turn off')}
              </Button>
            ) : (
              <Button
                busy={act.busy}
                onClick={() => act.run(async () => setTotp(await api.post('/account/totp')))}
              >
                {t('Set up')}
              </Button>
            )
          }
        >
          {me.totp && (
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5 text-ok">
                <Check className="size-4" />
                {t('On')}
              </span>
              <span className="flex-1 text-dim">
                {t('{n, plural, one {# recovery code} other {# recovery codes}} left', {
                  n: me.recoveryCodesLeft,
                })}
              </span>
              <Button
                size="sm"
                onClick={() =>
                  act.run(async () => setCodes((await api.post('/account/recovery-codes')).recoveryCodes))
                }
              >
                {t('New recovery codes')}
              </Button>
            </div>
          )}
        </Panel>
        {(cfg.providers.length > 0 || !!links.data?.length) && (
          <Panel title={t('Connected accounts')} flush>
            <ul className="rows">
              {cfg.providers.map((p) => {
                const l = links.data?.find((x) => x.slug === p.slug)
                return (
                  <li key={p.slug} className="flex items-center gap-3 px-4 py-2.5">
                    <Brand kind={p.kind} className="size-5" />
                    <span className="flex-1">
                      {p.name} {l && <span className="text-dim">{l.label}</span>}
                    </span>
                    {l ? (
                      <Button
                        size="sm"
                        onClick={remove(t('Disconnect {name}?', { name: p.name }), () =>
                          api.delete('/account/identities/{id}', { path: { id: l.id } }),
                        )}
                      >
                        {t('Disconnect')}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        onClick={async () => {
                          if (me.elevated || (await elevation.ask()))
                            go(`/api/v1/auth/oidc/${p.slug}/start?link=true`)
                        }}
                      >
                        {t('Connect')}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          </Panel>
        )}
        <Panel
          title={t('Devices')}
          flush
          actions={
            (sessions.data?.length ?? 0) > 1 && (
              <Button busy={act.busy} onClick={() => act.run(() => api.delete('/account/sessions'))}>
                {t('Sign out all others')}
              </Button>
            )
          }
        >
          <Load q={sessions}>
            <ul className="rows">
              {sessions.data?.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                  <Monitor className="size-4 text-dim" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      {x.device}
                      {x.current && <Badge tone="ok">{t('This device')}</Badge>}
                      {x.impersonation && <Tag>{t('administrator')}</Tag>}
                    </span>
                    <span className="text-sm text-dim">
                      {x.location && country(x.location)} {x.ip && <Sensitive>{x.ip}</Sensitive>}{' '}
                      {ago(x.lastUsedAt)}, {t('since {date}', { date: date(x.createdAt) })}
                    </span>
                  </span>
                  {!x.current && (
                    <Button
                      size="sm"
                      busy={act.busy}
                      onClick={() =>
                        act.run(() => api.delete('/account/sessions/{id}', { path: { id: x.id } }))
                      }
                    >
                      {t('Sign out')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Load>
        </Panel>
      </Cards>
      {totp && (
        <Dialog
          open
          onClose={() => setTotp(null)}
          title={t('Set up authenticator app')}
          description={t('Scan this with an app such as Aegis, 2FAS or your password manager.')}
        >
          <Form
            submit={t('Turn on')}
            cancel={() => setTotp(null)}
            onSubmit={async () => {
              const r = await api.post('/account/totp/confirm', { body: { code } })
              setTotp(null)
              setCode('')
              setCodes(r.recoveryCodes)
              await again()
            }}
          >
            <div className="flex flex-wrap items-center gap-5">
              <Qr text={totp.uri} />
              <div className="min-w-0 flex-1 basis-48">
                <p className="mb-1 text-sm text-dim">{t('Or enter this key')}</p>
                <Code>{totp.secret}</Code>
              </div>
            </div>
            <Field label={t('Code from the app')} name="code">
              <Input
                required
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                value={code}
                onChange={(e) => setCode(e.target.value.trim())}
              />
            </Field>
          </Form>
        </Dialog>
      )}
      {codes && <Codes codes={codes} onClose={() => setCodes(null)} />}
    </>
  )
}

import { useEffect, useState } from 'react'
import { api, elevation } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { Button, clsx, Dialog, Field, Form, Input, PasswordInput, useAction } from '../ui/core.tsx'
import { ContinueWith } from './brands.tsx'
import { passkeysPossible, signWithPasskey } from './passkey.ts'
import { signOut, useMe } from './session.tsx'

const channel = 'airlink.confirmed'
/** Tells the page that asked that a login service has confirmed who it is. The panel decides, this only saves a click. */
export function tellConfirmed() {
  const c = new BroadcastChannel(channel)
  c.postMessage(true)
  c.close()
}
/** Sensitive actions ask once and then continue by themselves. */
export function Elevate() {
  const me = useMe()
  const [ask, setAsk] = useState<((v: boolean) => void) | null>(null)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  useEffect(() => {
    let open: Promise<boolean> | null = null
    elevation.ask = () =>
      (open ??= new Promise<boolean>((r) => setAsk(() => r)).finally(() => {
        open = null
      }))
  }, [])
  const done = (v: boolean) => {
    ask?.(v)
    setAsk(null)
    setPassword('')
    setCode('')
  }
  const key = useAction(async () => {
    await signWithPasskey(true)
    done(true)
  })
  useEffect(() => {
    if (!ask) return
    const c = new BroadcastChannel(channel)
    c.onmessage = () => done(true)
    return () => c.close()
  }, [ask])
  const passkey = me.passkeys > 0 && passkeysPossible()
  // An account that only signs in with Discord or similar has no password, and often no authenticator either.
  const field = me.hasPassword ? 'password' : me.totp ? 'code' : null
  const others = (passkey || me.confirmWith.length > 0) && (
    <div className={clsx('grid gap-2', field && 'mt-4 border-t pt-4')}>
      {passkey && (
        <Button busy={key.busy} onClick={() => key.run()}>
          {t('Use a passkey')}
        </Button>
      )}
      {me.confirmWith.map((p) => (
        <ContinueWith
          key={p.slug}
          kind={p.kind}
          name={p.name}
          href={`/api/v1/auth/oidc/${p.slug}/start?elevate=true`}
          apart
        />
      ))}
    </div>
  )
  return (
    <Dialog
      open={!!ask}
      onClose={() => done(false)}
      title={t('Confirm it is you')}
      description={t('This lasts 15 minutes.')}
    >
      {field && (
        <Form
          submit={t('Continue')}
          onSubmit={async () => {
            await api.post('/auth/elevate', { body: field === 'password' ? { password } : { code } })
            done(true)
          }}
        >
          {field === 'password' ? (
            <Field label={t('Password')} name="password">
              <PasswordInput
                autoFocus
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          ) : (
            <Field label={t('Code from your authenticator app')}>
              <Input
                autoFocus
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </Field>
          )}
        </Form>
      )}
      {others}
      {!field && !others && (
        <div className="grid gap-4">
          <p className="text-dim">
            {t('Your account has no password. Sign out and in again, then you can do this for 15 minutes.')}
          </p>
          <Button variant="primary" onClick={() => signOut()}>
            {t('Sign out')}
          </Button>
        </div>
      )}
    </Dialog>
  )
}

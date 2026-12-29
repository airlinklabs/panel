import { useEffect, useState } from 'react'
import { api, elevation } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { Button, Dialog, Field, Form, Input, PasswordInput, useAction } from '../ui/core.tsx'
import { passkeysPossible, signWithPasskey } from './passkey.ts'
import { useMe } from './session.tsx'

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
  return (
    <Dialog
      open={!!ask}
      onClose={() => done(false)}
      title={t('Confirm it is you')}
      description={t('This lasts 15 minutes.')}
    >
      <Form
        submit={t('Continue')}
        onSubmit={async () => {
          await api.post('/auth/elevate', { body: me.hasPassword ? { password } : { code } })
          done(true)
        }}
        footer={
          me.passkeys > 0 &&
          passkeysPossible() && (
            <Button busy={key.busy} onClick={() => key.run()}>
              {t('Use a passkey')}
            </Button>
          )
        }
      >
        {me.hasPassword ? (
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
    </Dialog>
  )
}

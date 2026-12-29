import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Picture } from '../app/avatar-pick.tsx'
import { ContinueWith } from '../app/brands.tsx'
import { Elevate, tellConfirmed } from '../app/elevate.tsx'
import { PoweredBy } from '../app/footer.tsx'
import { oldPanels } from '../app/old-panels.ts'
import { passkeysPossible, signWithPasskey } from '../app/passkey.ts'
import { loadLook, type Me, signedIn, useConfig, useLook, useMaybeMe } from '../app/session.tsx'
import picture from '../assets/login.webp'
import { api, refresh, useApi } from '../lib/api.ts'
import { getLocale, languages, setLocale, t } from '../lib/i18n.ts'
import { place } from '../lib/place.ts'
import {
  Button,
  buttonClass,
  codeText,
  EmptyState,
  errorText,
  Field,
  Form,
  Input,
  Logo,
  Note,
  PasswordInput,
  Select,
  Skeleton,
  toast,
  useAction,
} from '../ui/core.tsx'

const param = (n: string) => new URLSearchParams(place.search).get(n) ?? ''
/** Only addresses inside this panel, never another site. */
const next = () => {
  const n = param('next')
  return n.startsWith('/') && !n.startsWith('//') && !n.includes('\\') ? n : '/'
}
function Frame({
  above,
  title,
  hint,
  children,
}: {
  above?: ReactNode
  title: string
  hint?: ReactNode
  children: ReactNode
}) {
  const look = useLook()
  useEffect(() => {
    document.title = `${title} · ${look.name}`
  }, [title, look.name])
  const legal = Object.entries({
    terms: t('Terms'),
    privacy: t('Privacy'),
    imprint: t('Legal notice'),
  }).filter(([k]) => look.legal[k])
  return (
    <div className="grid min-h-dvh md:grid-cols-[minmax(360px,520px)_1fr]">
      <main className="flex flex-col bg-side px-12 py-8 max-sm:px-5">
        <p className="flex items-center gap-2 text-lg font-semibold">
          {look.branding.logoUrl ? <img src={look.branding.logoUrl} alt="" className="h-7" /> : <Logo />}
          {look.name}
        </p>
        <div className="mx-auto my-auto grid w-full max-w-sm gap-6 py-10">
          <div>
            {above}
            <h1>{title}</h1>
            {hint && <p className="mt-1 text-dim">{hint}</p>}
          </div>
          {children}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-dim">
          {legal.map(([k, l]) => (
            <a key={k} href={look.legal[k]} target="_blank" rel="noreferrer" className="hover:text-ink">
              {l}
            </a>
          ))}
          {look.statuspage && (
            <Link to="/status" className="hover:text-ink">
              {t('Status')}
            </Link>
          )}
          <PoweredBy />
          <Select
            aria-label={t('Language')}
            className="ms-auto w-36"
            value={getLocale()}
            onChange={(e) => {
              localStorage.setItem('airlink.locale', e.target.value)
              void setLocale(e.target.value)
            }}
            options={Object.entries(languages).map(([value, label]) => ({ value, label }))}
          />
        </div>
      </main>
      <div
        aria-hidden
        className="bg-cover bg-center max-md:hidden"
        style={{
          backgroundImage: `url(${JSON.stringify(look.branding.loginBackground || picture)})`,
        }}
      />
    </div>
  )
}
function Captcha({ onToken }: { onToken: (t: string) => void }) {
  const { captcha } = useConfig()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!captcha || !ref.current) return
    const turn = captcha.kind === 'turnstile'
    const name = turn ? 'turnstile' : 'hcaptcha'
    const draw = () =>
      (window as any)[name].render(ref.current, {
        sitekey: captcha.siteKey,
        callback: onToken,
        'expired-callback': () => onToken(''),
        theme: document.documentElement.dataset.theme,
      })
    if ((window as any)[name]) return void draw()
    const s = document.createElement('script')
    s.src = turn
      ? 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      : 'https://js.hcaptcha.com/1/api.js?render=explicit'
    s.onload = draw
    document.head.append(s)
  }, [])
  return captcha ? <div ref={ref} /> : null
}
/** Set by a sign-in link when the account also asks for a second factor. */
let secondStep = ''
/** The target of links that billing systems create for their customers. */
export function SignInLink() {
  const me = useMaybeMe()
  const go = useNavigate()
  const enter = useAction(async () => {
    const r = await api.post('/auth/link', { body: { token: param('token') } })
    if (r.status === 'two_factor') secondStep = r.challenge!
    if (r.status === 'ok') await signedIn()
    void go(
      r.status === 'ok'
        ? { to: next(), replace: true }
        : { to: '/login', search: { next: next() } as never, replace: true },
    )
  })
  const started = useRef(false)
  useEffect(() => {
    if (me.isLoading || me.data || started.current) return
    started.current = true
    void enter.run()
  }, [me.isLoading, me.data])
  return (
    <Frame title={t('Sign in')}>
      {enter.error ? (
        <>
          <Note kind="bad">{errorText(enter.error)}</Note>
          <Link to="/login" className={buttonClass()}>
            {t('Back to sign in')}
          </Link>
        </>
      ) : me.data ? (
        <>
          <Note>
            {t('You are signed in as {name}. This link may belong to another account.', {
              name: me.data.username,
            })}
          </Note>
          <Button variant="primary" busy={enter.busy} onClick={() => enter.run()}>
            {t('Use the link')}
          </Button>
          <Link to="/" className={buttonClass()}>
            {t('Stay signed in as {name}', { name: me.data.username })}
          </Link>
        </>
      ) : (
        <Skeleton rows={1} />
      )}
    </Frame>
  )
}
/** The desktop app sends people here. Whoever agrees gives the device a key, so the page says what that means. */
export function ConnectApp() {
  const [code, setCode] = useState(param('code').slice(0, 20))
  const [typed, setTyped] = useState('')
  const [done, setDone] = useState<'yes' | 'no' | null>(null)
  const q = useApi('/desktop/links/{code}', code ? { path: { code } } : null)
  const answer = useAction(async (yes: boolean) => {
    const path = { code: q.data!.code }
    if (yes) await api.post('/desktop/links/{code}/approve', { path })
    else await api.post('/desktop/links/{code}/deny', { path })
    setDone(yes ? 'yes' : 'no')
  })
  if (done)
    return (
      <Frame title={done === 'yes' ? t('Connected') : t('Not connected')}>
        <p className="text-dim">
          {done === 'yes'
            ? t('You can close this page and go back to the app.')
            : t('The device did not get access.')}
        </p>
      </Frame>
    )
  if (!code || q.error)
    return (
      <Frame title={t('Connect the desktop app')}>
        {q.error && (
          <Note kind="bad">{t('This code does not exist or is too old. Start again in the app.')}</Note>
        )}
        <Form className="grid gap-4" onSubmit={async () => setCode(typed.trim())}>
          <Field label={t('Code from the app')}>
            <Input
              autoFocus
              required
              maxLength={20}
              autoComplete="off"
              className="font-mono uppercase"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </Field>
          <Button type="submit" variant="primary">
            {t('Next')}
          </Button>
        </Form>
      </Frame>
    )
  if (!q.data)
    return (
      <Frame title={t('Connect the desktop app')}>
        <Skeleton rows={2} />
      </Frame>
    )
  return (
    <Frame title={t('Connect the desktop app')}>
      <p className="text-center font-mono text-2xl font-semibold tracking-widest">{q.data.code}</p>
      <p className="text-dim">{t('The app must show the same code.')}</p>
      <dl className="panel grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 px-4 py-3">
        <dt className="text-dim">{t('Device')}</dt>
        <dd className="min-w-0 truncate">{q.data.device}</dd>
        <dt className="text-dim">{t('IP address')}</dt>
        <dd className="min-w-0 truncate font-mono">{q.data.ip}</dd>
      </dl>
      <Note kind={q.data.here ? undefined : 'warn'}>
        {q.data.here
          ? t(
              'The device can then use the console, files and power of your servers and reach your virtual machines. You can take the access back under API keys.',
            )
          : t(
              'This device has another IP address than you. Only agree if you have just started this yourself. Never agree because somebody sent you a link or a code.',
            )}
      </Note>
      {!!answer.error && <Note kind="bad">{errorText(answer.error)}</Note>}
      <Button variant="primary" busy={answer.busy} onClick={() => answer.run(true)}>
        {t('Connect')}
      </Button>
      <Button disabled={answer.busy} onClick={() => answer.run(false)}>
        {t('That was not me')}
      </Button>
    </Frame>
  )
}
export function Login() {
  const cfg = useConfig()
  const me = useMaybeMe()
  const go = useNavigate()
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [captcha, setCaptcha] = useState('')
  const [challenge, setChallenge] = useState(secondStep || param('challenge'))
  const [code, setCode] = useState('')
  const [mailed, setMailed] = useState(false)
  useEffect(() => {
    secondStep = ''
  }, [])
  // Read once: after the first step away the address no longer has it.
  const [target] = useState(next)
  const enter = async () => {
    await signedIn()
    void go({ to: target, replace: true })
  }
  const key = useAction(async () => {
    await signWithPasskey()
    await enter()
  })
  useEffect(() => {
    if (cfg.setupRequired) void go({ to: '/setup', replace: true })
    else if (me.data) void go({ to: target, replace: true })
  }, [me.data, cfg.setupRequired])
  if (mailed)
    return (
      <Frame title={t('Confirm your email')} hint={t('We sent you a link. Open it to finish.')}>
        <Button onClick={() => setMailed(false)}>{t('Back to sign in')}</Button>
      </Frame>
    )
  if (challenge)
    return (
      <Frame
        title={t('Second step')}
        hint={t('Enter the code from your authenticator app or one of your recovery codes.')}
      >
        <Form
          submit={t('Sign in')}
          cancel={() => setChallenge('')}
          onSubmit={async () => {
            await api.post('/auth/login/second-factor', { body: { challenge, code } })
            await enter()
          }}
        >
          <Field label={t('Code')}>
            <Input
              autoFocus
              required
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="font-mono"
            />
          </Field>
        </Form>
      </Frame>
    )
  return (
    <Frame title={t('Sign in')}>
      {param('error') && <Note kind="bad">{codeText(param('error'))}</Note>}
      <Form
        className="[&_button[type=submit]]:w-full"
        submit={t('Sign in')}
        onSubmit={async () => {
          const r = await api.post('/auth/login', { body: { login, password, captcha } })
          if (r.status === 'two_factor') setChallenge(r.challenge!)
          else if (r.status === 'verify_email') setMailed(true)
          else await enter()
        }}
      >
        <Field label={t('Email or username')}>
          <Input
            autoFocus
            required
            autoComplete="username webauthn"
            value={login}
            onChange={(e) => setLogin(e.target.value)}
          />
        </Field>
        <Field label={t('Password')}>
          <PasswordInput
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <Captcha onToken={setCaptcha} />
      </Form>
      {(cfg.providers.length > 0 || (cfg.passkeys && passkeysPossible())) && (
        <div className="grid gap-2 border-t pt-5">
          {cfg.passkeys && passkeysPossible() && (
            <Button busy={key.busy} onClick={() => key.run()}>
              {t('Use a passkey')}
            </Button>
          )}
          {cfg.providers.map((p) => (
            <ContinueWith
              key={p.slug}
              kind={p.kind}
              name={p.name}
              href={`/api/v1/auth/oidc/${p.slug}/start`}
            />
          ))}
        </div>
      )}
      <p className="flex justify-between gap-4 text-sm">
        <Link to="/forgot" className="link">
          {t('Forgot your password?')}
        </Link>
        {cfg.registration && (
          <Link to="/register" className="link">
            {t('Create account')}
          </Link>
        )}
      </p>
    </Frame>
  )
}
function Account({
  token,
  invite,
  email: given,
  submit,
}: {
  token?: string
  invite?: string
  email?: string
  submit: string
}) {
  const go = useNavigate()
  const [email, setEmail] = useState(given ?? '')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [captcha, setCaptcha] = useState('')
  const [mailed, setMailed] = useState(false)
  if (mailed)
    return (
      <Note kind="ok" title={t('Confirm your email')}>
        {t('We sent you a link. Open it to finish.')}
      </Note>
    )
  return (
    <Form
      className="[&_button[type=submit]]:w-full"
      submit={submit}
      onSubmit={async () => {
        const locale = getLocale() as 'en'
        const r = token
          ? await api.post('/auth/setup', { body: { token, email, username, password, locale } })
          : await api.post('/auth/register', {
              body: { email, username, password, locale, captcha, ...(invite ? { invite } : {}) },
            })
        if (r.status === 'verify_email') setMailed(true)
        else {
          await signedIn()
          void go(
            token
              ? { to: '/welcome', search: { step: 'move' } as any, replace: true }
              : { to: '/', replace: true },
          )
        }
      }}
    >
      <Field label={t('Email')} name="email">
        <Input
          type="email"
          required
          autoFocus={!given}
          readOnly={!!given}
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      <Field label={t('Username')} name="username" hint={t('Letters, digits, dots, dashes and underscores.')}>
        <Input
          required
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
      </Field>
      <Field
        label={t('Password')}
        name="password"
        hint={t('At least 10 characters. A few random words work well.')}
      >
        <PasswordInput
          required
          minLength={10}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      {!token && !invite && <Captcha onToken={setCaptcha} />}
    </Form>
  )
}
export function Setup() {
  const cfg = useConfig()
  const [token, setToken] = useState(param('token'))
  const [entered, setEntered] = useState(!!param('token'))
  if (!cfg.setupRequired)
    return (
      <Frame title={t('Airlink is already set up')}>
        <Link to="/login" className={buttonClass('primary')}>
          {t('Sign in')}
        </Link>
      </Frame>
    )
  if (!entered)
    return (
      <Frame
        title={t('Set up Airlink')}
        hint={t(
          'The installer printed a setup link. Open it, or paste the code from its end here. You can create a new one with “airlink setup-link”.',
        )}
      >
        <Form submit={t('Continue')} onSubmit={async () => setEntered(true)}>
          <Field label={t('Setup code')}>
            <Input
              required
              value={token}
              onChange={(e) => setToken(e.target.value.trim().replace(/^.*token=/, ''))}
              className="font-mono"
            />
          </Field>
        </Form>
      </Frame>
    )
  return (
    <Frame title={t('Create the first administrator')} hint={t('You can invite more people later.')}>
      <Account token={token} submit={t('Create account')} />
    </Frame>
  )
}
export function Register() {
  const cfg = useConfig()
  return (
    <Frame title={t('Create account')}>
      {cfg.registration ? (
        <Account submit={t('Create account')} />
      ) : (
        <EmptyState title={t('Registration is closed')} hint={t('Ask an administrator for an invitation.')} />
      )}
      <Link to="/login" className="link text-sm">
        {t('I already have an account')}
      </Link>
    </Frame>
  )
}
export function Forgot() {
  const [email, setEmail] = useState('')
  const [captcha, setCaptcha] = useState('')
  const [sent, setSent] = useState(false)
  return (
    <Frame title={t('Reset your password')}>
      {sent ? (
        <Note kind="ok">
          {t('If an account uses this address, a link is on its way. It works for one hour.')}
        </Note>
      ) : (
        <Form
          submit={t('Send link')}
          onSubmit={async () => {
            await api.post('/auth/password/forgot', { body: { email, captcha } })
            setSent(true)
          }}
        >
          <Field label={t('Email')}>
            <Input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Captcha onToken={setCaptcha} />
        </Form>
      )}
      <Link to="/login" className="link text-sm">
        {t('Back to sign in')}
      </Link>
    </Frame>
  )
}
export function Reset() {
  const go = useNavigate()
  const [password, setPassword] = useState('')
  return (
    <Frame title={t('Choose a new password')} hint={t('This signs out all other devices.')}>
      <Form
        submit={t('Save password')}
        onSubmit={async () => {
          await api.post('/auth/password/reset', { body: { token: param('token'), password } })
          void go({ to: '/login', replace: true })
        }}
      >
        <Field
          label={t('New password')}
          name="password"
          hint={t('At least 10 characters. A few random words work well.')}
        >
          <PasswordInput
            required
            autoFocus
            minLength={10}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
      </Form>
    </Frame>
  )
}
/** The first login with the password from the installer. */
/** The first sign-in with the account from the installer: a password, then the account, then the move from an old panel. */
export function Welcome() {
  const go = useNavigate()
  const me = useMaybeMe()
  const { step: wanted } = useSearch({ strict: false }) as { step?: string }
  // Only a full administrator can move everything from another panel.
  const all = ['admin.settings.manage', 'admin.users.manage', 'admin.nodes.manage'].every((p) =>
    me.data?.adminPermissions.includes(p),
  )
  const step = me.data?.passwordChangeRequired
    ? 'password'
    : me.data && !me.data.twoFactorRequired && (wanted === 'account' || (wanted === 'move' && all))
      ? wanted
      : null
  useEffect(() => {
    if (!me.isLoading && !step) void go({ to: '/', replace: true })
  }, [me.isLoading, step])
  if (!me.data || !step) return null
  const to = (step: string) => go({ to: '/welcome', search: { step } as any, replace: true })
  if (step === 'password') return <OwnPassword username={me.data.username} next={() => to('account')} />
  if (step === 'account')
    return <OwnAccount me={me.data} next={() => (all ? to('move') : go({ to: '/', replace: true }))} />
  return <OldPanel />
}
const Step = ({ n }: { n: number }) => (
  <p className="mb-1 text-sm text-dim">{t('Step {n} of {of}', { n, of: 3 })}</p>
)
function OwnPassword({ username, next }: { username: string; next: () => Promise<void> }) {
  const [old, setOld] = useState('')
  const [password, setPassword] = useState('')
  return (
    <Frame
      above={<Step n={1} />}
      title={t('Choose your own password')}
      hint={t('The password from the installer was on a screen, so it only works for the first sign-in.')}
    >
      <Form
        submit={t('Save password')}
        onSubmit={async () => {
          await api.post('/account/password', { body: { currentPassword: old, newPassword: password } })
          await next()
          await loadLook()
          await refresh('/account')
        }}
      >
        <input type="text" hidden readOnly autoComplete="username" value={username} />
        <Field label={t('Password from the installer')} name="currentPassword">
          <PasswordInput
            required
            autoFocus
            autoComplete="current-password"
            value={old}
            onChange={(e) => setOld(e.target.value)}
          />
        </Field>
        <Field
          label={t('New password')}
          name="newPassword"
          hint={t('At least 10 characters. A few random words work well.')}
        >
          <PasswordInput
            required
            minLength={10}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
      </Form>
    </Frame>
  )
}
function OwnAccount({ me, next }: { me: Me; next: () => Promise<void> }) {
  const [username, setUsername] = useState(me.username)
  // The installer uses this ending when nobody entered an address.
  const [email, setEmail] = useState(me.email.endsWith('.invalid') ? '' : me.email)
  return (
    <Frame
      above={<Step n={2} />}
      title={t('Your account')}
      hint={t('You can change all of this later under “Account”.')}
    >
      <Picture id={me.id} />
      <Form
        submit={t('Continue')}
        onSubmit={async () => {
          if (username !== me.username) await api.patch('/account', { body: { username } })
          if (email && email !== me.email) {
            await api.post('/account/email', { body: { email } })
            if ((await api.get('/account')).email !== email)
              toast(t('Open the link that was sent to the new address.'))
          }
          await refresh('/account')
          await next()
        }}
      >
        <Field label={t('Username')} name="username" hint={t('Also part of your SFTP username.')}>
          <Input
            required
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field label={t('Email')} name="email" optional>
          <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </Form>
      <Elevate />
    </Frame>
  )
}
function OldPanel() {
  return (
    <Frame
      above={<Step n={3} />}
      title={t('Do you already have a panel?')}
      hint={t(
        'Airlink can take over accounts, eggs, servers, files, databases, schedules and backups. The old panel is only read, and you see a full preview before anything changes.',
      )}
    >
      <div className="grid gap-2">
        {Object.entries(oldPanels).map(([kind, name]) => (
          <Link key={kind} to="/admin/migrations" search={{ connect: kind } as any} className={buttonClass()}>
            {t('Move from {name}', { name })}
          </Link>
        ))}
        <Link to="/admin" className={buttonClass('primary')}>
          {t('No, start fresh')}
        </Link>
      </div>
      <p className="text-sm text-dim">{t('You find this later under “Settings → Migration”.')}</p>
    </Frame>
  )
}
/** Shown in the window in which a login service confirmed who it is. The page that asked goes on by itself. */
export function Confirmed() {
  const error = param('error')
  useEffect(() => {
    if (error) return
    tellConfirmed()
    window.close()
  }, [])
  return (
    <Frame title={error ? t('Not confirmed') : t('Confirmed')}>
      {error ? (
        <Note kind="bad">{codeText(error)}</Note>
      ) : (
        <p className="text-dim">{t('You can close this window and go on in the other one.')}</p>
      )}
    </Frame>
  )
}
export function Verify() {
  const [state, setState] = useState<'wait' | 'ok' | 'bad'>('wait')
  useEffect(() => {
    api.post('/auth/verify', { body: { token: param('token') } }).then(
      () => setState('ok'),
      () => setState('bad'),
    )
  }, [])
  return (
    <Frame title={t('Confirm your email')}>
      {state === 'wait' ? (
        <Skeleton rows={1} />
      ) : state === 'ok' ? (
        <>
          <Note kind="ok">{t('Your email address is confirmed.')}</Note>
          <Link to="/" className={buttonClass('primary')}>
            {t('Continue')}
          </Link>
        </>
      ) : (
        <Note kind="bad">{codeText('invalid_or_expired_token')}</Note>
      )}
    </Frame>
  )
}
export function Invite() {
  const token = param('token')
  const q = useApi('/auth/invite', { query: { token } as any }, { retry: false })
  const me = useMaybeMe()
  const go = useNavigate()
  const accept = useAction(async () => {
    await api.post('/auth/invite/accept', { body: { token } })
    void go({ to: '/', replace: true })
  })
  const what = q.data?.server ? t('You get access to {server}.', { server: q.data.server }) : undefined
  if (q.isLoading || me.isLoading)
    return (
      <Frame title={t('Invitation')}>
        <Skeleton rows={2} />
      </Frame>
    )
  if (!q.data)
    return (
      <Frame title={t('Invitation')}>
        <Note kind="bad">{codeText('invalid_or_expired_token')}</Note>
      </Frame>
    )
  if (me.data)
    return (
      <Frame title={t('Invitation')} hint={what}>
        <Button variant="primary" busy={accept.busy} onClick={() => accept.run()}>
          {t('Accept as {name}', { name: me.data.username })}
        </Button>
      </Frame>
    )
  return (
    <Frame title={t('Create account')} hint={what}>
      <Account invite={token} email={q.data.email} submit={t('Create account and accept')} />
      <Link to="/login" search={{ next: `/invite?token=${token}` } as any} className="link text-sm">
        {t('I already have an account')}
      </Link>
    </Frame>
  )
}

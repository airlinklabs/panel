import { Navigate, useParams } from '@tanstack/react-router'
import { Pencil, Trash2 } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { Channels } from '../../app/channels.tsx'
import { toolName } from '../../app/edit-server.tsx'
import { ImagePick } from '../../app/image-pick.tsx'
import { NumberInput } from '../../app/inputs.tsx'
import { showJob } from '../../app/jobs.tsx'
import { Markdown } from '../../app/markdown.tsx'
import { loadLook, useCan } from '../../app/session.tsx'
import picture from '../../assets/login.webp'
import { api, type Result, refresh, useApi } from '../../lib/api.ts'
import { ago, bytes, date, dateTime } from '../../lib/format.ts'
import { languages, t } from '../../lib/i18n.ts'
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
  LinkButton,
  Load,
  Logo,
  Menu,
  Note,
  PageHeader,
  Panel,
  PasswordInput,
  Select,
  Tag,
  Toggle,
  toast,
  useAction,
} from '../../ui/core.tsx'
import { AssistantSettings } from './assistant.tsx'
import { QuotaFields } from './people.tsx'

export type Settings = Result<'/admin/settings'>
type G = Record<string, any>
const zones = () => ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')]
/** What each page of the settings shows, one below the other. */
const pages = (): Record<string, { title: string; parts: string[] }> => ({
  general: { title: t('General'), parts: ['general', 'address', 'status', 'retention'] },
  look: { title: t('Appearance'), parts: ['look'] },
  servers: { title: t('Servers'), parts: ['servers', 'minecraft'] },
  assistant: { title: t('Assistant'), parts: ['assistant'] },
  mail: { title: t('Email and notifications'), parts: ['mail', 'notifications'] },
})
/** Addresses from before these pages were put together. */
const moved: Record<string, string> = {
  accounts: '/admin/security',
  login: '/admin/security',
  scanner: '/admin/radar',
  notifications: '/admin/settings/mail',
  minecraft: '/admin/settings/servers',
}
function Parts({ names }: { names: string[] }) {
  const q = useApi('/admin/settings')
  return (
    <Load q={q}>
      {q.data && (
        <div className="grid gap-5">
          {names.map((x) => (
            <Section key={x} name={x} s={q.data!} />
          ))}
        </div>
      )}
    </Load>
  )
}
export function SettingsPage() {
  const { section = 'general' } = useParams({ strict: false }) as { section?: string }
  const page = pages()[section]
  if (!page) return <Navigate to={moved[section] ?? '/admin/settings'} replace />
  return (
    <>
      <PageHeader title={page.title} />
      <Parts key={section} names={page.parts} />
    </>
  )
}
export const SecurityPage = () => (
  <>
    <PageHeader
      title={t('Accounts and login')}
      description={t('Who can get an account, and how people sign in.')}
    />
    <Parts names={['accounts', 'login', 'limits']} />
  </>
)
export const ScannerSettings = () => <Parts names={['scanner']} />
/** One group of settings with its own Save button. */
export function Group({
  s,
  name,
  title,
  description,
  extra,
  children,
}: {
  s: Settings
  name: string
  title: string
  description?: ReactNode
  extra?: ReactNode
  children: (g: G, set: (p: G) => void) => ReactNode
}) {
  const can = useCan()('admin.settings.manage')
  const [g, setG] = useState<G>(s.groups[name] as G)
  useEffect(() => setG(s.groups[name] as G), [s.groups[name]])
  const dirty = JSON.stringify(g) !== JSON.stringify(s.groups[name])
  return (
    <Panel title={title} description={description} actions={extra}>
      <Form
        submit={can ? t('Save') : undefined}
        disabled={!dirty}
        onSubmit={async () => {
          await api.patch(`/admin/settings/${name}` as '/admin/settings/general', { body: g })
          await refresh('/admin/settings')
          await loadLook()
          toast(t('Saved.'))
        }}
      >
        <fieldset disabled={!can} className="grid gap-4">
          {children(g, (p) => setG({ ...g, ...p }))}
        </fieldset>
      </Form>
    </Panel>
  )
}
function Secret({ s, name, label, hint }: { s: Settings; name: string; label: string; hint?: string }) {
  const can = useCan()('admin.settings.manage')
  const [v, setV] = useState('')
  const has = s.secrets[name]
  const act = useAction(async (value: string | null) => {
    await api.put('/admin/settings/secrets/{name}', { path: { name }, body: { value } })
    setV('')
    await refresh('/admin/settings')
    toast(value ? t('Saved.') : t('Removed.'))
  })
  return (
    <Field label={label} hint={hint}>
      <div className="flex gap-2">
        <PasswordInput
          autoComplete="off"
          disabled={!can}
          value={v}
          placeholder={has ? t('Saved. Enter a new value to replace it.') : ''}
          onChange={(e) => setV(e.target.value)}
        />
        <Button disabled={!v || !can} busy={act.busy} onClick={() => act.run(v)}>
          {t('Save')}
        </Button>
        {has && can && (
          <Button busy={act.busy} onClick={() => act.run(null)}>
            {t('Remove')}
          </Button>
        )}
      </div>
    </Field>
  )
}
function Section({ name, s }: { name: string; s: Settings }) {
  const can = useCan()('admin.settings.manage')
  const test = useAction(() => api.post('/admin/settings/mail/test'), {
    done: t('Test sent to your address.'),
  })
  switch (name) {
    case 'assistant':
      return <AssistantSettings s={s} />
    case 'look':
      return (
        <div className="grid gap-5">
          <Group s={s} name="branding" title={t('Branding')}>
            {(g, set) => (
              <>
                <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
                  <Field
                    label={t('Logo')}
                    optional
                    hint={t('An image with a transparent background fits best.')}
                  >
                    <ImagePick
                      label={t('Change logo')}
                      value={g.logoUrl || null}
                      link
                      fit="contain"
                      size={[512, 256]}
                      onChange={(logoUrl) => set({ logoUrl })}
                      className="h-16 w-32 p-2"
                      imageClass="object-contain"
                    >
                      <Logo />
                    </ImagePick>
                  </Field>
                  <Field label={t('Favicon')} optional hint={t('The small icon in the tab of the browser.')}>
                    <ImagePick
                      label={t('Change favicon')}
                      value={g.faviconUrl || null}
                      link
                      fit="contain"
                      type="image/png"
                      size={[192, 192]}
                      onChange={(faviconUrl) => set({ faviconUrl })}
                      className="size-16 p-3"
                      imageClass="object-contain"
                    >
                      <img src="/icon.svg" alt="" className="size-full object-contain" />
                    </ImagePick>
                  </Field>
                </div>
                <Field
                  label={t('Color')}
                  optional
                  hint={t('For the main buttons. Text on it changes to black or white by itself.')}
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      aria-label={t('Choose color')}
                      className="h-9 w-12 rounded border bg-transparent"
                      value={g.brandColor || '#888888'}
                      onChange={(e) => set({ brandColor: e.target.value })}
                    />
                    <Input
                      className="w-32! font-mono"
                      placeholder="#3b82f6"
                      pattern="#[0-9a-fA-F]{6}"
                      value={g.brandColor}
                      onChange={(e) => set({ brandColor: e.target.value })}
                    />
                  </div>
                </Field>
                <Field label={t('Background of the login page')} optional>
                  <ImagePick
                    label={t('Change background')}
                    value={g.loginBackground || null}
                    link
                    size={[1920, 1440]}
                    onChange={(loginBackground) => set({ loginBackground })}
                    className="h-36 w-48"
                  >
                    <img src={picture} alt="" className="size-full object-cover" />
                  </ImagePick>
                </Field>
                <Toggle
                  label={t('Show a footer about Airlink')}
                  hint={t('At the bottom of the panel, the login page and the public pages.')}
                  checked={g.footer}
                  onChange={(footer) => set({ footer })}
                />
              </>
            )}
          </Group>
          <Panel title={t('Theme')} actions={<LinkButton to="/admin/extensions">{t('Themes')}</LinkButton>}>
            <p className="text-dim">{t('A theme can change colors, layout and whole parts of the panel.')}</p>
          </Panel>
        </div>
      )
    case 'accounts':
      return (
        <div className="grid gap-5">
          <Group s={s} name="registration" title={t('New accounts')}>
            {(g, set) => (
              <>
                <Toggle
                  label={t('Everyone can create an account')}
                  checked={g.enabled}
                  onChange={(enabled) => set({ enabled })}
                />
                <Toggle
                  label={t('Email addresses must be confirmed')}
                  hint={!(s.groups.mail as G).enabled ? t('This needs email to be set up.') : undefined}
                  checked={g.verifyEmail}
                  onChange={(verifyEmail) => set({ verifyEmail })}
                />
                <fieldset>
                  <legend className="mb-1 font-medium">{t('What new people may create themselves')}</legend>
                  <p className="mb-3 text-sm text-dim">
                    {t('0 servers means they cannot create any. For the rest, 0 means no limit.')}
                  </p>
                  <QuotaFields
                    value={{
                      servers: 0,
                      memory: 0,
                      disk: 0,
                      cpu: 0,
                      backups: 0,
                      databases: 0,
                      allocations: 1,
                      ...g.defaultQuota,
                    }}
                    onChange={(defaultQuota) => set({ defaultQuota })}
                  />
                </fieldset>
              </>
            )}
          </Group>
          <Group s={s} name="security" title={t('Security')}>
            {(g, set) => (
              <>
                <Field label={t('Two-step login is required for')}>
                  <Select
                    value={g.require2fa}
                    onChange={(e) => set({ require2fa: e.target.value })}
                    options={[
                      { value: 'none', label: t('Nobody') },
                      { value: 'admins', label: t('Administrators') },
                      { value: 'everyone', label: t('Everyone') },
                    ]}
                  />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={t('Stay signed in for days')}>
                    <NumberInput
                      min={1}
                      max={365}
                      value={g.sessionDays}
                      onChange={(sessionDays) => set({ sessionDays })}
                    />
                  </Field>
                  <Field label={t('Wrong passwords before a pause')}>
                    <NumberInput
                      min={3}
                      max={100}
                      value={g.maxLoginFailures}
                      onChange={(maxLoginFailures) => set({ maxLoginFailures })}
                    />
                  </Field>
                </div>
                <Field
                  label={t('Protection against bots')}
                  hint={t('Loads a script from this service on the login pages.')}
                >
                  <Select
                    value={g.captcha}
                    onChange={(e) => set({ captcha: e.target.value })}
                    options={[
                      { value: 'none', label: t('Off') },
                      { value: 'turnstile', label: 'Cloudflare Turnstile' },
                      { value: 'hcaptcha', label: 'hCaptcha' },
                    ]}
                  />
                </Field>
                {g.captcha !== 'none' && (
                  <>
                    <Field label={t('Site key')}>
                      <Input
                        required
                        value={g.captchaSiteKey}
                        onChange={(e) => set({ captchaSiteKey: e.target.value })}
                      />
                    </Field>
                    <Secret s={s} name="security.captchaSecret" label={t('Secret key')} />
                  </>
                )}
              </>
            )}
          </Group>
        </div>
      )
    case 'address':
      return can ? <Address /> : null
    case 'limits':
      return (
        <Group
          s={s}
          name="limits"
          title={t('Rate limits')}
          description={t(
            'Requests per minute. Whoever sends more has to wait a moment. The login and some other actions have stricter limits that stay as they are.',
          )}
        >
          {(g, set) => (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('Signed-in people and API keys')} hint={t('Each')} name="signedIn">
                <NumberInput
                  min={60}
                  max={1_000_000}
                  value={g.signedIn}
                  onChange={(signedIn) => set({ signedIn })}
                />
              </Field>
              <Field label={t('Visitors without login')} hint={t('Per IP address')} name="guests">
                <NumberInput
                  min={20}
                  max={1_000_000}
                  value={g.guests}
                  onChange={(guests) => set({ guests })}
                />
              </Field>
              <Field label={t('AI clients (MCP)')} hint={t('Per key')} name="mcp">
                <NumberInput min={10} max={1_000_000} value={g.mcp} onChange={(mcp) => set({ mcp })} />
              </Field>
              <Field label={t('Pages of plugins')} hint={t('Per person')} name="plugins">
                <NumberInput
                  min={10}
                  max={1_000_000}
                  value={g.plugins}
                  onChange={(plugins) => set({ plugins })}
                />
              </Field>
            </div>
          )}
        </Group>
      )
    case 'retention':
      return (
        <Group s={s} name="retention" title={t('Keep history')}>
          {(g, set) => (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('Activity log, in days')}>
                <NumberInput min={7} value={g.auditDays} onChange={(auditDays) => set({ auditDays })} />
              </Field>
              <Field label={t('Finished tasks, in days')}>
                <NumberInput min={1} value={g.jobDays} onChange={(jobDays) => set({ jobDays })} />
              </Field>
            </div>
          )}
        </Group>
      )
    case 'login':
      return <Providers can={can} />
    case 'servers':
      return (
        <Group s={s} name="servers" title={t('Servers')}>
          {(g, set) => (
            <>
              <Toggle
                label={t('People can create servers themselves')}
                hint={t('Within the limits of their account.')}
                checked={g.selfService}
                onChange={(selfService) => set({ selfService })}
              />
              <Toggle
                label={t('Console logs can be shared with a link')}
                hint={t('Links expire. IP addresses, emails and secrets are removed from the text.')}
                checked={g.logSharing}
                onChange={(logSharing) => set({ logSharing })}
              />
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label={t('Keep deleted servers for hours')}>
                  <NumberInput
                    min={0}
                    max={720}
                    value={g.deleteGraceHours}
                    onChange={(deleteGraceHours) => set({ deleteGraceHours })}
                  />
                </Field>
                <Field label={t('Keep deleted files for hours')}>
                  <NumberInput
                    min={0}
                    max={8760}
                    value={g.trashHours}
                    onChange={(trashHours) => set({ trashHours })}
                  />
                </Field>
                <Field label={t('Older versions of each file')}>
                  <NumberInput
                    min={0}
                    max={100}
                    value={g.fileVersions}
                    onChange={(fileVersions) => set({ fileVersions })}
                  />
                </Field>
              </div>
            </>
          )}
        </Group>
      )
    case 'mail':
      return (
        <Group
          s={s}
          name="mail"
          title={t('Email')}
          description={t('For password links, invitations and notifications.')}
          extra={
            can &&
            (s.groups.mail as G).enabled && (
              <Button busy={test.busy} onClick={() => test.run()}>
                {t('Send a test')}
              </Button>
            )
          }
        >
          {(g, set) => (
            <>
              <Toggle label={t('Send email')} checked={g.enabled} onChange={(enabled) => set({ enabled })} />
              <div className="grid gap-4 sm:grid-cols-[1fr_110px]">
                <Field label={t('SMTP server')}>
                  <Input
                    required={g.enabled}
                    value={g.host}
                    placeholder="smtp.example.com"
                    onChange={(e) => set({ host: e.target.value })}
                  />
                </Field>
                <Field label={t('Port')}>
                  <NumberInput
                    min={1}
                    max={65535}
                    value={g.port}
                    onChange={(port) => set({ port, secure: port === 465 })}
                  />
                </Field>
              </div>
              <Checkbox
                label={t('Encrypted from the start (port 465)')}
                hint={t('Otherwise the connection switches to encryption when the server offers it.')}
                checked={g.secure}
                onChange={(e) => set({ secure: e.target.checked })}
              />
              <Field label={t('User')} optional>
                <Input
                  autoComplete="off"
                  value={g.username}
                  onChange={(e) => set({ username: e.target.value })}
                />
              </Field>
              <Secret s={s} name="mail.password" label={t('Password')} />
              <Field label={t('Sender')} hint={t('For example Airlink <panel@example.com>')}>
                <Input required={g.enabled} value={g.from} onChange={(e) => set({ from: e.target.value })} />
              </Field>
            </>
          )}
        </Group>
      )
    case 'notifications':
      return <Channels admin />
    case 'minecraft':
      return (
        <div className="grid gap-5">
          <MinecraftTools can={can} />
          <Panel title={t('Sources')}>
            <Secret
              s={s}
              name="minecraft.curseforgeKey"
              label={t('CurseForge API key')}
              hint={t(
                'Adds CurseForge to the search for mods. Modrinth, Hangar and Spigot work without a key.',
              )}
            />
          </Panel>
        </div>
      )
    case 'scanner':
      return (
        <div className="grid gap-5">
          <Group
            s={s}
            name="scanner"
            title={t('Scanner')}
            description={t('Looks for miners, stolen logins and other abuse.')}
          >
            {(g, set) => (
              <>
                <Toggle
                  label={t('Scan every night')}
                  hint={t('Only files that are new or changed.')}
                  checked={g.enabled}
                  onChange={(enabled) => set({ enabled })}
                />
                <Toggle
                  label={t('Send unknown files to VirusTotal')}
                  hint={t(
                    'Files leave your server and VirusTotal can share them. Without this, only checksums are compared.',
                  )}
                  checked={g.virustotalUpload}
                  onChange={(virustotalUpload) => set({ virustotalUpload })}
                />
              </>
            )}
          </Group>
          <Panel title="VirusTotal">
            <Secret
              s={s}
              name="scanner.virustotalKey"
              label={t('API key')}
              hint={t('With a key, Airlink compares checksums of findings.')}
            />
          </Panel>
        </div>
      )
    case 'status':
      return (
        <Group
          s={s}
          name="statuspage"
          title={t('Status page')}
          description={t('Shows everyone whether your nodes work.')}
          extra={(s.groups.statuspage as G).enabled && <LinkButton href="/status">{t('Open')}</LinkButton>}
        >
          {(g, set) => (
            <>
              <Toggle
                label={t('Public status page')}
                checked={g.enabled}
                onChange={(enabled) => set({ enabled })}
              />
              <Toggle
                label={t('Show the nodes with their names')}
                checked={g.showNodes}
                onChange={(showNodes) => set({ showNodes })}
              />
            </>
          )}
        </Group>
      )
    default:
      return (
        <div className="grid gap-5">
          <Group s={s} name="general" title={t('General')}>
            {(g, set) => (
              <>
                <Field label={t('Name of the panel')}>
                  <Input
                    required
                    maxLength={60}
                    value={g.name}
                    onChange={(e) => set({ name: e.target.value })}
                  />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={t('Language')} hint={t('Everyone can choose their own.')}>
                    <Select
                      value={g.locale}
                      onChange={(e) => set({ locale: e.target.value })}
                      options={Object.entries(languages).map(([value, l]) => ({
                        value,
                        label: String((l as any).name ?? l),
                      }))}
                    />
                  </Field>
                  <Field label={t('Time zone')}>
                    <Select
                      value={g.timezone}
                      onChange={(e) => set({ timezone: e.target.value })}
                      options={zones().map((z) => ({ value: z, label: z }))}
                    />
                  </Field>
                </div>
                {(
                  [
                    ['terms', t('Terms of use')],
                    ['privacy', t('Privacy policy')],
                    ['imprint', t('Imprint')],
                  ] as const
                ).map(([k, l]) => (
                  <Field key={k} label={l} optional>
                    <Input
                      type="url"
                      placeholder="https://"
                      value={g.legal[k]}
                      onChange={(e) => set({ legal: { ...g.legal, [k]: e.target.value } })}
                    />
                  </Field>
                ))}
              </>
            )}
          </Group>
          <Group s={s} name="features" title={t('Features')}>
            {(g, set) => (
              <Toggle
                label={t('Support tickets')}
                checked={g.tickets !== false}
                onChange={(tickets) => set({ tickets })}
              />
            )}
          </Group>
        </div>
      )
  }
}
function MinecraftTools({ can }: { can: boolean }) {
  const q = useApi('/admin/minecraft/tools')
  const images = useApi('/admin/images').data ?? []
  const [image, setImage] = useState('')
  const act = useAction(async (tools: Record<string, boolean>) => {
    await api.put('/admin/minecraft/tools', { body: { tools, ...(image ? { imageId: image } : {}) } })
    await refresh('/admin/minecraft/tools')
  })
  const now = image ? (q.data?.images[image] ?? {}) : (q.data?.global ?? {})
  return (
    <Panel
      title={t('Minecraft tools')}
      description={t(
        'What people find in the menu of a Minecraft server. You can also change it for single servers.',
      )}
      actions={
        <Select
          aria-label={t('For')}
          className="w-52"
          value={image}
          onChange={(e) => setImage(e.target.value)}
          options={[
            { value: '', label: t('All servers') },
            ...images.map((i) => ({ value: i.id, label: i.name })),
          ]}
        />
      }
    >
      <Load q={q}>
        <div className="grid gap-3 sm:grid-cols-2">
          {q.data?.tools.map((x) =>
            image ? (
              <Field key={x} label={toolName(x)}>
                <Select
                  disabled={!can || act.busy}
                  value={x in now ? String(now[x]) : ''}
                  onChange={(e) => {
                    const n = { ...now }
                    if (e.target.value) n[x] = e.target.value === 'true'
                    else delete n[x]
                    void act.run(n)
                  }}
                  options={[
                    { value: '', label: t('Like the panel') },
                    { value: 'true', label: t('On') },
                    { value: 'false', label: t('Off') },
                  ]}
                />
              </Field>
            ) : (
              <Toggle
                key={x}
                label={toolName(x)}
                disabled={!can || act.busy}
                checked={now[x] !== false}
                onChange={(v) => void act.run({ ...now, [x]: v })}
              />
            ),
          )}
        </div>
      </Load>
    </Panel>
  )
}
type Provider = Result<'/admin/identity-providers'>[number]
const kinds = { discord: 'Discord', github: 'GitHub', google: 'Google', oidc: 'OpenID Connect' } as const
function Providers({ can }: { can: boolean }) {
  const q = useApi('/admin/identity-providers')
  const [edit, setEdit] = useState<Partial<Provider> | null>(null)
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/identity-providers')
  })
  return (
    <>
      <Panel
        flush
        title={t('Login services')}
        description={t('Let people sign in with an account they already have.')}
        actions={
          can && (
            <Menu
              trigger={<Button>{t('Add')}</Button>}
              items={Object.entries(kinds).map(([kind, label]) => ({
                label,
                onClick: () => setEdit({ kind: kind as 'oidc', name: label, slug: kind }),
              }))}
            />
          )
        }
      >
        <Load q={q} empty={q.data && !q.data.length && <EmptyState title={t('No login services')} />}>
          <ul className="rows">
            {q.data?.map((p) => (
              <li key={p.id} className="flex items-center gap-4 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-medium">
                    {p.name}
                    <Tag>{kinds[p.kind]}</Tag>
                  </span>
                  <span className="block text-sm text-dim">
                    {t('{n, plural, one {# linked account} other {# linked accounts}}', { n: p.users })}
                    {p.allowSignup && ` · ${t('creates accounts')}`}
                  </span>
                </span>
                {can && (
                  <>
                    <Toggle
                      label={<span className="sr-only">{t('{name} is on', { name: p.name })}</span>}
                      checked={p.enabled}
                      onChange={(enabled) =>
                        void act.run(() =>
                          api.patch('/admin/identity-providers/{providerId}', {
                            path: { providerId: p.id },
                            body: { enabled },
                          }),
                        )
                      }
                    />
                    <Menu
                      label={t('Actions for {name}', { name: p.name })}
                      items={[
                        { icon: <Pencil />, label: t('Change'), onClick: () => setEdit(p) },
                        {
                          label: t('Delete'),
                          danger: true,
                          icon: <Trash2 />,
                          onClick: async () => {
                            if (
                              await confirm({
                                title: t('Delete {name}?', { name: p.name }),
                                body: t(
                                  'People without a password can no longer sign in until they reset it.',
                                ),
                                action: t('Delete'),
                                danger: true,
                              })
                            )
                              void act.run(() =>
                                api.delete('/admin/identity-providers/{providerId}', {
                                  path: { providerId: p.id },
                                }),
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
      </Panel>
      {edit && <ProviderForm p={edit} onClose={() => setEdit(null)} />}
    </>
  )
}
function ProviderForm({ p, onClose }: { p: Partial<Provider>; onClose: () => void }) {
  const [f, setF] = useState({
    name: p.name ?? '',
    slug: p.slug ?? '',
    issuer: p.issuer ?? '',
    clientId: p.clientId ?? '',
    clientSecret: '',
    scopes: p.scopes ?? '',
    allowSignup: p.allowSignup ?? false,
    joinGuild: p.joinGuild ?? false,
    guildId: p.guildId ?? '',
    botToken: '',
  })
  const set = (x: Partial<typeof f>) => setF({ ...f, ...x })
  const callback = p.callbackUrl ?? `${location.origin}/api/v1/auth/oidc/${f.slug || '…'}/callback`
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={p.id ? t('Change {name}', { name: p.name! }) : t('Add {name}', { name: kinds[p.kind!] })}
    >
      <Form
        submit={t('Save')}
        cancel={onClose}
        onSubmit={async () => {
          const { clientSecret, botToken, ...r } = f
          const body = { ...r, issuer: f.issuer || null }
          await (p.id
            ? api.patch('/admin/identity-providers/{providerId}', {
                path: { providerId: p.id },
                body: {
                  ...body,
                  ...(clientSecret ? { clientSecret } : {}),
                  ...(botToken ? { botToken } : {}),
                },
              })
            : api.post('/admin/identity-providers', {
                body: { ...body, clientSecret, botToken, kind: p.kind! },
              }))
          await refresh('/admin/identity-providers')
          await loadLook()
          onClose()
        }}
      >
        <Note title={t('Create an application at {name} first', { name: kinds[p.kind!] })}>
          <p className="mb-2">{t('Enter this address there as redirect URL:')}</p>
          <Code>{callback}</Code>
        </Note>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name on the button')} name="name">
            <Input required value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t('Short name')} name="slug" hint={t('Part of the redirect URL')}>
            <Input
              required
              pattern="[a-z0-9\-]{1,40}"
              value={f.slug}
              onChange={(e) => set({ slug: e.target.value })}
            />
          </Field>
        </div>
        {p.kind === 'oidc' && (
          <Field label={t('Issuer')} name="issuer">
            <Input
              type="url"
              required
              placeholder="https://login.example.com/realms/main"
              value={f.issuer}
              onChange={(e) => set({ issuer: e.target.value })}
            />
          </Field>
        )}
        <Field label={t('Client ID')} name="clientId">
          <Input
            required
            autoComplete="off"
            value={f.clientId}
            onChange={(e) => set({ clientId: e.target.value })}
          />
        </Field>
        <Field
          label={t('Client secret')}
          name="clientSecret"
          hint={p.id ? t('Empty keeps the current one.') : undefined}
        >
          <PasswordInput
            required={!p.id}
            autoComplete="off"
            value={f.clientSecret}
            onChange={(e) => set({ clientSecret: e.target.value })}
          />
        </Field>
        {p.kind === 'oidc' && (
          <Field label={t('Scopes')} optional>
            <Input
              placeholder="openid email profile"
              value={f.scopes}
              onChange={(e) => set({ scopes: e.target.value })}
            />
          </Field>
        )}
        <Toggle
          label={t('New people can create an account with it')}
          checked={f.allowSignup}
          onChange={(allowSignup) => set({ allowSignup })}
        />
        {p.kind === 'discord' && (
          <Toggle
            label={t('Add people to a Discord server when they sign in')}
            checked={f.joinGuild}
            onChange={(joinGuild) => set({ joinGuild })}
          />
        )}
        {p.kind === 'discord' && f.joinGuild && (
          <>
            <Field
              label={t('Discord server ID')}
              name="guildId"
              hint={t('Turn on developer mode in Discord, then right-click the server and copy its ID.')}
            >
              <Input
                required
                inputMode="numeric"
                pattern="[0-9]{17,20}"
                value={f.guildId}
                onChange={(e) => set({ guildId: e.target.value.trim() })}
              />
            </Field>
            <Field
              label={t('Bot token')}
              name="botToken"
              hint={
                p.hasBotToken
                  ? t('Empty keeps the current one.')
                  : t(
                      'From the same Discord application. The bot must be on the server and be allowed to create invites.',
                    )
              }
            >
              <PasswordInput
                required={!p.hasBotToken}
                autoComplete="off"
                value={f.botToken}
                onChange={(e) => set({ botToken: e.target.value })}
              />
            </Field>
          </>
        )}
      </Form>
    </Dialog>
  )
}

// ── System ────────────────────────────────────────────────────────────────────
const channels = () => [
  { value: 'stable', label: t('Stable') },
  { value: 'beta', label: t('Beta') },
]
function AutomaticUpdates({ s }: { s: Settings }) {
  const u = useApi('/admin/system/updates').data
  return (
    <Group
      s={s}
      name="updates"
      title={t('Automatic updates')}
      description={t(
        'Airlink backs itself up first and goes back to the old version if the new one does not start. Servers keep running.',
      )}
    >
      {(g, set) => (
        <>
          <Toggle
            label={t('Install updates by itself')}
            hint={t(
              'First the panel, then the daemon of one node after another. If a node fails, the others wait.',
            )}
            checked={g.auto}
            onChange={(auto) => set({ auto })}
          />
          {u && !u.automatic && (
            <Note kind="warn" title={t('This panel cannot update itself')}>
              {t('It was not set up with the installer. Nodes that were are still updated.')}
            </Note>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              label={t('Versions')}
              hint={u?.source ? t('Chosen on the machine with airlink update --channel') : undefined}
            >
              {u?.source ? (
                <Input disabled value={t('Newest code')} />
              ) : (
                <Select
                  value={g.channel}
                  onChange={(e) => set({ channel: e.target.value })}
                  options={channels()}
                />
              )}
            </Field>
            <Field label={t('Not before')} hint={t('In the time zone of the panel')}>
              <Select
                value={String(g.windowStart)}
                onChange={(e) => set({ windowStart: Number(e.target.value) })}
                options={Array.from({ length: 24 }, (_, h) => ({
                  value: String(h),
                  label: `${String(h).padStart(2, '0')}:00`,
                }))}
              />
            </Field>
            <Field label={t('For hours')}>
              <NumberInput
                min={1}
                max={24}
                value={g.windowHours}
                onChange={(windowHours) => set({ windowHours })}
              />
            </Field>
          </div>
        </>
      )}
    </Group>
  )
}
export function SystemPage() {
  const can = useCan()('admin.settings.manage')
  const s = useApi('/admin/settings')
  return (
    <div className="grid gap-5">
      <PageHeader title={t('Updates and backups')} />
      {can && <Updates />}
      {s.data && <AutomaticUpdates s={s.data} />}
      {can && <Backups />}
      <Load q={s}>{s.data && <PanelBackupSettings s={s.data} />}</Load>
    </div>
  )
}
function PanelBackupSettings({ s }: { s: Settings }) {
  const targets = (
    useApi('/admin/backup-targets', useCan()('admin.backups.manage') ? {} : null).data ?? []
  ).filter((x) => x.kind !== 'local')
  return (
    <Group s={s} name="panelBackups" title={t('Automatic backups of the panel')}>
      {(g, set) => (
        <>
          <Toggle label={t('Every day')} checked={g.auto} onChange={(auto) => set({ auto })} />
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t('At')}>
              <Select
                value={String(g.hour)}
                onChange={(e) => set({ hour: Number(e.target.value) })}
                options={Array.from({ length: 24 }, (_, h) => ({
                  value: String(h),
                  label: `${String(h).padStart(2, '0')}:00`,
                }))}
              />
            </Field>
            <Field label={t('Keep')} hint={t('Number of backups')}>
              <NumberInput min={1} max={365} value={g.keep} onChange={(keep) => set({ keep })} />
            </Field>
            <Field label={t('Also copy to')}>
              <Select
                value={g.targetId ?? ''}
                onChange={(e) => set({ targetId: e.target.value || null })}
                options={[
                  { value: '', label: t('Nowhere') },
                  ...targets.map((x) => ({ value: x.id, label: x.name })),
                ]}
              />
            </Field>
          </div>
        </>
      )}
    </Group>
  )
}
function Address() {
  const [busy, setBusy] = useState(false)
  const q = useApi('/admin/system/address', {}, { refetchInterval: busy ? 3000 : 60_000 })
  const [domain, setDomain] = useState('')
  const act = useAction(async () => {
    await api.post('/admin/system/address', { body: { domain: domain.trim().toLowerCase() } })
    setBusy(true)
    await refresh('/admin/system/address')
  })
  const d = q.data
  const last = d?.last
  useEffect(() => {
    if (busy && last?.domain === domain.trim().toLowerCase() && last.state !== 'running') setBusy(false)
  }, [busy, last, domain])
  const waiting = busy || last?.state === 'running'
  const moved =
    last?.state === 'succeeded' && !location.hostname.endsWith(last.domain) && d?.url.includes(last.domain)
  return (
    <Panel title={t('Address')}>
      <Load q={q}>
        {d && (
          <div className="grid gap-4">
            <p>{t('People open the panel at {url}', { url: d.url })}</p>
            {moved && (
              <Note
                title={t('The panel has moved')}
                actions={
                  <a className="link" href={d.url}>
                    {t('Open the new address')}
                  </a>
                }
              >
                {t('This address keeps working. Sign in again at the new one.')}
              </Note>
            )}
            {last?.state === 'failed' && !waiting && (
              <Note kind="bad" title={t('{domain} could not be used', { domain: last.domain })}>
                {last.message}
              </Note>
            )}
            {!d.trusted && !waiting && (
              <Note kind="warn" title={t('Browsers do not trust the certificate of this panel')}>
                {t(
                  'With a domain you get a trusted certificate. Passkeys and logins through other services need a domain too.',
                )}
              </Note>
            )}
            {d.automatic ? (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  void act.run()
                }}
              >
                <Field
                  className="min-w-60 flex-1"
                  label={t('Domain')}
                  hint={t('It has to point to this machine already. Ports 80 and 443 have to be open.')}
                >
                  <Input
                    value={domain}
                    placeholder="panel.example.com"
                    onChange={(e) => setDomain(e.target.value)}
                    required
                  />
                </Field>
                <Button type="submit" busy={act.busy || waiting}>
                  {waiting ? t('Getting a certificate') : t('Use this domain')}
                </Button>
              </form>
            ) : (
              <>
                <p className="text-dim">{t('Run this on the machine of the panel to change it:')}</p>
                <Code>airlink address panel.example.com</Code>
              </>
            )}
          </div>
        )}
      </Load>
    </Panel>
  )
}
function Updates() {
  const q = useApi('/admin/system/updates', {}, { refetchInterval: 5000 })
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/system/updates')
  })
  const d = q.data
  const last = d?.last as
    | { to: string; state: 'running' | 'succeeded' | 'failed' | 'rolled_back'; message?: string }
    | null
    | undefined
  return (
    <Panel
      title={t('Updates')}
      actions={
        <Button
          busy={act.busy}
          disabled={!d?.configured}
          onClick={() => act.run(() => api.post('/admin/system/updates/check'))}
        >
          {t('Look for updates')}
        </Button>
      }
    >
      <Load q={q}>
        {d && (
          <div className="grid gap-4">
            <p>
              {t('Installed: Airlink {version}', { version: d.version })}
              {d.checkedAt && (
                <span className="text-dim"> · {t('checked {time}', { time: ago(d.checkedAt) })}</span>
              )}
            </p>
            {d.error && (
              <Note kind="warn" title={t('The last check failed')}>
                {d.error}
              </Note>
            )}
            {last && (last.state === 'failed' || last.state === 'rolled_back') && (
              <Note
                kind="bad"
                title={
                  last.state === 'rolled_back'
                    ? t('Version {version} did not start, so the old one is back', { version: last.to })
                    : t('The update to {version} failed', { version: last.to })
                }
              >
                {last.message}
              </Note>
            )}
            {d.available ? (
              <Note
                title={t('Airlink {version} from {date}', {
                  version: d.available.version,
                  date: date(d.available.publishedAt),
                })}
                actions={
                  d.automatic ? (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={async () => {
                        if (
                          await confirm({
                            title: t('Update to {version}?', { version: d.available!.version }),
                            body: t('The panel is away for about a minute. Servers keep running.'),
                            action: t('Update'),
                          })
                        )
                          void act.run(async () => {
                            await api.post('/admin/system/updates/panel')
                            toast(t('The update starts. This page reconnects by itself.'))
                          })
                      }}
                    >
                      {t('Update')}
                    </Button>
                  ) : undefined
                }
              >
                <Markdown text={d.available.notes} />
                {d.available.notesUrl && (
                  <a className="link" href={d.available.notesUrl} target="_blank" rel="noreferrer">
                    {t('Read more')}
                  </a>
                )}
                {!d.automatic && (
                  <>
                    <p className="mt-2">{t('Run this on the machine of the panel:')}</p>
                    <Code>airlink update</Code>
                  </>
                )}
              </Note>
            ) : (
              <p className="text-dim">
                {d.configured ? t('This is the newest version.') : t('No update source is configured.')}
              </p>
            )}
            {d.nodes.length > 0 && (
              <ul className="rows rounded-md border">
                {d.nodes.map((n) => (
                  <li key={n.id} className="flex items-center gap-3 px-3 py-2">
                    <span className="flex-1">
                      {n.name} <span className="text-dim">{n.version ?? '–'}</span>
                    </span>
                    {!n.online ? (
                      <Badge tone="bad">{t('Offline')}</Badge>
                    ) : n.outdated ? (
                      <Button
                        size="sm"
                        busy={act.busy}
                        onClick={() =>
                          act.run(async () => {
                            await api.post('/admin/system/updates/nodes/{nodeId}', { path: { nodeId: n.id } })
                            toast(t('The daemon updates itself. Servers keep running.'))
                          })
                        }
                      >
                        {t('Update')}
                      </Button>
                    ) : (
                      <span className="text-sm text-dim">{t('up to date')}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Load>
    </Panel>
  )
}
function Backups() {
  const q = useApi('/admin/system/backups')
  const act = useAction(async (fn: () => Promise<unknown>) => {
    await fn()
    await refresh('/admin/system/backups')
  })
  return (
    <Panel
      flush
      title={t('Backups of the panel')}
      description={t('Accounts, servers, settings and keys. Not the files of servers.')}
      actions={
        <Button
          busy={act.busy}
          onClick={() =>
            act.run(async () => {
              showJob((await api.post('/admin/system/backups')).jobId)
            })
          }
        >
          {t('Back up now')}
        </Button>
      }
    >
      <Load q={q}>
        {q.data && (
          <>
            <div className="border-b px-4 py-3">
              <Note kind="warn" title={t('Keep the key somewhere else')}>
                {t('Backups can only be read with the key in {file}. Copy this file to a safe place.', {
                  file: q.data.keyFile,
                })}
              </Note>
            </div>
            {q.data.items.length ? (
              <ul className="rows">
                {q.data.items.map((b) => (
                  <li key={b.name} className="flex items-center gap-3 px-4 py-2">
                    <span className="min-w-0 flex-1">
                      {dateTime(b.createdAt)} <span className="text-dim">{bytes(b.size)}</span>
                      {b.key !== q.data!.key && <Tag>{t('other key')}</Tag>}
                    </span>
                    <LinkButton size="sm" href={`/api/v1/admin/system/backups/${encodeURIComponent(b.name)}`}>
                      {t('Download')}
                    </LinkButton>
                    <Menu
                      label={t('Actions for {name}', { name: dateTime(b.createdAt) })}
                      items={[
                        {
                          label: t('Delete'),
                          danger: true,
                          icon: <Trash2 />,
                          onClick: async () => {
                            if (
                              await confirm({
                                title: t('Delete this backup?'),
                                body: t('This cannot be undone.'),
                                action: t('Delete'),
                                danger: true,
                              })
                            )
                              void act.run(() =>
                                api.delete('/admin/system/backups/{name}', { path: { name: b.name } }),
                              )
                          },
                        },
                      ]}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title={t('No backups yet')} />
            )}
          </>
        )}
      </Load>
    </Panel>
  )
}

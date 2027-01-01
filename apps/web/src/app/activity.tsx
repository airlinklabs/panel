import { Download } from 'lucide-react'
import { useState } from 'react'
import { type Item, type Result, usePages } from '../lib/api.ts'
import { dateTime } from '../lib/format.ts'
import { msg, t } from '../lib/i18n.ts'
import { place } from '../lib/place.ts'
import {
  EmptyState,
  Input,
  LinkButton,
  Load,
  More,
  PageHeader,
  Select,
  Sensitive,
  useDebounced,
} from '../ui/core.tsx'
import { DateInput } from '../ui/date.tsx'

type Entry = Item<Result<'/servers/{serverId}/activity'>>
const things: Record<string, string> = {
  'account.api_key': msg('API key'),
  'account.passkey': msg('Passkey'),
  'account.ssh_key': msg('SSH key'),
  'account.totp': msg('Two-factor authentication'),
  'account.session': msg('Device'),
  alert_rule: msg('Alert rule'),
  alert: msg('Alert'),
  announcement: msg('Announcement'),
  backup_target: msg('Backup storage'),
  database_host: msg('Database host'),
  domain: msg('Domain'),
  extension: msg('Extension'),
  identity_provider: msg('Sign-in provider'),
  image: msg('Egg'),
  location: msg('Location'),
  migration: msg('Migration'),
  mount: msg('Mount'),
  node: msg('Node'),
  'node.allocations': msg('Ports of a node'),
  'node.backup': msg('Node backup'),
  'node.tunnel': msg('Internet connection of a node'),
  notification_channel: msg('Notification channel'),
  'panel.backup': msg('Panel backup'),
  registry: msg('Image registry'),
  role: msg('Role'),
  'server.minecraft.content': msg('Plugin or mod'),
  'server.automation': msg('Automation'),
  'server.backup': msg('Backup'),
  'server.version': msg('Version'),
  'server.database': msg('Database'),
  'server.firewall': msg('Firewall'),
  'server.network': msg('Port'),
  'server.subdomain': msg('Subdomain'),
  'server.site': msg('Website'),
  'server.address': msg('Domain'),
  'server.user': msg('Access'),
  'server.startup': msg('Startup'),
  server: msg('Server'),
  settings: msg('Settings'),
  vm: msg('Virtual machine'),
  'vm.backup': msg('Backup of a machine'),
  'vm.cluster': msg('Cluster'),
  'vm.disk': msg('Disk of a machine'),
  'vm.forward': msg('Port of a machine'),
  'vm.host': msg('Virtualization'),
  'vm.image': msg('Machine image'),
  'vm.network': msg('Machine network'),
  'vm.pool': msg('Storage'),
  'vm.tunnel': msg('WireGuard tunnel'),
  template: msg('Template'),
  ticket: msg('Ticket'),
  user: msg('Person'),
  webhook: msg('Webhook'),
  account: msg('Account'),
  'server.minecraft.world': msg('World'),
  'server.minecraft.resourcepack': msg('Resource pack'),
  'server.minecraft.datapack': msg('Datapack'),
  'server.files.trash': msg('Recycle bin'),
}
const verbs: Record<string, string> = {
  create: msg('created'),
  delete: msg('deleted'),
  update: msg('changed'),
  add: msg('added'),
  remove: msg('removed'),
  install: msg('installed'),
  pin: msg('pinned'),
  unpin: msg('unpinned'),
  enable: msg('turned on'),
  disable: msg('turned off'),
  restore: msg('restored'),
  download: msg('downloaded'),
  start: msg('started'),
  finish: msg('finished'),
  import: msg('imported'),
  export: msg('exported'),
  run: msg('started by hand'),
  rotate: msg('password changed'),
  hook: msg('webhook address created'),
  query: msg('query run'),
  revoke: msg('signed out'),
  empty: msg('emptied'),
  invite: msg('invited'),
  uninvite: msg('invitation withdrawn'),
  suspend: msg('suspended'),
  unsuspend: msg('suspension lifted'),
  settings: msg('settings changed'),
  theme: msg('theme changed'),
  apply: msg('applied'),
  merge: msg('merged'),
  switch: msg('switched'),
  reset: msg('reset'),
  row_insert: msg('row added'),
  row_update: msg('row changed'),
  row_delete: msg('row deleted'),
  backup: msg('backed up'),
  enroll: msg('connected'),
  drain: msg('being emptied'),
  roles: msg('roles changed'),
  revoke_all: msg('all signed out'),
}
const whole: Record<string, string> = {
  'vm.release': msg('Virtual machine released'),
  'vm.firewall': msg('Firewall of a machine changed'),
  'vm.network': msg('Addresses of a machine changed'),
  'vm.name': msg('Name of a machine changed'),
  'vm.login': msg('Login of a machine changed'),
  'vm.credentials': msg('Password of a machine shown'),
  'vm.cloud': msg('cloud-init of a machine changed'),
  'vm.iso': msg('Installation disk changed'),
  'vm.move': msg('Virtual machine moved'),
  'vm.reinstall': msg('Virtual machine installed again'),
  'vm.backup.plan': msg('Automatic backups of a machine changed'),
  'vm.disk.grow': msg('Disk of a machine enlarged'),
  'vm.power.start': msg('Virtual machine started'),
  'vm.power.stop': msg('Virtual machine shut down'),
  'vm.power.restart': msg('Virtual machine restarted'),
  'vm.power.reset': msg('Virtual machine reset'),
  'vm.power.kill': msg('Virtual machine switched off'),
  'auth.login': msg('Signed in'),
  'account.password': msg('Password changed'),
  'account.email': msg('Email address changed'),
  'account.recovery_codes': msg('Recovery codes replaced'),
  'account.export': msg('Account data downloaded'),
  'account.desktop.open': msg('Opened in a program on the PC'),
  'assistant.allow': msg('Actions of the assistant allowed'),
  'assistant.model.create': msg('AI model added'),
  'assistant.model.update': msg('AI model changed'),
  'assistant.model.delete': msg('AI model removed'),
  'account.mcp.approve': msg('AI action approved'),
  'account.mcp.deny': msg('AI action denied'),
  'cli.admin.disable_2fa': msg('Two-step login turned off on the command line'),
  'sftp.login': msg('Signed in with SFTP'),
  'cli.admin.create': msg('Administrator created on the command line'),
  'cli.admin.grant': msg('Administrator rights given on the command line'),
  'cli.admin.reset': msg('Password reset on the command line'),
  'job.cancel': msg('Task cancelled'),
  'panel.update': msg('Panel update started'),
  'panel.address': msg('Address of the panel changed'),
  'radar.scan': msg('Malware scan started'),
  'radar.quarantine': msg('File quarantined'),
  'radar.restore': msg('File returned from quarantine'),
  'radar.ignore': msg('Finding ignored'),
  'server.site.publish': msg('Website published'),
  'server.address.main': msg('Main domain changed'),
  'server.power.start': msg('Started'),
  'server.power.stop': msg('Stopped'),
  'server.power.restart': msg('Restarted'),
  'server.power.kill': msg('Forced to stop'),
  'server.crash': msg('Crashed'),
  'server.build': msg('Limits changed'),
  'server.console.command': msg('Command sent'),
  'server.console.share': msg('Log shared'),
  'server.files.write': msg('File changed'),
  'server.files.upload': msg('File uploaded'),
  'server.files.download': msg('File downloaded'),
  'server.files.delete': msg('Files deleted'),
  'server.files.move': msg('Files moved'),
  'server.files.mkdir': msg('Folder created'),
  'server.files.chmod': msg('File permissions changed'),
  'server.files.restore': msg('Files restored'),
  'server.files.archive': msg('Archive created'),
  'server.files.extract': msg('Archive extracted'),
  'server.files.copy': msg('Files copied'),
  'server.files.fetch': msg('File downloaded to the server'),
  'server.git.connect': msg('Repository connected'),
  'server.git.disconnect': msg('Repository disconnected'),
  'server.git.deploy': msg('Deployed from Git'),
  'server.image_version': msg('Egg version changed'),
  'server.reinstall': msg('Reinstalled'),
  'server.sftp.password': msg('SFTP sign-in'),
  'server.support.grant': msg('Support access given'),
  'server.support.revoke': msg('Support access withdrawn'),
  'server.support.access': msg('Support opened the server'),
  'server.storage': msg('Moved to another disk'),
  'server.transfer': msg('Moved to another node'),
  'server.transfer_ownership': msg('Owner changed'),
  'settings.secret': msg('Secret setting changed'),
  'ticket.categories': msg('Ticket categories changed'),
  'user.impersonate': msg('Viewed the panel as this person'),
  'user.login_link': msg('Created a sign-in link for this person'),
  'user.impersonate_end': msg('Stopped viewing as this person'),
  'user.sign_out': msg('Signed out on all devices'),
  'server.minecraft.player.ban': msg('Player banned'),
  'server.minecraft.player.pardon': msg('Ban of a player lifted'),
  'server.minecraft.player.ban-ip': msg('IP address banned'),
  'server.minecraft.player.pardon-ip': msg('Ban of an IP address lifted'),
  'server.minecraft.player.op': msg('Operator rights given'),
  'server.minecraft.player.deop': msg('Operator rights taken'),
  'server.minecraft.player.kick': msg('Player kicked'),
  'server.minecraft.player.message': msg('Message sent to a player'),
  'server.minecraft.player.whitelist.add': msg('Player added to the whitelist'),
  'server.minecraft.player.whitelist.remove': msg('Player removed from the whitelist'),
  'server.minecraft.player.whitelist.on': msg('Whitelist turned on'),
  'server.minecraft.player.whitelist.off': msg('Whitelist turned off'),
  'server.sftp.login': msg('Signed in with SFTP'),
  'server.mount.attach': msg('Shared folder added'),
  'server.mount.detach': msg('Shared folder removed'),
  'server.files.rename': msg('Files renamed'),
  'server.minecraft.software': msg('Software changed'),
  'server.minecraft.tools': msg('Minecraft tools changed'),
  'server.minecraft.config': msg('Game settings changed'),
  'server.minecraft.content.install': msg('Plugins or mods installed'),
  'server.minecraft.datapacks': msg('Datapacks changed'),
  'server.minecraft.eula': msg('EULA accepted'),
  'server.minecraft.flags': msg('Java flags changed'),
  'server.minecraft.modpack': msg('Modpack installed'),
  'server.minecraft.motd': msg('Server list message changed'),
  'server.minecraft.setup': msg('Guided setup run'),
  'server.minecraft.spark': msg('Profile recorded'),
}
export function actionName(a: string): string {
  if (whole[a]) return t(whole[a]!)
  const i = a.lastIndexOf('.')
  const [thing, verb] = [a.slice(0, i), a.slice(i + 1)]
  return things[thing] && verbs[verb]
    ? t('{thing} {verb}', { thing: t(things[thing]!), verb: t(verbs[verb]!) })
    : a
}
const brief = (v: unknown): string =>
  v === null || v === undefined
    ? '–'
    : Array.isArray(v) && v.every((x) => typeof x !== 'object')
      ? v.join(', ')
      : typeof v === 'object'
        ? JSON.stringify(v)
        : v === true
          ? t('Yes')
          : v === false
            ? t('No')
            : crash[String(v)]
              ? t(crash[String(v)]!)
              : String(v)
const crash: Record<string, string> = {
  missing_file: msg('A file is missing'),
  out_of_memory: msg('Not enough memory'),
}
export function Changes({ value }: { value: unknown }) {
  const l = Object.entries((value ?? {}) as Record<string, unknown>).filter(
    ([k, v]) =>
      k !== 'log' &&
      !(k === 'oom' && !v) &&
      !/Id$/.test(k) &&
      v !== null &&
      v !== '' &&
      !(Array.isArray(v) && !v.length),
  )
  const log = (value as { log?: unknown } | null)?.log
  if (!l.length && !log) return null
  return (
    <dl className="grid min-w-0 grid-cols-1 gap-0.5 text-sm text-dim">
      {l.slice(0, 12).map(([k, v]) => {
        const d = v as { from?: unknown; to?: unknown } | null
        const diff = d && typeof d === 'object' && 'to' in d
        return (
          <div key={k} className="flex gap-2">
            <dt className="flex-none">{keyName(k)}</dt>
            <dd className="min-w-0 truncate text-ink" title={brief(v).slice(0, 2000)}>
              {diff ? (
                <>
                  {'from' in d && (
                    <>
                      <s className="text-dim">{brief(d.from).slice(0, 200)}</s>{' '}
                    </>
                  )}
                  {brief(d.to).slice(0, 200)}
                </>
              ) : (
                brief(v).slice(0, 300)
              )}
            </dd>
          </div>
        )
      })}
      {Array.isArray(log) && log.length > 0 && (
        <details>
          <summary>{t('Last lines of the console')}</summary>
          <pre className="mt-1 max-h-48 overflow-auto rounded-md border bg-term p-2 font-mono text-xs whitespace-pre-wrap">
            {log.join('\n')}
          </pre>
        </details>
      )}
    </dl>
  )
}
const keys: Record<string, string> = {
  exitCode: msg('Exit code'),
  reason: msg('Reason'),
  oom: msg('Out of memory'),
  seconds: msg('Ran for (seconds)'),
  path: msg('File'),
  size: msg('Size'),
  name: msg('Name'),
  image: msg('Egg'),
  files: msg('Files'),
  player: msg('Player'),
}
const keyName = (k: string) =>
  keys[k]
    ? t(keys[k]!)
    : k
        .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .replace(/^./, (c) => c.toUpperCase())
const filters: [string, string][] = [
  ['server.power', msg('Power')],
  ['server.console', msg('Console')],
  ['server.files', msg('Files')],
  ['server.backup', msg('Backups')],
  ['server.database', msg('Databases')],
  ['server.user', msg('Access')],
  ['server.minecraft', 'Minecraft'],
]
const adminFilters: [string, string][] = [
  ['auth', msg('Sign-ins')],
  ['account', msg('Accounts')],
  ['user', msg('People')],
  ['role', msg('Roles')],
  ['server', msg('Servers')],
  ['node', msg('Nodes')],
  ['vm', msg('Virtual machines')],
  ['image', msg('Eggs')],
  ['settings', msg('Settings')],
  ['extension', msg('Extensions')],
  ['radar', msg('Malware')],
]
/** One list for a server, an account or the whole panel. */
export function ActivityList({
  path,
  params,
  title,
  download,
  admin,
}: {
  path: '/servers/{serverId}/activity' | '/account/activity' | '/admin/audit'
  params?: Record<string, string>
  title: string
  download?: string
  admin?: boolean
}) {
  const [search, setSearch] = useState('')
  const [action, setAction] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const actorId = admin ? (new URLSearchParams(place.search).get('actor') ?? '') : ''
  const query = {
    search: useDebounced(search),
    action,
    ...(actorId ? { actorId } : {}),
    ...(from ? { from: new Date(from).toISOString() } : {}),
    ...(to ? { to: new Date(new Date(to).getTime() + 86_400_000).toISOString() } : {}),
    limit: 50,
  }
  const q = usePages(path as '/account/activity', { ...(params ? { path: params } : {}), query } as any)
  const own = path === '/account/activity'
  return (
    <>
      <PageHeader
        title={title}
        actions={
          <>
            <Input
              type="search"
              aria-label={t('Search')}
              placeholder={t('Search')}
              className="w-48! max-sm:w-full!"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {!own && (
              <>
                <Select
                  aria-label={t('Kind')}
                  className="w-36"
                  value={action}
                  onChange={(e) => setAction(e.target.value)}
                  options={[
                    { value: '', label: t('Everything') },
                    ...(admin ? adminFilters : filters).map(([value, l]) => ({ value, label: t(l) })),
                  ]}
                />
                <DateInput
                  aria-label={t('From')}
                  placeholder={t('From')}
                  className="w-40"
                  value={from}
                  onChange={setFrom}
                />
                <DateInput
                  aria-label={t('To')}
                  placeholder={t('To')}
                  className="w-40"
                  value={to}
                  onChange={setTo}
                />
              </>
            )}
            {download && (
              <LinkButton
                href={`/api/v1${download}?${new URLSearchParams(
                  Object.entries(query)
                    .filter(([k, v]) => v && k !== 'limit')
                    .map(([k, v]) => [k, String(v)]),
                )}`}
                icon={<Download className="size-4" />}
              >
                CSV
              </LinkButton>
            )}
          </>
        }
      />
      <div className="panel">
        <Load q={q} rows={8} empty={!q.items.length && <EmptyState title={t('No activity')} />}>
          <ul className="rows">
            {(q.items as Entry[]).map((e) => (
              <li
                key={e.id}
                className="grid grid-cols-1 gap-x-6 gap-y-1 px-4 py-2.5 md:grid-cols-[220px_minmax(0,1fr)_200px]"
              >
                <span className="font-medium">{actionName(e.action)}</span>
                <Changes value={e.changes} />
                <span className="text-sm text-dim md:col-start-3 md:text-end">
                  {!own && <span className="text-ink">{e.actorName ?? t('System')} </span>}
                  {e.via === 'assistant' && <span>{t('with the assistant')} </span>}
                  {e.impersonatorId && <span>({t('by an administrator')}) </span>}
                  <time className="block" dateTime={String(e.at)}>
                    {dateTime(e.at)}
                  </time>
                  {e.ip && <Sensitive>{e.ip}</Sensitive>}
                </span>
              </li>
            ))}
          </ul>
          <More q={q} />
        </Load>
      </div>
    </>
  )
}

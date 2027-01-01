import { adminPermissions, serverPermissions } from '@airlink/schemas/permissions'
import { useState } from 'react'
import { msg, t } from '../lib/i18n.ts'
import { Checkbox, Input } from '../ui/core.tsx'

const groups: Record<string, string> = {
  vms: msg('Virtual machines'),
  console: msg('Console'),
  power: msg('Power'),
  files: msg('Files'),
  backups: msg('Backups'),
  databases: msg('Databases'),
  network: msg('Network'),
  automations: msg('Automations'),
  startup: msg('Startup'),
  users: msg('People'),
  activity: msg('Activity'),
  settings: msg('Settings'),
  git: 'Git',
  players: msg('Players'),
  content: msg('Plugins and mods'),
  assistant: msg('Assistant'),
  overview: msg('Overview'),
  roles: msg('Roles'),
  nodes: msg('Nodes'),
  servers: msg('Servers'),
  images: msg('Eggs'),
  infrastructure: msg('Infrastructure'),
  audit: msg('Activity'),
  operations: msg('Operations'),
}
const names: Record<string, string> = {
  'server.console.read': msg('Read the console'),
  'server.console.send': msg('Send commands'),
  'server.power.start': msg('Start'),
  'server.power.stop': msg('Stop'),
  'server.power.restart': msg('Restart'),
  'server.power.kill': msg('Force stop'),
  'server.files.read': msg('Read and download files'),
  'server.files.write': msg('Change and upload files'),
  'server.files.delete': msg('Delete files'),
  'server.files.sftp': msg('Connect with SFTP'),
  'server.backups.read': msg('See backups'),
  'server.backups.create': msg('Create backups'),
  'server.backups.delete': msg('Delete backups'),
  'server.backups.restore': msg('Restore backups'),
  'server.backups.download': msg('Download backups'),
  'server.databases.read': msg('See databases'),
  'server.databases.credentials': msg('See database passwords'),
  'server.databases.manage': msg('Create and delete databases'),
  'server.databases.browse': msg('Read and change data'),
  'server.network.read': msg('See ports and names'),
  'server.network.manage': msg('Change ports, names and the firewall'),
  'server.automations.read': msg('See automations'),
  'server.automations.manage': msg('Change automations'),
  'server.startup.read': msg('See startup settings'),
  'server.startup.update': msg('Change startup settings'),
  'server.users.read': msg('See who has access'),
  'server.users.manage': msg('Invite people and change their rights'),
  'server.activity.read': msg('See the activity log'),
  'server.settings.update': msg('Rename the server and change its behavior'),
  'server.settings.reinstall': msg('Reinstall'),
  'server.mounts.manage': msg('Attach mounts'),
  'server.git.read': msg('See deployments'),
  'server.git.manage': msg('Connect and deploy repositories'),
  'server.players.read': msg('See players'),
  'server.players.manage': msg('Kick, ban and promote players'),
  'server.content.read': msg('See plugins and mods'),
  'server.content.manage': msg('Install and remove plugins and mods'),
  'server.assistant.use': msg('Let the assistant work on this server with your rights'),
  'admin.overview.read': msg('See the overview and alerts'),
  'admin.users.read': msg('See people'),
  'admin.users.manage': msg('Create, change and suspend people'),
  'admin.users.impersonate': msg('View the panel as someone else'),
  'admin.roles.read': msg('See roles'),
  'admin.roles.manage': msg('Change roles'),
  'admin.nodes.read': msg('See nodes'),
  'admin.nodes.manage': msg('Add and change nodes'),
  'admin.servers.read': msg('See every server'),
  'admin.servers.create': msg('Create servers'),
  'admin.servers.manage': msg('Change, move and suspend servers'),
  'admin.servers.delete': msg('Delete servers'),
  'admin.images.read': msg('See eggs'),
  'admin.images.manage': msg('Change eggs'),
  'admin.databases.manage': msg('Manage database hosts'),
  'admin.backups.manage': msg('Manage backup storage'),
  'admin.mounts.manage': msg('Manage mounts'),
  'admin.domains.manage': msg('Manage domains'),
  'admin.settings.read': msg('See settings'),
  'admin.settings.manage': msg('Change settings'),
  'admin.extensions.manage': msg('Install extensions'),
  'admin.audit.read': msg('See all activity'),
  'admin.alerts.manage': msg('Change alert rules'),
  'admin.announcements.manage': msg('Write announcements'),
  'admin.tickets.read': msg('Read tickets'),
  'admin.tickets.manage': msg('Answer and assign tickets'),
  'admin.scanner.read': msg('See malware findings'),
  'admin.scanner.manage': msg('Scan and quarantine files'),
  'admin.vms.read': msg('See virtual machines'),
  'admin.vms.manage': msg('Manage virtual machines, their networks and storage'),
}
type Info = { group: string; implies?: readonly string[]; risk?: boolean }
const all: Record<string, Info> = { ...serverPermissions, ...adminPermissions }
export const permissionName = (p: string) => (p === '*' ? t('Everything') : t(names[p] ?? p))
/** Groups with a switch for all. What a right needs to work is chosen with it. */
export function Permissions({
  value,
  onChange,
  scope,
  allowed,
}: {
  value: string[]
  onChange: (v: string[]) => void
  scope: 'server' | 'admin' | 'both'
  allowed?: ((p: string) => boolean) | undefined
}) {
  const [q, setQ] = useState('')
  const keys = Object.keys(all).filter(
    (p) =>
      (scope === 'both' || p.startsWith(`${scope}.`)) &&
      (!q || permissionName(p).toLowerCase().includes(q.toLowerCase())),
  )
  const by = Map.groupBy(keys, (p) => `${p.split('.')[0]}:${all[p]!.group}`)
  const set = (add: string[], drop: string[]) => {
    const n = new Set(value.filter((p) => p !== '*'))
    for (const p of drop) {
      n.delete(p)
      for (const [k, i] of Object.entries(all)) if (i.implies?.includes(p)) n.delete(k)
    }
    for (const p of add) {
      n.add(p)
      for (const i of all[p]?.implies ?? []) n.add(i)
    }
    onChange([...n].sort())
  }
  const has = (p: string) => value.includes('*') || value.includes(p)
  return (
    <div className="grid gap-3">
      <Input
        type="search"
        aria-label={t('Search rights')}
        placeholder={t('Search rights')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {[...by].map(([g, l]) => {
          const ok = l.filter((p) => !allowed || allowed(p))
          const on = l.filter(has)
          return (
            <fieldset key={g} className="min-w-0">
              <legend className="mb-1 w-full border-b pb-1">
                <Checkbox
                  className="font-medium"
                  label={
                    <>
                      {t(groups[g.split(':')[1]!] ?? g)}
                      {scope === 'both' && g.startsWith('admin') && (
                        <span className="font-normal text-dim"> {t('administration')}</span>
                      )}
                    </>
                  }
                  disabled={!ok.length}
                  checked={on.length === l.length}
                  ref={(x: HTMLInputElement | null) => {
                    if (x) x.indeterminate = on.length > 0 && on.length < l.length
                  }}
                  onChange={() => (on.length === l.length ? set([], l) : set(ok, []))}
                />
              </legend>
              <div className="grid gap-1">
                {l.map((p) => (
                  <Checkbox
                    key={p}
                    label={permissionName(p)}
                    {...(all[p]!.risk ? { title: t('Give this only to people you trust.') } : {})}
                    disabled={!!allowed && !allowed(p)}
                    checked={has(p)}
                    onChange={(e) => set(e.target.checked ? [p] : [], e.target.checked ? [] : [p])}
                  />
                ))}
              </div>
            </fieldset>
          )
        })}
      </div>
    </div>
  )
}

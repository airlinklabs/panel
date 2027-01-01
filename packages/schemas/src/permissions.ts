/** The permission catalogue. Labels are translated in the web app by key. */
export const serverPermissions = {
  'server.console.read': { group: 'console' },
  'server.console.send': { group: 'console', implies: ['server.console.read'], risk: true },
  'server.power.start': { group: 'power' },
  'server.power.stop': { group: 'power' },
  'server.power.restart': { group: 'power' },
  'server.power.kill': { group: 'power', risk: true },
  'server.files.read': { group: 'files' },
  'server.files.write': { group: 'files', implies: ['server.files.read'], risk: true },
  'server.files.delete': { group: 'files', implies: ['server.files.read'], risk: true },
  'server.files.sftp': { group: 'files', implies: ['server.files.read'] },
  'server.backups.read': { group: 'backups' },
  'server.backups.create': { group: 'backups', implies: ['server.backups.read'] },
  'server.backups.delete': { group: 'backups', implies: ['server.backups.read'], risk: true },
  'server.backups.restore': { group: 'backups', implies: ['server.backups.read'], risk: true },
  'server.backups.download': { group: 'backups', implies: ['server.backups.read'], risk: true },
  'server.databases.read': { group: 'databases' },
  'server.databases.credentials': { group: 'databases', implies: ['server.databases.read'], risk: true },
  'server.databases.manage': { group: 'databases', implies: ['server.databases.read'], risk: true },
  'server.databases.browse': { group: 'databases', implies: ['server.databases.read'], risk: true },
  'server.network.read': { group: 'network' },
  'server.network.manage': { group: 'network', implies: ['server.network.read'] },
  'server.automations.read': { group: 'automations' },
  'server.automations.manage': { group: 'automations', implies: ['server.automations.read'], risk: true },
  'server.startup.read': { group: 'startup' },
  'server.startup.update': { group: 'startup', implies: ['server.startup.read'], risk: true },
  'server.users.read': { group: 'users' },
  'server.users.manage': { group: 'users', implies: ['server.users.read'], risk: true },
  'server.activity.read': { group: 'activity' },
  'server.settings.update': { group: 'settings' },
  'server.settings.reinstall': { group: 'settings', risk: true },
  'server.mounts.manage': { group: 'settings' },
  'server.git.read': { group: 'git' },
  'server.git.manage': { group: 'git', implies: ['server.git.read'], risk: true },
  'server.players.read': { group: 'players' },
  'server.players.manage': { group: 'players', implies: ['server.players.read'] },
  'server.content.read': { group: 'content' },
  'server.content.manage': { group: 'content', implies: ['server.content.read'], risk: true },
  /** The assistant does only what its person may do. Without this right it stays away from the server. */
  'server.assistant.use': { group: 'assistant' },
} as const satisfies Record<string, { group: string; implies?: readonly string[]; risk?: boolean }>

export const adminPermissions = {
  'admin.overview.read': { group: 'overview' },
  'admin.users.read': { group: 'users' },
  'admin.users.manage': { group: 'users', implies: ['admin.users.read'], risk: true },
  'admin.users.impersonate': { group: 'users', implies: ['admin.users.read'], risk: true },
  'admin.roles.read': { group: 'roles' },
  'admin.roles.manage': { group: 'roles', implies: ['admin.roles.read'], risk: true },
  'admin.nodes.read': { group: 'nodes', scoped: true },
  'admin.nodes.manage': { group: 'nodes', implies: ['admin.nodes.read'], risk: true, scoped: true },
  'admin.servers.read': { group: 'servers', scoped: true },
  'admin.servers.create': { group: 'servers', implies: ['admin.servers.read'], scoped: true },
  'admin.servers.manage': { group: 'servers', implies: ['admin.servers.read'], risk: true, scoped: true },
  'admin.servers.delete': { group: 'servers', implies: ['admin.servers.read'], risk: true, scoped: true },
  'admin.vms.read': { group: 'vms', scoped: true },
  'admin.vms.manage': { group: 'vms', implies: ['admin.vms.read'], risk: true, scoped: true },
  'admin.images.read': { group: 'images' },
  'admin.images.manage': { group: 'images', implies: ['admin.images.read'], risk: true },
  'admin.databases.manage': { group: 'infrastructure', risk: true },
  'admin.backups.manage': { group: 'infrastructure', risk: true },
  'admin.mounts.manage': { group: 'infrastructure', risk: true },
  'admin.domains.manage': { group: 'infrastructure', risk: true },
  'admin.settings.read': { group: 'settings' },
  'admin.settings.manage': { group: 'settings', implies: ['admin.settings.read'], risk: true },
  'admin.extensions.manage': { group: 'settings', risk: true },
  'admin.audit.read': { group: 'audit' },
  'admin.alerts.manage': { group: 'operations' },
  'admin.announcements.manage': { group: 'operations' },
  'admin.tickets.read': { group: 'operations' },
  'admin.tickets.manage': { group: 'operations', implies: ['admin.tickets.read'] },
  'admin.scanner.read': { group: 'operations' },
  'admin.scanner.manage': { group: 'operations', implies: ['admin.scanner.read'], risk: true },
} as const satisfies Record<
  string,
  { group: string; implies?: readonly string[]; risk?: boolean; scoped?: boolean }
>

export type ServerPermission = keyof typeof serverPermissions
export type AdminPermission = keyof typeof adminPermissions
export type Permission = ServerPermission | AdminPermission
export const allServerPermissions = Object.keys(serverPermissions) as ServerPermission[]
export const allAdminPermissions = Object.keys(adminPermissions) as AdminPermission[]
export const allPermissions: Permission[] = [...allServerPermissions, ...allAdminPermissions]

const catalogue: Record<string, { group: string; implies?: readonly string[] }> = {
  ...serverPermissions,
  ...adminPermissions,
}
export const isPermission = (v: string): v is Permission => v in catalogue

/** Adds implied permissions and drops unknown ones. Grants are always stored expanded. */
export function expandPermissions(input: readonly string[]): Permission[] {
  const out = new Set<string>()
  const add = (p: string) => {
    if (!isPermission(p) || out.has(p)) return
    out.add(p)
    for (const i of catalogue[p]?.implies ?? []) add(i)
  }
  input.forEach(add)
  return [...out].sort() as Permission[]
}

/** Everything that is gone without these rights: they and all that include them. */
export const withoutPermissions = (input: readonly string[]): Set<string> =>
  new Set(allPermissions.filter((p) => expandPermissions([p]).some((x) => input.includes(x))))

export const subuserPresets: Record<'viewer' | 'operator' | 'developer' | 'manager', ServerPermission[]> = {
  viewer: ['server.console.read', 'server.players.read', 'server.activity.read'],
  operator: [
    'server.console.send',
    'server.power.start',
    'server.power.stop',
    'server.power.restart',
    'server.players.manage',
    'server.backups.create',
  ],
  developer: [
    'server.console.send',
    'server.power.start',
    'server.power.stop',
    'server.power.restart',
    'server.power.kill',
    'server.files.write',
    'server.files.delete',
    'server.files.sftp',
    'server.startup.update',
    'server.databases.credentials',
    'server.databases.browse',
    'server.content.manage',
    'server.git.manage',
    'server.backups.create',
  ],
  manager: allServerPermissions,
}

import { z } from 'zod'
import { type RouteInfo, routes } from '../core/http.ts'

/**
 * Tools that are one route of the API each. Input and right come from the route, so they cannot drift apart.
 * Left out on purpose: passwords, login links, roles, login services, secrets and extensions. Whoever holds those holds the panel.
 */
export interface Call {
  method: string
  path: string
  body?: unknown
  pick?: (body: any, text: string) => unknown
  untrusted?: string
  retry?: Omit<Call, 'retry'>
}
export interface Tool<S extends z.ZodObject = any> {
  title: string
  description: string
  input: S
  scope: string | null
  /** Set for actions that lose data, stop players or change how something works. A person has to approve them in the panel first. */
  confirm?: (i: z.output<S>) => boolean
  write?: boolean
  call(i: z.output<S>): Call
}
interface Def {
  title: string
  about: string
  /** The filters of a list. Written here, because the route takes them as text. */
  query?: z.ZodRawShape
  /** Always sent with a list. */
  fixed?: Record<string, string>
  /** Only these fields of the body. Default: all. */
  only?: string[]
  /** Replaces a parameter of the address. */
  params?: z.ZodRawShape
  /** The whole body is this one field. */
  wrap?: z.ZodRawShape
  /** For routes that any account may call and that look at the right themselves. */
  scope?: string
  untrusted?: string
  /** Changes something, but nothing is lost and nobody notices. `true` never asks, a function decides by the input. */
  free?: true | ((i: any) => boolean)
}

const text = z.string().max(200).optional()
const paged = { search: text, cursor: z.string().max(200).optional().describe('From the previous page') }
const range = { range: z.enum(['1h', '24h', '7d', '30d']).default('24h') }
const SV = '/servers/:serverId'
const VM = '/vms/:vmId'
const NODE = '/admin/nodes/:nodeId'
const vms = { read: { scope: 'admin.vms.read' }, manage: { scope: 'admin.vms.manage' } }

export const defs: Record<string, [string, Def]> = {
  // ── One server ──
  get_startup: [
    `GET ${SV}/startup`,
    { title: 'Startup settings', about: 'Returns start command, container image and variables of a server.' },
  ],
  change_startup: [
    `PATCH ${SV}/startup`,
    {
      title: 'Change the startup',
      about: 'Changes variables, container image or start command of a server.',
    },
  ],
  kill_server: [
    `POST ${SV}/power/kill`,
    {
      title: 'Kill a server',
      about: 'Ends a server at once without saving. Only when stop_server does not work.',
    },
  ],
  reinstall_server: [
    `POST ${SV}/reinstall`,
    {
      title: 'Reinstall a server',
      about: 'Runs the install script again. With wipe, all files are deleted first.',
    },
  ],
  delete_server: [
    `DELETE ${SV}`,
    {
      title: 'Delete a server',
      about: 'Deletes a server or website. It can be restored in the panel for a while.',
    },
  ],
  list_server_ports: [
    `GET ${SV}/network`,
    { title: 'Ports of a server', about: 'Lists the addresses and ports of a server.' },
  ],
  add_server_port: [
    `POST ${SV}/network`,
    { title: 'Add a port to a server', about: 'Gives a server one more free port of its node.' },
  ],
  list_server_databases: [
    `GET ${SV}/databases`,
    { title: 'Databases of a server', about: 'Lists the databases of a server, without passwords.' },
  ],
  list_server_users: [
    `GET ${SV}/users`,
    { title: 'People on a server', about: 'Lists who has access to a server and what they may do.' },
  ],
  list_automations: [
    `GET ${SV}/automations`,
    { title: 'List automations', about: 'Lists schedules and automations of a server.' },
  ],
  run_automation: [
    `POST ${SV}/automations/:automationId/run`,
    { title: 'Run an automation', about: 'Runs an automation now, whatever its conditions say.' },
  ],
  get_website: [
    `GET ${SV}/site`,
    { title: 'Website settings', about: 'Returns how a website is built and published.' },
  ],
  publish_website: [
    `POST ${SV}/site/publish`,
    { title: 'Publish a website', about: 'Builds a website and puts it online.' },
  ],
  list_worlds: [
    `GET ${SV}/minecraft/worlds`,
    { title: 'List worlds', about: 'Lists the worlds of a Minecraft server.', untrusted: 'world names' },
  ],
  get_performance: [
    `GET ${SV}/minecraft/performance`,
    {
      title: 'Minecraft performance',
      about: 'Returns settings and hints about the speed of a Minecraft server.',
    },
  ],

  // ── The panel ──
  get_overview: [
    'GET /admin/overview',
    { title: 'State of the panel', about: 'Returns numbers, problems and usage of the whole installation.' },
  ],
  get_analytics: [
    'GET /admin/analytics',
    {
      title: 'Analytics',
      about: 'Returns usage, growth, uptime and forecasts.',
      query: { days: z.number().int().min(1).max(365).optional() },
    },
  ],
  list_alerts: [
    'GET /admin/alerts',
    { title: 'List alerts', about: 'Lists alerts of nodes and servers, open ones first.' },
  ],
  update_alert: [
    'PATCH /admin/alerts/:alertId',
    { title: 'Acknowledge an alert', about: 'Acknowledges, snoozes or pins an alert.', free: true },
  ],
  read_audit_log: [
    'GET /admin/audit',
    {
      title: 'Read the activity log',
      about: 'Returns who changed what in the panel. Filter by action, person, server or time.',
      query: {
        ...paged,
        action: text,
        actorId: z.uuid().optional(),
        serverId: z.uuid().optional(),
        from: z.iso.datetime().optional(),
        to: z.iso.datetime().optional(),
      },
      untrusted: 'activity',
    },
  ],
  list_jobs: [
    'GET /jobs',
    {
      title: 'List tasks',
      about: 'Lists background tasks of everyone, such as backups, installations and moves.',
      query: { cursor: paged.cursor, serverId: z.uuid().optional() },
      fixed: { all: 'true' },
      scope: 'admin.overview.read',
    },
  ],
  read_job_log: [
    'GET /jobs/:jobId/log',
    {
      title: 'Read the log of a task',
      about: 'Returns what a background task wrote, for example why an installation failed.',
      scope: 'admin.overview.read',
      untrusted: 'log',
    },
  ],
  get_settings: [
    'GET /admin/settings',
    {
      title: 'Panel settings',
      about: 'Returns all settings of the panel. Secrets only say whether they are set.',
    },
  ],
  change_settings: [
    'PATCH /admin/settings/:section',
    {
      title: 'Change panel settings',
      about: 'Changes fields of one section. Read get_settings first for the names of the fields.',
      params: {
        section: z.enum([
          'general',
          'servers',
          'features',
          'statuspage',
          'retention',
          'scanner',
          'panelBackups',
        ]),
      },
      wrap: { values: z.record(z.string(), z.any()).describe('Only the fields to change') },
    },
  ],
  list_updates: [
    'GET /admin/system/updates',
    { title: 'List updates', about: 'Returns installed and available versions of the panel and all nodes.' },
  ],
  update_node_daemon: [
    'POST /admin/system/updates/nodes/:nodeId',
    { title: 'Update a node', about: 'Updates the daemon of a node. Servers keep running.' },
  ],
  update_panel: [
    'POST /admin/system/updates/panel',
    { title: 'Update the panel', about: 'Saves a backup and updates the panel. It is gone for a moment.' },
  ],
  backup_panel: [
    'POST /admin/system/backups',
    { title: 'Back up the panel', about: 'Backs up the panel itself, not the files of servers.', free: true },
  ],

  // ── Nodes ──
  list_nodes: [
    'GET /admin/nodes',
    { title: 'List nodes', about: 'Lists nodes with state, usage and free ports.' },
  ],
  get_node: [
    `GET ${NODE}`,
    { title: 'Node details', about: 'Returns one node with hardware, limits and storage.' },
  ],
  get_node_metrics: [
    `GET ${NODE}/metrics`,
    { title: 'Usage of a node', about: 'Returns CPU, memory and disk of a node over time.', query: range },
  ],
  diagnose_node: [
    `POST ${NODE}/diagnose`,
    {
      title: 'Check a node',
      about: 'Runs checks on a node and returns what is wrong. Changes nothing.',
      free: true,
    },
  ],
  change_node: [
    `PATCH ${NODE}`,
    {
      title: 'Change a node',
      about: 'Changes name, location, limits or maintenance mode of a node. Memory and disk are in bytes.',
      only: ['name', 'locationId', 'tags', 'limits', 'overallocate', 'maintenance', 'draining'],
    },
  ],
  drain_node: [
    `POST ${NODE}/drain`,
    { title: 'Empty a node', about: 'Moves all servers of a node to other nodes.' },
  ],
  list_node_ports: [
    `GET ${NODE}/allocations`,
    { title: 'Ports of a node', about: 'Lists the ports of a node and who uses them.' },
  ],
  add_node_ports: [
    `POST ${NODE}/allocations`,
    { title: 'Add ports to a node', about: 'Adds ports, for example "25565-25600, 30000".' },
  ],
  change_node_port: [
    `PATCH ${NODE}/allocations/:allocationId`,
    {
      title: 'Change a port',
      about: 'Changes a port of a node. Whoever uses it keeps it under the new number.',
    },
  ],
  delete_node_port: [
    `DELETE ${NODE}/allocations/:allocationId`,
    { title: 'Delete a port', about: 'Deletes a port of a node, also when it is in use.' },
  ],
  get_node_tunnel: [
    `GET ${NODE}/tunnel`,
    {
      title: 'Tunnel of a node',
      about: 'Returns how servers and private machines of a node reach the internet.',
    },
  ],
  list_locations: [
    'GET /admin/locations',
    { title: 'List locations', about: 'Lists the locations of nodes.' },
  ],
  list_node_backups: [
    'GET /admin/node-backups',
    { title: 'List node backups', about: 'Lists backups of whole nodes.' },
  ],
  backup_node: [
    'POST /admin/node-backups',
    {
      title: 'Back up a node',
      about: 'Backs up all servers of a node to a target of list_backup_targets.',
      free: true,
    },
  ],
  list_backup_targets: [
    'GET /admin/backup-targets',
    { title: 'List backup targets', about: 'Lists where backups are stored, without passwords.' },
  ],
  list_database_hosts: [
    'GET /admin/database-hosts',
    { title: 'List database hosts', about: 'Lists connected database servers, without passwords.' },
  ],
  list_domains: [
    'GET /admin/domains',
    { title: 'List domains', about: 'Lists domains for names of servers.' },
  ],
  list_mounts: [
    'GET /admin/mounts',
    { title: 'List mounts', about: 'Lists folders of nodes that servers can use.' },
  ],

  // ── Servers and websites of everyone ──
  create_server: [
    'POST /admin/servers',
    {
      title: 'Create a server',
      about:
        'Creates a server for any user. Take imageId from list_eggs and ownerId from list_users. Memory and disk are in bytes, cpu in percent of one core.',
    },
  ],
  change_server: [
    `PATCH /admin/servers/:serverId/build`,
    {
      title: 'Change a server',
      about: 'Changes name, limits, owner or egg of a server. Memory and disk are in bytes.',
    },
  ],
  clone_server: [
    'POST /admin/servers/:serverId/clone',
    { title: 'Copy a server', about: 'Creates a copy of a server, with or without its files.' },
  ],
  move_server: [
    'POST /admin/servers/:serverId/transfer',
    {
      title: 'Move a server',
      about: 'Moves a server to another node. It is off while its files are copied.',
    },
  ],
  suspend_server: [
    'POST /admin/servers/:serverId/suspend',
    { title: 'Suspend a server', about: 'Stops a server and keeps its owner out. Files stay.' },
  ],
  unsuspend_server: [
    'POST /admin/servers/:serverId/unsuspend',
    { title: 'Release a server', about: 'Lifts the suspension of a server.' },
  ],
  get_website_options: [
    'GET /admin/sites/options',
    { title: 'Options for websites', about: 'Returns nodes, kinds and domains for create_website.' },
  ],
  create_website: [
    'POST /admin/sites',
    {
      title: 'Create a website',
      about: 'Creates a website for any user. Memory and disk are in bytes.',
      only: ['name', 'ownerId', 'nodeId', 'type', 'limits', 'shared', 'featureLimits', 'address'],
    },
  ],
  list_eggs: [
    'GET /admin/images',
    { title: 'List eggs', about: 'Lists the eggs servers are made from.', query: { search: text } },
  ],
  get_egg: [
    'GET /admin/images/:imageId',
    { title: 'Egg details', about: 'Returns an egg with its variables and scripts.' },
  ],
  import_egg: [
    'POST /admin/images/import',
    {
      title: 'Import an egg',
      about:
        'Imports an egg of Pterodactyl or Pelican from an address or its text. With dryRun it is only checked.',
    },
  ],
  update_egg: [
    'POST /admin/images/:imageId/update',
    { title: 'Update an egg', about: 'Imports the newest version of an egg. Existing servers keep theirs.' },
  ],

  // ── Virtual machines ──
  list_vms: [
    'GET /vms',
    {
      title: 'List virtual machines',
      about: 'Lists the virtual machines of everyone with state, node, owner and addresses.',
      query: { search: text, nodeId: z.uuid().optional() },
      fixed: { all: 'true' },
      ...vms.read,
    },
  ],
  get_vm: [
    `GET ${VM}`,
    {
      title: 'Virtual machine details',
      about: 'Returns limits, disks, addresses and ports of a machine.',
      ...vms.read,
    },
  ],
  get_vm_metrics: [
    `GET ${VM}/metrics`,
    {
      title: 'Usage of a machine',
      about: 'Returns CPU, disk and network of a machine over time.',
      query: range,
      ...vms.read,
    },
  ],
  read_vm_log: [
    `GET ${VM}/log`,
    {
      title: 'Read the log of a machine',
      about: 'Returns what a machine wrote since it started.',
      untrusted: 'log',
      ...vms.read,
    },
  ],
  get_virtualization: [
    'GET /admin/vm',
    {
      title: 'Virtualization',
      about: 'Returns nodes, storage, networks, tunnels, images and clusters for machines.',
      ...vms.read,
    },
  ],
  create_vm: [
    'POST /vms',
    {
      title: 'Create a virtual machine',
      about:
        'Creates a machine. Take node, storage (poolId), image and network from get_virtualization. Memory and disk are in bytes. Use SSH keys instead of a password.',
      ...vms.manage,
    },
  ],
  change_vm: [
    `PATCH ${VM}`,
    {
      title: 'Change a virtual machine',
      about: 'Changes name, owner or limits of a machine. Memory is in bytes.',
      ...vms.manage,
    },
  ],
  power_vm: [
    `POST ${VM}/power`,
    {
      title: 'Start or stop a machine',
      about: 'Starts, stops or restarts a machine. Only starting works without approval.',
      free: (i) => i.action === 'start',
      ...vms.manage,
    },
  ],
  suspend_vm: [
    `POST ${VM}/suspend`,
    {
      title: 'Suspend or release a machine',
      about: 'Stops a machine and keeps its owner out, or lifts that.',
      ...vms.manage,
    },
  ],
  move_vm: [
    `POST ${VM}/move`,
    {
      title: 'Move a machine',
      about: 'Moves a machine to another node of its cluster. It is off meanwhile.',
      ...vms.manage,
    },
  ],
  set_vm_addresses: [
    `PUT ${VM}/networks`,
    {
      title: 'Change addresses of a machine',
      about: 'Replaces all addresses of a machine. They are active after the next start.',
      ...vms.manage,
    },
  ],
  open_vm_port: [
    `POST ${VM}/forwards`,
    {
      title: 'Open a port of a machine',
      about: 'Leads a port of the node to a machine behind its address.',
      ...vms.manage,
    },
  ],
  close_vm_port: [
    `DELETE ${VM}/forwards/:forwardId`,
    { title: 'Close a port of a machine', about: 'Closes a port that open_vm_port opened.', ...vms.manage },
  ],
  add_vm_disk: [
    `POST ${VM}/disks`,
    {
      title: 'Add a disk',
      about: 'Adds an empty disk to a machine that is off. The size is in bytes.',
      ...vms.manage,
    },
  ],
  enlarge_vm_disk: [
    `PATCH ${VM}/disks/:diskId`,
    {
      title: 'Enlarge a disk',
      about: 'Makes a disk larger. It can never be smaller again. The size is in bytes.',
      ...vms.manage,
    },
  ],
  list_vm_backups: [
    `GET ${VM}/backups`,
    { title: 'Backups of a machine', about: 'Lists the backups of a machine.', ...vms.read },
  ],
  backup_vm: [
    `POST ${VM}/backups`,
    {
      title: 'Back up a machine',
      about: 'Backs up all disks. The machine keeps running.',
      free: true,
      ...vms.manage,
    },
  ],
  restore_vm_backup: [
    `POST ${VM}/backups/:backupId/restore`,
    {
      title: 'Restore a machine',
      about: 'Brings all disks back to a backup. What was written since then is lost.',
      ...vms.manage,
    },
  ],
  delete_vm: [
    `DELETE ${VM}`,
    {
      title: 'Delete a machine',
      about: 'Deletes a machine with its disks and backups. It cannot be restored.',
      ...vms.manage,
    },
  ],

  // ── People ──
  list_users: [
    'GET /admin/users',
    { title: 'List users', about: 'Lists accounts with their state.', query: paged },
  ],
  get_user: [
    'GET /admin/users/:userId',
    { title: 'User details', about: 'Returns one account with its limits, roles and servers.' },
  ],
  create_user: [
    'POST /admin/users',
    {
      title: 'Create a user',
      about: 'Creates an account. With sendInvite the person gets an email to choose a password.',
      only: ['email', 'username', 'quota', 'sendInvite'],
    },
  ],
  change_user: [
    'PATCH /admin/users/:userId',
    {
      title: 'Change a user',
      about: 'Changes the username of an account or what it may create itself.',
      only: ['username', 'quota'],
    },
  ],
  suspend_user: [
    'POST /admin/users/:userId/suspend',
    { title: 'Suspend a user', about: 'Locks an account and signs it out.' },
  ],
  unsuspend_user: [
    'POST /admin/users/:userId/unsuspend',
    { title: 'Release a user', about: 'Lifts the suspension of an account.' },
  ],
  delete_user: [
    'DELETE /admin/users/:userId',
    { title: 'Delete a user', about: 'Deletes an account that owns no servers.' },
  ],
  list_roles: ['GET /admin/roles', { title: 'List roles', about: 'Lists roles and their rights.' }],

  // ── Security and support ──
  list_radar: [
    'GET /admin/radar',
    {
      title: 'List findings of the scanner',
      about: 'Lists suspicious files that the scanner found on servers.',
      query: { cursor: paged.cursor, serverId: z.uuid().optional() },
      untrusted: 'file',
    },
  ],
  scan_servers: [
    'POST /admin/radar/scan',
    { title: 'Scan servers', about: 'Looks for miners and malware on one or all servers.', free: true },
  ],
  quarantine_file: [
    'POST /admin/radar/:findingId/quarantine',
    { title: 'Quarantine a file', about: 'Moves a found file out of reach of its server.' },
  ],
  restore_file: [
    'POST /admin/radar/:findingId/restore',
    { title: 'Release a file', about: 'Puts a quarantined file back.' },
  ],
  ignore_finding: [
    'POST /admin/radar/:findingId/ignore',
    { title: 'Ignore a finding', about: 'Ignores this exact file everywhere, or stops ignoring it.' },
  ],
  list_tickets: [
    'GET /tickets',
    {
      title: 'List tickets',
      about: 'Lists the tickets of everyone.',
      query: { ...paged, status: z.enum(['open', 'answered', 'waiting', 'closed']).optional() },
      fixed: { scope: 'all' },
      scope: 'admin.tickets.read',
      untrusted: 'ticket',
    },
  ],
  read_ticket: [
    'GET /tickets/:ticketId',
    {
      title: 'Read a ticket',
      about: 'Returns a ticket with its messages.',
      scope: 'admin.tickets.read',
      untrusted: 'ticket',
    },
  ],
  reply_ticket: [
    'POST /tickets/:ticketId/messages',
    {
      title: 'Reply to a ticket',
      about: 'Answers a ticket. With internal, only support sees it.',
      only: ['body', 'internal'],
      scope: 'admin.tickets.manage',
    },
  ],
  change_ticket: [
    'PATCH /tickets/:ticketId',
    {
      title: 'Change a ticket',
      about: 'Closes or opens a ticket, or changes priority and who takes care.',
      scope: 'admin.tickets.manage',
    },
  ],
  list_announcements: [
    'GET /admin/announcements',
    { title: 'List announcements', about: 'Lists all announcements.' },
  ],
  create_announcement: [
    'POST /admin/announcements',
    {
      title: 'Publish an announcement',
      about: 'Shows a message at the top of the panel, to everyone or some people.',
    },
  ],
  delete_announcement: [
    'DELETE /admin/announcements/:announcementId',
    { title: 'Delete an announcement', about: 'Removes an announcement.' },
  ],
}

const id = (n: string) =>
  n === 'server'
    ? z
        .string()
        .regex(/^([0-9a-f]{8}|[0-9a-f-]{36})$/i)
        .describe('Server id or short id from list_servers')
    : z.uuid()
const find = (method: string, path: string): RouteInfo => {
  // The sections of the settings are a route each.
  const r = routes.find(
    (r) =>
      r.method === method && r.url === `/api/v1${path.replace('/settings/:section', '/settings/general')}`,
  )
  if (!r) throw new Error(`MCP: the route ${method} ${path} does not exist`)
  return r
}
function build([spec, d]: [string, Def]): Tool {
  const [method, path] = spec.split(' ') as [string, string]
  const { policy, body } = find(method, path)
  const names = [...path.matchAll(/:(\w+)/g)].map((m) => [m[1]!, m[1]!.replace(/Id$/, '')] as const)
  let fields: z.ZodRawShape = d.wrap ?? {}
  if (!d.wrap && body) {
    fields = (body as z.ZodObject).shape
    if (!fields) throw new Error(`MCP: the body of ${spec} is not an object`)
    if (d.only) fields = Object.fromEntries(d.only.map((k) => [k, fields[k]!]))
  }
  const address = d.params ?? Object.fromEntries(names.map(([, n]) => [n, id(n)]))
  const own = { ...address, ...d.query, ...fields }
  if (Object.keys(own).length !== [address, d.query ?? {}, fields].flatMap(Object.keys).length)
    throw new Error(`MCP: two inputs of ${spec} have the same name`)
  const write = method !== 'GET'
  return {
    title: d.title,
    description: d.about + (write && d.free !== true ? ' Needs approval in the panel.' : ''),
    // Unknown fields are an error. Otherwise a person approves something that does not happen.
    input: z.strictObject(own),
    scope:
      d.scope ??
      ('admin' in policy
        ? policy.admin
        : 'server' in policy && policy.server !== true
          ? policy.server
          : null),
    write,
    ...(write && d.free !== true
      ? { confirm: (i: any) => !(typeof d.free === 'function' && d.free(i)) }
      : {}),
    call(i: any) {
      const q = new URLSearchParams(d.fixed)
      for (const k of Object.keys(d.query ?? {})) if (i[k] !== undefined) q.set(k, String(i[k]))
      const sent = Object.fromEntries(
        Object.keys(fields).flatMap((k) => (i[k] === undefined ? [] : [[k, i[k]]])),
      )
      return {
        method,
        path:
          names.reduce((p, [k, n]) => p.replace(`:${k}`, encodeURIComponent(i[n])), path) +
          (q.size ? `?${q}` : ''),
        ...(body ? { body: d.wrap ? Object.values(sent)[0] : sent } : {}),
        ...(d.untrusted ? { untrusted: d.untrusted } : {}),
      }
    },
  }
}
/** The routes exist only once all modules are loaded, so this waits for the first use. */
let built: Record<string, Tool> | null = null
export const routeTools = () =>
  (built ??= Object.fromEntries(Object.entries(defs).map(([name, d]) => [name, build(d)])))

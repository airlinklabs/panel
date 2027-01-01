/** One section, with one content for both pages. Every built-in kind is there once, own texts as often as wanted. */
export interface Section {
  id: string
  kind: 'facts' | 'games' | 'sites' | 'vms' | 'steps' | 'rules' | 'text'
  /** Shown on the start page. */
  start: boolean
  /** Shown on the page after signing in. */
  mine: boolean
  /** Empty: the usual one. */
  title: string
  /** Only for own texts. */
  text: string
  link: string
  linkText: string
}
/** What people read. Empty texts are the usual ones, in the language of the reader. */
export interface Pages {
  headline: string
  text: string
  button: string
  /** Shows how many places are free. */
  showPlaces: boolean
  rules: string
  steps: string[]
  sections: Section[]
  /** Shows on the dashboard that people can have a free server. */
  showOffer: boolean
  mineTitle: string
  mineText: string
  createTitle: string
  createText: string
  /** Groups of eggs, in this order. */
  categories: { id: string; name: string }[]
}
export interface Config extends Pages {
  open: boolean
  startPage: boolean
  slots: number
  maxServers: number
  /** For each account. */
  perUser: number
  /** How many one account can create in 24 hours. 0: no limit. */
  perDay: number
  idleMinutes: number
  unknownMinutes: number
  maxHours: number
  images: string[]
  /** Own names and descriptions of eggs. Empty ones stay as the egg says. */
  looks: Record<string, Look>
  /** Percent of the memory of each node that free servers may use together. Null: every node, with `share`. */
  nodes: Record<string, number> | null
  share: number
  /** Lets all other servers wait too when the running ones would use more than this percent of the memory. */
  queueOthers: boolean
  othersShare: number
  /** In MiB, like `disk`. */
  memory: number
  disk: number
  cpu: number
  backups: number
  databases: number
  allocations: number
  /** Features that people do not get, see `features`. */
  off: string[]
  block: boolean
  programs: string
}
export interface Look {
  name: string
  description: string
  /** Id of a category, or empty. */
  category: string
  /** Shows the whole picture instead of filling the frame. */
  whole: boolean
}
/** What can be switched off: rights of the panel, and its Minecraft tools. */
export const features = {
  command: 'server.console.send',
  files: 'server.files.read',
  sftp: 'server.files.sftp',
  backups: 'server.backups.read',
  databases: 'server.databases.read',
  automations: 'server.automations.read',
  startup: 'server.startup.read',
  network: 'server.network.read',
  people: 'server.users.read',
  activity: 'server.activity.read',
  git: 'server.git.read',
  settings: 'server.settings.update',
  reinstall: 'server.settings.reinstall',
  assistant: 'server.assistant.use',
} as const
export const tools = [
  'content',
  'players',
  'worlds',
  'configs',
  'software',
  'performance',
  'datapacks',
  'resourcepacks',
  'setups',
  'motd',
] as const
const part = (kind: Section['kind'], mine = true): Section => ({
  id: kind,
  kind,
  start: true,
  mine,
  title: '',
  text: '',
  link: '',
  linkText: '',
})
export const defaults: Config = {
  open: true,
  startPage: true,
  headline: '',
  text: '',
  button: '',
  showPlaces: true,
  rules: '',
  steps: [],
  sections: [
    part('facts'),
    part('games', false),
    part('sites', false),
    part('vms', false),
    part('steps', false),
    part('rules'),
  ],
  showOffer: true,
  mineTitle: '',
  mineText: '',
  createTitle: '',
  createText: '',
  categories: [],
  slots: 0,
  maxServers: 0,
  perUser: 1,
  perDay: 3,
  idleMinutes: 5,
  unknownMinutes: 60,
  maxHours: 0,
  images: [],
  looks: {},
  nodes: null,
  share: 30,
  queueOthers: false,
  othersShare: 100,
  memory: 2048,
  disk: 5120,
  cpu: 100,
  backups: 1,
  databases: 0,
  allocations: 1,
  // Every message costs the administrator money.
  off: ['assistant'],
  block: true,
  programs: '',
}
/** Before this was a setting, everyone could create two more in a day than they can have. */
export const usualPerDay = (stored: { perUser?: number } | null | undefined) => (stored?.perUser ?? 1) + 2
/** Lowest and highest value of every number. */
export const ranges = {
  slots: [0, 10_000],
  share: [1, 1000],
  othersShare: [1, 1000],
  maxServers: [0, 100_000],
  perUser: [1, 100],
  perDay: [0, 1000],
  idleMinutes: [1, 1440],
  unknownMinutes: [1, 10_080],
  maxHours: [0, 720],
  memory: [128, 1_048_576],
  disk: [256, 10_485_760],
  cpu: [10, 100_000],
  backups: [0, 100],
  databases: [0, 100],
  allocations: [1, 100],
} as const
export interface Limits {
  memory: number
  disk: number
  cpu: number
  backups: number
  databases: number
  allocations: number
}
export interface Game {
  id: string
  name: string
  description: string
  /** Changes with the picture. Null without one. */
  picture: string | null
  category: string
  whole: boolean
  /** Settings that have no value of their own. */
  ask: { key: string; name: string; description: string }[]
}
export interface PublicInfo {
  startPage: boolean
  open: boolean
  page: Pages
  /** Changes with the picture at the top. Null without one. */
  banner: string | null
  idleMinutes: number
  perUser: number
  limits: Limits
  games: Game[]
  /** How many can run at once. */
  slots: number
  free: number
  running: number
  waiting: number
  servers: number
  /** Null while they are not offered. */
  sites: SiteInfo | null
  vms: VmInfo | null
}
export interface MyServer {
  id: string
  name: string
  game: string
  status: string
  place: 'off' | 'waiting' | 'on'
  position: number
  waiting: number
  /** Set while a countdown runs. `empty`: nobody is on, `time`: the longest time is nearly over. */
  stopsAt: string | null
  ends: 'empty' | 'time' | null
  /** Minutes the countdown started with. */
  of: number
  stopped: string | null
  blocked: boolean
  idleMinutes: number
}
export interface Finding {
  id: string
  type: 'server' | 'site' | 'vm'
  server_id: string
  server_name: string
  username: string
  kind: 'program' | 'miner' | 'file' | 'cpu'
  detail: string
  blocked: boolean
  state: string
  created_at: string
}

// ── Websites ────────────────────────────────────────────────────────────────
export const siteTypes = ['static', 'build', 'php', 'wordpress', 'node', 'python'] as const
export type SiteType = (typeof siteTypes)[number]
export interface SiteConfig {
  open: boolean
  /** In MiB, like `disk`. */
  memory: number
  disk: number
  cpu: number
  backups: number
  databases: number
  /** Addresses for each website, own domains included. */
  domains: number
  /** Connected domain for the first address. Empty: people add one themselves. */
  domainId: string
  types: SiteType[]
  perUser: number
  perDay: number
  max: number
  /** Percent of the memory of each node that websites may book together. Null: every node, with `share`. */
  nodes: Record<string, number> | null
  share: number
  /** Days until the owner has to say that it is still needed. 0: never. */
  days: number
  off: string[]
}
/** What can be switched off for websites. */
export const siteFeatures = {
  command: 'server.console.send',
  files: 'server.files.read',
  sftp: 'server.files.sftp',
  git: 'server.git.read',
  network: 'server.network.manage',
  backups: 'server.backups.read',
  databases: 'server.databases.read',
  automations: 'server.automations.read',
  people: 'server.users.read',
  activity: 'server.activity.read',
  settings: 'server.settings.update',
  assistant: 'server.assistant.use',
} as const
export const siteDefaults: SiteConfig = {
  open: false,
  memory: 256,
  disk: 1024,
  cpu: 50,
  backups: 1,
  databases: 0,
  domains: 2,
  domainId: '',
  types: ['static', 'build', 'php', 'wordpress'],
  perUser: 1,
  perDay: 3,
  max: 0,
  nodes: null,
  share: 20,
  days: 30,
  // The console of a website is a shell. Every message to the assistant costs money.
  off: ['command', 'assistant'],
}
export const siteRanges = {
  memory: [64, 1_048_576],
  disk: [64, 10_485_760],
  cpu: [10, 100_000],
  backups: [0, 100],
  databases: [0, 100],
  domains: [0, 100],
  perUser: [1, 100],
  perDay: [0, 1000],
  max: [0, 100_000],
  share: [1, 1000],
  days: [0, 3650],
} as const
export interface SiteInfo {
  open: boolean
  memory: number
  disk: number
  cpu: number
  databases: number
  domains: number
  types: SiteType[]
  /** Name of the domain for the first address, or null. */
  domain: string | null
  git: boolean
  perUser: number
  days: number
  free: number
}
export interface MySite {
  id: string
  name: string
  status: string
  url: string | null
  host: string | null
  blocked: boolean
  expired: boolean
  /** Until then the owner has to say that it is still needed. */
  until: string | null
}

// ── Virtual machines ────────────────────────────────────────────────────────
export interface VmNode {
  share: number
  /** Storage for the disk. Empty: the first one. */
  pool: string
  /** Networks that a machine gets. Empty: the first one behind the address of the node, or the first one at all. */
  networks: string[]
}
export interface VmConfig {
  open: boolean
  vcpus: number
  /** In MiB, like `disk`. */
  memory: number
  disk: number
  /** Percent of one core. 0: all of its cores. */
  cpu: number
  /** In Mbit/s. 0: no limit. */
  network: number
  backups: number
  forwards: number
  images: string[]
  perUser: number
  perDay: number
  max: number
  slots: number
  nodes: Record<string, VmNode>
  maxHours: number
  days: number
  denyIn: boolean
  mail: boolean
  assistant: boolean
  autoName: boolean
  /** Domain for the automatic names of machines. Empty: the rule of the node. */
  domainId: string
  /** Pattern of the automatic names: {name}, {node} and {n}. */
  namePattern: string
  /** Minutes with a full processor until administrators hear of it. 0: never. */
  busyMinutes: number
}
export const vmDefaults: VmConfig = {
  open: false,
  vcpus: 1,
  memory: 1024,
  disk: 10_240,
  cpu: 0,
  network: 100,
  backups: 1,
  forwards: 4,
  images: [],
  perUser: 1,
  perDay: 3,
  max: 0,
  slots: 0,
  nodes: {},
  maxHours: 0,
  days: 30,
  denyIn: false,
  mail: false,
  assistant: false,
  autoName: true,
  domainId: '',
  namePattern: '{name}-free-kvm',
  busyMinutes: 60,
}
export const vmRanges = {
  vcpus: [1, 256],
  memory: [128, 1_048_576],
  disk: [1024, 10_485_760],
  cpu: [0, 25_600],
  network: [0, 1_000_000],
  backups: [0, 1000],
  forwards: [0, 1000],
  perUser: [1, 100],
  perDay: [0, 1000],
  max: [0, 100_000],
  slots: [0, 10_000],
  maxHours: [0, 8760],
  days: [0, 3650],
  busyMinutes: [0, 1440],
} as const
export interface VmInfo {
  open: boolean
  vcpus: number
  memory: number
  disk: number
  forwards: number
  backups: number
  images: { id: string; name: string; kind: string; username: string }[]
  perUser: number
  maxHours: number
  days: number
  free: number
  waiting: number
}
export interface MyVm {
  id: string
  name: string
  image: string
  /** What it does right now, or `busy` and `failed` while it is set up. */
  status: string
  host: string | null
  place: 'off' | 'waiting' | 'on'
  position: number
  waiting: number
  /** Set in the last hour before the longest time is over. */
  stopsAt: string | null
  stopped: string | null
  blocked: boolean
  expired: boolean
  until: string | null
}
export interface AdminSites {
  config: SiteConfig
  nodes: { id: string; name: string; memory: number }[]
  domains: { id: string; name: string }[]
  /** Whether a MySQL host is connected. */
  database: boolean
  free: number
  list: {
    id: string
    username: string
    name: string
    blocked: boolean
    expired: boolean
    created_at: string
  }[]
}
export interface AdminVms {
  config: VmConfig
  domains: { id: string; name: string }[]
  hosts: {
    id: string
    name: string
    online: boolean
    memory: number
    pools: { id: string; name: string }[]
    networks: { id: string; name: string; nat: boolean; cidr: string }[]
  }[]
  images: { id: string; name: string; kind: string; minDisk: number }[]
  free: number
  list: (Omit<AdminSites['list'][number], 'blocked'> & { place: 'off' | 'waiting' | 'on' })[]
}

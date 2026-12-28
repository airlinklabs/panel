/** Read models mirrored from the API. Kept here so pages stay readable. */
export type SessionUser = {
  id: number;
  email: string;
  username: string;
  isAdmin: boolean;
  description: string;
};

export type ServerSummary = {
  id: number;
  UUID: string;
  name: string;
  description: string | null;
  Ports: string;
  Memory: number;
  Cpu: number;
  Storage: number;
  Installing: boolean;
  Suspended: boolean;
  ownerId: number;
  nodeId: number;
  imageId: number;
  StartCommand?: string | null;
  allowStartupEdit?: boolean;
  owner: { id: number; username: string | null; email: string };
  node: { id: number; name: string; address: string };
};

export type ServerStatus = {
  reachable: boolean;
  running: boolean;
  exists: boolean;
  state: string | null;
  error?: string;
};

export type ServerStats = {
  reachable: boolean;
  stats: {
    running: boolean;
    starting: boolean;
    stopping: boolean;
    memory: { usage: number; limit: number; percentage: string };
    cpu: { percentage: string };
    storage: { usage: string };
  } | null;
  error?: string;
};

export type FsEntry = {
  name: string;
  type: 'file' | 'directory';
  extension: string | null;
  category: string | null;
  size: number;
};

export type ServerFiles = {
  reachable: boolean;
  path: string;
  entries: FsEntry[];
  error?: string;
};

export type ServerVersionGroup = { major: string; versions: string[] };

export type ServerVersionInfo = {
  provider: 'papermc' | 'fabric' | 'mojang' | 'dockerhub';
  label: string;
  current: string;
  currentMajor: string;
  latest: string;
  updateAvailable: boolean;
  groups: ServerVersionGroup[];
  target: 'variables' | 'docker';
  sourceLabel: string;
  sourceUrl: string;
};

export type ServerStartup = {
  startCommand: string;
  allowStartupEdit: boolean;
  image: string | null;
  dockerImage: string;
  dockerVariants: DockerVariant[];
  variables: Array<ImageVariable & { value: string }>;
  version?: ServerVersionInfo | null;
};

export type DockerVariant = { label: string; image: string };

export type ImageVariable = {
  env: string;
  name: string;
  description: string;
  defaultValue: string;
  required: boolean;
  fieldType: string;
};

export type CreationLimits = {
  serverLimit: number | null;
  currentServers: number;
  remaining: number | null;
  maxMemory: number;
  maxCpu: number;
  maxStorage: number;
};

export type CatalogNode = {
  id: number;
  name: string;
  address: string;
  allocatedPorts: number[];
  freePorts: number[];
};

export type CatalogImage = {
  id: number;
  name: string;
  description: string;
  startup: string;
  dockerVariants: DockerVariant[];
  variables: ImageVariable[];
  /** Cover picture URL: custom `meta.icon`, else the bundled game cover. */
  icon?: string | null;
};

export type ServerCreationCatalog = {
  canCreate: boolean;
  reason: 'SERVER_CREATION_DISABLED' | 'SERVER_LIMIT_REACHED' | null;
  limits: CreationLimits;
  nodes: CatalogNode[];
  images: CatalogImage[];
  users: Array<{ id: number; username: string | null; email: string }>;
};

export type ServerCreationSettings = {
  allowUserCreateServer: boolean;
  defaultServerLimit: number;
  defaultMaxMemory: number;
  defaultMaxCpu: number;
  defaultMaxStorage: number;
};

export type AdminUser = SessionUser & {
  avatar: string | null;
  serverLimit: number | null;
  maxMemory: number | null;
  maxCpu: number | null;
  maxStorage: number | null;
  _count: { servers: number };
};

export type NodeSummary = {
  id: number;
  name: string;
  address: string;
  port: number;
  ram: number;
  cpu: number;
  disk: number;
  _count: { servers: number };
};

/** Admin node detail returned by GET/PUT/DELETE routes. The daemon key is never sent. */
export type AdminNode = NodeSummary & {
  createdAt: string;
  allocatedPorts: number[];
  sftpPort: number;
};

/** Only POST /api/nodes returns the key once, for the auto-setup dialog. */
export type CreatedNode = AdminNode & { key: string };

/** Admin image / egg: the template used when a server is created. */
export type AdminImage = {
  id: number;
  UUID: string;
  name: string | null;
  description: string | null;
  author: string | null;
  authorName: string | null;
  createdAt: string;
  meta: string | null;
  dockerImages: string | null;
  startup: string | null;
  stop: string | null;
  startup_done: string | null;
  config_files: string | null;
  info: string | null;
  scripts: string | null;
  variables: string | null;
  /** Cover picture URL from the API: custom `meta.icon`, else the bundled game cover. */
  icon?: string | null;
  _count: { servers: number };
};

// ── Website hosting ──────────────────────────────────────────────────────────

export type WebsiteKind = 'static' | 'php' | 'node' | 'python' | 'docker' | 'proxy';
export type WebsiteSsl = 'letsencrypt' | 'internal' | 'none';

export type WebsiteKindPreset = {
  id: WebsiteKind;
  label: string;
  description: string;
  image: string;
  containerPort: number;
  command: string;
  needsContainer: boolean;
};

export type WebsiteDomain = {
  id: number;
  websiteId: number;
  domain: string;
  ssl: WebsiteSsl;
  createdAt: string;
};

export type Website = {
  id: number;
  userId: number;
  name: string;
  kind: WebsiteKind;
  image: string;
  containerPort: number;
  hostPort: number;
  command: string;
  upstream: string;
  env: Record<string, string>;
  status: string;
  lastError: string | null;
  nodeId: number;
  createdAt: string;
  updatedAt: string;
  domains: WebsiteDomain[];
  nodeName: string | null;
  url: string | null;
};

export type SystemNode = NodeSummary & {
  status: 'Online' | 'Offline';
  versionRelease: string | null;
  latencyMs: number;
};

export type SystemStatus = {
  system: { hostname: string; platform: string; cpus: number; uptimeMinutes: number };
  nodes: SystemNode[];
  stats: { servers: number; users: number; nodes: number; images: number };
};

export type PanelUpdateInfo = {
  checkout: boolean;
  branch: string | null;
  current: string | null;
  latest: string | null;
  behind: number;
  commits: string[];
  parts: { api: boolean; frontend: boolean; other: boolean };
  updateAvailable: boolean;
  updating: boolean;
  lastUpdate: { state: 'running' | 'done' | 'error'; message: string; at: string } | null;
  error: string | null;
};

export type DaemonReleaseInfo = {
  state: 'idle' | 'syncing' | 'building' | 'ready' | 'error';
  message: string | null;
  version: string | null;
  commit: string | null;
  asset: string | null;
  builtAt: string | null;
  checkedAt: string | null;
  updatedAt: string;
  building: boolean;
  hostAsset: string | null;
  versionLabel: string | null;
  repo: string;
  branch: string;
  sourceDir: string;
  log: string[];
  assets: Array<{ asset: string; available: boolean; size: number | null }>;
};

/** Smoke test records shown in Admin -> Analytics -> Smoke test. */
export type SmokeLatency = { avg: number; p50: number; p95: number; p99: number; max: number; count: number };

export type SmokeEndpointResult = {
  path: string;
  requests: number;
  completed: number;
  success: number;
  errors: number;
  achievedRps: number;
  statusCounts: Record<string, number>;
  errorKinds: Record<string, number>;
  latency: SmokeLatency;
};

export type SmokeLevelResult = {
  targetRps: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  launched: number;
  completed: number;
  success: number;
  errors: number;
  missed: number;
  errorRate: number;
  achievedRps: number;
  statusCounts: Record<string, number>;
  errorKinds: Record<string, number>;
  latency: SmokeLatency;
  endpoints: SmokeEndpointResult[];
  sampleErrors: string[];
  failed: boolean;
  stopReason: 'errors' | 'capacity' | 'latency' | null;
  failureReasons: string[];
};

export type SmokeScenarioResult = {
  id: string;
  name: string;
  description: string;
  auth: boolean;
  endpoints: string[];
  preflight: Record<string, string>;
  levels: SmokeLevelResult[];
  maxHealthyTargetRps: number | null;
  maxHealthyAchievedRps: number | null;
  failedAt: number | null;
  stopReason: 'errors' | 'capacity' | 'latency' | 'max-level' | 'stopped' | null;
  reachedMaxLevel: boolean;
  startedAt: string;
  endedAt: string;
  analysis: string[];
  summary: string;
};

export type SmokeMonitorSample = { t: number; rssMb: number; heapMb: number; lagMs: number };

export type SmokeRunConfig = {
  durationMs: number;
  timeoutMs: number;
  drainMs: number;
  maxInFlight: number;
  errorRateThreshold: number;
  minAchievedRatio: number;
};

export type SmokeTestRecord = {
  id: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  state: 'done' | 'stopped' | 'error';
  stateMessage: string | null;
  selectedScenarios: string[];
  levels: number[];
  config: SmokeRunConfig;
  maxHealthyRps: number | null;
  maxHealthyTargetRps: number | null;
  firstFailure: {
    scenarioId: string;
    scenarioName: string;
    targetRps: number;
    achievedRps: number;
    errorRate: number;
    reasons: string[];
  } | null;
  insights: string[];
  resources: {
    startRssMb: number;
    peakRssMb: number;
    growthMb: number;
    peakHeapMb: number;
    avgLoopLagMs: number;
    maxLoopLagMs: number;
    samples: SmokeMonitorSample[];
  } | null;
  scenarios: SmokeScenarioResult[];
};

export type SmokeActiveCurrent = {
  scenarioId: string;
  scenarioName: string;
  scenarioIndex: number;
  scenarioCount: number;
  levelIndex: number;
  targetRps: number;
  startedAt: string;
};

export type SmokeActiveState = {
  runId: string;
  startedAt: string;
  selectedScenarios: string[];
  elapsedMs: number;
  config: SmokeRunConfig;
  current: SmokeActiveCurrent | null;
  state: 'running' | 'done' | 'stopped' | 'error';
  scenarios: SmokeScenarioResult[];
};

export type SmokeState = { active: SmokeActiveState | null; history: SmokeTestRecord[] };

/** Daemon backup record, from GET /api/servers/:uuid/backups. */
export type ServerBackup = {
  id: number;
  UUID: string;
  name: string;
  filePath: string;
  size: number | null;
  createdAt: string;
};

/** SFTP login, from GET /api/servers/:uuid/sftp. */
export type SftpCredential = {
  username: string;
  password: string;
  host: string;
  port: number;
  expiresAt: string | null;
};

/** Admin security settings, from GET /api/settings/security. */
export type SecuritySettings = {
  allowRegistration: boolean;
  rateLimitEnabled: boolean;
  rateLimitRpm: number;
  bannedIps: string[];
  loginMaxAttempts: number;
  loginLockoutMinutes: number;
  enforceDaemonHttps: boolean;
  behindReverseProxy: boolean;
  hashApiKeys: boolean;
  uploadLimit: number;
};

export type SearchResult = { type: string; label: string; sub: string; url: string };

/** Folder with its member server UUIDs, from GET /api/folders. */
export type ServerFolder = {
  id: number;
  name: string;
  createdAt: string;
  members: Array<{ serverUUID: string }>;
};

/** A world folder found in the server volume. */
export type ServerWorld = { name: string };

export type PanelFieldOption = string | { value: string; label: string };

export type ServerPanelField = {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'boolean' | 'select' | 'textarea';
  help?: string;
  placeholder?: string;
  default?: string | number | boolean;
  min?: number;
  max?: number;
  options?: PanelFieldOption[];
  value?: string;
};

export type ServerPanelExtraPort = { env: string; label: string; protocol?: 'tcp' | 'udp' };

export type ServerPanelPlugin = {
  id: string;
  name: string;
  description?: string;
  provider?: 'modrinth' | 'url';
  project?: string;
  url?: string;
  fileName?: string;
  extraPorts?: ServerPanelExtraPort[];
  installed?: boolean;
  jar?: string | null;
};

export type ServerPanelScreen = {
  id: string;
  label: string;
  type: 'properties' | 'fields' | 'plugins' | 'players';
  title?: string;
  description?: string;
  path?: string;
  fields?: ServerPanelField[];
  plugins?: ServerPanelPlugin[];
};

export type ServerPanelInfo = {
  config: { screens: ServerPanelScreen[] } | null;
  addresses: Array<{ label: string; host: string; port: string; protocol: string }>;
};

export type PanelPropertiesData = {
  screen: { id: string; label: string; title: string; description: string; path: string };
  fields: ServerPanelField[];
  raw?: string;
};

export type PanelPluginsData = {
  title: string;
  description: string;
  catalog: ServerPanelPlugin[];
  installed: string[];
};

export type MinecraftPlayerEntry = { name?: string; id?: string } | string;

export type MinecraftPlayersData = {
  players: MinecraftPlayerEntry[];
  maxPlayers: number;
  onlinePlayers: number;
  description?: string;
  version?: string;
  online?: boolean;
  error?: string;
};

export type PlayerStatsPoint = {
  timestamp: string;
  totalPlayers: number;
  maxPlayers: number;
  onlineServers: number;
  totalServers: number;
};

/** Payload of GET /api/admin/analytics/summary. */
export type AnalyticsSummary = {
  totals: { servers: number; suspended: number; users: number; admins: number; nodes: number; images: number };
  allocated: { memory: number; cpu: number; storage: number };
  topImages: Array<{ name: string; count: number }>;
  topServers: Array<{
    uuid: string;
    name: string;
    memory: number;
    cpu: number;
    storage: number;
    owner: string;
    image: string;
    suspended: boolean;
  }>;
  nodes: Array<{
    id: number;
    name: string;
    address: string;
    port: number;
    ram: number;
    cpu: number;
    disk: number;
    servers: number;
  }>;
  players: {
    latest: Omit<PlayerStatsPoint, 'timestamp'> & { timestamp: string } | null;
    history: PlayerStatsPoint[];
  };
  logins: {
    total: number;
    recent: Array<{ timestamp: string; ipAddress: string | null; username: string | null }>;
  };
};

export type ApiResult<T> = { ok: boolean; status: number; data: T };

/** Public panel settings, mirrored from GET /api/settings/public. */
export type PanelSettings = {
  codename: string;
  title: string;
  description: string;
  logo: string;
  favicon: string;
  theme: string;
  lightTheme: string;
  darkTheme: string;
  language: string;
  allowRegistration: boolean;
  allowUserDeleteServer?: boolean;
};

export const defaultPanelSettings: PanelSettings = {
  codename: 'NEOCHRON',
  title: 'Airlink',
  description: 'AirLink is a free and open source project by AirlinkLabs',
  logo: '/assets/logo.png',
  favicon: '/favicon.ico',
  theme: 'default',
  lightTheme: 'default',
  darkTheme: 'default',
  language: 'en',
  allowRegistration: false,
  allowUserDeleteServer: false,
};

export const defaultServerCreationSettings: ServerCreationSettings = {
  allowUserCreateServer: false,
  defaultServerLimit: 0,
  defaultMaxMemory: 512,
  defaultMaxCpu: 100,
  defaultMaxStorage: 5,
};

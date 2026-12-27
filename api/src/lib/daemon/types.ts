/** Read models mirrored from daemon-v2's Rust handlers. */
export type FsEntry = {
  name: string;
  type: 'file' | 'directory';
  extension: string | null;
  category: string | null;
  size: number;
};

export type ContainerStatus = {
  running: boolean;
  exists: boolean;
  paused?: boolean;
  startedAt?: string | null;
  finishedAt?: string | null;
  source?: 'cache' | 'inspect';
};

export type InstallStatus = {
  containerId: string;
  state: 'installing' | 'installed' | 'failed';
};

export type ContainerStats = {
  running: boolean;
  starting: boolean;
  stopping: boolean;
  memory: { usage: number; limit: number; percentage: string };
  cpu: { percentage: string };
  storage: { usage: string };
};

export type DaemonMessage = { message: string };
export type FsPathResult = DaemonMessage & { path: string; fileName?: string };

export type DaemonInfo = {
  versionFamily?: number;
  versionRelease?: string;
  status?: string;
  remote?: string;
};

export type DaemonBackup = {
  uuid: string;
  name: string;
  filePath: string;
  size: number;
  createdAt: string;
};

export type DaemonBackupResult = {
  success: boolean;
  message: string;
  backup: DaemonBackup;
};

export type SftpCredentials = {
  username: string;
  password: string;
  host: string;
  port: number;
  expiresAt?: string | null;
};

export type MinecraftPlayers = {
  players: unknown[];
  maxPlayers: number;
  onlinePlayers: number;
  description?: string;
  version?: string;
  online: boolean;
  error?: string;
};

export type InstallScript = {
  url: string;
  fileName: string;
  /** When true the daemon replaces ${VARIABLE} placeholders in downloaded files. */
  ALVKT?: boolean;
};

export type InstallInput = {
  id: string;
  image?: string;
  env?: Record<string, string>;
  scripts?: InstallScript[];
};

export type EnvValue = string | number | boolean | null;

export type DaemonWebsiteStatus = {
  running: boolean;
  exists: boolean;
  paused?: boolean;
  startedAt?: string | null;
};

export type DaemonWebsiteFile = {
  path: string;
  content: string;
  encoding?: 'utf8' | 'base64';
};

export type DaemonProxyRoute = {
  domain: string;
  port?: number;
  upstream?: string;
  ssl?: 'letsencrypt' | 'internal' | 'none';
};

export type StartContainerInput = {
  id: string;
  image: string;
  ports?: string;
  env?: Record<string, EnvValue>;
  Memory?: number | string;
  Cpu?: number | string;
  StartCommand?: string;
};

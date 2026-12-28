import { createHmac } from 'node:crypto';
import type {
  ContainerStats,
  ContainerStatus,
  DaemonBackupResult,
  DaemonInfo,
  DaemonMessage,
  DaemonProxyRoute,
  DaemonWebsiteFile,
  DaemonWebsiteStatus,
  EnvValue,
  FsEntry,
  FsPathResult,
  InstallInput,
  InstallStatus,
  MinecraftPlayers,
  SftpCredentials,
  StartContainerInput,
} from './types';

export type DaemonNode = {
  address: string;
  port: number;
  key: string;
};

export class DaemonError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DaemonError';
  }
}

const encoder = new TextEncoder();
const DEFAULT_TIMEOUT_MS = 12_000;

/**
 * HMAC-SHA256 over `${timestamp}:${METHOD}:${pathname}:${body}`.
 * The query string is deliberately excluded, matching daemon-v2's guard.
 * Signing is optional on the daemon but always accepted, so we always sign.
 */
function signature(key: string, timestamp: number, method: string, pathname: string, body: string): string {
  return createHmac('sha256', key)
    .update(`${timestamp}:${method.toUpperCase()}:${pathname}:${body}`)
    .digest('hex');
}

function basicAuth(key: string): string {
  return `Basic ${Buffer.from(`Airlink:${key}`, 'utf8').toString('base64')}`;
}

function statusCode(error: unknown): number {
  return error instanceof DaemonError ? error.status : 0;
}

export class DaemonClient {
  readonly baseUrl: string;

  constructor(
    node: DaemonNode,
    scheme: 'http' | 'https' = 'http',
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {
    this.baseUrl = `${scheme}://${node.address}:${node.port}`;
    this.key = node.key;
  }

  private readonly key: string;

  private async send(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    options: {
      query?: Record<string, string | undefined>;
      body?: Record<string, unknown>;
    } = {},
  ): Promise<Response> {
    const url = new URL(path, this.baseUrl);
    for (const [name, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, value);
    }
    const body = options.body === undefined ? '' : JSON.stringify(options.body);
    const timestamp = Math.floor(Date.now() / 1000);
    const headers: Record<string, string> = {
      Authorization: basicAuth(this.key),
      'X-Airlink-Timestamp': String(timestamp),
      'X-Airlink-Signature': signature(this.key, timestamp, method, url.pathname, body),
    };
    if (body) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await fetch(url, {
        method,
        headers,
        body: body || undefined,
        signal: controller.signal,
      });
    } catch (error) {
      throw new DaemonError(
        503,
        'DAEMON_UNAVAILABLE',
        error instanceof Error && error.name === 'AbortError'
          ? 'The daemon did not respond in time.'
          : 'The daemon is unreachable.',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async json<T>(method: 'GET' | 'POST' | 'DELETE', path: string, options?: {
    query?: Record<string, string | undefined>;
    body?: Record<string, unknown>;
  }): Promise<T> {
    const response = await this.send(method, path, options);
    if (!response.ok) throw await this.daemonError(response);
    return (await response.json()) as T;
  }

  private async text(path: string, query: Record<string, string>): Promise<string> {
    const response = await this.send('GET', path, { query });
    if (!response.ok) throw await this.daemonError(response);
    return response.text();
  }

  private async daemonError(response: Response): Promise<DaemonError> {
    let detail = '';
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === 'string') detail = body.error;
    } catch {
      // Non-JSON error bodies are common from reverse proxies.
    }
    return new DaemonError(
      response.status,
      `DAEMON_${response.status}`,
      detail || `The daemon returned ${response.status}.`,
    );
  }

  /** Root endpoint: returns the daemon version and "Online" when the key is valid. */
  info(): Promise<DaemonInfo> {
    return this.json('GET', '/');
  }

  status(id: string): Promise<ContainerStatus> {
    return this.json('GET', '/container/status', { query: { id } });
  }

  deleteContainer(id: string): Promise<DaemonMessage> {
    return this.json('DELETE', '/container', { body: { id } });
  }

  /** Downloads the image and installer scripts into the server volume. */
  install(input: InstallInput): Promise<DaemonMessage> {
    return this.json('POST', '/container/install', { body: input as unknown as Record<string, unknown> });
  }

  createBackup(id: string, name: string): Promise<DaemonBackupResult> {
    return this.json('POST', '/container/backup', { body: { id, name } });
  }

  restoreBackup(id: string, backupPath: string): Promise<DaemonMessage> {
    return this.json('POST', '/container/restore', { body: { id, backupPath } });
  }

  deleteBackup(backupPath: string): Promise<DaemonMessage> {
    return this.json('DELETE', '/container/backup', { body: { backupPath } });
  }

  async downloadBackup(backupPath: string): Promise<{
    body: Uint8Array;
    contentType: string;
    fileName: string;
  }> {
    const response = await this.send('GET', '/container/backup/download', { query: { backupPath } });
    if (!response.ok) throw await this.daemonError(response);
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = disposition.match(/filename="?([^";]+)"?/i);
    return {
      body: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'application/gzip',
      fileName: match?.[1] ?? backupPath.split('/').pop() ?? 'backup.tar.gz',
    };
  }

  sftpCreate(id: string): Promise<SftpCredentials> {
    return this.json('POST', '/sftp/credentials', { body: { id } });
  }

  sftpRevoke(id: string): Promise<DaemonMessage> {
    return this.json('DELETE', '/sftp/credentials', { body: { id } });
  }

  players(id: string, host: string, port: string): Promise<MinecraftPlayers> {
    return this.json('GET', '/minecraft/players', { query: { id, host, port } });
  }

  async installStatus(id: string): Promise<InstallStatus | null> {
    try {
      return await this.json<InstallStatus>('GET', `/container/status/${encodeURIComponent(id)}`);
    } catch (error) {
      if (statusCode(error) === 404) return null;
      throw error;
    }
  }

  stats(id: string): Promise<ContainerStats> {
    return this.json('GET', '/container/stats', { query: { id } });
  }

  start(input: StartContainerInput): Promise<DaemonMessage> {
    return this.json('POST', '/container/start', { body: input as Record<string, unknown> });
  }

  stop(id: string, stopCmd?: string): Promise<DaemonMessage> {
    return this.json('POST', '/container/stop', { body: { id, stopCmd } });
  }

  kill(id: string): Promise<DaemonMessage> {
    return this.json('DELETE', '/container/kill', { body: { id } });
  }

  command(id: string, command: string): Promise<DaemonMessage> {
    return this.json('POST', '/container/command', { body: { id, command } });
  }

  fsList(id: string, path = '/', filter?: string): Promise<FsEntry[]> {
    return this.json<FsEntry[] | { files?: FsEntry[]; entries?: FsEntry[] }>('GET', '/fs/list', {
      query: { id, path, filter },
    }).then((result) => Array.isArray(result) ? result : result.files ?? result.entries ?? []);
  }

  fsRead(id: string, path: string): Promise<string> {
    return this.text('/fs/file/content', { id, path });
  }

  fsWrite(id: string, path: string, content: string): Promise<DaemonMessage> {
    return this.json('POST', '/fs/file/content', { body: { id, path, content } });
  }

  fsRemove(id: string, path: string): Promise<DaemonMessage> {
    return this.json('DELETE', '/fs/rm', { body: { id, path } });
  }

  fsRename(id: string, path: string, newPath: string): Promise<DaemonMessage> {
    return this.json('POST', '/fs/rename', { body: { id, path, newPath } });
  }

  fsMkdir(id: string, path: string): Promise<FsPathResult> {
    return this.json('POST', '/fs/mkdir', { body: { id, path } });
  }

  async fsDownload(id: string, path: string): Promise<{
    body: Uint8Array;
    contentType: string;
    fileName: string;
  }> {
    const response = await this.send('GET', '/fs/download', { query: { id, path } });
    if (!response.ok) throw await this.daemonError(response);
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = disposition.match(/filename="?([^";]+)"?/i);
    return {
      body: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
      fileName: match?.[1] ?? path.split('/').pop() ?? 'download',
    };
  }

  fsInfo(id: string): Promise<{ id: string; totalSize: number; fileCount: number; dirCount: number }> {
    return this.json('GET', '/fs/info', { query: { id } });
  }

  fsSize(id: string, path = '/'): Promise<{ size: number }> {
    return this.json('GET', '/fs/size', { query: { id, path } });
  }

  fsZip(id: string, zipname: string, paths: string[]): Promise<{ zipPath: string }> {
    return this.json('POST', '/fs/zip', { body: { id, zipname, path: paths } });
  }

  fsUnzip(id: string, path: string, zipname: string): Promise<DaemonMessage> {
    return this.json('POST', '/fs/unzip', { body: { id, path, zipname } });
  }

  fsCreateEmpty(id: string, path: string, fileName: string): Promise<FsPathResult> {
    return this.json('POST', '/fs/create-empty-file', { body: { id, path, fileName } });
  }

  fsUpload(
    id: string,
    path: string,
    fileName: string,
    fileContent: string | number[],
  ): Promise<FsPathResult> {
    return this.json('POST', '/fs/upload', { body: { id, path, fileName, fileContent } });
  }

  fsAppend(
    id: string,
    path: string,
    fileName: string,
    fileContent: string | number[],
    chunkIndex = 0,
    totalChunks = 1,
  ): Promise<DaemonMessage> {
    return this.json('POST', '/fs/append-file', {
      body: { id, path, fileName, fileContent, chunkIndex, totalChunks },
    });
  }

  // ── Website hosting ───────────────────────────────────────────────────────

  websiteDeploy(input: {
    id: string;
    kind: string;
    image: string;
    containerPort: number;
    hostPort: number;
    env?: Record<string, string>;
    command?: string;
  }): Promise<DaemonMessage> {
    return this.json('POST', '/websites/deploy', { body: { ...input } });
  }

  websiteAction(id: string, action: 'start' | 'stop' | 'restart'): Promise<DaemonMessage> {
    return this.json('POST', '/websites/action', { body: { id, action } });
  }

  websiteRemove(id: string, deleteFiles = false): Promise<DaemonMessage> {
    return this.json('POST', '/websites/remove', { body: { id, deleteFiles } });
  }

  websiteStatus(id: string): Promise<DaemonWebsiteStatus> {
    return this.json('GET', '/websites/status', { query: { id } });
  }

  websiteLogs(id: string, lines = 200): Promise<{ logs: string }> {
    return this.json('GET', '/websites/logs', { query: { id, lines: String(lines) } });
  }

  websiteWriteFiles(id: string, files: DaemonWebsiteFile[]): Promise<DaemonMessage & { files: string[] }> {
    return this.json('POST', '/websites/files', {
      body: { id, files: files as unknown as Record<string, unknown>[] },
    });
  }

  websiteDeleteFile(id: string, path: string): Promise<DaemonMessage> {
    return this.json('POST', '/websites/files/delete', { body: { id, path } });
  }

  websiteFsList(id: string, path = '/', filter?: string): Promise<FsEntry[]> {
    return this.json<FsEntry[]>('GET', '/websites/files/list', {
      query: { id, path, filter },
    });
  }

  websiteFsRead(id: string, path: string): Promise<string> {
    return this.text('/websites/files/content', { id, path });
  }

  websiteFsMkdir(id: string, path: string): Promise<FsPathResult> {
    return this.json('POST', '/websites/files/mkdir', { body: { id, path } });
  }

  websiteFsRename(id: string, path: string, newPath: string): Promise<DaemonMessage> {
    return this.json('POST', '/websites/files/rename', { body: { id, path, newPath } });
  }

  websiteFsZip(id: string, zipname: string, paths: string[]): Promise<DaemonMessage> {
    return this.json('POST', '/websites/files/zip', { body: { id, zipname, paths } });
  }

  async websiteFsDownload(id: string, path: string): Promise<{
    body: Uint8Array;
    contentType: string;
    fileName: string;
  }> {
    const response = await this.send('GET', '/websites/files/download', { query: { id, path } });
    if (!response.ok) throw await this.daemonError(response);
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = disposition.match(/filename="?([^";]+)"?/i);
    return {
      body: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
      fileName: match?.[1] ?? path.split('/').pop() ?? 'download',
    };
  }

  websiteSyncDomains(routes: DaemonProxyRoute[], email?: string): Promise<{ message: string; routes: number }> {
    return this.json('POST', '/websites/domains/sync', {
      body: { routes: routes as unknown as Record<string, unknown>[], email },
    });
  }

  // ── Experimental QEMU node support ───────────────────────────────────────

  /** Calls an experimental QEMU endpoint (`/qemu/...`) on the node. */
  qemu<T = unknown>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    return this.json<T>(method, `/qemu${path}`, { body });
  }
}

/** Kept for callers that do not need a client instance (HMAC math tests, etc.). */
export function signDaemonRequest(key: string, timestamp: number, method: string, pathname: string, body: string) {
  return signature(key, timestamp, method, pathname, body);
}

/** Used by the shell command/start templates and by the console fallback. */
export function envRecord(values: Record<string, EnvValue>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, value === null ? '' : String(value)]),
  );
}

export { encoder };

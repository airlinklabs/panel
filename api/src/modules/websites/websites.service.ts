import prisma from '../../db';
import { DaemonClient, daemonScheme, type DaemonProxyRoute, type DaemonWebsiteFile } from '../../lib/daemon';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import type { SessionUser } from '../../types/app';

/**
 * Website hosting. Rows live in two SQLite tables that the service creates on
 * first use (raw SQL keeps the shared v1/v2 Prisma schema untouched). The
 * daemon runs one container per website and a Caddy proxy for domains + HTTPS.
 */

export type WebsiteKind = 'static' | 'php' | 'node' | 'python' | 'docker' | 'proxy';
export type SslMode = 'letsencrypt' | 'internal' | 'none';

export const WEBSITE_KINDS: Record<WebsiteKind, {
  label: string;
  description: string;
  image: string;
  containerPort: number;
  command: string;
  needsContainer: boolean;
}> = {
  static: {
    label: 'Static site',
    description: 'HTML, CSS and JavaScript files. Served by nginx.',
    image: 'nginx:alpine',
    containerPort: 80,
    command: '',
    needsContainer: true,
  },
  php: {
    label: 'PHP / Apache',
    description: 'PHP files served by Apache (PHP 8.3).',
    image: 'php:8.3-apache',
    containerPort: 80,
    command: '',
    needsContainer: true,
  },
  node: {
    label: 'Node.js',
    description: 'A Node.js app. Deploy runs npm install --omit=dev, then npm start.',
    image: 'node:22-alpine',
    containerPort: 3000,
    command: 'npm install --omit=dev; npm start',
    needsContainer: true,
  },
  python: {
    label: 'Python',
    description: 'A Python app whose entry file is app.py.',
    image: 'python:3.12-slim',
    containerPort: 8000,
    command: 'pip install --no-cache-dir -r requirements.txt; python app.py',
    needsContainer: true,
  },
  docker: {
    label: 'Docker image',
    description: 'Any Docker image that listens on the given container port.',
    image: '',
    containerPort: 80,
    command: '',
    needsContainer: true,
  },
  proxy: {
    label: 'Reverse proxy',
    description: 'Forward a domain to an external http(s) address. No container.',
    image: '',
    containerPort: 0,
    command: '',
    needsContainer: false,
  },
};

const SSL_MODES: SslMode[] = ['letsencrypt', 'internal', 'none'];
const DOMAIN_PATTERN = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

type WebsiteRow = {
  id: number | bigint;
  userId: number | bigint;
  name: string;
  kind: string;
  image: string | null;
  containerPort: number | bigint;
  hostPort: number | bigint;
  command: string | null;
  upstream: string | null;
  env: string | null;
  status: string | null;
  lastError: string | null;
  nodeId: number | bigint;
  createdAt: string | Date;
  updatedAt: string | Date;
};

type DomainRow = {
  id: number | bigint;
  websiteId: number | bigint;
  domain: string;
  ssl: string;
  createdAt: string | Date;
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
};

export type WebsiteDomain = {
  id: number;
  websiteId: number;
  domain: string;
  ssl: SslMode;
  createdAt: string;
};

export type WebsiteDetail = Website & {
  domains: WebsiteDomain[];
  nodeName: string | null;
  url: string | null;
};

/** Website type presets for the create form and the MCP tools. */
export function siteKinds() {
  return (Object.entries(WEBSITE_KINDS) as Array<[WebsiteKind, (typeof WEBSITE_KINDS)[WebsiteKind]]>).map(
    ([id, preset]) => ({ id, ...preset }),
  );
}

let schemaReady: Promise<void> | null = null;

/** Creates the Website tables when they are missing. Safe to call often. */
export function ensureWebsiteSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "Website" (
          "id" INTEGER PRIMARY KEY AUTOINCREMENT,
          "userId" INTEGER NOT NULL,
          "name" TEXT NOT NULL,
          "kind" TEXT NOT NULL DEFAULT 'static',
          "image" TEXT,
          "containerPort" INTEGER NOT NULL DEFAULT 80,
          "hostPort" INTEGER NOT NULL,
          "command" TEXT,
          "upstream" TEXT,
          "env" TEXT NOT NULL DEFAULT '{}',
          "status" TEXT NOT NULL DEFAULT 'stopped',
          "lastError" TEXT,
          "nodeId" INTEGER NOT NULL,
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "WebsiteDomain" (
          "id" INTEGER PRIMARY KEY AUTOINCREMENT,
          "websiteId" INTEGER NOT NULL,
          "domain" TEXT NOT NULL,
          "ssl" TEXT NOT NULL DEFAULT 'letsencrypt',
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await prisma.$executeRawUnsafe(
        'CREATE UNIQUE INDEX IF NOT EXISTS "WebsiteDomain_domain_key" ON "WebsiteDomain" ("domain")',
      );
    })().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function int(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Math.trunc(Number(value));
  return undefined;
}

function parseEnv(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [
        key,
        value === null || value === undefined ? '' : String(value),
      ]),
    );
  } catch {
    return {};
  }
}

function normalizeEnv(value: unknown): Record<string, string> {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      return parseEnv(value);
    } catch {
      return {};
    }
  }
  if (typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => [key.trim(), item === null || item === undefined ? '' : String(item)] as const)
      .filter(([key]) => key.length > 0),
  );
}

function toWebsite(row: WebsiteRow): Website {
  return {
    id: Number(row.id),
    userId: Number(row.userId),
    name: row.name,
    kind: row.kind as WebsiteKind,
    image: row.image ?? '',
    containerPort: Number(row.containerPort),
    hostPort: Number(row.hostPort),
    command: row.command ?? '',
    upstream: row.upstream ?? '',
    env: parseEnv(row.env),
    status: row.status ?? 'stopped',
    lastError: row.lastError ?? null,
    nodeId: Number(row.nodeId),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

function toDomain(row: DomainRow): WebsiteDomain {
  const ssl = SSL_MODES.includes(row.ssl as SslMode) ? (row.ssl as SslMode) : 'letsencrypt';
  return {
    id: Number(row.id),
    websiteId: Number(row.websiteId),
    domain: row.domain,
    ssl,
    createdAt: String(row.createdAt),
  };
}

function daemonFailure(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const message = error instanceof Error ? error.message : 'The daemon is unreachable.';
  return new AppError(502, 'DAEMON_UNAVAILABLE', message);
}

async function websiteNode(nodeId: number) {
  const node = await prisma.node.findUnique({
    where: { id: nodeId },
    select: { id: true, name: true, address: true, port: true, key: true },
  });
  if (!node) throw notFound('NODE_NOT_FOUND');
  return node;
}

async function websiteDaemon(node: Awaited<ReturnType<typeof websiteNode>>, timeoutMs = 120_000) {
  return new DaemonClient(node, await daemonScheme(), timeoutMs);
}

async function findRow(id: number): Promise<WebsiteRow | null> {
  const rows = await prisma.$queryRawUnsafe<WebsiteRow[]>('SELECT * FROM "Website" WHERE "id" = ?', id);
  return rows[0] ?? null;
}

async function requireRow(user: SessionUser, id: number): Promise<WebsiteRow> {
  const row = await findRow(id);
  if (!row) throw notFound('WEBSITE_NOT_FOUND');
  if (!user.isAdmin && Number(row.userId) !== user.id) throw forbidden('WEBSITE_ACCESS_DENIED');
  return row;
}

async function domainsFor(websiteId: number): Promise<WebsiteDomain[]> {
  const rows = await prisma.$queryRawUnsafe<DomainRow[]>(
    'SELECT * FROM "WebsiteDomain" WHERE "websiteId" = ? ORDER BY "id" ASC',
    websiteId,
  );
  return rows.map(toDomain);
}

async function setStatus(id: number, status: string, lastError: string | null = null): Promise<void> {
  await prisma.$executeRawUnsafe(
    'UPDATE "Website" SET "status" = ?, "lastError" = ?, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = ?',
    status,
    lastError,
    id,
  );
}

async function allocatePort(): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ hostPort: number | bigint; containerPort: number | bigint }>>('SELECT "hostPort", "containerPort" FROM "Website"');
  const used = new Set<number>();
  for (const row of rows) {
    used.add(Number(row.hostPort));
    used.add(Number(row.containerPort));
  }
  for (let port = 20000; port < 30000; port += 1) {
    if (!used.has(port)) return port;
  }
  throw conflict('NO_FREE_WEBSITE_PORT');
}

function deployEnv(website: Website): Record<string, string> {
  const env: Record<string, string> = { ...website.env };
  if (website.kind === 'node') {
    env.NODE_ENV = env.NODE_ENV || 'production';
    env.PORT = env.PORT || String(website.containerPort);
  }
  if (website.kind === 'python' && !env.PORT) env.PORT = String(website.containerPort);
  return env;
}

function websiteUrl(detail: Website, domains: WebsiteDomain[]): string | null {
  if (detail.kind === 'proxy') return detail.upstream || null;
  const domain = domains[0];
  if (domain) return `${domain.ssl === 'none' ? 'http' : 'https'}://${domain.domain}`;
  return null;
}

/** All websites the user may see (admins see every website). */
export async function listWebsites(user: SessionUser): Promise<WebsiteDetail[]> {
  await ensureWebsiteSchema();
  const rows = user.isAdmin
    ? await prisma.$queryRawUnsafe<WebsiteRow[]>('SELECT * FROM "Website" ORDER BY "id" DESC')
    : await prisma.$queryRawUnsafe<WebsiteRow[]>('SELECT * FROM "Website" WHERE "userId" = ? ORDER BY "id" DESC', user.id);
  const nodes = await prisma.node.findMany({ select: { id: true, name: true } });
  const nodeNames = new Map(nodes.map((node) => [node.id, node.name]));
  const out: WebsiteDetail[] = [];
  for (const row of rows) {
    const website = toWebsite(row);
    const domains = await domainsFor(website.id);
    out.push({
      ...website,
      domains,
      nodeName: nodeNames.get(website.nodeId) ?? null,
      url: websiteUrl(website, domains),
    });
  }
  return out;
}

/** One website with its domains and live container status (best effort). */
export async function getWebsite(user: SessionUser, id: number): Promise<WebsiteDetail> {
  await ensureWebsiteSchema();
  const row = await requireRow(user, id);
  const website = toWebsite(row);
  const domains = await domainsFor(website.id);
  let nodeName: string | null = null;
  let status = website.status;
  try {
    const node = await websiteNode(website.nodeId);
    nodeName = node.name;
    if (WEBSITE_KINDS[website.kind].needsContainer) {
      const daemon = await websiteDaemon(node, 4_000);
      const live = await daemon.websiteStatus(String(website.id));
      status = live.exists ? (live.running ? 'running' : 'stopped') : 'not deployed';
    }
  } catch {
    // Offline nodes keep the last known status.
  }
  const detail: WebsiteDetail = { ...website, status, domains, nodeName, url: websiteUrl(website, domains) };
  return detail;
}

export type CreateWebsiteInput = Record<string, unknown>;

export async function createWebsite(user: SessionUser, input: CreateWebsiteInput): Promise<WebsiteDetail> {
  if (!user.isAdmin) throw forbidden('WEBSITE_CREATION_ADMIN_ONLY');
  await ensureWebsiteSchema();
  const kind = text(input.kind) as WebsiteKind;
  if (!WEBSITE_KINDS[kind]) {
    throw badRequest('INVALID_WEBSITE_KIND', { allowed: Object.keys(WEBSITE_KINDS) });
  }
  const preset = WEBSITE_KINDS[kind];
  const name = text(input.name) || 'My website';

  let nodeId = int(input.nodeId);
  if (!nodeId) {
    const first = await prisma.node.findFirst({ orderBy: { id: 'asc' }, select: { id: true } });
    nodeId = first?.id;
  }
  if (!nodeId) throw badRequest('NODE_REQUIRED', { message: 'Add a node first.' });
  await websiteNode(nodeId);

  const image = text(input.image) || preset.image;
  if (preset.needsContainer && !image) throw badRequest('IMAGE_REQUIRED');
  const containerPort = int(input.containerPort) ?? preset.containerPort;
  if (preset.needsContainer && (containerPort < 1 || containerPort > 65535)) {
    throw badRequest('INVALID_CONTAINER_PORT');
  }
  const upstream = text(input.upstream);
  if (kind === 'proxy' && !/^https?:\/\/[^\s]+$/i.test(upstream)) {
    throw badRequest('UPSTREAM_REQUIRED', { message: 'A proxy website needs an http(s) upstream URL.' });
  }

  const requestedPort = int(input.hostPort);
  if (requestedPort !== undefined && (requestedPort < 1 || requestedPort > 65535)) {
    throw badRequest('INVALID_HOST_PORT');
  }
  const hostPort = kind === 'proxy' ? requestedPort ?? 0 : requestedPort ?? (await allocatePort());
  const command = input.command !== undefined ? text(input.command) : preset.command;
  const env = normalizeEnv(input.env);

  await prisma.$executeRawUnsafe(
    `INSERT INTO "Website" ("userId","name","kind","image","containerPort","hostPort","command","upstream","env","status","nodeId")
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    user.id,
    name,
    kind,
    image,
    containerPort,
    hostPort,
    command,
    upstream,
    JSON.stringify(env),
    preset.needsContainer ? 'stopped' : 'running',
    nodeId,
  );
  const created = await prisma.$queryRawUnsafe<WebsiteRow[]>(
    'SELECT * FROM "Website" WHERE "userId" = ? ORDER BY "id" DESC LIMIT 1',
    user.id,
  );
  const row = created[0];
  const website = toWebsite(row);

  if (preset.needsContainer) {
    try {
      await deployWebsiteRow(website);
    } catch {
      // The error is stored on the website (`lastError`) and shown in the UI.
    }
  } else {
    await syncNodeProxy(website.nodeId).catch(() => null);
  }
  return getWebsite(user, website.id);
}

export async function updateWebsite(user: SessionUser, id: number, input: Record<string, unknown>): Promise<WebsiteDetail> {
  const row = await requireRow(user, id);
  const website = toWebsite(row);
  const requestedKind = text(input.kind) as WebsiteKind;
  const kind = requestedKind && WEBSITE_KINDS[requestedKind] ? requestedKind : website.kind;
  const preset = WEBSITE_KINDS[kind];
  const name = input.name !== undefined ? text(input.name) || website.name : website.name;
  const command = input.command !== undefined ? text(input.command) : (kind !== website.kind ? preset.command : website.command);
  let image = input.image !== undefined ? text(input.image) : (kind !== website.kind ? preset.image : website.image);
  if (preset.needsContainer && !image) {
    if (input.image !== undefined || kind !== website.kind) throw badRequest('IMAGE_REQUIRED');
  }
  if (!preset.needsContainer) image = '';
  const containerPort = int(input.containerPort) ?? (kind !== website.kind ? preset.containerPort : website.containerPort);
  const requestedHostPort = input.hostPort !== undefined && text(input.hostPort) !== '' ? int(input.hostPort) : undefined;
  if (requestedHostPort !== undefined && (requestedHostPort < 1 || requestedHostPort > 65535)) {
    throw badRequest('INVALID_HOST_PORT');
  }
  const hostPort = kind === 'proxy' && requestedHostPort === undefined ? 0 : requestedHostPort !== undefined ? requestedHostPort : website.hostPort;
  const upstream = input.upstream !== undefined ? text(input.upstream) : website.upstream;
  const env = input.env !== undefined ? normalizeEnv(input.env) : website.env;
  if (kind === 'proxy' && !/^https?:\/\/[^\s]+$/i.test(upstream)) {
    throw badRequest('UPSTREAM_REQUIRED');
  }
  await prisma.$executeRawUnsafe(
    `UPDATE "Website" SET "name" = ?, "kind" = ?, "command" = ?, "image" = ?, "containerPort" = ?, "hostPort" = ?, "upstream" = ?, "env" = ?, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = ?`,
    name,
    kind,
    command,
    image,
    containerPort,
    hostPort,
    upstream,
    JSON.stringify(env),
    id,
  );
  if (kind === 'proxy' || website.kind === 'proxy') await syncNodeProxy(website.nodeId).catch(() => null);
  return getWebsite(user, id);
}

async function deployWebsiteRow(website: Website): Promise<void> {
  const preset = WEBSITE_KINDS[website.kind];
  const node = await websiteNode(website.nodeId);
  const daemon = await websiteDaemon(node);
  if (!preset.needsContainer) {
    await syncNodeProxy(website.nodeId);
    return;
  }
  try {
    await daemon.websiteDeploy({
      id: String(website.id),
      kind: website.kind,
      image: website.image,
      containerPort: website.containerPort,
      hostPort: website.hostPort,
      env: deployEnv(website),
      command: website.command || undefined,
    });
    await setStatus(website.id, 'running');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Deploy failed.';
    await setStatus(website.id, 'error', message);
    throw daemonFailure(error);
  }
}

/** Creates or recreates the website container and syncs its domains. */
export async function deployWebsite(user: SessionUser, id: number): Promise<WebsiteDetail> {
  const row = await requireRow(user, id);
  await deployWebsiteRow(toWebsite(row));
  await syncNodeProxy(Number(row.nodeId)).catch(() => null);
  return getWebsite(user, id);
}

export async function websiteAction(
  user: SessionUser,
  id: number,
  action: string,
): Promise<WebsiteDetail> {
  if (!['start', 'stop', 'restart'].includes(action)) throw badRequest('INVALID_ACTION');
  const row = await requireRow(user, id);
  const website = toWebsite(row);
  if (!WEBSITE_KINDS[website.kind].needsContainer) throw badRequest('NO_CONTAINER');
  if (action === 'restart') {
    // Restart = deploy again, so new files, env vars and commands apply.
    await deployWebsiteRow(website);
    return getWebsite(user, id);
  }
  const node = await websiteNode(website.nodeId);
  const daemon = await websiteDaemon(node, 30_000);
  try {
    await daemon.websiteAction(String(id), action as 'start' | 'stop');
    await setStatus(id, action === 'stop' ? 'stopped' : 'running');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The daemon is unreachable.';
    await setStatus(id, 'error', message);
    throw daemonFailure(error);
  }
  return getWebsite(user, id);
}

export async function deleteWebsite(user: SessionUser, id: number): Promise<{ deleted: true }> {
  const row = await requireRow(user, id);
  const website = toWebsite(row);
  try {
    const node = await websiteNode(website.nodeId);
    const daemon = await websiteDaemon(node, 30_000);
    await daemon.websiteRemove(String(id), true);
  } catch {
    // A node that is offline must not block removing the website record.
  }
  await prisma.$executeRawUnsafe('DELETE FROM "WebsiteDomain" WHERE "websiteId" = ?', id);
  await prisma.$executeRawUnsafe('DELETE FROM "Website" WHERE "id" = ?', id);
  await syncNodeProxy(website.nodeId).catch(() => null);
  return { deleted: true };
}

/** Writes files into the website folder through the daemon. */
export async function writeWebsiteFiles(
  user: SessionUser,
  id: number,
  files: unknown,
): Promise<{ message: string; files: string[] }> {
  const row = await requireRow(user, id);
  const website = toWebsite(row);
  if (!Array.isArray(files) || files.length === 0) throw badRequest('FILES_REQUIRED');
  if (files.length > 500) throw badRequest('TOO_MANY_FILES');
  const prepared: DaemonWebsiteFile[] = [];
  for (const entry of files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw badRequest('INVALID_FILE');
    const record = entry as Record<string, unknown>;
    const path = text(record.path).replace(/^\/+/, '');
    if (!path || path.split('/').includes('..')) throw badRequest('INVALID_FILE_PATH', { path });
    const content = typeof record.content === 'string' ? record.content : '';
    const encoding = record.encoding === 'base64' ? 'base64' : 'utf8';
    prepared.push({ path, content, encoding });
  }
  const node = await websiteNode(website.nodeId);
  const daemon = await websiteDaemon(node);
  try {
    return await daemon.websiteWriteFiles(String(id), prepared);
  } catch (error) {
    throw daemonFailure(error);
  }
}

export async function deleteWebsiteFile(user: SessionUser, id: number, path: string): Promise<{ message: string }> {
  const row = await requireRow(user, id);
  const website = toWebsite(row);
  const clean = text(path).replace(/^\/+/, '');
  if (!clean || clean.split('/').includes('..')) throw badRequest('INVALID_FILE_PATH');
  const node = await websiteNode(website.nodeId);
  const daemon = await websiteDaemon(node, 30_000);
  try {
    return await daemon.websiteDeleteFile(String(id), clean);
  } catch (error) {
    throw daemonFailure(error);
  }
}

async function websiteFileContext(user: SessionUser, id: number, timeoutMs = 30_000) {
  const row = await requireRow(user, id);
  const website = toWebsite(row);
  const node = await websiteNode(website.nodeId);
  const daemon = await websiteDaemon(node, timeoutMs);
  return { website, daemon };
}

/** Website file paths are relative to the website folder; never allow `..`. */
function webPath(value: unknown): string {
  const path = text(value).replace(/^\/+/, '');
  if (!path || path.split('/').includes('..')) throw badRequest('INVALID_FILE_PATH', { path });
  return path;
}

export async function listWebsiteFiles(user: SessionUser, id: number, path = '/') {
  const clean = path || '/';
  try {
    const { daemon } = await websiteFileContext(user, id, 10_000);
    return { reachable: true, path: clean, entries: await daemon.websiteFsList(String(id), clean) };
  } catch (error) {
    return {
      reachable: false,
      path: clean,
      entries: [],
      error: error instanceof Error ? error.message : 'The daemon is unreachable.',
    };
  }
}

export async function readWebsiteFile(user: SessionUser, id: number, path: unknown): Promise<string> {
  const { daemon } = await websiteFileContext(user, id);
  try {
    return await daemon.websiteFsRead(String(id), webPath(path));
  } catch (error) {
    throw daemonFailure(error);
  }
}

export async function saveWebsiteFile(
  user: SessionUser,
  id: number,
  path: unknown,
  content: string,
): Promise<{ message: string; files: string[] }> {
  const { daemon } = await websiteFileContext(user, id);
  try {
    return await daemon.websiteWriteFiles(String(id), [{ path: webPath(path), content, encoding: 'utf8' }]);
  } catch (error) {
    throw daemonFailure(error);
  }
}

export async function mkdirWebsiteFile(user: SessionUser, id: number, path: unknown) {
  const { daemon } = await websiteFileContext(user, id);
  try {
    return await daemon.websiteFsMkdir(String(id), webPath(path));
  } catch (error) {
    throw daemonFailure(error);
  }
}

export async function renameWebsiteFile(user: SessionUser, id: number, path: unknown, newPathOrName: unknown) {
  const from = webPath(path);
  let to = text(newPathOrName).replace(/^\/+/, '');
  if (!to) throw badRequest('INVALID_FILE_PATH');
  if (!to.includes('/')) {
    const parts = from.split('/');
    parts.pop();
    parts.push(to);
    to = parts.join('/');
  }
  if (to.split('/').includes('..')) throw badRequest('INVALID_FILE_PATH');
  const { daemon } = await websiteFileContext(user, id);
  try {
    return await daemon.websiteFsRename(String(id), from, to);
  } catch (error) {
    throw daemonFailure(error);
  }
}

export async function downloadWebsiteFile(user: SessionUser, id: number, path: unknown) {
  const { daemon } = await websiteFileContext(user, id);
  try {
    return await daemon.websiteFsDownload(String(id), webPath(path));
  } catch (error) {
    throw daemonFailure(error);
  }
}

export async function uploadWebsiteFile(
  user: SessionUser,
  id: number,
  dir: unknown,
  fileName: string,
  fileContent: unknown,
) {
  const name = fileName.trim();
  if (!name || name.includes('/') || name.includes('..')) throw badRequest('INVALID_FILE_NAME');
  const baseDir = text(dir).replace(/^\/+/, '').replace(/\/+$/, '');
  const target = webPath(baseDir ? `${baseDir}/${name}` : name);
  let content = typeof fileContent === 'string' ? fileContent : '';
  let encoding: 'utf8' | 'base64' = 'utf8';
  if (content.includes(';base64,')) {
    content = content.slice(content.indexOf(';base64,') + 8);
    encoding = 'base64';
  }
  const { daemon } = await websiteFileContext(user, id);
  try {
    return await daemon.websiteWriteFiles(String(id), [{ path: target, content, encoding }]);
  } catch (error) {
    throw daemonFailure(error);
  }
}

export async function zipWebsiteFiles(
  user: SessionUser,
  id: number,
  paths: unknown,
  zipname: unknown,
): Promise<{ message: string }> {
  const list = Array.isArray(paths) ? paths.map((item) => webPath(item)) : [];
  if (list.length === 0) throw badRequest('INVALID_FILE_PATH');
  const name = text(zipname).replace(/["\\/]/g, '_') || 'archive';
  if (name.includes('..')) throw badRequest('INVALID_FILE_NAME');
  const { daemon } = await websiteFileContext(user, id);
  try {
    return await daemon.websiteFsZip(String(id), name, list);
  } catch (error) {
    throw daemonFailure(error);
  }
}

export async function websiteLogs(user: SessionUser, id: number, lines?: number): Promise<{ logs: string }> {
  const row = await requireRow(user, id);
  const website = toWebsite(row);
  if (!WEBSITE_KINDS[website.kind].needsContainer) return { logs: '' };
  const node = await websiteNode(website.nodeId);
  const daemon = await websiteDaemon(node, 10_000);
  try {
    return await daemon.websiteLogs(String(id), lines ?? 200);
  } catch (error) {
    throw daemonFailure(error);
  }
}

function cleanDomain(value: unknown): string {
  return text(value)
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '');
}

/** Adds a domain to a website and pushes the new Caddy config to the node. */
export async function addDomain(
  user: SessionUser,
  id: number,
  input: Record<string, unknown>,
): Promise<WebsiteDetail> {
  const row = await requireRow(user, id);
  const website = toWebsite(row);
  const domain = cleanDomain(input.domain);
  if (!DOMAIN_PATTERN.test(domain)) throw badRequest('INVALID_DOMAIN', { domain });
  const ssl = SSL_MODES.includes(text(input.ssl) as SslMode) ? (text(input.ssl) as SslMode) : 'letsencrypt';

  const existing = await prisma.$queryRawUnsafe<Array<{ id: number | bigint }>>(
    'SELECT "id" FROM "WebsiteDomain" WHERE "domain" = ?',
    domain,
  );
  if (existing.length > 0) throw conflict('DOMAIN_IN_USE');

  await prisma.$executeRawUnsafe(
    'INSERT INTO "WebsiteDomain" ("websiteId","domain","ssl") VALUES (?,?,?)',
    id,
    domain,
    ssl,
  );
  await syncNodeProxy(website.nodeId).catch(() => null);
  return getWebsite(user, id);
}

export async function removeDomain(user: SessionUser, id: number, domainId: number): Promise<WebsiteDetail> {
  const row = await requireRow(user, id);
  const website = toWebsite(row);
  await prisma.$executeRawUnsafe(
    'DELETE FROM "WebsiteDomain" WHERE "id" = ? AND "websiteId" = ?',
    domainId,
    id,
  );
  await syncNodeProxy(website.nodeId).catch(() => null);
  return getWebsite(user, id);
}

/** Sends every domain of one node to its daemon (Caddy proxy + HTTPS). */
export async function syncNodeProxy(nodeId: number): Promise<{ routes: number; message: string }> {
  await ensureWebsiteSchema();
  const node = await websiteNode(nodeId);
  const rows = await prisma.$queryRawUnsafe<Array<{
    domain: string;
    ssl: string;
    kind: string;
    hostPort: number | bigint;
    upstream: string | null;
  }>>(
    `SELECT d."domain" AS domain, d."ssl" AS ssl, w."kind" AS kind, w."hostPort" AS hostPort, w."upstream" AS upstream
     FROM "WebsiteDomain" d JOIN "Website" w ON w."id" = d."websiteId"
     WHERE w."nodeId" = ? ORDER BY d."id" ASC`,
    nodeId,
  );
  const routes: DaemonProxyRoute[] = rows.map((row) => (
    row.kind === 'proxy'
      ? { domain: row.domain, upstream: row.upstream ?? '', ssl: row.ssl as SslMode }
      : { domain: row.domain, port: Number(row.hostPort), ssl: row.ssl as SslMode }
  ));
  const daemon = await websiteDaemon(node);
  const result = await daemon.websiteSyncDomains(routes);
  return { routes: routes.length, message: result.message };
}

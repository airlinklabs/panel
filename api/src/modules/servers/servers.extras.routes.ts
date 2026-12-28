import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import prisma from '../../db';
import { DaemonError } from '../../lib/daemon';
import { AppError, badRequest, notFound } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';
import { primaryPort, provisionServer, requireDaemonContext } from './servers.daemon';
import {
  addressesFor,
  mergeProperties,
  panelForImage,
  parseProperties,
  serverAllocations,
  variableMap,
  withVariable,
  type PanelScreen,
} from './minecraft-panel';

/**
 * Daemon-backed server extras: backups, SFTP credentials and Minecraft
 * player lookups. Every route checks server access before calling the daemon.
 */
export const serversExtrasRoutes = new Hono<AppEnv>();

function daemonFailure(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof DaemonError) return new AppError(502, error.code, error.message);
  return new AppError(502, 'DAEMON_UNAVAILABLE', 'The daemon is unreachable.');
}

function bodyObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('INVALID_BODY');
  return value as Record<string, unknown>;
}

function publicBackup(backup: {
  id: number;
  UUID: string;
  name: string;
  serverId: string;
  filePath: string;
  size: bigint | null;
  createdAt: Date;
}) {
  return {
    id: backup.id,
    UUID: backup.UUID,
    name: backup.name,
    serverId: backup.serverId,
    filePath: backup.filePath,
    size: backup.size === null ? null : Number(backup.size),
    createdAt: backup.createdAt,
  };
}

// ── Backups ────────────────────────────────────────────────────────────────

serversExtrasRoutes.get('/api/servers/:uuid/backups', requireAuth, async (c) => {
  const { server } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const backups = await prisma.backup.findMany({
    where: { serverId: server.UUID },
    orderBy: { createdAt: 'desc' },
  });
  return c.json({ data: backups.map(publicBackup) });
});

serversExtrasRoutes.post('/api/servers/:uuid/backups', requireAuth, async (c) => {
  const context = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = bodyObject(await c.req.json().catch(() => null));
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 100) throw badRequest('INVALID_BACKUP_NAME');

  try {
    const result = await context.daemon.createBackup(context.server.UUID, name);
    const created = result.backup;
    if (!created?.filePath) throw new AppError(502, 'DAEMON_BAD_RESPONSE', 'The daemon did not return the backup path.');
    const row = await prisma.backup.create({
      data: {
        UUID: created.uuid || randomUUID(),
        name: created.name || name,
        serverId: context.server.UUID,
        filePath: created.filePath,
        size: BigInt(Math.max(0, Math.round(Number(created.size) || 0))),
      },
    });
    return c.json({ data: publicBackup(row) }, 201);
  } catch (error) {
    throw daemonFailure(error);
  }
});

async function findBackup(uuid: string, id: string) {
  const backup = await prisma.backup.findUnique({ where: { UUID: id } });
  if (!backup || backup.serverId !== uuid) throw notFound('BACKUP_NOT_FOUND');
  return backup;
}

serversExtrasRoutes.post('/api/servers/:uuid/backups/:id/restore', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const backup = await findBackup(server.UUID, c.req.param('id'));
  try {
    return c.json({ data: await daemon.restoreBackup(server.UUID, backup.filePath) });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversExtrasRoutes.get('/api/servers/:uuid/backups/:id/download', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const backup = await findBackup(server.UUID, c.req.param('id'));
  try {
    const file = await daemon.downloadBackup(backup.filePath);
    const fileName = `${backup.name.replace(/[^a-zA-Z0-9._-]/g, '_') || 'backup'}.tar.gz`;
    return c.body(new Uint8Array(file.body), 200, {
      'Content-Type': file.contentType || 'application/gzip',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Cache-Control': 'no-store',
    });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversExtrasRoutes.delete('/api/servers/:uuid/backups/:id', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const backup = await findBackup(server.UUID, c.req.param('id'));
  try {
    await daemon.deleteBackup(backup.filePath);
  } catch (error) {
    throw daemonFailure(error);
  }
  await prisma.backup.delete({ where: { id: backup.id } });
  return c.json({ ok: true });
});

// ── SFTP credentials ───────────────────────────────────────────────────────

function publicSftp(credential: {
  username: string;
  password: string;
  host: string;
  port: number;
  expiresAt: Date | null;
}) {
  return {
    username: credential.username,
    password: credential.password,
    host: credential.host,
    port: credential.port,
    expiresAt: credential.expiresAt,
  };
}

serversExtrasRoutes.get('/api/servers/:uuid/sftp', requireAuth, async (c) => {
  const { server } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const stored = await prisma.sftpCredential.findUnique({ where: { serverId: server.UUID } });
  c.header('Cache-Control', 'no-store');
  return c.json({ data: stored ? publicSftp(stored) : null });
});

serversExtrasRoutes.post('/api/servers/:uuid/sftp', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const existing = await prisma.sftpCredential.findUnique({ where: { serverId: server.UUID } });
  if (existing) {
    try {
      await daemon.sftpRevoke(server.UUID);
    } catch {
      // The old credential may already be gone; generating a new one is what matters.
    }
  }

  try {
    const created = await daemon.sftpCreate(server.UUID);
    const expiresAt = created.expiresAt ? new Date(created.expiresAt) : null;
    const data = {
      username: created.username,
      password: created.password,
      host: created.host,
      port: Number(created.port),
      expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
    };
    await prisma.sftpCredential.upsert({
      where: { serverId: server.UUID },
      update: data,
      create: { serverId: server.UUID, ...data },
    });
    c.header('Cache-Control', 'no-store');
    return c.json({ data: publicSftp(data) }, 201);
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversExtrasRoutes.delete('/api/servers/:uuid/sftp', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  try {
    await daemon.sftpRevoke(server.UUID);
  } catch (error) {
    if (!(error instanceof DaemonError) || error.status !== 404) throw daemonFailure(error);
  }
  await prisma.sftpCredential.deleteMany({ where: { serverId: server.UUID } });
  return c.json({ ok: true });
});

// ── Minecraft players ──────────────────────────────────────────────────────

serversExtrasRoutes.get('/api/servers/:uuid/players', requireAuth, async (c) => {
  const { server, node, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const port = primaryPort(server);
  if (!port) throw badRequest('SERVER_PORT_MISSING');
  try {
    return c.json({ data: await daemon.players(server.UUID, node.address, port) });
  } catch (error) {
    if (error instanceof DaemonError) throw daemonFailure(error);
    return c.json({ data: { players: [], maxPlayers: 0, onlinePlayers: 0, online: false, error: 'The daemon is unreachable.' } });
  }
});

// ── Minecraft worlds + EULA ────────────────────────────────────────────────

/** Lists root folders that look like Minecraft worlds (they contain level.dat). */
serversExtrasRoutes.get('/api/servers/:uuid/worlds', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  try {
    const entries = await daemon.fsList(server.UUID, '/');
    const folders = entries.filter((entry) => entry.type === 'directory').slice(0, 25);
    const worlds = (
      await Promise.all(
        folders.map(async (folder) => {
          try {
            const files = await daemon.fsList(server.UUID, `/${folder.name}`);
            return files.some((file) => file.type === 'file' && file.name === 'level.dat') ? folder.name : null;
          } catch {
            return null;
          }
        }),
      )
    ).filter((name): name is string => name !== null);
    return c.json({ data: worlds.map((name) => ({ name })) });
  } catch (error) {
    throw daemonFailure(error);
  }
});

/** Accepts or removes the Minecraft EULA by writing eula.txt in the server volume. */
serversExtrasRoutes.post('/api/servers/:uuid/eula', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = await c.req.json().catch(() => ({}));
  const accept = !(body && typeof body === 'object' && (body as { accept?: unknown }).accept === false);
  try {
    const result = await daemon.fsWrite(server.UUID, '/eula.txt', `eula=${accept ? 'true' : 'false'}`);
    return c.json({ data: { accepted: accept, message: result.message } });
  } catch (error) {
    throw daemonFailure(error);
  }
});

// ── Image-driven panel screens ─────────────────────────────────────────────

function panelScreenFor(server: { image: { name?: string | null; info?: string | null; variables?: string | null } | null }, screenId: string): PanelScreen {
  const config = panelForImage(server.image);
  const screen = config?.screens.find((entry) => entry.id === screenId || `panel-${entry.id}` === screenId);
  if (!screen) throw notFound('PANEL_SCREEN_NOT_FOUND');
  return screen;
}

serversExtrasRoutes.get('/api/servers/:uuid/panel', requireAuth, async (c) => {
  const { server, node } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const config = panelForImage(server.image);
  return c.json({ data: { config, addresses: addressesFor(server, node, config) } });
});

serversExtrasRoutes.get('/api/servers/:uuid/panel/properties', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const screen = panelScreenFor(server, c.req.query('screen') || 'properties');
  const path = screen.path || '/server.properties';
  let text = '';
  try {
    text = await daemon.fsRead(server.UUID, path);
  } catch (error) {
    if (!(error instanceof DaemonError) || error.status !== 404) throw daemonFailure(error);
  }
  const { values } = parseProperties(text);
  const fields = (screen.fields ?? []).map((field) => ({
    ...field,
    value: values[field.key] ?? (field.default === undefined ? '' : String(field.default)),
  }));
  return c.json({
    data: {
      screen: { id: screen.id, label: screen.label, title: screen.title || screen.label, description: screen.description || '', path },
      fields,
      raw: text,
    },
  });
});

serversExtrasRoutes.put('/api/servers/:uuid/panel/properties', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = bodyObject(await c.req.json().catch(() => null));
  const screen = panelScreenFor(server, typeof body.screen === 'string' ? body.screen : 'properties');
  const values = bodyObject(body.values);
  const path = screen.path || '/server.properties';
  const updates: Record<string, string> = {};
  for (const field of screen.fields ?? []) {
    if (!(field.key in values)) continue;
    const rawValue = values[field.key];
    let value = typeof rawValue === 'boolean' ? (rawValue ? 'true' : 'false') : String(rawValue ?? '').trim();
    if (value.includes('\n') || value.includes('\r')) throw badRequest('INVALID_PROPERTY_VALUE');
    const type = field.type || 'text';
    if (type === 'boolean') value = value === 'true' || value === 'on' || value === '1' ? 'true' : 'false';
    if (type === 'number') {
      const number = Number(value);
      if (!Number.isFinite(number)) throw badRequest('INVALID_PROPERTY_VALUE');
      if (field.min !== undefined && number < field.min) throw badRequest('INVALID_PROPERTY_VALUE');
      if (field.max !== undefined && number > field.max) throw badRequest('INVALID_PROPERTY_VALUE');
      value = String(number);
    }
    if (type === 'select' && Array.isArray(field.options)) {
      const allowed = field.options.map((option) => (typeof option === 'string' ? option : option.value));
      if (!allowed.includes(value)) throw badRequest('INVALID_PROPERTY_VALUE');
    }
    updates[field.key] = value;
  }
  if (Object.keys(updates).length === 0) throw badRequest('EMPTY_UPDATE');
  let current = '';
  try {
    current = await daemon.fsRead(server.UUID, path);
  } catch (error) {
    if (!(error instanceof DaemonError) || error.status !== 404) throw daemonFailure(error);
  }
  const next = mergeProperties(current, updates);
  try {
    await daemon.fsWrite(server.UUID, path, next);
  } catch (error) {
    throw daemonFailure(error);
  }
  return c.json({ ok: true });
});

serversExtrasRoutes.get('/api/servers/:uuid/plugins', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const screen = panelScreenFor(server, 'plugins');
  let installed: string[] = [];
  try {
    const entries = await daemon.fsList(server.UUID, '/plugins');
    installed = entries.filter((entry) => entry.type === 'file' && entry.name.toLowerCase().endsWith('.jar')).map((entry) => entry.name);
  } catch (error) {
    if (!(error instanceof DaemonError) || error.status !== 404) throw daemonFailure(error);
  }
  const catalog = (screen.plugins ?? []).map((plugin) => ({
    ...plugin,
    jar: installed.find((file) => file.toLowerCase().startsWith(plugin.id.toLowerCase())) ?? null,
    installed: installed.some((file) => file.toLowerCase().startsWith(plugin.id.toLowerCase())),
  }));
  return c.json({
    data: {
      title: screen.title || 'Plugins',
      description: screen.description || '',
      catalog,
      installed,
    },
  });
});

serversExtrasRoutes.post('/api/servers/:uuid/plugins/install', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = bodyObject(await c.req.json().catch(() => null));
  const pluginId = typeof body.pluginId === 'string' ? body.pluginId.trim() : '';
  const screen = panelScreenFor(server, 'plugins');
  const plugin = (screen.plugins ?? []).find((entry) => entry.id === pluginId);
  if (!plugin) throw badRequest('UNKNOWN_PLUGIN');

  let downloadUrl = plugin.url || '';
  let fileName = plugin.fileName || '';
  if (!downloadUrl && plugin.provider === 'modrinth' && plugin.project) {
    let versions: unknown;
    try {
      const response = await fetch(
        `https://api.modrinth.com/v2/project/${encodeURIComponent(plugin.project)}/version`,
        { headers: { 'User-Agent': 'Airlink-Panel/2 (plugin installer)' } },
      );
      if (!response.ok) throw new Error(`Modrinth returned ${response.status}`);
      versions = await response.json();
    } catch (error) {
      throw new AppError(502, 'PLUGIN_LOOKUP_FAILED', error instanceof Error ? error.message : 'Could not look up the plugin on Modrinth.');
    }
    const list = Array.isArray(versions) ? versions : [];
    const version = list.find((entry) => entry && typeof entry === 'object' && Array.isArray((entry as { files?: unknown[] }).files) && (entry as { files: unknown[] }).files.length > 0);
    if (!version) throw new AppError(502, 'PLUGIN_LOOKUP_FAILED', `No download was found for ${plugin.name}.`);
    const files = (version as { files: Array<Record<string, unknown>> }).files;
    const file = files.find((item) => item.primary === true) ?? files[0];
    downloadUrl = String(file.url ?? '');
    fileName = fileName || String(file.filename ?? '');
    if (!downloadUrl || !fileName) throw new AppError(502, 'PLUGIN_LOOKUP_FAILED', `No download was found for ${plugin.name}.`);
  }
  if (!downloadUrl) throw new AppError(502, 'PLUGIN_LOOKUP_FAILED', `${plugin.name} has no download source configured.`);
  if (!fileName || !fileName.toLowerCase().endsWith('.jar') || fileName.includes('/')) fileName = `${plugin.id}.jar`;

  // Port requirements: use another allocation when the server has one.
  const allocations = serverAllocations(server);
  const primary = allocations.find((entry) => entry.primary) ?? allocations[0];
  const variables = variableMap(server);
  const extraEnvs = new Set<string>();
  for (const entry of screen.plugins ?? []) {
    for (const extra of entry.extraPorts ?? []) extraEnvs.add(extra.env);
  }
  const usedPorts = new Set<string>();
  for (const env of extraEnvs) {
    if (variables[env]) usedPorts.add(variables[env]);
  }
  let variablesJson = server.Variables;
  const assignedPorts: Array<{ label: string; port: string; protocol: string; env: string }> = [];
  for (const extra of plugin.extraPorts ?? []) {
    if (variables[extra.env]) {
      assignedPorts.push({ label: extra.label, port: variables[extra.env], protocol: extra.protocol || 'tcp', env: extra.env });
      continue;
    }
    const free = allocations.find((entry) => entry !== primary && entry.host && !usedPorts.has(entry.host) && entry.host !== primary?.host);
    if (!free) {
      throw new AppError(
        409,
        'EXTRA_PORT_REQUIRED',
        `${plugin.name} needs an extra ${extra.label} port (${(extra.protocol || 'tcp').toUpperCase()}). This server has no free second allocation. Add another allocation to the server, then install ${plugin.name} again.`,
      );
    }
    usedPorts.add(free.host);
    variablesJson = withVariable(variablesJson, extra.env, free.host);
    variables[extra.env] = free.host;
    assignedPorts.push({ label: extra.label, port: free.host, protocol: extra.protocol || 'tcp', env: extra.env });
  }
  if (variablesJson !== server.Variables) {
    await prisma.server.update({ where: { UUID: server.UUID }, data: { Variables: variablesJson } });
  }

  let bytes: ArrayBuffer;
  try {
    const response = await fetch(downloadUrl, { headers: { 'User-Agent': 'Airlink-Panel/2 (plugin installer)' } });
    if (!response.ok) throw new Error(`Download returned ${response.status}`);
    bytes = await response.arrayBuffer();
  } catch (error) {
    throw new AppError(502, 'PLUGIN_DOWNLOAD_FAILED', error instanceof Error ? error.message : 'Could not download the plugin.');
  }
  const dataUrl = `data:application/java-archive;base64,${Buffer.from(bytes).toString('base64')}`;
  try {
    try {
      await daemon.fsMkdir(server.UUID, '/plugins');
    } catch {
      // The folder already exists.
    }
    await daemon.fsUpload(server.UUID, '/plugins', fileName, dataUrl);
  } catch (error) {
    throw daemonFailure(error);
  }
  return c.json({ data: { pluginId: plugin.id, fileName, assignedPorts } });
});

serversExtrasRoutes.delete('/api/servers/:uuid/plugins/:file', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const file = decodeURIComponent(c.req.param('file') || '');
  if (!file.toLowerCase().endsWith('.jar') || file.includes('/') || file.includes('\\') || file.includes('..')) {
    throw badRequest('INVALID_FILE_NAME');
  }
  try {
    await daemon.fsRemove(server.UUID, `/plugins/${file}`);
    return c.json({ ok: true });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversExtrasRoutes.post('/api/servers/:uuid/players/action', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = bodyObject(await c.req.json().catch(() => null));
  const action = typeof body.action === 'string' ? body.action : '';
  const player = typeof body.player === 'string' ? body.player.trim() : '';
  if (!/^[A-Za-z0-9_]{1,16}$/.test(player)) throw badRequest('INVALID_PLAYER');
  let command = '';
  if (action === 'give') {
    const item = typeof body.item === 'string' ? body.item.trim().toLowerCase() : '';
    if (!/^[a-z0-9_:]{1,64}$/.test(item)) throw badRequest('INVALID_ITEM');
    const count = Math.min(64, Math.max(1, Math.trunc(Number(body.count) || 1)));
    command = `give ${player} ${item} ${count}`;
  } else if (action === 'kick') {
    const reason = typeof body.reason === 'string' ? body.reason.replace(/[\r\n]/g, ' ').trim().slice(0, 100) : '';
    command = `kick ${player}${reason ? ` ${reason}` : ''}`;
  } else if (action === 'op') {
    command = `op ${player}`;
  } else if (action === 'deop') {
    command = `deop ${player}`;
  } else if (action === 'clear') {
    command = `clear ${player}`;
  } else {
    throw badRequest('INVALID_PLAYER_ACTION');
  }
  try {
    await daemon.command(server.UUID, command);
    return c.json({ data: { ok: true, command } });
  } catch (error) {
    throw daemonFailure(error);
  }
});

// ── Reinstall ──────────────────────────────────────────────────────────────

/** Removes the container, then runs the image install scripts again. */
serversExtrasRoutes.post('/api/servers/:uuid/reinstall', requireAuth, async (c) => {
  const { server, daemon } = await requireDaemonContext(c.get('session')!.user!, c.req.param('uuid'));
  await prisma.server.update({
    where: { UUID: server.UUID },
    data: { Installing: true, Queued: true },
  });
  try {
    await daemon.deleteContainer(server.UUID);
  } catch {
    // A missing container is normal for a server that was never installed.
  }
  const result = await provisionServer(server.UUID);
  if (!result.ok) {
    throw new AppError(502, 'DAEMON_UNAVAILABLE', result.error ?? 'The daemon is unreachable.');
  }
  return c.json({ data: { ok: true, message: 'Reinstall started.' } });
});

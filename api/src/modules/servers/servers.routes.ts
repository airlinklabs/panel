import { Hono } from 'hono';
import prisma from '../../db';
import { DaemonError } from '../../lib/daemon';
import { AppError, badRequest, forbidden, notFound as notFoundError } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import type { AppEnv, SessionUser } from '../../types/app';
import { getCreationCatalog } from './servers.catalog';
import { createServer, dockerVariantsFor, imageVariablesFor, type CreateServerInput } from './servers.create';
import { buildStartConfig, findServerDaemonContext, provisionServer } from './servers.daemon';
import { findServerFor, findWorkspaceServerFor, listServersFor } from './servers.service';
import { applyServerVersion, getServerVersionInfo } from '../images/versions.service';

/** Daemon-backed lifecycle/files share the same access check as server reads. */
export const serversRoutes = new Hono<AppEnv>();

function jsonBody(value: unknown): CreateServerInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('INVALID_BODY');
  }
  return value as CreateServerInput;
}

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('INVALID_BODY');
  return value as Record<string, unknown>;
}

function requiredPath(value: unknown): string {
  const path = typeof value === 'string' ? value.trim() : '';
  if (!path || !path.startsWith('/')) throw badRequest('INVALID_PATH');
  if (path.split('/').includes('..')) throw badRequest('INVALID_PATH');
  return path;
}

function daemonFailure(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof DaemonError) {
    return new AppError(502, error.code, error.message);
  }
  return new AppError(502, 'DAEMON_UNAVAILABLE', 'The daemon is unreachable.');
}

function daemonMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The daemon is unreachable.';
}

type DaemonContext = NonNullable<Awaited<ReturnType<typeof findServerDaemonContext>>>;

async function daemonContext(user: SessionUser, uuid: string): Promise<DaemonContext> {
  const context = await findServerDaemonContext(user, uuid);
  if (context === undefined) throw forbidden('SERVER_ACCESS_DENIED');
  if (context === null) throw notFoundError('SERVER_NOT_FOUND');
  return context;
}

serversRoutes.get('/api/servers', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  return c.json({ data: await listServersFor(user) });
});

/** Bulk admin actions on several servers at once: delete, suspend or unsuspend. */
serversRoutes.post('/api/servers/bulk', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  if (!user.isAdmin) throw forbidden('ADMIN_REQUIRED');
  const body = objectBody(await c.req.json().catch(() => null));
  const action = typeof body.action === 'string' ? body.action : '';
  const rawList = Array.isArray(body.uuids) ? body.uuids : [];
  const uuids = [...new Set(rawList.map((entry) => String(entry || '').trim()).filter(Boolean))].slice(0, 250);
  if (uuids.length === 0) throw badRequest('NO_SERVERS_SELECTED');
  if (!['delete', 'suspend', 'unsuspend'].includes(action)) throw badRequest('INVALID_BULK_ACTION');

  const existing = await prisma.server.findMany({
    where: { UUID: { in: uuids } },
    select: { UUID: true },
  });
  const found = existing.map((row) => row.UUID);
  if (found.length === 0) return c.json({ data: { affected: 0 } });

  if (action === 'suspend' || action === 'unsuspend') {
    const result = await prisma.server.updateMany({
      where: { UUID: { in: found } },
      data: { Suspended: action === 'suspend' },
    });
    return c.json({ data: { affected: result.count } });
  }

  let affected = 0;
  for (const uuid of found) {
    try {
      const context = await findServerDaemonContext(user, uuid);
      if (context) await context.daemon.deleteContainer(uuid);
    } catch {
      // The daemon may be offline; the database record is still removed.
    }
    try {
      await prisma.$transaction([
        prisma.backup.deleteMany({ where: { serverId: uuid } }),
        prisma.sftpCredential.deleteMany({ where: { serverId: uuid } }),
        prisma.serverFolderMember.deleteMany({ where: { serverUUID: uuid } }),
        prisma.server.delete({ where: { UUID: uuid } }),
      ]);
      affected += 1;
    } catch {
      // Already removed or a dependent record changed; continue with the rest.
    }
  }
  return c.json({ data: { affected } });
});

/** Static paths must be registered before /api/servers/:uuid. */
serversRoutes.get('/api/servers/catalog', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  return c.json({ data: await getCreationCatalog(user) });
});

serversRoutes.post('/api/servers', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const server = await createServer(user, jsonBody(await c.req.json().catch(() => null)));
  // Provision in the background so a slow or offline daemon never blocks creation.
  if (server?.UUID) void provisionServer(server.UUID).catch(() => {});
  return c.json({ data: server }, 201);
});

serversRoutes.get('/api/servers/:uuid/status', requireAuth, async (c) => {
  const { server, daemon } = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  try {
    const [container, install] = await Promise.all([
      daemon.status(server.UUID),
      daemon.installStatus(server.UUID),
    ]);
    return c.json({
      data: {
        reachable: true,
        running: container.running,
        exists: container.exists,
        state: install?.state ?? null,
        container,
      },
    });
  } catch (error) {
    return c.json({
      data: {
        reachable: false,
        running: false,
        exists: false,
        state: server.Installing ? 'installing' : null,
        container: null,
        error: daemonMessage(error),
      },
    });
  }
});

serversRoutes.get('/api/servers/:uuid/stats', requireAuth, async (c) => {
  const { server, daemon } = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  try {
    return c.json({ data: { reachable: true, stats: await daemon.stats(server.UUID) } });
  } catch (error) {
    return c.json({ data: { reachable: false, stats: null, error: daemonMessage(error) } });
  }
});

serversRoutes.post('/api/servers/:uuid/power/:action', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const context = await daemonContext(user, c.req.param('uuid'));
  const action = c.req.param('action');
  if (!['start', 'stop', 'kill', 'restart'].includes(action)) throw badRequest('INVALID_POWER_ACTION');
  if (action !== 'stop' && action !== 'kill' && context.server.Suspended) {
    throw forbidden('SERVER_SUSPENDED');
  }

  try {
    const { server, daemon } = context;
    if (action === 'start') {
      return c.json({ data: { action, message: (await daemon.start(buildStartConfig(server))).message } });
    }
    if (action === 'stop') {
      return c.json({
        data: { action, message: (await daemon.stop(server.UUID, server.image.stop ?? undefined)).message },
      });
    }
    if (action === 'kill') {
      return c.json({ data: { action, message: (await daemon.kill(server.UUID)).message } });
    }
    const status = await daemon.status(server.UUID);
    if (status.exists && status.running) {
      await daemon.stop(server.UUID, server.image.stop ?? undefined);
    }
    return c.json({ data: { action, message: (await daemon.start(buildStartConfig(server))).message } });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.post('/api/servers/:uuid/console/command', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = objectBody(await c.req.json().catch(() => null));
  const command = typeof body.command === 'string' ? body.command.trim() : '';
  if (!command || command.length > 1_000) throw badRequest('INVALID_COMMAND');
  try {
    await context.daemon.command(context.server.UUID, command);
    return c.json({ data: { ok: true } });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.get('/api/servers/:uuid/files', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const path = c.req.query('path') || '/';
  try {
    return c.json({
      data: {
        reachable: true,
        path,
        entries: await context.daemon.fsList(context.server.UUID, path, c.req.query('filter')),
      },
    });
  } catch (error) {
    return c.json({ data: { reachable: false, path, entries: [], error: daemonMessage(error) } });
  }
});

serversRoutes.get('/api/servers/:uuid/files/content', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const path = requiredPath(c.req.query('path'));
  try {
    return c.text(await context.daemon.fsRead(context.server.UUID, path));
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.post('/api/servers/:uuid/files/save', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = objectBody(await c.req.json().catch(() => null));
  try {
    const result = await context.daemon.fsWrite(
      context.server.UUID,
      requiredPath(body.path),
      typeof body.content === 'string' ? body.content : '',
    );
    return c.json({ data: result });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.delete('/api/servers/:uuid/files', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = objectBody(await c.req.json().catch(() => null));
  try {
    return c.json({ data: await context.daemon.fsRemove(context.server.UUID, requiredPath(body.path)) });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.post('/api/servers/:uuid/files/rename', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = objectBody(await c.req.json().catch(() => null));
  const newPath = typeof body.newPath === 'string' && body.newPath.trim()
    ? body.newPath.trim()
    : typeof body.newName === 'string' ? body.newName.trim() : '';
  if (!newPath || newPath.startsWith('/') || newPath.split('/').includes('..')) {
    throw badRequest('INVALID_PATH');
  }
  try {
    return c.json({
      data: await context.daemon.fsRename(context.server.UUID, requiredPath(body.path), newPath),
    });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.post('/api/servers/:uuid/files/mkdir', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = objectBody(await c.req.json().catch(() => null));
  try {
    return c.json({ data: await context.daemon.fsMkdir(context.server.UUID, requiredPath(body.path)) });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.get('/api/servers/:uuid/files/download', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  try {
    const file = await context.daemon.fsDownload(context.server.UUID, requiredPath(c.req.query('path')));
    return c.body(new Uint8Array(file.body), 200, {
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.fileName.replace(/["\r\n]/g, '_')}"`,
      'Cache-Control': 'no-store',
    });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.post('/api/servers/:uuid/files/zip', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = objectBody(await c.req.json().catch(() => null));
  const paths = Array.isArray(body.paths) ? body.paths.map(String).filter(Boolean) : [];
  if (paths.length === 0) throw badRequest('INVALID_PATH');
  try {
    return c.json({
      data: await context.daemon.fsZip(
        context.server.UUID,
        typeof body.zipname === 'string' && body.zipname.trim() ? body.zipname.trim() : 'archive.zip',
        paths.map(requiredPath),
      ),
    });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.post('/api/servers/:uuid/files/unzip', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = objectBody(await c.req.json().catch(() => null));
  const zipname = typeof body.zipname === 'string' ? body.zipname.trim() : '';
  if (!zipname || zipname.includes('/') || zipname.includes('..')) throw badRequest('INVALID_PATH');
  try {
    return c.json({
      data: await context.daemon.fsUnzip(
        context.server.UUID,
        requiredPath(body.path ?? '/'),
        zipname,
      ),
    });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.post('/api/servers/:uuid/files/upload', requireAuth, async (c) => {
  const context = await daemonContext(c.get('session')!.user!, c.req.param('uuid'));
  const body = objectBody(await c.req.json().catch(() => null));
  const fileName = typeof body.fileName === 'string' ? body.fileName.trim() : '';
  const fileContent = body.fileContent;
  if (!fileName || fileName.includes('/') || fileName.includes('..')) throw badRequest('INVALID_FILE_NAME');
  if (typeof fileContent !== 'string' && !Array.isArray(fileContent)) throw badRequest('INVALID_FILE_CONTENT');
  try {
    return c.json({
      data: await context.daemon.fsUpload(
        context.server.UUID,
        requiredPath(body.path ?? '/'),
        fileName,
        typeof fileContent === 'string' ? fileContent : fileContent.map(Number),
      ),
    });
  } catch (error) {
    throw daemonFailure(error);
  }
});

serversRoutes.get('/api/servers/:uuid/startup', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const server = await findWorkspaceServerFor(user, c.req.param('uuid'));
  if (server === undefined) throw forbidden('SERVER_ACCESS_DENIED');
  if (server === null) throw notFoundError('SERVER_NOT_FOUND');

  let variables: Array<Record<string, unknown>> = [];
  try {
    const parsed: unknown = JSON.parse(server.Variables || '[]');
    if (Array.isArray(parsed)) {
      variables = parsed.filter(
        (entry): entry is Record<string, unknown> =>
          !!entry && typeof entry === 'object' && !Array.isArray(entry),
      );
    }
  } catch {
    // Broken legacy JSON is rendered as an empty variable list.
  }

  let selectedImage = '';
  try {
    const parsed: unknown = JSON.parse(server.dockerImage || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const values = Object.values(parsed as Record<string, unknown>);
      if (typeof values[0] === 'string') selectedImage = values[0];
    }
  } catch {
    // Fall back to the first image variant below.
  }
  if (!selectedImage) selectedImage = dockerVariantsFor(server.image?.dockerImages)[0]?.image ?? '';

  let version: Awaited<ReturnType<typeof getServerVersionInfo>> = null;
  try {
    version = await getServerVersionInfo(server);
  } catch {
    version = null;
  }

  return c.json({
    data: {
      startCommand: server.StartCommand ?? '',
      allowStartupEdit: server.allowStartupEdit,
      image: server.image?.name ?? null,
      dockerImage: selectedImage,
      dockerVariants: dockerVariantsFor(server.image?.dockerImages),
      version,
      variables: imageVariablesFor(server.image?.variables).map((definition) => {
        const current = variables.find((entry) =>
          String(entry.env_variable ?? entry.env ?? '') === definition.env,
        );
        return {
          ...definition,
          value: String(current?.value ?? definition.defaultValue ?? ''),
        };
      }),
    },
  });
});

serversRoutes.put('/api/servers/:uuid', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const uuid = c.req.param('uuid');
  const existing = await findServerFor(user, uuid);
  if (existing === undefined) throw forbidden('SERVER_ACCESS_DENIED');
  if (existing === null) throw notFoundError('SERVER_NOT_FOUND');

  const body = objectBody(await c.req.json().catch(() => null));
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 64) throw badRequest('INVALID_SERVER_NAME');
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 128) : '';

  const update: Record<string, unknown> = { name, description: description || null };

  if (user.isAdmin) {
    if (body.ownerId !== undefined) {
      const ownerId = Number(body.ownerId);
      if (!Number.isInteger(ownerId) || ownerId <= 0) throw badRequest('INVALID_OWNER');
      update.ownerId = ownerId;
    }
    if (body.nodeId !== undefined) {
      const nodeId = Number(body.nodeId);
      if (!Number.isInteger(nodeId) || nodeId <= 0) throw badRequest('INVALID_NODE');
      update.nodeId = nodeId;
    }
    if (body.imageId !== undefined) {
      const imageId = Number(body.imageId);
      if (!Number.isInteger(imageId) || imageId <= 0) throw badRequest('INVALID_IMAGE');
      update.imageId = imageId;
    }
    if (body.Memory !== undefined) {
      const memory = Number(body.Memory);
      if (!Number.isInteger(memory) || memory < 128) throw badRequest('INVALID_MEMORY');
      update.Memory = memory;
    }
    if (body.Cpu !== undefined) {
      const cpu = Number(body.Cpu);
      if (!Number.isInteger(cpu) || cpu < 1) throw badRequest('INVALID_CPU');
      update.Cpu = cpu;
    }
    if (body.Storage !== undefined) {
      const storage = Number(body.Storage);
      if (!Number.isInteger(storage) || storage < 1) throw badRequest('INVALID_STORAGE');
      update.Storage = storage;
    }
    if (body.StartCommand !== undefined) {
      update.StartCommand = typeof body.StartCommand === 'string' ? body.StartCommand.trim() : null;
    }
    if (body.allowStartupEdit !== undefined) {
      update.allowStartupEdit = body.allowStartupEdit === true || body.allowStartupEdit === 'true';
    }
    if (body.Suspended !== undefined) {
      update.Suspended = body.Suspended === true || body.Suspended === 'true';
    }
  }

  await prisma.server.update({ where: { UUID: uuid }, data: update });
  return c.json({ data: await findServerFor(user, uuid) });
});

/** Version selection: owners and admins can always change the server version. */
serversRoutes.put('/api/servers/:uuid/version', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const uuid = c.req.param('uuid');
  const server = await findWorkspaceServerFor(user, uuid);
  if (server === undefined) throw forbidden('SERVER_ACCESS_DENIED');
  if (server === null) throw notFoundError('SERVER_NOT_FOUND');

  const body = objectBody(await c.req.json().catch(() => null));
  const requested = typeof body.version === 'string' ? body.version.trim() : '';
  if (!requested) throw badRequest('INVALID_VERSION');

  const update = await applyServerVersion(server, requested);
  const data: { Variables?: string; dockerImage?: string } = {};

  if (update.variables && Object.keys(update.variables).length > 0) {
    let current: Array<Record<string, unknown>> = [];
    try {
      const parsed: unknown = JSON.parse(server.Variables || '[]');
      if (Array.isArray(parsed)) {
        current = parsed.filter(
          (entry): entry is Record<string, unknown> =>
            !!entry && typeof entry === 'object' && !Array.isArray(entry),
        );
      }
    } catch {
      current = [];
    }
    for (const [env, value] of Object.entries(update.variables)) {
      const existing = current.find((item) => String(item.env_variable ?? item.env ?? '') === env);
      if (existing) existing.value = value;
      else current.push({ env, value });
    }
    data.Variables = JSON.stringify(current);
  }
  if (update.dockerImage) {
    data.dockerImage = JSON.stringify({ [update.dockerImage.label]: update.dockerImage.image });
  }
  if (Object.keys(data).length === 0) throw badRequest('EMPTY_UPDATE');

  await prisma.server.update({ where: { UUID: uuid }, data });
  let version: Awaited<ReturnType<typeof getServerVersionInfo>> = null;
  try {
    version = await getServerVersionInfo({
      ...server,
      Variables: data.Variables ?? server.Variables,
      dockerImage: data.dockerImage ?? server.dockerImage,
    });
  } catch {
    version = null;
  }
  return c.json({ data: { version: update.version, info: version } });
});

/**
 * Startup edits. Admins may always edit; owners only when the server has
 * allowStartupEdit set. Only the command, Docker image and variable values
 * can change here.
 */
serversRoutes.put('/api/servers/:uuid/startup', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const uuid = c.req.param('uuid');
  const server = await findWorkspaceServerFor(user, uuid);
  if (server === undefined) throw forbidden('SERVER_ACCESS_DENIED');
  if (server === null) throw notFoundError('SERVER_NOT_FOUND');
  if (!user.isAdmin && !server.allowStartupEdit) throw forbidden('STARTUP_EDIT_DISABLED');

  const body = objectBody(await c.req.json().catch(() => null));
  const update: { StartCommand?: string; dockerImage?: string; Variables?: string } = {};

  if (body.startCommand !== undefined) {
    if (typeof body.startCommand !== 'string' || body.startCommand.length > 2000) {
      throw badRequest('INVALID_START_COMMAND');
    }
    update.StartCommand = body.startCommand.trim();
  }

  if (body.dockerImage !== undefined && body.dockerImage !== '') {
    if (typeof body.dockerImage !== 'string') throw badRequest('INVALID_DOCKER_IMAGE');
    const variant = dockerVariantsFor(server.image?.dockerImages).find((entry) => entry.image === body.dockerImage);
    if (!variant) throw badRequest('INVALID_DOCKER_IMAGE');
    update.dockerImage = JSON.stringify({ [variant.label]: variant.image });
  }

  if (body.variables !== undefined) {
    if (!Array.isArray(body.variables)) throw badRequest('INVALID_VARIABLES');
    let current: Array<Record<string, unknown>> = [];
    try {
      const parsed: unknown = JSON.parse(server.Variables || '[]');
      if (Array.isArray(parsed)) {
        current = parsed.filter(
          (entry): entry is Record<string, unknown> =>
            !!entry && typeof entry === 'object' && !Array.isArray(entry),
        );
      }
    } catch {
      current = [];
    }
    for (const entry of body.variables) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const record = entry as Record<string, unknown>;
      const env = String(record.env_variable ?? record.env ?? '').trim();
      if (!env) continue;
      const value = record.value === undefined || record.value === null ? '' : String(record.value);
      const existing = current.find((item) => String(item.env_variable ?? item.env ?? '') === env);
      if (existing) existing.value = value;
      else current.push({ env_variable: env, value });
    }
    update.Variables = JSON.stringify(current);
  }

  if (Object.keys(update).length === 0) throw badRequest('EMPTY_UPDATE');
  await prisma.server.update({ where: { UUID: uuid }, data: update });
  return c.json({ ok: true });
});

/** Delete a server row and its dependent records; the daemon container is removed best-effort. */
serversRoutes.delete('/api/servers/:uuid', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const uuid = c.req.param('uuid');
  const existing = await findServerFor(user, uuid);
  if (existing === undefined) throw forbidden('SERVER_ACCESS_DENIED');
  if (existing === null) throw notFoundError('SERVER_NOT_FOUND');
  if (!user.isAdmin) {
    const settings = await prisma.settings.findUnique({
      where: { id: 1 },
      select: { allowUserDeleteServer: true },
    });
    if (!settings?.allowUserDeleteServer) throw forbidden('SERVER_DELETE_DISABLED');
  }

  try {
    const context = await findServerDaemonContext(user, uuid);
    if (context) await context.daemon.deleteContainer(uuid);
  } catch {
    // The daemon may be offline; the database record is still removed.
  }

  await prisma.$transaction([
    prisma.backup.deleteMany({ where: { serverId: uuid } }),
    prisma.sftpCredential.deleteMany({ where: { serverId: uuid } }),
    prisma.serverFolderMember.deleteMany({ where: { serverUUID: uuid } }),
    prisma.server.delete({ where: { UUID: uuid } }),
  ]);
  return c.json({ ok: true });
});

serversRoutes.get('/api/servers/:uuid', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const server = await findServerFor(user, c.req.param('uuid'));
  if (server === undefined) throw forbidden('SERVER_ACCESS_DENIED');
  if (server === null) throw notFoundError('SERVER_NOT_FOUND');
  return c.json({ data: server });
});

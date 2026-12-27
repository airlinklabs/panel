import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import prisma from '../../db';
import { DaemonError } from '../../lib/daemon';
import { AppError, badRequest, notFound } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';
import { primaryPort, provisionServer, requireDaemonContext } from './servers.daemon';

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

import os from 'node:os';
import { Hono } from 'hono';
import prisma from '../../db';
import { checkNodeStatus } from '../../lib/daemon';
import { badRequest } from '../../lib/errors';
import { requireAdmin, requireAuth } from '../../middleware/auth';
import { parseId } from '../../lib/validation';
import type { AppEnv } from '../../types/app';
import { restartPanelService } from './restart.service';
import { getUpdateInfo, startUpdate } from './update.service';

/** Host info, node status and the node connection test used by the admin UI. */
export const systemRoutes = new Hono<AppEnv>();

/** Checks GitHub for new commits on the panel repository. */
systemRoutes.get('/api/system/update', requireAdmin, async (c) => {
  const force = c.req.query('force') === '1';
  return c.json(await getUpdateInfo(force));
});

/** Starts a one-click update of the panel (API + frontend). */
systemRoutes.post('/api/system/update', requireAdmin, async (c) => {
  return c.json(await startUpdate());
});

/** Restarts one panel service (api or frontend) started by the installer. */
systemRoutes.post('/api/system/restart', requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  const service = body && typeof body === 'object' ? (body as { service?: unknown }).service : null;
  return c.json(await restartPanelService(service));
});

systemRoutes.get('/api/system/status', requireAuth, async (c) => {
  const [nodes, serverCount, userCount, imageCount] = await Promise.all([
    prisma.node.findMany({
      select: {
        id: true,
        name: true,
        address: true,
        port: true,
        key: true,
        ram: true,
        cpu: true,
        disk: true,
        _count: { select: { servers: true } },
      },
      orderBy: { id: 'asc' },
    }),
    prisma.server.count(),
    prisma.users.count(),
    prisma.images.count(),
  ]);

  // Keys are used only for the signed health check and never returned.
  const checked = await Promise.all(
    nodes.map(async ({ key, ...node }) => {
      const check = await checkNodeStatus({ address: node.address, port: node.port, key });
      return {
        ...node,
        status: check.status,
        versionRelease: check.versionRelease,
        latencyMs: check.latencyMs,
      };
    }),
  );

  return c.json({
    system: {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      cpus: os.cpus().length,
      memory: {
        total: Math.round((os.totalmem() / 1024 ** 3) * 100) / 100,
        free: Math.round((os.freemem() / 1024 ** 3) * 100) / 100,
      },
      uptimeMinutes: Math.floor(os.uptime() / 60),
    },
    nodes: checked,
    stats: { servers: serverCount, users: userCount, nodes: nodes.length, images: imageCount },
  });
});

/**
 * Admin connection test. Accepts an existing `nodeId`, or an unsaved
 * `{ address, port, key }` triple (for example before a node is created).
 */
systemRoutes.post('/api/system/test-node-connection', requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('INVALID_BODY');
  const input = body as Record<string, unknown>;

  let target: { address: string; port: number; key: string };
  if (input.nodeId !== undefined) {
    const rawId = typeof input.nodeId === 'string' || typeof input.nodeId === 'number' ? String(input.nodeId) : undefined;
    const node = await prisma.node.findUnique({ where: { id: parseId(rawId) } });
    if (!node) throw badRequest('NODE_NOT_FOUND');
    target = { address: node.address, port: node.port, key: node.key };
  } else {
    const address = typeof input.address === 'string' ? input.address.trim() : '';
    const port = Number(input.port);
    const key = typeof input.key === 'string' ? input.key.trim() : '';
    if (!address || !Number.isInteger(port) || port < 1 || port > 65535 || !key) {
      throw badRequest('INVALID_NODE_CONNECTION', { fields: ['address', 'port', 'key'] });
    }
    target = { address, port, key };
  }

  const check = await checkNodeStatus(target);
  if (!check.online) {
    return c.json(
      { success: false, status: check.status, error: check.error ?? 'The daemon is unreachable.' },
      400,
    );
  }
  return c.json({
    success: true,
    status: check.status,
    versionRelease: check.versionRelease,
    latencyMs: check.latencyMs,
  });
});

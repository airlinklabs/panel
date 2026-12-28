import { Hono } from 'hono';
import prisma from '../../db';
import { AppError, badRequest, notFound } from '../../lib/errors';
import { DaemonClient, DaemonError } from '../../lib/daemon/client';
import { parseId } from '../../lib/validation';
import { requireAdmin } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';

/**
 * Experimental QEMU virtualization: every node whose daemon has `qemu=true`
 * exposes a disk pool and virtual machines. The panel only proxies to those
 * daemons; the node does the real work (qemu-img / qemu-system).
 */
export const qemuRoutes = new Hono<AppEnv>();

function jsonBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('INVALID_BODY');
  }
  return value as Record<string, unknown>;
}

async function nodeClient(rawId: string, timeoutMs = 12_000) {
  const id = parseId(rawId);
  const node = await prisma.node.findUnique({
    where: { id },
    select: { id: true, name: true, address: true, port: true, key: true },
  });
  if (!node) throw notFound('NODE_NOT_FOUND');
  const client = new DaemonClient(
    { address: node.address, port: node.port, key: node.key },
    'http',
    timeoutMs,
  );
  return { node, client };
}

function daemonFailure(error: unknown): never {
  if (error instanceof DaemonError) {
    throw new AppError(error.status === 404 ? 404 : 400, 'QEMU_DAEMON_ERROR', error.message);
  }
  if (error instanceof AppError) throw error;
  throw new AppError(502, 'QEMU_DAEMON_ERROR', 'The node daemon did not answer.');
}

/** Lists all nodes with their QEMU capability. Offline or disabled nodes are reported as disabled. */
qemuRoutes.get('/api/qemu/nodes', requireAdmin, async (c) => {
  const nodes = await prisma.node.findMany({
    select: { id: true, name: true, address: true, port: true, key: true },
    orderBy: { id: 'asc' },
  });
  const results = await Promise.all(nodes.map(async (node) => {
    const client = new DaemonClient(
      { address: node.address, port: node.port, key: node.key },
      'http',
      4_000,
    );
    try {
      const info = await client.qemu<Record<string, unknown>>('GET', '/info');
      return {
        id: node.id,
        name: node.name,
        address: node.address,
        port: node.port,
        online: true,
        enabled: Boolean(info?.enabled),
        info,
      };
    } catch (error) {
      return {
        id: node.id,
        name: node.name,
        address: node.address,
        port: node.port,
        online: false,
        enabled: false,
        info: null,
        error: error instanceof DaemonError ? error.message : 'The node daemon is unreachable.',
      };
    }
  }));
  return c.json({ data: results });
});

qemuRoutes.get('/api/qemu/nodes/:id/pool', requireAdmin, async (c) => {
  const { client } = await nodeClient(c.req.param('id'));
  try {
    return c.json({ data: await client.qemu('GET', '/pool') });
  } catch (error) {
    return daemonFailure(error);
  }
});

qemuRoutes.post('/api/qemu/nodes/:id/pool/create', requireAdmin, async (c) => {
  const { client } = await nodeClient(c.req.param('id'));
  const body = jsonBody(await c.req.json().catch(() => null));
  try {
    return c.json({ data: await client.qemu('POST', '/pool/create', body) });
  } catch (error) {
    return daemonFailure(error);
  }
});

qemuRoutes.post('/api/qemu/nodes/:id/pool/resize', requireAdmin, async (c) => {
  const { client } = await nodeClient(c.req.param('id'));
  const body = jsonBody(await c.req.json().catch(() => null));
  try {
    return c.json({ data: await client.qemu('POST', '/pool/resize', body) });
  } catch (error) {
    return daemonFailure(error);
  }
});

qemuRoutes.delete('/api/qemu/nodes/:id/pool/disk', requireAdmin, async (c) => {
  const { client } = await nodeClient(c.req.param('id'));
  const body = jsonBody(await c.req.json().catch(() => null));
  try {
    return c.json({ data: await client.qemu('DELETE', '/pool/disk', body) });
  } catch (error) {
    return daemonFailure(error);
  }
});

qemuRoutes.get('/api/qemu/nodes/:id/vms', requireAdmin, async (c) => {
  const { client } = await nodeClient(c.req.param('id'));
  try {
    return c.json({ data: await client.qemu('GET', '/vms') });
  } catch (error) {
    return daemonFailure(error);
  }
});

qemuRoutes.post('/api/qemu/nodes/:id/vms/create', requireAdmin, async (c) => {
  const { client } = await nodeClient(c.req.param('id'));
  const body = jsonBody(await c.req.json().catch(() => null));
  try {
    return c.json({ data: await client.qemu('POST', '/vms/create', body) });
  } catch (error) {
    return daemonFailure(error);
  }
});

qemuRoutes.post('/api/qemu/nodes/:id/vms/action', requireAdmin, async (c) => {
  const { client } = await nodeClient(c.req.param('id'));
  const body = jsonBody(await c.req.json().catch(() => null));
  try {
    return c.json({ data: await client.qemu('POST', '/vms/action', body) });
  } catch (error) {
    return daemonFailure(error);
  }
});

qemuRoutes.get('/api/qemu/nodes/:id/vms/:vmId/logs', requireAdmin, async (c) => {
  const { client } = await nodeClient(c.req.param('id'));
  try {
    const params = new URLSearchParams({ id: c.req.param('vmId') });
    return c.json({ data: await client.qemu('GET', `/vms/logs?${params.toString()}`) });
  } catch (error) {
    return daemonFailure(error);
  }
});

qemuRoutes.delete('/api/qemu/nodes/:id/vms/:vmId', requireAdmin, async (c) => {
  const { client } = await nodeClient(c.req.param('id'));
  const body = jsonBody(await c.req.json().catch(() => ({})));
  const payload = { ...body, id: c.req.param('vmId') };
  try {
    return c.json({ data: await client.qemu('DELETE', '/vms', payload) });
  } catch (error) {
    return daemonFailure(error);
  }
});

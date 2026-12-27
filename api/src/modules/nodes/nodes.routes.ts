import { Hono } from 'hono';
import { badRequest, notFound as notFoundError } from '../../lib/errors';
import { parseId } from '../../lib/validation';
import { requireAdmin } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';
import {
  createNode,
  deleteNode,
  findNode,
  getNodeKey,
  listNodes,
  parseAllocatedPorts,
  setNodeKey,
  updateNode,
} from './nodes.service';

/** Admin node management. Daemon status/configure remain in the legacy panel. */
export const nodesRoutes = new Hono<AppEnv>();

function jsonBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('INVALID_BODY');
  }
  return value as Record<string, unknown>;
}

/** v2 UI gets a ready-to-render port array; v1 API keeps the stored string. */
function forUi<T extends { allocatedPorts: string | null }>(node: T) {
  return { ...node, allocatedPorts: parseAllocatedPorts(node.allocatedPorts ?? '[]') };
}

nodesRoutes.get('/api/nodes', requireAdmin, async (c) =>
  c.json({ data: (await listNodes()).map(forUi) }),
);

nodesRoutes.get('/api/nodes/:id', requireAdmin, async (c) => {
  const node = await findNode(parseId(c.req.param('id')));
  if (!node) throw notFoundError('NODE_NOT_FOUND');
  return c.json({ data: forUi(node) });
});

nodesRoutes.post('/api/nodes', requireAdmin, async (c) => {
  const body = jsonBody(await c.req.json().catch(() => null));
  const node = await createNode(body);
  /** The key is included exactly once, here, for the node auto-setup screen. */
  return c.json({ data: node ? { ...forUi(node), key: node.key } : null }, 201);
});

nodesRoutes.put('/api/nodes/:id', requireAdmin, async (c) => {
  const body = jsonBody(await c.req.json().catch(() => null));
  const node = await updateNode(parseId(c.req.param('id')), body);
  return c.json({ data: node ? forUi(node) : null });
});

/** Read the daemon key (used to rebuild the node setup command). Admin only, never cached. */
nodesRoutes.get('/api/nodes/:id/key', requireAdmin, async (c) => {
  const key = await getNodeKey(parseId(c.req.param('id')));
  c.header('Cache-Control', 'no-store');
  return c.json({ data: { key } });
});

/** Change the daemon key. Empty or missing key generates a random one. Returns the key once. */
nodesRoutes.put('/api/nodes/:id/key', requireAdmin, async (c) => {
  const body = jsonBody(await c.req.json().catch(() => null));
  const node = await setNodeKey(parseId(c.req.param('id')), body.key);
  c.header('Cache-Control', 'no-store');
  return c.json({ data: node ? { ...forUi(node), key: node.key } : null });
});

nodesRoutes.delete('/api/nodes/:id', requireAdmin, async (c) => {
  const deleteServers = c.req.query('deleteServers') === 'true';
  await deleteNode(parseId(c.req.param('id')), deleteServers);
  return c.json({ ok: true });
});

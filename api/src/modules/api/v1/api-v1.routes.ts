import { Hono } from 'hono';
import { notFound as notFoundError } from '../../../lib/errors';
import { parseId } from '../../../lib/validation';
import { requireApiKey } from '../../../middleware/api-key';
import type { AppEnv } from '../../../types/app';
import { nodeSelect } from '../../nodes/nodes.service';
import { serverSelect } from '../../servers/servers.service';
import { publicUserSelect } from '../../users/users.service';
import prisma from '../../../db';

/**
 * Key-authenticated v1 read API. Permission strings and response envelope
 * (`{ data }`) match the legacy `src/modules/api/v1/api.ts` so existing tools
 * can be pointed at v2 with only a URL change.
 */
export const apiV1Routes = new Hono<AppEnv>();

apiV1Routes.get('/api/v1/users', requireApiKey('airlink.api.users.read'), async (c) =>
  c.json({ data: await prisma.users.findMany({ select: publicUserSelect }) }),
);

apiV1Routes.get('/api/v1/users/:id', requireApiKey('airlink.api.users.read'), async (c) => {
  const user = await prisma.users.findUnique({
    where: { id: parseId(c.req.param('id')) },
    select: publicUserSelect,
  });
  if (!user) throw notFoundError('USER_NOT_FOUND');
  return c.json({ data: user });
});

/** API keys act as their owner: non-admin keys only see the owner's servers. */
async function keyActor(c: { get: (key: 'apiKey') => { userId: number | null } | null }) {
  const key = c.get('apiKey');
  if (!key || key.userId === null) return null;
  const owner = await prisma.users.findUnique({
    where: { id: key.userId },
    select: { id: true, isAdmin: true },
  });
  return owner ?? null;
}

apiV1Routes.get('/api/v1/servers', requireApiKey('airlink.api.servers.read'), async (c) => {
  const actor = await keyActor(c);
  if (!actor) return c.json({ error: 'API key has no valid owner user', code: 'API_KEY_OWNER_MISSING' }, 401);
  const servers = await prisma.server.findMany({
    where: actor.isAdmin ? {} : { ownerId: actor.id },
    select: serverSelect,
  });
  return c.json({ data: servers });
});

apiV1Routes.get('/api/v1/servers/:uuid', requireApiKey('airlink.api.servers.read'), async (c) => {
  const actor = await keyActor(c);
  if (!actor) return c.json({ error: 'API key has no valid owner user', code: 'API_KEY_OWNER_MISSING' }, 401);
  const server = await prisma.server.findFirst({
    where: actor.isAdmin
      ? { UUID: c.req.param('uuid') }
      : { UUID: c.req.param('uuid'), ownerId: actor.id },
    select: serverSelect,
  });
  if (!server) throw notFoundError('SERVER_NOT_FOUND');
  return c.json({ data: server });
});

apiV1Routes.get('/api/v1/nodes', requireApiKey('airlink.api.nodes.read'), async (c) =>
  c.json({ data: await prisma.node.findMany({ select: nodeSelect }) }),
);

apiV1Routes.get('/api/v1/nodes/:id', requireApiKey('airlink.api.nodes.read'), async (c) => {
  const node = await prisma.node.findUnique({
    where: { id: parseId(c.req.param('id')) },
    select: nodeSelect,
  });
  if (!node) throw notFoundError('NODE_NOT_FOUND');
  return c.json({ data: node });
});

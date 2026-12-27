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

apiV1Routes.get('/api/v1/servers', requireApiKey('airlink.api.servers.read'), async (c) =>
  c.json({ data: await prisma.server.findMany({ select: serverSelect }) }),
);

apiV1Routes.get('/api/v1/servers/:uuid', requireApiKey('airlink.api.servers.read'), async (c) => {
  const server = await prisma.server.findUnique({
    where: { UUID: c.req.param('uuid') },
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

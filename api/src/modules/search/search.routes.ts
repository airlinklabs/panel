import { Hono } from 'hono';
import prisma from '../../db';
import { requireAuth } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';

export type SearchResult = { type: string; label: string; sub: string; url: string };

/** Small global search used by the top bar: servers for everyone, admin records for admins. */
export const searchRoutes = new Hono<AppEnv>();

searchRoutes.get('/api/search', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const q = (c.req.query('q') ?? '').trim();
  if (!q) return c.json({ results: [] });

  const results: SearchResult[] = [];
  const servers = await prisma.server.findMany({
    where: {
      ...(user.isAdmin ? {} : { ownerId: user.id }),
      OR: [{ name: { contains: q } }, { UUID: { contains: q } }],
    },
    select: { UUID: true, name: true, description: true },
    take: 8,
  });
  for (const server of servers) {
    results.push({
      type: 'server',
      label: server.name,
      sub: server.description || server.UUID,
      url: `/server/${encodeURIComponent(server.UUID)}/`,
    });
  }

  if (user.isAdmin) {
    const [users, nodes, images] = await Promise.all([
      prisma.users.findMany({
        where: { OR: [{ username: { contains: q } }, { email: { contains: q } }] },
        select: { id: true, username: true, email: true },
        take: 5,
      }),
      prisma.node.findMany({
        where: { OR: [{ name: { contains: q } }, { address: { contains: q } }] },
        select: { id: true, name: true, address: true },
        take: 5,
      }),
      prisma.images.findMany({
        where: { name: { contains: q } },
        select: { id: true, name: true, author: true },
        take: 5,
      }),
    ]);
    for (const entry of users) {
      results.push({
        type: 'user',
        label: entry.username || entry.email,
        sub: entry.email,
        url: `/admin/users/${entry.id}`,
      });
    }
    for (const entry of nodes) {
      results.push({
        type: 'node',
        label: entry.name,
        sub: entry.address,
        url: `/admin/nodes/${entry.id}/edit`,
      });
    }
    for (const entry of images) {
      results.push({
        type: 'image',
        label: entry.name || `Image ${entry.id}`,
        sub: entry.author || 'Image',
        url: `/admin/images/${entry.id}/edit`,
      });
    }
  }

  return c.json({ results });
});

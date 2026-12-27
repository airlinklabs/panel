import { Hono } from 'hono';
import prisma from '../../db';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { parseId } from '../../lib/validation';
import { requireAuth } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';

/** DB-backed folders for organizing servers on the dashboard. */
export const foldersRoutes = new Hono<AppEnv>();

function folderName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 64) throw badRequest('INVALID_FOLDER_NAME');
  return name;
}

async function ownFolder(id: number, userId: number, isAdmin: boolean) {
  const folder = await prisma.serverFolder.findUnique({ where: { id } });
  if (!folder) throw notFound('FOLDER_NOT_FOUND');
  if (!isAdmin && folder.ownerId !== userId) throw forbidden('FOLDER_ACCESS_DENIED');
  return folder;
}

foldersRoutes.get('/api/folders', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const folders = await prisma.serverFolder.findMany({
    where: { ownerId: user.id },
    include: { members: { select: { serverUUID: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return c.json({ data: folders });
});

foldersRoutes.post('/api/folders', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = await c.req.json().catch(() => null);
  const name = folderName((body as { name?: unknown } | null)?.name);
  const folder = await prisma.serverFolder.create({
    data: { name, ownerId: user.id },
    include: { members: { select: { serverUUID: true } } },
  });
  return c.json({ data: folder }, 201);
});

foldersRoutes.patch('/api/folders/:id', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const folder = await ownFolder(parseId(c.req.param('id')), user.id, user.isAdmin);
  const body = await c.req.json().catch(() => null);
  const name = folderName((body as { name?: unknown } | null)?.name);
  const updated = await prisma.serverFolder.update({
    where: { id: folder.id },
    data: { name },
    include: { members: { select: { serverUUID: true } } },
  });
  return c.json({ data: updated });
});

foldersRoutes.delete('/api/folders/:id', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const folder = await ownFolder(parseId(c.req.param('id')), user.id, user.isAdmin);
  await prisma.serverFolder.delete({ where: { id: folder.id } });
  return c.json({ ok: true });
});

foldersRoutes.post('/api/folders/:id/servers', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const folder = await ownFolder(parseId(c.req.param('id')), user.id, user.isAdmin);
  const body = await c.req.json().catch(() => null);
  const serverUUID = typeof (body as { serverUUID?: unknown } | null)?.serverUUID === 'string'
    ? (body as { serverUUID: string }).serverUUID
    : '';
  if (!serverUUID) throw badRequest('SERVER_UUID_REQUIRED');
  const server = await prisma.server.findUnique({ where: { UUID: serverUUID }, select: { ownerId: true } });
  if (!server) throw notFound('SERVER_NOT_FOUND');
  if (!user.isAdmin && server.ownerId !== user.id) throw forbidden('SERVER_ACCESS_DENIED');
  const member = await prisma.serverFolderMember.upsert({
    where: { serverUUID },
    create: { folderId: folder.id, serverUUID },
    update: { folderId: folder.id },
  });
  return c.json({ data: member });
});

foldersRoutes.delete('/api/folders/servers/:serverUUID', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const serverUUID = c.req.param('serverUUID');
  const server = await prisma.server.findUnique({ where: { UUID: serverUUID }, select: { ownerId: true } });
  if (!server) throw notFound('SERVER_NOT_FOUND');
  if (!user.isAdmin && server.ownerId !== user.id) throw forbidden('SERVER_ACCESS_DENIED');
  await prisma.serverFolderMember.deleteMany({ where: { serverUUID } });
  return c.json({ ok: true });
});

import { Hono } from 'hono';
import { badRequest, notFound as notFoundError } from '../../lib/errors';
import { parseId } from '../../lib/validation';
import { requireAdmin } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';
import { createUser, deleteUser, findUser, listUsers, updateUser } from './users.service';

/** Admin user management. The UI calls these from the SSR form actions. */
export const usersRoutes = new Hono<AppEnv>();

function jsonBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('INVALID_BODY');
  }
  return value as Record<string, unknown>;
}

usersRoutes.get('/api/users', requireAdmin, async (c) =>
  c.json({ data: await listUsers() }),
);

usersRoutes.get('/api/users/:id', requireAdmin, async (c) => {
  const user = await findUser(parseId(c.req.param('id')));
  if (!user) throw notFoundError('USER_NOT_FOUND');
  return c.json({ data: user });
});

usersRoutes.post('/api/users', requireAdmin, async (c) => {
  const body = jsonBody(await c.req.json().catch(() => null));
  const user = await createUser(body);
  return c.json({ data: user }, 201);
});

usersRoutes.put('/api/users/:id', requireAdmin, async (c) => {
  const body = jsonBody(await c.req.json().catch(() => null));
  const actorId = c.get('session')?.user?.id ?? 0;
  const user = await updateUser(parseId(c.req.param('id')), body, actorId);
  return c.json({ data: user });
});

usersRoutes.delete('/api/users/:id', requireAdmin, async (c) => {
  const actorId = c.get('session')?.user?.id ?? 0;
  await deleteUser(parseId(c.req.param('id')), actorId);
  return c.json({ ok: true });
});

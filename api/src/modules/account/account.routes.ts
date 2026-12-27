import { Hono } from 'hono';
import prisma from '../../db';
import { AppError, badRequest, conflict } from '../../lib/errors';
import { clientKey, createRateLimit } from '../../lib/rate-limit';
import { emailPattern, passwordPattern, usernamePattern } from '../../lib/validation';
import { requireAuth } from '../../middleware/auth';
import { saveSession } from '../../middleware/session';
import type { AppEnv, SessionUser } from '../../types/app';

/** Self-service account endpoints. Every route requires a session. */
export const accountRoutes = new Hono<AppEnv>();

const passwordLimiter = createRateLimit(60_000, 5);

function bodyOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function sessionUserOf(user: {
  id: number;
  email: string;
  username: string | null;
  isAdmin: boolean;
  description: string | null;
}): SessionUser {
  return {
    id: user.id,
    email: user.email,
    username: user.username ?? '',
    isAdmin: user.isAdmin,
    description: user.description ?? '',
  };
}

accountRoutes.put('/api/account/profile', requireAuth, async (c) => {
  const current = c.get('session')!.user!;
  const body = bodyOf(await c.req.json().catch(() => null));
  const data: { email?: string; username?: string; description?: string } = {};

  if (body.email !== undefined) {
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!emailPattern.test(email)) throw badRequest('INVALID_EMAIL');
    const taken = await prisma.users.findFirst({
      where: { email, NOT: { id: current.id } },
      select: { id: true },
    });
    if (taken) throw conflict('EMAIL_IN_USE');
    data.email = email;
  }

  if (body.username !== undefined) {
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    if (!usernamePattern.test(username)) throw badRequest('INVALID_USERNAME');
    const taken = await prisma.users.findFirst({
      where: { username, NOT: { id: current.id } },
      select: { id: true },
    });
    if (taken) throw conflict('USERNAME_IN_USE');
    data.username = username;
  }

  if (body.description !== undefined) {
    data.description = typeof body.description === 'string' ? body.description.trim().slice(0, 200) : '';
  }

  const updated = await prisma.users.update({
    where: { id: current.id },
    data,
    select: { id: true, email: true, username: true, isAdmin: true, description: true },
  });
  const sessionUser = sessionUserOf(updated);
  await saveSession(c, { ...(c.get('session') ?? {}), user: sessionUser });
  return c.json({ user: sessionUser });
});

accountRoutes.put('/api/account/password', requireAuth, async (c) => {
  const limit = passwordLimiter(clientKey(c));
  if (!limit.allowed) {
    throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts, try again shortly');
  }
  const current = c.get('session')!.user!;
  const body = bodyOf(await c.req.json().catch(() => null));
  const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

  if (!currentPassword) throw badRequest('CURRENT_PASSWORD_REQUIRED');
  if (!passwordPattern.test(newPassword)) throw badRequest('WEAK_PASSWORD');

  const row = await prisma.users.findUnique({
    where: { id: current.id },
    select: { password: true },
  });
  if (!row) throw badRequest('USER_NOT_FOUND');
  const valid = await Bun.password.verify(currentPassword, row.password);
  if (!valid) throw badRequest('INVALID_CURRENT_PASSWORD');

  await prisma.users.update({
    where: { id: current.id },
    data: {
      password: await Bun.password.hash(newPassword, { algorithm: 'bcrypt', cost: 12 }),
    },
  });
  return c.json({ ok: true });
});

accountRoutes.get('/api/account/login-history', requireAuth, async (c) => {
  const current = c.get('session')!.user!;
  const history = await prisma.loginHistory.findMany({
    where: { userId: current.id },
    orderBy: { timestamp: 'desc' },
    take: 20,
    select: { id: true, ipAddress: true, userAgent: true, timestamp: true },
  });
  return c.json({ data: history });
});

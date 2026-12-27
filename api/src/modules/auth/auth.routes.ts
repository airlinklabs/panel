import { Hono } from 'hono';
import { AppError } from '../../lib/errors';
import { clientKey, createRateLimit } from '../../lib/rate-limit';
import {
  emailPattern,
  passwordPattern,
  requireString,
  usernamePattern,
} from '../../lib/validation';
import { destroySession, saveSession } from '../../middleware/session';
import type { AppEnv } from '../../types/app';
import { getRegistrationStatus, login, register } from './auth.service';

/** 10 attempts/minute per IP, matching the legacy auth route limiter. */
const authLimiter = createRateLimit(60_000, 10);

function enforceRateLimit(c: Parameters<typeof clientKey>[0]): void {
  const result = authLimiter(clientKey(c));
  if (!result.allowed) {
    throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts, try again shortly', {
      retryAfter: result.retryAfter,
    });
  }
}

function bodyOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export const authRoutes = new Hono<AppEnv>();

/** Lets the login/register screen know if this is the first-user setup. */
authRoutes.get('/api/auth/registration-status', async (c) =>
  c.json(await getRegistrationStatus()),
);

authRoutes.post('/api/auth/login', async (c) => {
  enforceRateLimit(c);
  const body = bodyOf(await c.req.json().catch(() => ({})));
  const identifier = requireString(body.identifier, 'identifier');
  const password = requireString(body.password, 'password');

  const user = await login(
    identifier,
    password,
    clientKey(c),
    c.req.header('user-agent') ?? null,
  );
  await saveSession(c, { user });
  return c.json({ user });
});

authRoutes.post('/api/auth/register', async (c) => {
  enforceRateLimit(c);
  const body = bodyOf(await c.req.json().catch(() => ({})));
  const email = requireString(body.email, 'email');
  const username = requireString(body.username, 'username');
  const password = requireString(body.password, 'password');

  if (!emailPattern.test(email) || !passwordPattern.test(password)) {
    throw new AppError(400, 'INVALID_INPUT', 'Invalid email or password format');
  }
  if (!usernamePattern.test(username)) {
    throw new AppError(400, 'INVALID_USERNAME', 'Username must be 3-20 alphanumeric characters');
  }

  await register({ email, username, password });
  return c.json({ ok: true });
});

authRoutes.post('/api/auth/logout', async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

/** Cheap way for the frontend to decide between redirecting and rendering. */
authRoutes.get('/api/auth/me', (c) => c.json({ user: c.get('session')?.user ?? null }));

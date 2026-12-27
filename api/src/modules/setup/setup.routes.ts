import { Hono } from 'hono';
import { AppError, badRequest } from '../../lib/errors';
import { clientKey, createRateLimit } from '../../lib/rate-limit';
import { requireString } from '../../lib/validation';
import { saveSession } from '../../middleware/session';
import type { AppEnv } from '../../types/app';
import { completeSetup, getSetupStatus } from './setup.service';

/** Tighter than login: setup is a one-time, high-value endpoint. */
const setupLimiter = createRateLimit(60_000, 5);

function bodyOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export const setupRoutes = new Hono<AppEnv>();

setupRoutes.get('/api/setup/status', async (c) => c.json(await getSetupStatus()));

setupRoutes.post('/api/setup/admin', async (c) => {
  const limit = setupLimiter(clientKey(c));
  if (!limit.allowed) {
    throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many setup attempts, try again shortly');
  }

  const body = bodyOf(await c.req.json().catch(() => ({})));
  const email = requireString(body.email, 'email');
  const username = requireString(body.username, 'username');
  const password = requireString(body.password, 'password');
  const confirmPassword = requireString(body.confirmPassword, 'confirmPassword');

  if (password !== confirmPassword) {
    throw badRequest('PASSWORD_MISMATCH', 'Passwords do not match');
  }

  const user = await completeSetup({
    email,
    username,
    password,
    panelName: typeof body.panelName === 'string' ? body.panelName : undefined,
    language: typeof body.language === 'string' ? body.language : undefined,
  });

  // Onboarding logs the new admin straight in and the UI redirects to /dashboard.
  await saveSession(c, { user });
  return c.json({ user });
});

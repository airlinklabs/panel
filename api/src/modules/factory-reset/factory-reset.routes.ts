import { Hono } from 'hono';
import { AppError, badRequest } from '../../lib/errors';
import { requireAdmin } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';
import { performFactoryReset, verifyFactoryResetCode } from './factory-reset.service';

/**
 * Admin-only factory reset. The code is printed in the API terminal (CLI);
 * without that code this route always fails.
 */
export const factoryResetRoutes = new Hono<AppEnv>();

factoryResetRoutes.post('/api/admin/factory-reset', requireAdmin, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const code = typeof body.code === 'string' ? body.code : '';

  if (!code.trim()) {
    throw badRequest('RESET_CODE_REQUIRED');
  }

  const check = verifyFactoryResetCode(code);
  if (!check.ok) {
    throw new AppError(check.status, check.code, check.error);
  }

  await performFactoryReset();
  return c.json({ success: true, message: 'Factory reset complete.' });
});

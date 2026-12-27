import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../types/app';

/** Session required. Used by panel UI reads. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get('session')?.user) {
    return c.json({ error: 'Login required', code: 'AUTH_REQUIRED' }, 401);
  }
  await next();
};

/** Admin session required. Used by admin reads (writes come in phase 6). */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('session')?.user;
  if (!user) {
    return c.json({ error: 'Login required', code: 'AUTH_REQUIRED' }, 401);
  }
  if (!user.isAdmin) {
    return c.json({ error: 'Admin access required', code: 'ADMIN_REQUIRED' }, 403);
  }
  await next();
};

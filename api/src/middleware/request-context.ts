import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../types/app';
import { env } from '../config/env';
import { logger } from '../lib/logger';

/** request id + timing for every response; helps when tracing UI → API calls. */
export const requestContext: MiddlewareHandler<AppEnv> = async (c, next) => {
  const requestId = c.req.header('x-request-id') ?? crypto.randomUUID();
  c.set('requestId', requestId);
  c.header('X-Request-Id', requestId);

  const startedAt = Date.now();
  await next();

  // Skip per-request logging in production to reduce overhead under load.
  // Only log slow requests (> 500ms) or errors.
  if (env.isProduction) {
    const duration = Date.now() - startedAt;
    if (duration > 500 || c.res.status >= 400) {
      logger.info(
        `${c.req.method} ${c.req.path} → ${c.res.status} (${duration}ms)`,
        { requestId },
      );
    }
  } else {
    logger.info(
      `${c.req.method} ${c.req.path} → ${c.res.status} (${Date.now() - startedAt}ms)`,
      { requestId },
    );
  }
};
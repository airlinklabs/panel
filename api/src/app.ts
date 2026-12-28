import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { cors } from 'hono/cors';
import { etag } from 'hono/etag';
import { timeout } from 'hono/timeout';
import { env } from './config/env';
import { apiNotFound, errorHandler } from './middleware/error-handler';
import { requestContext } from './middleware/request-context';
import { bannedIpGuard, securityHeaders } from './middleware/security';
import { sessionMiddleware } from './middleware/session';
import type { AppEnv } from './types/app';
import { accountRoutes } from './modules/account/account.routes';
import { analyticsRoutes } from './modules/analytics/analytics.routes';
import { isSmokeTestToken } from './modules/analytics/smoke.service';
import { apiKeysRoutes } from './modules/api-keys/api-keys.routes';
import { apiV1Routes } from './modules/api/v1/api-v1.routes';
import { applicationApiRoutes, clientApiRoutes } from './modules/api/scoped.routes';
import { authRoutes } from './modules/auth/auth.routes';
import { factoryResetRoutes } from './modules/factory-reset/factory-reset.routes';
import { foldersRoutes } from './modules/folders/folders.routes';
import { healthRoutes } from './modules/health/health.routes';
import { imagesRoutes } from './modules/images/images.routes';
import { installRoutes } from './modules/install/install.routes';
import { nodesRoutes } from './modules/nodes/nodes.routes';
import { qemuRoutes } from './modules/nodes/qemu.routes';
import { platformRoutes } from './modules/platform/mcp.routes';
import { searchRoutes } from './modules/search/search.routes';
import { serversExtrasRoutes } from './modules/servers/servers.extras.routes';
import { serversRoutes } from './modules/servers/servers.routes';
import { setupRoutes } from './modules/setup/setup.routes';
import { settingsRoutes } from './modules/settings/settings.routes';
import { developerRoutes } from './modules/settings/developer.routes';
import { systemRoutes } from './modules/system/system.routes';
import { usersRoutes } from './modules/users/users.routes';
import { websitesRoutes } from './modules/websites/websites.routes';

import { clientKey, createRateLimit } from './lib/rate-limit';

// Global per-IP rate limiter: 300 requests per minute (5/sec average).
// Prevents single-IP floods from exhausting server resources.
const globalLimiter = createRateLimit(60_000, 1000);

/** Route wiring for the API. Modules are plain Hono instances so a contributor
 * can add a feature by creating one folder + one `app.route()` line here.
 */
export function createApp() {
  const app = new Hono<AppEnv>();

  // Response compression (gzip/brotli) - reduces bandwidth and speeds up transfers.
  app.use('*', compress());

  // Body size limit - prevents memory exhaustion from huge payloads.
  app.use('*', bodyLimit({ maxSize: 10 * 1024 * 1024 })); // 10 MB

  // Request timeout - prevents hanging connections from exhausting resources.
  // The GitHub update check does a git fetch, so it gets its own longer window.
  const requestTimeout = timeout(30_000);
  app.use('*', async (c, next) => {
    if (c.req.path === '/api/system/update' && c.req.method === 'GET') return next();
    return requestTimeout(c, next);
  });

  // ETag for GET responses - enables client-side caching.
  app.use('*', etag());

  // Global rate limiter - runs before session/auth to reject floods early.
  // Requests from the running smoke test carry its token and skip this per-IP limiter.
  app.use('/api/*', async (c, next) => {
    if (isSmokeTestToken(c.req.header('x-airlink-smoke'))) return next();
    const key = clientKey(c);
    const result = globalLimiter(key);
    if (!result.allowed) {
      c.header('Retry-After', String(result.retryAfter));
      return c.json({ error: 'Too many requests', code: 'RATE_LIMITED' }, 429);
    }
    await next();
  });

  app.use('*', requestContext);
  app.use('*', securityHeaders);
  app.use('/api/*', bannedIpGuard);

  app.use(
    '*',
    cors({
      origin: env.frontendUrl,
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    }),
  );
  app.use('/api/*', sessionMiddleware);

  app.route('/', healthRoutes);
  app.route('/', settingsRoutes);
  app.route('/', developerRoutes);
  app.route('/', systemRoutes);
  app.route('/', authRoutes);
  app.route('/', setupRoutes);
  app.route('/', usersRoutes);
  app.route('/', nodesRoutes);
  app.route('/', qemuRoutes);
  app.route('/', installRoutes);
  app.route('/', imagesRoutes);
  app.route('/', serversRoutes);
  app.route('/', serversExtrasRoutes);
  app.route('/', websitesRoutes);
  app.route('/', foldersRoutes);
  app.route('/', searchRoutes);
  app.route('/', apiV1Routes);
  app.route('/', clientApiRoutes);
  app.route('/', applicationApiRoutes);
  app.route('/', accountRoutes);
  app.route('/', analyticsRoutes);
  app.route('/', apiKeysRoutes);
  app.route('/', factoryResetRoutes);
  app.route('/', platformRoutes);

  app.notFound(apiNotFound);
  app.onError(errorHandler);
  return app;
}

export default createApp();
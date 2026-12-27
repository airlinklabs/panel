import { Hono } from 'hono';
import { env } from '../../config/env';
import type { AppEnv } from '../../types/app';

/** Unauthenticated liveness checks. Used by process managers and v1 tooling. */
export const healthRoutes = new Hono<AppEnv>();

healthRoutes.get('/api/health', (c) =>
  c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    version: env.version,
    mode: env.devMode ? 'dev' : 'production',
    drivers: { database: env.database.driver, sessions: env.session.driver },
  }),
);

healthRoutes.get('/api/v1/ping', (c) =>
  c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    version: '1.0.0', // v1 compatibility value
  }),
);

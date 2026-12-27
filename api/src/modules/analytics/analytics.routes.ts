import { Hono } from 'hono';
import { requireAdmin } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';
import { collectPlayerStats, getAnalyticsSummary } from './analytics.service';

/** Admin analytics: counts, resource allocation, player history and a manual sample trigger. */
export const analyticsRoutes = new Hono<AppEnv>();

analyticsRoutes.get('/api/admin/analytics/summary', requireAdmin, async (c) =>
  c.json({ data: await getAnalyticsSummary() }),
);

analyticsRoutes.post('/api/admin/analytics/collect', requireAdmin, async (c) =>
  c.json({ data: await collectPlayerStats() }, 201),
);

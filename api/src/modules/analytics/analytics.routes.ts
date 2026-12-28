import { Hono } from 'hono';
import { requireAdmin } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';
import { collectPlayerStats, getAnalyticsSummary } from './analytics.service';
import { getSmokeState, startSmokeTest, stopSmokeTest } from './smoke.service';

/** Admin analytics: counts, resource allocation, player history, smoke tests and a manual sample trigger. */
export const analyticsRoutes = new Hono<AppEnv>();

analyticsRoutes.get('/api/admin/analytics/summary', requireAdmin, async (c) =>
  c.json({ data: await getAnalyticsSummary() }),
);

analyticsRoutes.post('/api/admin/analytics/collect', requireAdmin, async (c) =>
  c.json({ data: await collectPlayerStats() }, 201),
);

/** Smoke test: live progress of the active run and saved result records. */
analyticsRoutes.get('/api/admin/analytics/smoke', requireAdmin, async (c) =>
  c.json({ data: await getSmokeState() }),
);

/** Smoke test: start a ramping load test from the current panel session. */
analyticsRoutes.post('/api/admin/analytics/smoke', requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  const raw =
    body && typeof body === 'object' && Array.isArray((body as { scenarios?: unknown }).scenarios)
      ? (body as { scenarios: unknown[] }).scenarios
      : [];
  const scenarioIds = raw.filter((value): value is string => typeof value === 'string');
  const result = await startSmokeTest({
    scenarioIds,
    cookie: c.req.header('cookie') ?? null,
  });
  return c.json({ data: result }, 202);
});

/** Smoke test: stop the active run and save its partial results. */
analyticsRoutes.post('/api/admin/analytics/smoke/stop', requireAdmin, async (c) =>
  c.json({ data: await stopSmokeTest() }),
);

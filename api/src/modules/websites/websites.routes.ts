import { Hono } from 'hono';
import { AppError, badRequest } from '../../lib/errors';
import { parseId } from '../../lib/validation';
import { requireAuth } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';
import {
  WEBSITE_KINDS,
  addDomain,
  createWebsite,
  deleteWebsite,
  deleteWebsiteFile,
  deployWebsite,
  getWebsite,
  listWebsites,
  removeDomain,
  siteKinds,
  syncNodeProxy,
  updateWebsite,
  websiteAction,
  websiteLogs,
  writeWebsiteFiles,
} from './websites.service';

/** Website hosting: sites, files, domains and HTTPS through the node daemon. */
export const websitesRoutes = new Hono<AppEnv>();

function jsonObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('INVALID_BODY');
  return value as Record<string, unknown>;
}

websitesRoutes.get('/api/websites/kinds', requireAuth, (c) => c.json({ data: siteKinds() }));

websitesRoutes.get('/api/websites', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  return c.json({ data: await listWebsites(user) });
});

websitesRoutes.post('/api/websites', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  const website = await createWebsite(user, body);
  return c.json({ data: website }, 201);
});

websitesRoutes.get('/api/websites/:id', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  return c.json({ data: await getWebsite(user, parseId(c.req.param('id'))) });
});

websitesRoutes.put('/api/websites/:id', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  return c.json({ data: await updateWebsite(user, parseId(c.req.param('id')), body) });
});

websitesRoutes.delete('/api/websites/:id', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  return c.json({ data: await deleteWebsite(user, parseId(c.req.param('id'))) });
});

websitesRoutes.post('/api/websites/:id/deploy', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  return c.json({ data: await deployWebsite(user, parseId(c.req.param('id'))) });
});

websitesRoutes.post('/api/websites/:id/action', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  const action = typeof body.action === 'string' ? body.action : '';
  return c.json({ data: await websiteAction(user, parseId(c.req.param('id')), action) });
});

websitesRoutes.post('/api/websites/:id/files', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  return c.json({ data: await writeWebsiteFiles(user, parseId(c.req.param('id')), body.files) });
});

websitesRoutes.delete('/api/websites/:id/files', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  return c.json({ data: await deleteWebsiteFile(user, parseId(c.req.param('id')), String(body.path ?? '')) });
});

websitesRoutes.get('/api/websites/:id/logs', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const lines = Number(c.req.query('lines') ?? 200);
  return c.json({ data: await websiteLogs(user, parseId(c.req.param('id')), Number.isFinite(lines) ? lines : 200) });
});

websitesRoutes.post('/api/websites/:id/domains', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  return c.json({ data: await addDomain(user, parseId(c.req.param('id')), body) }, 201);
});

websitesRoutes.delete('/api/websites/:id/domains/:domainId', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  return c.json({ data: await removeDomain(user, parseId(c.req.param('id')), parseId(c.req.param('domainId'))) });
});

websitesRoutes.post('/api/websites/:id/domains/sync', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const website = await getWebsite(user, parseId(c.req.param('id')));
  try {
    return c.json({ data: await syncNodeProxy(website.nodeId) });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'DAEMON_UNAVAILABLE', 'The daemon is unreachable.');
  }
});

/** Exports the kind presets for the frontend (same data as GET /api/websites/kinds). */
export { WEBSITE_KINDS };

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
  downloadWebsiteFile,
  getWebsite,
  listWebsiteFiles,
  listWebsites,
  mkdirWebsiteFile,
  readWebsiteFile,
  removeDomain,
  renameWebsiteFile,
  saveWebsiteFile,
  siteKinds,
  syncNodeProxy,
  updateWebsite,
  uploadWebsiteFile,
  websiteAction,
  websiteLogs,
  writeWebsiteFiles,
  zipWebsiteFiles,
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

/** File manager endpoints: same shape as /api/servers/:uuid/files. */
websitesRoutes.get('/api/websites/:id/files', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  return c.json({ data: await listWebsiteFiles(user, parseId(c.req.param('id')), c.req.query('path') || '/') });
});

websitesRoutes.get('/api/websites/:id/files/content', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  return c.text(await readWebsiteFile(user, parseId(c.req.param('id')), c.req.query('path')));
});

websitesRoutes.post('/api/websites/:id/files/save', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  const content = typeof body.content === 'string' ? body.content : '';
  return c.json({ data: await saveWebsiteFile(user, parseId(c.req.param('id')), body.path, content) });
});

websitesRoutes.post('/api/websites/:id/files/mkdir', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  return c.json({ data: await mkdirWebsiteFile(user, parseId(c.req.param('id')), body.path) });
});

websitesRoutes.post('/api/websites/:id/files/rename', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  return c.json({
    data: await renameWebsiteFile(user, parseId(c.req.param('id')), body.path, body.newPath ?? body.newName),
  });
});

websitesRoutes.post('/api/websites/:id/files/upload', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  return c.json({
    data: await uploadWebsiteFile(
      user,
      parseId(c.req.param('id')),
      body.path,
      typeof body.fileName === 'string' ? body.fileName : '',
      body.fileContent,
    ),
  });
});

websitesRoutes.post('/api/websites/:id/files/zip', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = jsonObject(await c.req.json().catch(() => null));
  return c.json({ data: await zipWebsiteFiles(user, parseId(c.req.param('id')), body.paths, body.zipname) });
});

websitesRoutes.get('/api/websites/:id/files/download', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const file = await downloadWebsiteFile(user, parseId(c.req.param('id')), c.req.query('path'));
  return c.body(new Uint8Array(file.body), 200, {
    'Content-Type': file.contentType,
    'Content-Disposition': `attachment; filename="${file.fileName.replace(/["\r\n]/g, '_')}"`,
    'Cache-Control': 'no-store',
  });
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

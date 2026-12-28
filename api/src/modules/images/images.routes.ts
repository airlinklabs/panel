import { Hono } from 'hono';
import { badRequest, notFound as notFoundError } from '../../lib/errors';
import { parseId } from '../../lib/validation';
import { requireAdmin } from '../../middleware/auth';
import { syncAirlinkImages } from './image-sync.service';
import type { AppEnv } from '../../types/app';
import {
  createImage,
  deleteImage,
  exportImage,
  findImage,
  importImage,
  listImages,
  updateImage,
} from './images.service';

/** Admin Images / eggs: the templates used when creating servers. */
export const imagesRoutes = new Hono<AppEnv>();

function jsonBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('INVALID_BODY');
  }
  return value as Record<string, unknown>;
}

function exportFilename(name: string | null): string {
  const base = (name ?? '').replace(/[^a-z0-9]/gi, '_').toLowerCase();
  return `${base || 'image'}.json`;
}

imagesRoutes.get('/api/images', requireAdmin, async (c) =>
  c.json({ data: await listImages() }),
);

/** Pull the bundled Airlink v2 catalog into the local Images table again. */
imagesRoutes.post('/api/images/sync', requireAdmin, async (c) =>
  c.json({ data: await syncAirlinkImages() }),
);

/** Static path first so "import" is never treated as an id. */
imagesRoutes.post('/api/images/import', requireAdmin, async (c) => {
  const body = jsonBody(await c.req.json().catch(() => null));
  const image = await importImage(body);
  return c.json({ data: image }, 201);
});

imagesRoutes.get('/api/images/:id/export', requireAdmin, async (c) => {
  const image = await exportImage(parseId(c.req.param('id')));
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="${exportFilename(image.name)}"`,
  };
  return c.text(JSON.stringify(image, null, 2), 200, headers);
});

imagesRoutes.get('/api/images/:id', requireAdmin, async (c) => {
  const image = await findImage(parseId(c.req.param('id')));
  if (!image) throw notFoundError('IMAGE_NOT_FOUND');
  return c.json({ data: image });
});

imagesRoutes.post('/api/images', requireAdmin, async (c) => {
  const body = jsonBody(await c.req.json().catch(() => null));
  const image = await createImage(body);
  return c.json({ data: image }, 201);
});

imagesRoutes.put('/api/images/:id', requireAdmin, async (c) => {
  const body = jsonBody(await c.req.json().catch(() => null));
  const image = await updateImage(parseId(c.req.param('id')), body);
  return c.json({ data: image });
});

imagesRoutes.delete('/api/images/:id', requireAdmin, async (c) => {
  await deleteImage(parseId(c.req.param('id')));
  return c.json({ ok: true });
});

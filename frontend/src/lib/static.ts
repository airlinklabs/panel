import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from 'hono';

/** The frontend serves its own static files so theme packages work without a build step. */
const PUBLIC_DIR = path.resolve(fileURLToPath(new URL('../../public/', import.meta.url)));

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export async function servePublicFile(c: Context, pathname: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return c.text('Bad request', 400);
  }
  if (!/^\/[A-Za-z0-9_./-]+$/.test(decoded) || decoded.includes('..')) return c.notFound();

  const full = path.resolve(PUBLIC_DIR, `.${decoded}`);
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) return c.notFound();

  const file = Bun.file(full);
  if (!(await file.exists())) return c.notFound();
  const ext = path.extname(full).toLowerCase();
  return new Response(file as unknown as BodyInit, {
    headers: {
      'Content-Type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': ext === '.json' ? 'no-cache' : 'public, max-age=3600',
    },
  });
}

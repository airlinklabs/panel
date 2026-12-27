import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import prisma from '../../db';
import { badRequest, notFound } from '../../lib/errors';
import { parseId } from '../../lib/validation';
import { requireAdmin, requireAuth } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';

/**
 * Admin API-key management. Keys are shown once on create. When the panel
 * setting `hashApiKeys` is on, only the SHA-256 hash is stored, so the raw key
 * cannot be read again by anyone.
 */

export const KNOWN_PERMISSIONS = [
  'airlink.api.users.read',
  'airlink.api.users.write',
  'airlink.api.nodes.read',
  'airlink.api.nodes.write',
  'airlink.api.servers.read',
  'airlink.api.servers.write',
  'airlink.api.images.read',
  'airlink.api.images.write',
  'airlink.api.websites.read',
  'airlink.api.websites.write',
  'airlink.api.keys.read',
  'airlink.api.keys.write',
  'airlink.api.settings.read',
  'airlink.api.settings.write',
] as const;

/** Permissions an own (client) key can hold: own account, own servers and own websites. */
export const CLIENT_PERMISSIONS = [
  'airlink.api.servers.read',
  'airlink.api.servers.write',
  'airlink.api.websites.read',
  'airlink.api.websites.write',
] as const;

/** Own keys can never carry admin or account-management permissions. */
function normalizeClientPermissions(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const cleaned = list
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter(Boolean);
  const out = new Set<string>();
  for (const entry of cleaned) {
    if (entry === 'airlink.api.*' || entry === 'airlink.api.servers.*' || entry === 'airlink.api.websites.*') {
      for (const permission of CLIENT_PERMISSIONS) {
        if (entry === 'airlink.api.*' || permission.startsWith(entry.slice(0, -1))) out.add(permission);
      }
      continue;
    }
    if (!(CLIENT_PERMISSIONS as readonly string[]).includes(entry)) {
      throw badRequest('INVALID_PERMISSION', { permission: entry });
    }
    out.add(entry);
  }
  return [...out];
}

const PERMISSION_PATTERN = /^airlink\.api\.[a-z][a-z0-9.]*(\.\*)?$|^airlink\.api\.\*$/;

async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function bodyOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parsePermissions(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function normalizePermissions(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const cleaned = list
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter(Boolean);
  // An explicit wildcard covers everything, so drop the narrower entries.
  const unique = [...new Set(cleaned)];
  const permissions = unique.includes('airlink.api.*')
    ? ['airlink.api.*']
    : unique;
  for (const permission of permissions) {
    if (!PERMISSION_PATTERN.test(permission)) {
      throw badRequest('INVALID_PERMISSION', { permission });
    }
  }
  return permissions;
}

const keySelect = {
  id: true,
  name: true,
  description: true,
  permissions: true,
  active: true,
  userId: true,
  createdAt: true,
  updatedAt: true,
  key: true,
} as const;

function toPublicKey(
  row: {
    id: number;
    name: string;
    description: string | null;
    permissions: string;
    active: boolean;
    userId: number | null;
    createdAt: Date;
    updatedAt: Date;
    key: string;
  },
  hashed: boolean,
  rawKey?: string,
) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    permissions: parsePermissions(row.permissions),
    active: row.active,
    userId: row.userId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    // A stored hash is not useful as a preview, so only plain keys show one.
    keyPreview: hashed ? null : `${row.key.slice(0, 8)}…`,
    ...(rawKey ? { key: rawKey } : {}),
  };
}

async function hashSetting(): Promise<boolean> {
  const settings = await prisma.settings.findUnique({
    where: { id: 1 },
    select: { hashApiKeys: true },
  });
  return settings?.hashApiKeys === true;
}

export const apiKeysRoutes = new Hono<AppEnv>();

apiKeysRoutes.get('/api/keys', requireAdmin, async (c) => {
  const hashed = await hashSetting();
  const rows = await prisma.apiKey.findMany({
    select: keySelect,
    orderBy: { id: 'desc' },
  });
  return c.json({ data: rows.map((row) => toPublicKey(row, hashed)) });
});

apiKeysRoutes.post('/api/keys', requireAdmin, async (c) => {
  const body = bodyOf(await c.req.json().catch(() => null));
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 60) throw badRequest('INVALID_KEY_NAME');
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 200) : null;
  const permissions = normalizePermissions(
    body.permissions ?? ['airlink.api.users.read', 'airlink.api.servers.read', 'airlink.api.nodes.read'],
  );
  const hashed = await hashSetting();
  const rawKey = `al_${randomBytes(24).toString('hex')}`;
  const storedKey = hashed ? await sha256(rawKey) : rawKey;

  const created = await prisma.apiKey.create({
    data: {
      name,
      description,
      key: storedKey,
      permissions: JSON.stringify(permissions),
      active: true,
      userId: c.get('session')?.user?.id ?? null,
    },
    select: keySelect,
  });
  c.header('Cache-Control', 'no-store');
  return c.json({ data: toPublicKey(created, hashed, rawKey) }, 201);
});

apiKeysRoutes.patch('/api/keys/:id', requireAdmin, async (c) => {
  const id = parseId(c.req.param('id'));
  const body = bodyOf(await c.req.json().catch(() => null));
  const existing = await prisma.apiKey.findUnique({ where: { id }, select: { id: true } });
  if (!existing) throw notFound('API_KEY_NOT_FOUND');

  const data: { active?: boolean; name?: string; description?: string | null; permissions?: string } = {};
  if (body.active !== undefined) data.active = body.active === true || body.active === 'true';
  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 60) throw badRequest('INVALID_KEY_NAME');
    data.name = name;
  }
  if (body.description !== undefined) {
    data.description = typeof body.description === 'string' ? body.description.trim().slice(0, 200) : null;
  }
  if (body.permissions !== undefined) {
    data.permissions = JSON.stringify(normalizePermissions(body.permissions));
  }

  const hashed = await hashSetting();
  const updated = await prisma.apiKey.update({ where: { id }, data, select: keySelect });
  return c.json({ data: toPublicKey(updated, hashed) });
});

apiKeysRoutes.delete('/api/keys/:id', requireAdmin, async (c) => {
  const id = parseId(c.req.param('id'));
  const existing = await prisma.apiKey.findUnique({ where: { id }, select: { id: true } });
  if (!existing) throw notFound('API_KEY_NOT_FOUND');
  await prisma.apiKey.delete({ where: { id } });
  return c.json({ ok: true });
});

// ── Own API keys (any signed-in user) ────────────────────────────────────────
// These keys work on /api/client and /api/mcp and only cover the owner's own
// servers and websites.
apiKeysRoutes.get('/api/account/keys', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const hashed = await hashSetting();
  const rows = await prisma.apiKey.findMany({
    where: { userId: user.id },
    select: keySelect,
    orderBy: { id: 'desc' },
  });
  return c.json({ data: rows.map((row) => toPublicKey(row, hashed)) });
});

apiKeysRoutes.post('/api/account/keys', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const body = bodyOf(await c.req.json().catch(() => null));
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 60) throw badRequest('INVALID_KEY_NAME');
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 200) : null;
  const requested = body.permissions === undefined
    ? [...CLIENT_PERMISSIONS]
    : normalizeClientPermissions(body.permissions);
  const permissions = requested.length > 0 ? requested : [...CLIENT_PERMISSIONS];
  const hashed = await hashSetting();
  const rawKey = `al_${randomBytes(24).toString('hex')}`;
  const storedKey = hashed ? await sha256(rawKey) : rawKey;

  const created = await prisma.apiKey.create({
    data: {
      name,
      description,
      key: storedKey,
      permissions: JSON.stringify(permissions),
      active: true,
      userId: user.id,
    },
    select: keySelect,
  });
  c.header('Cache-Control', 'no-store');
  return c.json({ data: toPublicKey(created, hashed, rawKey) }, 201);
});

apiKeysRoutes.delete('/api/account/keys/:id', requireAuth, async (c) => {
  const user = c.get('session')!.user!;
  const id = parseId(c.req.param('id'));
  const existing = await prisma.apiKey.findUnique({ where: { id }, select: { id: true, userId: true } });
  if (!existing || existing.userId !== user.id) throw notFound('API_KEY_NOT_FOUND');
  await prisma.apiKey.delete({ where: { id } });
  return c.json({ ok: true });
});

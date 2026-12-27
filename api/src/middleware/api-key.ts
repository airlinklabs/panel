import type { MiddlewareHandler } from 'hono';
import prisma from '../db';
import { logger } from '../lib/logger';
import { fingerprint } from '../lib/validation';
import type { ApiKeyRecord, AppEnv, SessionUser } from '../types/app';

async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export function parseKeyPermissions(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

/** True when the granted list covers the permission, directly or with a `.*` wildcard. */
export function keyAllows(granted: string[], permission?: string): boolean {
  if (!permission) return true;
  return granted.some(
    (entry) => entry === permission || (entry.endsWith('.*') && permission.startsWith(entry.slice(0, -1))),
  );
}

type KeyFailure = { ok: false; status: 401 | 403 | 500; error: string; code: string; extra?: Record<string, unknown> };
type KeySuccess = { ok: true; key: ApiKeyRecord & { userId: number | null } };

/** Resolve a `Authorization: Bearer <key>` header to an active API key row. */
async function lookupKey(header: string | undefined): Promise<KeySuccess | KeyFailure> {
  if (!header?.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Missing or malformed Authorization header', code: 'API_KEY_MISSING' };
  }
  const rawKey = header.slice(7).trim();
  if (!rawKey) {
    return { ok: false, status: 401, error: 'Missing or malformed Authorization header', code: 'API_KEY_MISSING' };
  }
  try {
    const settings = await prisma.settings.findUnique({ where: { id: 1 } });
    const storedKey = settings?.hashApiKeys ? await sha256(rawKey) : rawKey;
    const key = await prisma.apiKey.findUnique({ where: { key: storedKey } });
    if (!key) {
      logger.warn(`Invalid API key ${fingerprint(rawKey)}`);
      return { ok: false, status: 401, error: 'Invalid API key', code: 'API_KEY_INVALID' };
    }
    if (!key.active) {
      return { ok: false, status: 401, error: 'API key is inactive', code: 'API_KEY_INACTIVE' };
    }
    return { ok: true, key };
  } catch (error) {
    logger.error('API key validation failed', error);
    return { ok: false, status: 500, error: 'Internal server error', code: 'INTERNAL' };
  }
}

/**
 * Port of the legacy apiValidator: Bearer key, optional SHA-256 storage,
 * active check and `airlink.api.<resource>.*` wildcard permissions.
 */
export function requireApiKey(permission?: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const result = await lookupKey(c.req.header('Authorization'));
    if (!result.ok) {
      return c.json({ error: result.error, code: result.code }, result.status);
    }
    const key = result.key;
    const granted = parseKeyPermissions(key.permissions);
    if (!keyAllows(granted, permission)) {
      return c.json(
        {
          error: 'API key lacks the required permission',
          code: 'API_KEY_FORBIDDEN',
          requiredPermission: permission,
        },
        403,
      );
    }
    c.set('apiKey', key);
    await next();
  };
}

export type KeyScope = 'client' | 'application';

/**
 * Auth for `/api/client/*` and `/api/application/*`.
 *
 * The key runs as its owner: the owner user is placed on the context as the
 * session user, so every existing handler applies its normal ownership and
 * admin checks. The application scope also needs an admin owner. The needed
 * permission comes from the first path segment (`servers` -> read/write).
 */
export function requireScopedKey(scope: KeyScope): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const result = await lookupKey(c.req.header('Authorization'));
    if (!result.ok) {
      return c.json({ error: result.error, code: result.code }, result.status);
    }
    const key = result.key;
    try {
      if (key.userId === null) {
        return c.json({ error: 'API key has no owner user', code: 'API_KEY_OWNER_MISSING' }, 401);
      }
      const owner = await prisma.users.findUnique({ where: { id: key.userId } });
      if (!owner) {
        return c.json({ error: 'The owner of this API key no longer exists', code: 'API_KEY_OWNER_MISSING' }, 401);
      }
      if (scope === 'application' && !owner.isAdmin) {
        return c.json(
          { error: 'The application API needs an API key of an admin user', code: 'API_KEY_NOT_ADMIN' },
          403,
        );
      }

      const prefix = scope === 'client' ? '/api/client/' : '/api/application/';
      const rest = c.req.path.startsWith(prefix) ? c.req.path.slice(prefix.length) : '';
      const resource = rest.split('/')[0] ?? '';
      const read = c.req.method === 'GET' || c.req.method === 'HEAD';
      if (resource && resource !== 'account') {
        const required = `airlink.api.${resource}.${read ? 'read' : 'write'}`;
        if (!keyAllows(parseKeyPermissions(key.permissions), required)) {
          return c.json(
            {
              error: 'API key lacks the required permission',
              code: 'API_KEY_FORBIDDEN',
              requiredPermission: required,
            },
            403,
          );
        }
      }

      const user: SessionUser = {
        id: owner.id,
        email: owner.email,
        username: owner.username ?? owner.email,
        isAdmin: owner.isAdmin,
        description: owner.description ?? '',
      };
      c.set('apiKey', key);
      c.set('session', { user });
      await next();
    } catch (error) {
      logger.error('API key validation failed', error);
      return c.json({ error: 'Internal server error', code: 'INTERNAL' }, 500);
    }
  };
}

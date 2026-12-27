import { Prisma } from '@prisma/client';
import { Hono } from 'hono';
import prisma from '../../db';
import { clearDaemonSchemeCache } from '../../lib/daemon';
import { badRequest } from '../../lib/errors';
import { requireAdmin } from '../../middleware/auth';
import { clearIpPolicyCache } from '../../middleware/security';
import type { AppEnv } from '../../types/app';

/** Only fields safe for a logged-out browser are exposed here. */
const PUBLIC_SETTINGS = {
  codename: 'NEOCHRON',
  title: 'Airlink',
  description: 'AirLink is a free and open source project by AirlinkLabs',
  logo: '/assets/logo.png',
  favicon: '/favicon.ico',
  theme: 'default',
  lightTheme: 'default',
  darkTheme: 'default',
  language: 'en',
  allowRegistration: false,
  allowUserDeleteServer: false,
};

/** Theme ids become directory names in the frontend, so keep them filename-safe. */
const THEME_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

async function readAppearance() {
  const settings = await prisma.settings.findUnique({ where: { id: 1 } });
  return {
    theme: settings?.theme ?? 'default',
    lightTheme: settings?.lightTheme ?? 'default',
    darkTheme: settings?.darkTheme ?? 'default',
  };
}

const SERVER_CREATION_FIELDS = {
  allowUserCreateServer: true,
  defaultServerLimit: true,
  defaultMaxMemory: true,
  defaultMaxCpu: true,
  defaultMaxStorage: true,
} as const;

async function readServerCreation() {
  const settings = await prisma.settings.findUnique({
    where: { id: 1 },
    select: SERVER_CREATION_FIELDS,
  });
  return {
    allowUserCreateServer: settings?.allowUserCreateServer ?? false,
    defaultServerLimit: settings?.defaultServerLimit ?? 0,
    defaultMaxMemory: settings?.defaultMaxMemory ?? 512,
    defaultMaxCpu: settings?.defaultMaxCpu ?? 100,
    defaultMaxStorage: settings?.defaultMaxStorage ?? 5,
  };
}

function creationBoolean(value: unknown, field: string): boolean {
  if (value === true || value === 'true' || value === 'on' || value === '1') return true;
  if (value === false || value === 'false' || value === 'off' || value === '0' || value === '') return false;
  throw badRequest('INVALID_SETTING', { field });
}

function creationNumber(value: unknown, field: string, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw badRequest('INVALID_SETTING', { field, min, max });
  }
  return parsed;
}

export const settingsRoutes = new Hono<AppEnv>();

settingsRoutes.get('/api/settings/public', async (c) => {
  const settings = await prisma.settings.findUnique({ where: { id: 1 } });
  return c.json({
    settings: {
      ...PUBLIC_SETTINGS,
      ...(settings && {
        title: settings.title,
        description: settings.description,
        logo: settings.logo,
        favicon: settings.favicon,
        theme: settings.theme,
        lightTheme: settings.lightTheme,
        darkTheme: settings.darkTheme,
        language: settings.language,
        allowRegistration: settings.allowRegistration,
        allowUserDeleteServer: settings.allowUserDeleteServer,
      }),
    },
  });
});

/** Theme selection only - handy for the SSR shell and for API clients. */
settingsRoutes.get('/api/settings/appearance', async (c) => {
  return c.json({ appearance: await readAppearance() });
});

/** Admin-owned theme selection. Unknown ids are accepted: the frontend owns the packages. */
settingsRoutes.put('/api/settings/appearance', requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'Invalid JSON body', code: 'INVALID_BODY' }, 400);
  }

  const fields = ['theme', 'lightTheme', 'darkTheme'] as const;
  const update: Partial<Record<(typeof fields)[number], string>> = {};
  for (const field of fields) {
    const value = (body as Record<string, unknown>)[field];
    if (value === undefined) continue;
    if (typeof value !== 'string' || (value !== 'default' && !THEME_ID.test(value))) {
      return c.json({ error: `Invalid ${field}`, code: 'INVALID_THEME_ID' }, 400);
    }
    update[field] = value;
  }
  if (Object.keys(update).length === 0) {
    return c.json({ error: 'No theme fields supplied', code: 'EMPTY_UPDATE' }, 400);
  }

  await prisma.settings.upsert({
    where: { id: 1 },
    create: { id: 1, ...update },
    update,
  });
  return c.json({ appearance: await readAppearance() });
});

/** Admin-owned defaults and gating for the server creation screens. */
settingsRoutes.get('/api/settings/server-creation', requireAdmin, async (c) =>
  c.json({ settings: await readServerCreation() }),
);

settingsRoutes.put('/api/settings/server-creation', requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('INVALID_BODY');
  }
  const input = body as Record<string, unknown>;
  const update: Prisma.settingsUncheckedUpdateInput = {};

  if (input.allowUserCreateServer !== undefined) {
    update.allowUserCreateServer = creationBoolean(input.allowUserCreateServer, 'allowUserCreateServer');
  }
  if (input.defaultServerLimit !== undefined) {
    update.defaultServerLimit = creationNumber(input.defaultServerLimit, 'defaultServerLimit', 0, 100);
  }
  if (input.defaultMaxMemory !== undefined) {
    update.defaultMaxMemory = creationNumber(input.defaultMaxMemory, 'defaultMaxMemory', 128, 65_536);
  }
  if (input.defaultMaxCpu !== undefined) {
    update.defaultMaxCpu = creationNumber(input.defaultMaxCpu, 'defaultMaxCpu', 50, 10_000);
  }
  if (input.defaultMaxStorage !== undefined) {
    update.defaultMaxStorage = creationNumber(input.defaultMaxStorage, 'defaultMaxStorage', 1, 10_000);
  }
  if (Object.keys(update).length === 0) throw badRequest('EMPTY_UPDATE');

  await prisma.settings.upsert({
    where: { id: 1 },
    create: { id: 1, ...update } as Prisma.settingsUncheckedCreateInput,
    update,
  });
  return c.json({ settings: await readServerCreation() });
});

// ── Security settings ───────────────────────────────────────────────────────

const IP_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-fA-F:]{2,39}$/;

const SECURITY_FIELDS = {
  allowRegistration: true,
  rateLimitEnabled: true,
  rateLimitRpm: true,
  bannedIps: true,
  loginMaxAttempts: true,
  loginLockoutMinutes: true,
  enforceDaemonHttps: true,
  behindReverseProxy: true,
  hashApiKeys: true,
  uploadLimit: true,
} as const;

async function readSecurity() {
  const row = await prisma.settings.findUnique({ where: { id: 1 }, select: SECURITY_FIELDS });
  let bannedIps: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row?.bannedIps || '[]');
    if (Array.isArray(parsed)) bannedIps = parsed.filter((entry): entry is string => typeof entry === 'string');
  } catch {
    bannedIps = [];
  }
  return {
    allowRegistration: row?.allowRegistration ?? false,
    rateLimitEnabled: row?.rateLimitEnabled ?? true,
    rateLimitRpm: row?.rateLimitRpm ?? 100,
    bannedIps,
    loginMaxAttempts: row?.loginMaxAttempts ?? 5,
    loginLockoutMinutes: row?.loginLockoutMinutes ?? 15,
    enforceDaemonHttps: row?.enforceDaemonHttps ?? false,
    behindReverseProxy: row?.behindReverseProxy ?? false,
    hashApiKeys: row?.hashApiKeys ?? false,
    uploadLimit: row?.uploadLimit ?? 100,
  };
}

settingsRoutes.get('/api/settings/security', requireAdmin, async (c) =>
  c.json({ settings: await readSecurity() }),
);

settingsRoutes.put('/api/settings/security', requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('INVALID_BODY');
  const input = body as Record<string, unknown>;
  const update: Prisma.settingsUncheckedUpdateInput = {};

  const booleans = [
    'allowRegistration',
    'rateLimitEnabled',
    'enforceDaemonHttps',
    'behindReverseProxy',
    'hashApiKeys',
  ] as const;
  for (const field of booleans) {
    if (input[field] !== undefined) update[field] = creationBoolean(input[field], field);
  }
  if (input.rateLimitRpm !== undefined) update.rateLimitRpm = creationNumber(input.rateLimitRpm, 'rateLimitRpm', 1, 10_000);
  if (input.loginMaxAttempts !== undefined) {
    update.loginMaxAttempts = creationNumber(input.loginMaxAttempts, 'loginMaxAttempts', 1, 20);
  }
  if (input.loginLockoutMinutes !== undefined) {
    update.loginLockoutMinutes = creationNumber(input.loginLockoutMinutes, 'loginLockoutMinutes', 1, 1_440);
  }
  if (input.uploadLimit !== undefined) update.uploadLimit = creationNumber(input.uploadLimit, 'uploadLimit', 1, 1_024);
  if (input.bannedIps !== undefined) {
    if (!Array.isArray(input.bannedIps)) throw badRequest('INVALID_BANNED_IPS');
    const ips = input.bannedIps.map((entry) => (typeof entry === 'string' ? entry.trim() : ''));
    if (ips.some((ip) => !IP_PATTERN.test(ip))) throw badRequest('INVALID_BANNED_IPS');
    update.bannedIps = JSON.stringify([...new Set(ips)]);
  }
  if (Object.keys(update).length === 0) throw badRequest('EMPTY_UPDATE');

  await prisma.settings.upsert({
    where: { id: 1 },
    create: { id: 1, ...update } as Prisma.settingsUncheckedCreateInput,
    update,
  });
  clearDaemonSchemeCache();
  clearIpPolicyCache();
  return c.json({ settings: await readSecurity() });
});

/** Adds one IP to the banned list. Used by the admin security page. */
settingsRoutes.post('/api/settings/security/ban-ip', requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  const ip = typeof (body as { ip?: unknown } | null)?.ip === 'string' ? (body as { ip: string }).ip.trim() : '';
  if (!IP_PATTERN.test(ip)) throw badRequest('INVALID_IP');
  const current = await readSecurity();
  const bannedIps = [...new Set([...current.bannedIps, ip])];
  await prisma.settings.upsert({
    where: { id: 1 },
    create: { id: 1, bannedIps: JSON.stringify(bannedIps) },
    update: { bannedIps: JSON.stringify(bannedIps) },
  });
  clearIpPolicyCache();
  return c.json({ settings: await readSecurity() });
});

settingsRoutes.post('/api/settings/security/unban-ip', requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  const ip = typeof (body as { ip?: unknown } | null)?.ip === 'string' ? (body as { ip: string }).ip.trim() : '';
  if (!ip) throw badRequest('INVALID_IP');
  const current = await readSecurity();
  const bannedIps = current.bannedIps.filter((entry) => entry !== ip);
  await prisma.settings.upsert({
    where: { id: 1 },
    create: { id: 1, bannedIps: JSON.stringify(bannedIps) },
    update: { bannedIps: JSON.stringify(bannedIps) },
  });
  clearIpPolicyCache();
  return c.json({ settings: await readSecurity() });
});

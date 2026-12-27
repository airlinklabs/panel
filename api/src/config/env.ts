/**
 * All environment reads for the API live here.
 * Bun loads api/.env automatically when `bun run` starts in this folder.
 *
 * DEV_MODE=true (default) is the local setup: SQLite for both app data and
 * sessions. With DEV_MODE=false, SQLite is rejected and you must choose a real
 * database plus Redis for sessions. The checks below fail fast at startup so a
 * misconfigured deploy never silently stores sessions in SQLite.
 */
export type DatabaseDriver = 'sqlite' | 'postgres' | 'mariadb';
export type SessionDriver = 'sqlite' | 'redis';

const DATABASE_DRIVERS = ['sqlite', 'postgres', 'mariadb'] as const;
const SESSION_DRIVERS = ['sqlite', 'redis'] as const;

const SCHEMA_FILES: Record<DatabaseDriver, string> = {
  sqlite: 'prisma/schema.prisma',
  postgres: 'prisma/schema.postgres.prisma',
  mariadb: 'prisma/schema.mariadb.prisma',
};

function booleanFromEnv(key: string, fallback: boolean): boolean {
  const raw = Bun.env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

function enumFromEnv<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = Bun.env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (!allowed.includes(raw as T)) {
    throw new Error(`${key} must be one of: ${allowed.join(', ')} (got "${raw}")`);
  }
  return raw as T;
}

function numberFromEnv(key: string, fallback: number): number {
  const raw = Bun.env[key]?.trim();
  const value = Number(raw);
  return raw && Number.isFinite(value) ? value : fallback;
}

function requiredEnv(key: string, reason: string): string {
  const value = Bun.env[key]?.trim();
  if (!value) throw new Error(`${key} is required (${reason})`);
  return value;
}

const devMode = booleanFromEnv('DEV_MODE', true);
const nodeEnv = Bun.env.NODE_ENV?.trim() || (devMode ? 'development' : 'production');
const isProduction = nodeEnv === 'production';

const databaseDriver = enumFromEnv(
  'DATABASE_DRIVER',
  DATABASE_DRIVERS,
  devMode ? 'sqlite' : 'postgres',
);
const sessionDriver = enumFromEnv(
  'SESSION_DRIVER',
  SESSION_DRIVERS,
  devMode ? 'sqlite' : 'redis',
);
const sessionSecret = Bun.env.SESSION_SECRET?.trim() || 'change_me';
const redisUrl = Bun.env.REDIS_URL?.trim() || '';

// Fail fast on combinations that would quietly defeat the point of dev mode.
if (!devMode && databaseDriver === 'sqlite') {
  throw new Error('DEV_MODE=false cannot use DATABASE_DRIVER=sqlite. Use postgres or mariadb.');
}
if (!devMode && sessionDriver === 'sqlite') {
  throw new Error('DEV_MODE=false cannot use SESSION_DRIVER=sqlite. Use redis.');
}
if (sessionDriver === 'redis' && !redisUrl) {
  throw new Error('REDIS_URL is required when SESSION_DRIVER=redis.');
}
if (!devMode && sessionSecret === 'change_me') {
  throw new Error('Set a real SESSION_SECRET before running with DEV_MODE=false.');
}

export const env = {
  port: numberFromEnv('PORT', 3001),
  devMode,
  isProduction,
  nodeEnv,
  sessionSecret,
  frontendUrl: Bun.env.FRONTEND_URL?.trim() || 'http://localhost:3000',
  version: '0.1.0',
  /** Release codename, shown in the UI next to the panel name. */
  codename: 'NEOCHRON',

  database: {
    driver: databaseDriver,
    url: requiredEnv('DATABASE_URL', 'the API needs a database to start'),
    schemaFile: SCHEMA_FILES[databaseDriver],
  },

  session: {
    driver: sessionDriver,
    redisUrl,
    ttlMs: numberFromEnv('SESSION_TTL_HOURS', 72) * 60 * 60 * 1000,
  },
} as const;

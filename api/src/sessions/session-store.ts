import { env } from '../config/env';
import type { SessionData } from '../types/app';
import { RedisSessionStore } from './redis.store';
import { SqliteSessionStore } from './sqlite.store';

/**
 * Sessions are intentionally separate from app data:
 * - dev:  SQLite Session table (zero extra services to run)
 * - prod: Redis keys (shared across API replicas, short TTL, no DB writes)
 */
export interface SessionStore {
  get(sid: string): Promise<SessionData | null>;
  set(sid: string, data: SessionData, ttlMs: number): Promise<void>;
  destroy(sid: string): Promise<void>;
  close?(): Promise<void>;
}

export const sessionStore: SessionStore =
  env.session.driver === 'redis'
    ? new RedisSessionStore(env.session.redisUrl)
    : new SqliteSessionStore();

export async function closeSessionStore(): Promise<void> {
  await sessionStore.close?.();
}

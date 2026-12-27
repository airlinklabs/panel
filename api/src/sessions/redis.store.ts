import Redis from 'ioredis';
import { logger } from '../lib/logger';
import type { SessionData } from '../types/app';
import type { SessionStore } from './session-store';

const KEY_PREFIX = 'airlink:v2:session:';

type RedisSessionValue = {
  data: SessionData;
  expiresAt: number;
};

/** Production store: sessions expire in Redis and never touch the app database. */
export class RedisSessionStore implements SessionStore {
  private readonly client: Redis;

  constructor(url: string) {
    this.client = new Redis(url, { maxRetriesPerRequest: 2 });
    this.client.on('error', (error) => logger.warn('Redis session client error', error));
    logger.info('Session store: Redis');
  }

  private key(sid: string): string {
    return `${KEY_PREFIX}${sid}`;
  }

  async get(sid: string): Promise<SessionData | null> {
    const raw = await this.client.get(this.key(sid));
    if (!raw) return null;

    try {
      const value = JSON.parse(raw) as RedisSessionValue;
      if (value.expiresAt <= Date.now()) {
        await this.destroy(sid);
        return null;
      }
      return value.data;
    } catch {
      await this.destroy(sid);
      return null;
    }
  }

  async set(sid: string, data: SessionData, ttlMs: number): Promise<void> {
    const value: RedisSessionValue = { data, expiresAt: Date.now() + ttlMs };
    await this.client.set(this.key(sid), JSON.stringify(value), 'PX', ttlMs);
  }

  async destroy(sid: string): Promise<void> {
    await this.client.del(this.key(sid));
  }

  async close(): Promise<void> {
    await this.client.quit();
  }
}

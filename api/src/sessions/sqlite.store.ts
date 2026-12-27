import prisma from '../db';
import type { SessionData } from '../types/app';
import type { SessionStore } from './session-store';

/** Dev-mode store: reuses the legacy `Session` table, no extra service needed. */
export class SqliteSessionStore implements SessionStore {
  async get(sid: string): Promise<SessionData | null> {
    const row = await prisma.session.findUnique({ where: { session_id: sid } });
    if (!row) return null;

    if (row.expires <= new Date()) {
      await prisma.session.delete({ where: { session_id: sid } }).catch(() => undefined);
      return null;
    }

    try {
      return JSON.parse(row.data) as SessionData;
    } catch {
      await prisma.session.delete({ where: { session_id: sid } }).catch(() => undefined);
      return null;
    }
  }

  async set(sid: string, data: SessionData, ttlMs: number): Promise<void> {
    const record = {
      session_id: sid,
      data: JSON.stringify(data),
      expires: new Date(Date.now() + ttlMs),
    };
    await prisma.session.upsert({
      where: { session_id: sid },
      create: record,
      update: record,
    });
  }

  async destroy(sid: string): Promise<void> {
    await prisma.session.deleteMany({ where: { session_id: sid } });
  }
}

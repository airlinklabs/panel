import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Context, MiddlewareHandler } from 'hono';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import { sessionStore } from '../sessions/session-store';
import type { AppEnv, SessionData } from '../types/app';

/** Same cookie name as the legacy panel so an upgrade can reuse existing logins. */
export const SESSION_COOKIE = 'connect.sid';

export const sessionMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const sid = getCookie(c, SESSION_COOKIE);
  c.set('sessionId', sid ?? crypto.randomUUID());
  c.set('session', null);
  c.set('apiKey', null);

  if (sid) {
    try {
      c.set('session', await sessionStore.get(sid));
    } catch (error) {
      logger.warn('Could not load session', error);
    }
  }

  await next();
};

/** Call after a successful login/register/onboarding to persist the session. */
export async function saveSession(c: Context<AppEnv>, data: SessionData): Promise<void> {
  const sid = c.get('sessionId');
  await sessionStore.set(sid, data, env.session.ttlMs);

  c.set('session', data);
  setCookie(c, SESSION_COOKIE, sid, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: env.isProduction,
    path: '/',
    maxAge: env.session.ttlMs / 1000,
  });
}

/** Call on logout. */
export async function destroySession(c: Context<AppEnv>): Promise<void> {
  const sid = c.get('sessionId');
  await sessionStore.destroy(sid);
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  c.set('session', null);
}

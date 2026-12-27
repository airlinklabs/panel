import type { MiddlewareHandler } from 'hono';
import prisma from '../db';
import type { AppEnv } from '../types/app';

/** Baseline response headers (equivalent to the legacy helmet setup). */
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Cross-Origin-Opener-Policy', 'same-origin');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  await next();
};

type IpPolicy = { banned: string[]; behindProxy: boolean };

let policyCache: { value: IpPolicy; at: number } | null = null;
const POLICY_CACHE_MS = 15_000;

/** Called after security settings change so the next request sees new values. */
export function clearIpPolicyCache(): void {
  policyCache = null;
}

async function ipPolicy(): Promise<IpPolicy> {
  if (policyCache && Date.now() - policyCache.at < POLICY_CACHE_MS) return policyCache.value;
  let value: IpPolicy = { banned: [], behindProxy: false };
  try {
    const row = await prisma.settings.findUnique({
      where: { id: 1 },
      select: { bannedIps: true, behindReverseProxy: true },
    });
    let banned: string[] = [];
    try {
      const parsed: unknown = JSON.parse(row?.bannedIps || '[]');
      if (Array.isArray(parsed)) banned = parsed.filter((entry): entry is string => typeof entry === 'string');
    } catch {
      banned = [];
    }
    value = { banned, behindProxy: row?.behindReverseProxy ?? false };
  } catch {
    // A settings read failure must never block requests.
  }
  policyCache = { value, at: Date.now() };
  return value;
}

function clientIp(header: string | undefined): string {
  const first = (header ?? '').split(',')[0]?.trim() ?? '';
  return first.replace(/^::ffff:/, '').replace(/:\d+$/, '');
}

/**
 * Denies requests from IPs listed in settings.bannedIps. The client IP comes
 * from X-Forwarded-For only when behindReverseProxy is enabled, so the header
 * cannot be spoofed on a direct connection.
 */
export const bannedIpGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) {
    const policy = await ipPolicy();
    if (policy.behindProxy && policy.banned.includes(clientIp(forwarded))) {
      return c.json({ error: 'Your IP address is banned from this panel.', code: 'IP_BANNED' }, 403);
    }
  }
  await next();
};

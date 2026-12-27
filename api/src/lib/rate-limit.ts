/** 
 * Small in-memory limiter for auth routes (10 attempts/minute in v1). 
 * Swap this for a shared store (Redis/DB) before running multiple API replicas. 
 * 
 * Global rate limiter: max 300 requests per minute per IP.
 * Window: 60 seconds. 
 * retryAfter is in seconds.
 * 
 * clientKey extracts the IP from the request context or headers.
 */
type Bucket = { count: number; resetAt: number };

export function createRateLimit(windowMs: number, max: number) {
  const buckets = new Map<string, Bucket>();

  // Periodically clean up expired buckets to prevent memory growth under load.
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, Math.max(windowMs, 60_000));
  if (typeof cleanupInterval?.unref === 'function') cleanupInterval?.unref();

  return function check(key: string): { allowed: boolean; retryAfter: number } {
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, retryAfter: 0 };
    }
    bucket.count += 1;
    if (bucket.count > max) {
      return {
        allowed: false,
        retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
      };
    }
    return { allowed: true, retryAfter: 0 };
  };
}

/** Extract client IP from request headers. Used by rate limiters. */
export function clientKey(c: { req: { header: (name: string) => string | undefined } }): string {
  return (
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    c.req.header('x-real-ip') ||
    'unknown'
  );
}
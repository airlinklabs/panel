import prisma from '../../db';

/**
 * daemon-v2 listens on plain HTTP/WS; `enforceDaemonHttps` supports deployments
 * where a TLS reverse proxy sits in front of it. The value is cached like v1's
 * daemonScheme() so each request does not hit the settings table.
 */
export type DaemonScheme = 'http' | 'https';

let cached: { value: DaemonScheme; at: number } | null = null;
const CACHE_MS = 60_000;

export async function daemonScheme(): Promise<DaemonScheme> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const row = await prisma.settings.findUnique({
    where: { id: 1 },
    select: { enforceDaemonHttps: true },
  });
  const value: DaemonScheme = row?.enforceDaemonHttps ? 'https' : 'http';
  cached = { value, at: Date.now() };
  return value;
}

export function clearDaemonSchemeCache(): void {
  cached = null;
}

export function toWebSocketScheme(scheme: DaemonScheme): 'ws' | 'wss' {
  return scheme === 'https' ? 'wss' : 'ws';
}

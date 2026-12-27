import { DaemonClient } from './client';
import { daemonScheme } from './scheme';

export type NodeCheck = {
  online: boolean;
  status: 'Online' | 'Offline';
  versionRelease: string | null;
  latencyMs: number;
  error?: string;
};

/**
 * Calls the daemon root endpoint with a short timeout. Used by the admin node
 * list and by POST /api/system/test-node-connection.
 */
export async function checkNodeStatus(
  node: { address: string; port: number; key: string },
  timeoutMs = 3_000,
): Promise<NodeCheck> {
  const scheme = await daemonScheme();
  const client = new DaemonClient(node, scheme, timeoutMs);
  const started = Date.now();
  try {
    const info = await client.info();
    return {
      online: true,
      status: 'Online',
      versionRelease: info.versionRelease ?? null,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    return {
      online: false,
      status: 'Offline',
      versionRelease: null,
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : 'The daemon is unreachable.',
    };
  }
}

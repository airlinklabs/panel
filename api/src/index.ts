import { createApp } from './app';
import { env } from './config/env';
import { startPlayerStatsJob } from './jobs/player-stats';
import { startDaemonReleaseJob } from './modules/install/daemon-release.service';
import { logger } from './lib/logger';
import { issueFactoryResetCode } from './modules/factory-reset/factory-reset.service';
import { closeSessionStore } from './sessions/session-store';
import { upgradeServerSocket, websocketHandlers, type ProxyData } from './ws/server-sockets';

const app = createApp();

const server = Bun.serve<ProxyData>({
  port: env.port,
  // Tune for high-throughput scenarios: larger body limit, longer idle timeout.
  maxRequestBodySize: 10 * 1024 * 1024, // 10 MB
  idleTimeout: 30, // seconds
  fetch: (request, server) => {
    // Bun performs upgrades from fetch(); Hono itself has no socket handler.
    // Ordinary /api/servers/* HTTP calls must still reach the Hono routes.
    if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      return upgradeServerSocket(request, server).then((upgraded) =>
        upgraded ? undefined : new Response('Not found', { status: 404 }),
      );
    }
    return app.fetch(request);
  },
  websocket: websocketHandlers,
});

const stopPlayerStatsJob = startPlayerStatsJob();
// Keep the served daemon binary in sync with the latest GitHub source.
const stopDaemonReleaseJob = startDaemonReleaseJob();

logger.info(`Airlink API v2 listening on ${server.url}`);
logger.info(
  `Mode: ${env.devMode ? 'dev' : 'production'} · DB: ${env.database.driver} · Sessions: ${env.session.driver}`,
);

// The admin-only factory reset code is printed here (CLI) and kept in memory only.
issueFactoryResetCode();

async function shutdown() {
  logger.info('API shutting down');
  stopPlayerStatsJob();
  stopDaemonReleaseJob();
  server.stop();
  await closeSessionStore();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

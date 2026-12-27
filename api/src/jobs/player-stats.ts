import { logger } from '../lib/logger';
import { collectPlayerStats } from '../modules/analytics/analytics.service';

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Samples Minecraft player counts on a timer (default 5 minutes). Set
 * PLAYER_STATS_INTERVAL_MS=0 to turn it off. Errors are logged, never thrown.
 */
export function startPlayerStatsJob(): () => void {
  const raw = Number(process.env.PLAYER_STATS_INTERVAL_MS ?? DEFAULT_INTERVAL_MS);
  const intervalMs = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_INTERVAL_MS;
  if (process.env.PLAYER_STATS_INTERVAL_MS === '0') {
    return () => {};
  }

  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const sample = await collectPlayerStats();
      if (sample.totalServers > 0) {
        logger.info(
          `Player stats sample: ${sample.totalPlayers}/${sample.maxPlayers} players on ${sample.onlineServers}/${sample.totalServers} servers`,
        );
      }
    } catch (error) {
      logger.warn('Player stats collection failed', error);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(run, intervalMs);
  // Do not keep the process alive only for the timer (tests, scripts).
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}

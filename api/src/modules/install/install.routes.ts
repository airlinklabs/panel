import { Hono } from 'hono';
import { requireAdmin } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';
import { DAEMON_ASSETS, findDaemonBinary, hostAsset } from './daemon-assets';
import { getDaemonReleaseInfo, syncDaemonRelease } from './daemon-release.service';

/**
 * Public helper endpoints for node installation.
 *
 * The panel serves the daemon binary it has on disk, so the setup commands
 * shown in Admin -> Nodes never depend on an external download. The daemon
 * release service clones/pulls https://github.com/airlinklabs/daemon, builds
 * the host binary and writes it to downloads/<asset>/airlinkd.
 */
export const installRoutes = new Hono<AppEnv>();

/** Admin: current daemon release status (build state, version, available binaries). */
installRoutes.get('/api/install/daemon/status', requireAdmin, (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ data: getDaemonReleaseInfo() });
});

/** Admin: pull the latest daemon source from GitHub and rebuild it now. */
installRoutes.post('/api/install/daemon/rebuild', requireAdmin, (c) => {
  const info = getDaemonReleaseInfo();
  if (info.building) {
    return c.json(
      { started: false, message: 'A daemon build is already running.', info },
      409,
    );
  }
  void syncDaemonRelease({ force: true }).catch(() => {});
  return c.json(
    { started: true, message: 'Pulling the latest daemon source and rebuilding it.', info: getDaemonReleaseInfo() },
    202,
  );
});

installRoutes.get('/api/install/daemon/:asset', (c) => {
  const asset = c.req.param('asset');
  const info = DAEMON_ASSETS[asset];
  if (!info) return c.json({ error: 'Unknown daemon asset', code: 'DAEMON_ASSET_UNKNOWN' }, 404);
  const found = findDaemonBinary(asset, info);
  if (!found) {
    const isHost = hostAsset() === asset;
    if (isHost) void syncDaemonRelease().catch(() => {});
    const release = getDaemonReleaseInfo();
    const inProgress = release.building || release.state === 'syncing' || release.state === 'building';
    const error = isHost
      ? inProgress
        ? `The panel is building the ${asset} daemon from the latest GitHub source. Try again in a few minutes.`
        : `The ${asset} daemon binary is not ready yet. ${release.message ?? 'The panel builds it automatically from GitHub.'}`
      : `No daemon binary for ${asset} on this panel. Only the panel host platform (${hostAsset() ?? 'unknown'}) can be built automatically; put the file in downloads/${asset}/${info.file}.`;
    return c.json(
      {
        error,
        code: isHost && inProgress ? 'DAEMON_BINARY_BUILDING' : 'DAEMON_BINARY_MISSING',
        release: {
          state: release.state,
          message: release.message,
          version: release.version,
          commit: release.commit,
        },
      },
      isHost && inProgress ? 503 : 404,
    );
  }
  return new Response(Bun.file(found.full) as unknown as BodyInit, {
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${info.file}"`,
      'X-Airlink-Filename': info.file,
      'Content-Length': String(found.size),
    },
  });
});

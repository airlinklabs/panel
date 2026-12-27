import { statSync } from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { AppEnv } from '../../types/app';

/**
 * Public helper endpoints for node installation.
 *
 * The panel serves the daemon binary it has on disk, so the setup commands
 * shown in Admin -> Nodes never depend on an external download. Lookup order
 * for a platform asset:
 *   1. panel-v2/downloads/<asset>/airlinkd[.exe]  (or airlinkd-<asset>[.exe])
 *   2. daemon-v2/target/release and target/debug  (only for the platform the
 *      panel host runs on, because those builds are for the host)
 */
export const installRoutes = new Hono<AppEnv>();

const PANEL_DIR = path.resolve(import.meta.dir, '../../../..'); // panel-v2
const REPO_DIR = path.resolve(PANEL_DIR, '..');

type AssetInfo = { file: string; platforms: string[]; arches: string[] };

const ASSETS: Record<string, AssetInfo> = {
  'windows-x86_64': { file: 'airlinkd.exe', platforms: ['win32'], arches: ['x64'] },
  'linux-x86_64': { file: 'airlinkd', platforms: ['linux'], arches: ['x64'] },
  'linux-aarch64': { file: 'airlinkd', platforms: ['linux'], arches: ['arm64'] },
  'macos-x86_64': { file: 'airlinkd', platforms: ['darwin'], arches: ['x64'] },
  'macos-aarch64': { file: 'airlinkd', platforms: ['darwin'], arches: ['arm64'] },
};

function findBinary(asset: string, info: AssetInfo): { full: string; size: number } | null {
  const ext = path.extname(info.file);
  const names = [info.file, `airlinkd-${asset}${ext}`];
  const dirs = [
    path.join(PANEL_DIR, 'downloads', asset),
    path.join(PANEL_DIR, 'downloads'),
  ];
  if (info.platforms.includes(process.platform) && info.arches.includes(process.arch)) {
    dirs.push(
      path.join(REPO_DIR, 'daemon-v2', 'target', 'release'),
      path.join(REPO_DIR, 'daemon-v2', 'target', 'debug'),
      path.join(PANEL_DIR, 'daemon-v2', 'target', 'release'),
      path.join(PANEL_DIR, 'daemon-v2', 'target', 'debug'),
    );
  }
  for (const dir of dirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        const stat = statSync(full);
        if (stat.isFile() && stat.size > 0) return { full, size: stat.size };
      } catch {
        // Try the next candidate.
      }
    }
  }
  return null;
}

installRoutes.get('/api/install/daemon/:asset', (c) => {
  const asset = c.req.param('asset');
  const info = ASSETS[asset];
  if (!info) return c.json({ error: 'Unknown daemon asset', code: 'DAEMON_ASSET_UNKNOWN' }, 404);
  const found = findBinary(asset, info);
  if (!found) {
    return c.json(
      {
        error:
          `No daemon binary for ${asset} on this panel. Build daemon-v2 on this machine ` +
          `(cargo build --release) or put the file in panel-v2/downloads/${asset}/${info.file}.`,
        code: 'DAEMON_BINARY_MISSING',
      },
      404,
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

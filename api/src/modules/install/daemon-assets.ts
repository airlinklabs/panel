import { statSync } from 'node:fs';
import path from 'node:path';

/** Panel root (panel-v2 in a checkout, airlink-panel in a fresh install). */
export const PANEL_DIR = path.resolve(import.meta.dir, '../../../..');
const REPO_DIR = path.resolve(PANEL_DIR, '..');

export type AssetInfo = { file: string; platforms: string[]; arches: string[] };

export const DAEMON_ASSETS: Record<string, AssetInfo> = {
  'windows-x86_64': { file: 'airlinkd.exe', platforms: ['win32'], arches: ['x64'] },
  'linux-x86_64': { file: 'airlinkd', platforms: ['linux'], arches: ['x64'] },
  'linux-aarch64': { file: 'airlinkd', platforms: ['linux'], arches: ['arm64'] },
  'macos-x86_64': { file: 'airlinkd', platforms: ['darwin'], arches: ['x64'] },
  'macos-aarch64': { file: 'airlinkd', platforms: ['darwin'], arches: ['arm64'] },
};

/** Asset name for the platform this panel host runs on, or null if unsupported. */
export function hostAsset(): string | null {
  for (const [asset, info] of Object.entries(DAEMON_ASSETS)) {
    if (info.platforms.includes(process.platform) && info.arches.includes(process.arch)) return asset;
  }
  return null;
}

/**
 * Lookup order for a platform asset:
 *   1. panel/downloads/<asset>/airlinkd[.exe]  (or airlinkd-<asset>[.exe])
 *   2. panel/downloads/airlinkd[.exe]
 *   3. daemon-v2/target/release|debug and daemon-src/target/release (host only)
 */
export function findDaemonBinary(
  asset: string,
  info: AssetInfo | undefined = DAEMON_ASSETS[asset],
): { full: string; size: number } | null {
  if (!info) return null;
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
      path.join(PANEL_DIR, 'daemon-src', 'target', 'release'),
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

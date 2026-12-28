/**
 * Daemon release manager.
 *
 * The panel owns a managed clone of the daemon repository on disk
 * (`<panel>/daemon-src`). It pulls the newest source from GitHub, builds the
 * host binary with Cargo and publishes it to `<panel>/downloads/<asset>/` so
 * `/install/daemon/<asset>` always serves the newest build. The job runs on
 * API start, on a timer, and on demand from the admin panel.
 */
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { logger } from '../../lib/logger';
import { DAEMON_ASSETS, PANEL_DIR, findDaemonBinary, hostAsset } from './daemon-assets';

const DOWNLOADS_DIR = path.join(PANEL_DIR, 'downloads');
const LOGS_DIR = path.join(PANEL_DIR, 'logs');
const STATUS_FILE = path.join(LOGS_DIR, 'daemon-release.json');
const LOG_FILE = path.join(LOGS_DIR, 'daemon-release.log');

const SOURCE_DIR = process.env.AIRLINK_DAEMON_SOURCE?.trim() || path.join(PANEL_DIR, 'daemon-src');
const REPO_URL = process.env.AIRLINK_DAEMON_REPO?.trim() || 'https://github.com/airlinklabs/daemon.git';
const BRANCH = process.env.AIRLINK_DAEMON_BRANCH?.trim() || 'main';
const AUTO = process.env.AIRLINK_DAEMON_AUTO !== '0';
const BUILD_TIMEOUT_MS = 20 * 60 * 1000;

export type DaemonReleaseState = 'idle' | 'syncing' | 'building' | 'ready' | 'error';

export type DaemonReleaseStatus = {
  state: DaemonReleaseState;
  message: string | null;
  version: string | null;
  commit: string | null;
  asset: string | null;
  builtAt: string | null;
  checkedAt: string | null;
  updatedAt: string;
  repo: string;
  branch: string;
  sourceDir: string;
  log: string[];
};

export type DaemonReleaseInfo = DaemonReleaseStatus & {
  building: boolean;
  hostAsset: string | null;
  versionLabel: string | null;
  assets: Array<{ asset: string; available: boolean; size: number | null }>;
};

function defaultStatus(): DaemonReleaseStatus {
  return {
    state: 'idle',
    message: null,
    version: null,
    commit: null,
    asset: null,
    builtAt: null,
    checkedAt: null,
    updatedAt: new Date().toISOString(),
    repo: REPO_URL,
    branch: BRANCH,
    sourceDir: SOURCE_DIR,
    log: [],
  };
}

function loadStatus(): DaemonReleaseStatus {
  const base = defaultStatus();
  try {
    const parsed = JSON.parse(readFileSync(STATUS_FILE, 'utf8')) as Partial<DaemonReleaseStatus>;
    const merged: DaemonReleaseStatus = { ...base, ...parsed };
    merged.repo = REPO_URL;
    merged.branch = BRANCH;
    merged.sourceDir = SOURCE_DIR;
    if (!Array.isArray(merged.log)) merged.log = [];
    // A build cannot survive an API restart; stop showing a stale "building" state.
    if (merged.state === 'syncing' || merged.state === 'building') {
      merged.state = 'idle';
      merged.message = 'The previous daemon build was interrupted.';
    }
    return merged;
  } catch {
    return base;
  }
}

let status: DaemonReleaseStatus = loadStatus();
let building = false;

function saveStatus(): void {
  status = { ...status, updatedAt: new Date().toISOString() };
  try {
    mkdirSync(LOGS_DIR, { recursive: true });
    writeFileSync(STATUS_FILE, JSON.stringify({ ...status, log: status.log.slice(-25) }, null, 2));
  } catch {
    // Status persistence is best-effort.
  }
}

export function getDaemonReleaseInfo(): DaemonReleaseInfo {
  const versionLabel = status.version
    ? `v${status.version}${status.commit ? ` (${status.commit})` : ''}`
    : null;
  const assets = Object.keys(DAEMON_ASSETS).map((asset) => {
    const found = findDaemonBinary(asset);
    return { asset, available: Boolean(found), size: found?.size ?? null };
  });
  return {
    ...status,
    log: status.log.slice(-25),
    building: building || status.state === 'syncing' || status.state === 'building',
    hostAsset: hostAsset(),
    versionLabel,
    assets,
  };
}

async function run(
  cmd: string[],
  options: { cwd?: string; timeoutMs?: number; env?: Record<string, string | undefined> } = {},
): Promise<{ code: number; output: string; timedOut: boolean }> {
  const proc = Bun.spawn(cmd, {
    cwd: options.cwd ?? PANEL_DIR,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      CARGO_TERM_COLOR: 'never',
      ...options.env,
    },
  });
  let timedOut = false;
  const timer = options.timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        try {
          proc.kill();
        } catch {
          // Already exited.
        }
      }, options.timeoutMs)
    : null;
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  if (timer) clearTimeout(timer);
  const output = `${stdout}\n${stderr}`.trim();
  if (output) {
    try {
      mkdirSync(LOGS_DIR, { recursive: true });
      appendFileSync(LOG_FILE, `[${new Date().toISOString()}] $ ${cmd.join(' ')}\n${output}\n`);
    } catch {
      // Logging is best-effort.
    }
  }
  return { code: timedOut ? 1 : code, output, timedOut };
}

function lastLines(text: string, count: number): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.slice(-count).join(' | ').slice(-900);
}

function readVersion(): string | null {
  try {
    const toml = readFileSync(path.join(SOURCE_DIR, 'Cargo.toml'), 'utf8');
    const match = toml.match(/^\s*version\s*=\s*"([^"]+)"/m);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function homeDir(): string {
  return process.env.HOME || process.env.USERPROFILE || os.homedir();
}

function cargoBin(): string | null {
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(homeDir(), '.cargo', 'bin', exe);
  if (existsSync(local)) return local;
  return Bun.which('cargo') ?? null;
}

function toolEnv(): Record<string, string | undefined> {
  const bin = path.join(homeDir(), '.cargo', 'bin');
  return {
    HOME: homeDir(),
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
  };
}

async function ensureToolchain(logStep: (message: string) => void): Promise<string> {
  let cargo = cargoBin();
  if (!cargo) {
    if (process.platform === 'win32') {
      throw new Error(
        'Rust (cargo) is not installed on the panel host. Install Rust from https://rustup.rs, then click "Pull latest & build".',
      );
    }
    logStep('Installing the Rust toolchain with rustup (first build only, this takes a few minutes)...');
    const install = await run(
      [
        'sh',
        '-c',
        'if command -v curl >/dev/null 2>&1; then curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs; else wget -qO- https://sh.rustup.rs; fi | sh -s -- -y --profile minimal',
      ],
      { cwd: homeDir(), timeoutMs: 10 * 60 * 1000, env: { HOME: homeDir() } },
    );
    cargo = cargoBin();
    if (!cargo) {
      throw new Error(
        `Could not install Rust automatically. ${lastLines(install.output, 3)} Install Rust from https://rustup.rs and rebuild.`,
      );
    }
  }

  if (process.platform === 'linux') {
    const hasCC = () => Boolean(Bun.which('cc') || Bun.which('gcc') || Bun.which('clang'));
    if (!hasCC()) {
      logStep('Installing C build tools (gcc/make) needed to compile the daemon...');
      const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
      if (uid === 0) {
        if (Bun.which('apt-get')) {
          await run(['apt-get', 'update', '-qq'], { timeoutMs: 4 * 60 * 1000 });
          await run(['apt-get', 'install', '-y', '-qq', 'build-essential'], { timeoutMs: 10 * 60 * 1000 });
        } else if (Bun.which('apk')) {
          await run(['apk', 'add', '--no-cache', 'build-base'], { timeoutMs: 5 * 60 * 1000 });
        } else if (Bun.which('dnf')) {
          await run(['dnf', 'install', '-y', 'gcc', 'gcc-c++', 'make'], { timeoutMs: 10 * 60 * 1000 });
        }
      }
      if (!hasCC()) {
        throw new Error(
          'A C compiler (gcc/cc) is required to build the daemon. Install build-essential (Debian/Ubuntu) or gcc, then rebuild.',
        );
      }
    }
  }

  return cargo;
}

/**
 * Clone or pull the newest daemon source from GitHub and build the binary for
 * the panel host platform. Serialized: concurrent callers get the current
 * status instead of starting a second build.
 */
export async function syncDaemonRelease(options: { force?: boolean } = {}): Promise<DaemonReleaseInfo> {
  if (building) return getDaemonReleaseInfo();
  building = true;
  const stepLog: string[] = [];
  const logStep = (message: string) => {
    stepLog.push(message);
    status = { ...status, log: stepLog.slice(-25) };
    saveStatus();
  };

  try {
    status = {
      ...status,
      state: 'syncing',
      message: 'Pulling the latest daemon source from GitHub...',
      checkedAt: new Date().toISOString(),
      log: [],
    };
    saveStatus();

    const git = Bun.which('git');
    if (!git) throw new Error('git is required to fetch the daemon source. Install git and rebuild.');

    if (!existsSync(path.join(SOURCE_DIR, '.git'))) {
      if (existsSync(SOURCE_DIR)) {
        throw new Error(
          `The daemon source folder ${SOURCE_DIR} exists but is not a git checkout. Remove it or set AIRLINK_DAEMON_SOURCE.`,
        );
      }
      logStep(`Cloning ${REPO_URL} (${BRANCH})...`);
      mkdirSync(path.dirname(SOURCE_DIR), { recursive: true });
      const clone = await run([git, 'clone', '--depth', '1', '--branch', BRANCH, REPO_URL, SOURCE_DIR], {
        timeoutMs: 5 * 60 * 1000,
      });
      if (clone.timedOut) throw new Error('Cloning the daemon repository timed out.');
      if (clone.code !== 0) throw new Error(`Could not clone the daemon repository. ${lastLines(clone.output, 3)}`);
    } else {
      logStep(`Pulling the latest daemon source (${BRANCH})...`);
      const fetch = await run([git, '-C', SOURCE_DIR, 'fetch', '--depth', '1', 'origin', BRANCH], {
        timeoutMs: 3 * 60 * 1000,
      });
      if (fetch.timedOut) throw new Error('Pulling the daemon repository timed out.');
      if (fetch.code !== 0) throw new Error(`Could not pull the daemon repository. ${lastLines(fetch.output, 3)}`);
      const reset = await run([git, '-C', SOURCE_DIR, 'reset', '--hard', `origin/${BRANCH}`], {
        timeoutMs: 60 * 1000,
      });
      if (reset.code !== 0) throw new Error(`Could not update the daemon source. ${lastLines(reset.output, 3)}`);
    }

    const commitRes = await run([git, '-C', SOURCE_DIR, 'rev-parse', '--short', 'HEAD'], { timeoutMs: 15_000 });
    const commit = commitRes.code === 0 ? commitRes.output.trim() : null;
    const version = readVersion();
    const asset = hostAsset();
    if (!asset) throw new Error(`This panel host (${process.platform}/${process.arch}) cannot build the daemon automatically.`);
    const label = `v${version ?? '?'}${commit ? ` (${commit})` : ''}`;
    const existing = findDaemonBinary(asset);
    const isCurrent = Boolean(
      existing && status.builtAt && status.commit === commit && status.version === version && status.asset === asset,
    );

    if (isCurrent && !options.force) {
      status = {
        ...status,
        state: 'ready',
        message: `Daemon ${label} is up to date for ${asset}.`,
        commit,
        version,
        asset,
        checkedAt: new Date().toISOString(),
        log: stepLog.slice(-25),
      };
      saveStatus();
      return getDaemonReleaseInfo();
    }

    status = {
      ...status,
      state: 'building',
      message: `Building daemon ${label} for ${asset}...`,
      commit,
      version,
      asset,
      log: stepLog.slice(-25),
    };
    saveStatus();

    const cargo = await ensureToolchain(logStep);
    logStep(`Building with cargo (${SOURCE_DIR})...`);
    const build = await run([cargo, 'build', '--release', '--locked'], {
      cwd: SOURCE_DIR,
      timeoutMs: BUILD_TIMEOUT_MS,
      env: toolEnv(),
    });
    if (build.timedOut) throw new Error('Building the daemon timed out after 20 minutes.');
    if (build.code !== 0) throw new Error(`cargo build failed. ${lastLines(build.output, 5)}`);

    const builtName = DAEMON_ASSETS[asset].file;
    const builtPath = path.join(SOURCE_DIR, 'target', 'release', builtName);
    if (!existsSync(builtPath)) throw new Error(`The daemon build did not produce ${builtName}.`);

    const destDir = path.join(DOWNLOADS_DIR, asset);
    mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, builtName);
    const tmp = `${dest}.tmp-${process.pid}`;
    copyFileSync(builtPath, tmp);
    if (process.platform !== 'win32') chmodSync(tmp, 0o755);
    renameSync(tmp, dest);

    const now = new Date().toISOString();
    status = {
      ...status,
      state: 'ready',
      message: `Daemon ${label} is ready for ${asset}.`,
      commit,
      version,
      asset,
      builtAt: now,
      checkedAt: now,
      log: stepLog.slice(-25),
    };
    saveStatus();
    logger.info(`Daemon release ready: ${label} for ${asset}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('Daemon release build failed', error);
    status = {
      ...status,
      state: 'error',
      message,
      checkedAt: new Date().toISOString(),
      log: [...stepLog, message].slice(-25),
    };
    saveStatus();
  } finally {
    building = false;
  }
  return getDaemonReleaseInfo();
}

/**
 * Keeps the daemon binary in sync with GitHub: runs shortly after API start,
 * then on an interval (default 30 minutes). Set AIRLINK_DAEMON_INTERVAL_MS=0
 * to disable the timer, or AIRLINK_DAEMON_AUTO=0 to disable all auto builds.
 */
export function startDaemonReleaseJob(): () => void {
  if (!AUTO) return () => {};
  const rawInterval = Number(process.env.AIRLINK_DAEMON_INTERVAL_MS ?? 30 * 60 * 1000);
  const intervalMs = Number.isFinite(rawInterval) && rawInterval >= 0 ? rawInterval : 30 * 60 * 1000;
  let stopped = false;
  const trigger = () => {
    if (stopped) return;
    void syncDaemonRelease().catch((error) => logger.warn('Daemon release sync failed', error));
  };
  const startDelay = setTimeout(trigger, 2000);
  (startDelay as { unref?: () => void }).unref?.();
  const timer = intervalMs > 0 ? setInterval(trigger, intervalMs) : null;
  if (timer) (timer as { unref?: () => void }).unref?.();
  return () => {
    stopped = true;
    clearTimeout(startDelay);
    if (timer) clearInterval(timer);
  };
}

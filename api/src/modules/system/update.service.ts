/**
 * Panel self-update: checks the git checkout against GitHub and starts a
 * detached helper that pulls, installs and restarts the panel processes.
 */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { AppError } from '../../lib/errors';

export type UpdateParts = { api: boolean; frontend: boolean; other: boolean };

export type LastUpdate = {
  state: 'running' | 'done' | 'error';
  message: string;
  at: string;
};

export type PanelUpdateInfo = {
  checkout: boolean;
  branch: string | null;
  current: string | null;
  latest: string | null;
  behind: number;
  commits: string[];
  parts: UpdateParts;
  updateAvailable: boolean;
  updating: boolean;
  lastUpdate: LastUpdate | null;
  error: string | null;
};

const CACHE_MS = 60_000;
const updatingLock = { until: 0, startedAt: 0 };
let cache: { at: number; value: PanelUpdateInfo } | null = null;

function repoRoot(): string {
  return path.resolve(import.meta.dir, '../../../..');
}

function statusFile(): string {
  return path.join(repoRoot(), 'logs', 'update-status.json');
}

async function run(
  cmd: string[],
  options: { cwd?: string; timeoutMs?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }> {
  const proc = Bun.spawn(cmd, {
    cwd: options.cwd ?? repoRoot(),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  let timedOut = false;
  const timer = options.timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        proc.kill();
      }, options.timeoutMs)
    : null;
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  if (timer) clearTimeout(timer);
  return { code, stdout: stdout.trim(), stderr: stderr.trim(), timedOut };
}

function readLastUpdate(): LastUpdate | null {
  const file = statusFile();
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<LastUpdate>;
    if (
      parsed &&
      (parsed.state === 'running' || parsed.state === 'done' || parsed.state === 'error') &&
      typeof parsed.message === 'string' &&
      typeof parsed.at === 'string'
    ) {
      return { state: parsed.state, message: parsed.message, at: parsed.at };
    }
  } catch {
    // Ignore a corrupted status file.
  }
  return null;
}

function isUpdating(last: LastUpdate | null): boolean {
  // A final status (done or error) written after the update started ends the
  // lock at once, so the UI never stays on "Updating panel".
  if (last && last.state !== 'running') {
    const at = Date.parse(last.at);
    if (Number.isFinite(at) && at >= updatingLock.startedAt - 2000) return false;
  }
  if (Date.now() < updatingLock.until) return true;
  if (!last || last.state !== 'running') return false;
  const at = Date.parse(last.at);
  return Number.isFinite(at) && Date.now() - at < 10 * 60 * 1000;
}

function emptyInfo(error: string | null, checkout = false): PanelUpdateInfo {
  const lastUpdate = readLastUpdate();
  return {
    checkout,
    branch: null,
    current: null,
    latest: null,
    behind: 0,
    commits: [],
    parts: { api: false, frontend: false, other: false },
    updateAvailable: false,
    updating: isUpdating(lastUpdate),
    lastUpdate,
    error,
  };
}

/** Compares the local checkout with origin/<branch> and lists new commits. */
export async function getUpdateInfo(force = false): Promise<PanelUpdateInfo> {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) {
    const lastUpdate = readLastUpdate();
    return { ...cache.value, updating: isUpdating(lastUpdate), lastUpdate };
  }
  const root = repoRoot();
  if (!existsSync(path.join(root, '.git'))) {
    return emptyInfo('This panel is not a git checkout, so it cannot check for updates.');
  }

  const branchResult = await run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 5000 });
  let branch = branchResult.code === 0 ? branchResult.stdout : 'main';
  if (!branch || branch === 'HEAD') branch = 'main';

  // Read the local commit id first, so the overview can still show it when
  // GitHub cannot be reached.
  const localResult = await run(['git', 'rev-parse', '--short', 'HEAD'], { timeoutMs: 5000 });
  const localShort = localResult.code === 0 && localResult.stdout ? localResult.stdout : null;

  const fetchResult = await run(['git', 'fetch', '--quiet', 'origin', branch], { timeoutMs: 15000 });
  if (fetchResult.code !== 0) {
    const info = emptyInfo(
      fetchResult.timedOut
        ? 'Could not reach GitHub (the check timed out).'
        : `Could not reach GitHub. ${fetchResult.stderr || ''}`.trim(),
      true,
    );
    return { ...info, branch, current: localShort };
  }

  const [currentResult, latestResult, behindResult, commitsResult, filesResult] = await Promise.all([
    run(['git', 'rev-parse', '--short', 'HEAD']),
    run(['git', 'rev-parse', '--short', `origin/${branch}`]),
    run(['git', 'rev-list', '--count', `HEAD..origin/${branch}`]),
    run(['git', 'log', '--oneline', '-n', '8', `HEAD..origin/${branch}`]),
    run(['git', 'diff', '--name-only', `HEAD..origin/${branch}`]),
  ]);

  const behind = Number(behindResult.stdout) || 0;
  const files = filesResult.stdout ? filesResult.stdout.split(/\r?\n/).filter(Boolean) : [];
  const parts: UpdateParts = {
    api: files.some((file) => file.startsWith('api/')),
    frontend: files.some((file) => file.startsWith('frontend/')),
    other: files.some((file) => !file.startsWith('api/') && !file.startsWith('frontend/')),
  };
  const lastUpdate = readLastUpdate();
  const info: PanelUpdateInfo = {
    checkout: true,
    branch,
    current: currentResult.stdout || null,
    latest: latestResult.stdout || null,
    behind,
    commits: commitsResult.stdout ? commitsResult.stdout.split(/\r?\n/).filter(Boolean) : [],
    parts,
    updateAvailable: behind > 0,
    updating: isUpdating(lastUpdate),
    lastUpdate,
    error: null,
  };
  cache = { at: Date.now(), value: info };
  return info;
}

/**
 * Starts the detached update helper and returns at once. The helper pulls the
 * latest commit, installs dependencies, updates the database and restarts the
 * API and frontend when they were started by the installer.
 */
export async function startUpdate(): Promise<{ started: boolean; message: string }> {
  const lastUpdate = readLastUpdate();
  if (isUpdating(lastUpdate)) {
    throw new AppError(409, 'UPDATE_IN_PROGRESS', 'An update is already running.');
  }
  const root = repoRoot();
  if (!existsSync(path.join(root, '.git'))) {
    throw new AppError(400, 'NOT_A_GIT_CHECKOUT', 'This panel is not a git checkout, so it cannot update itself.');
  }

  const helper = path.join(root, 'scripts', 'panel-update.ts');
  if (!existsSync(helper)) {
    throw new AppError(500, 'UPDATE_HELPER_MISSING', 'The update helper script is missing.');
  }

  const child = spawn(process.execPath, [helper, root], {
    cwd: root,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  child.unref();

  updatingLock.startedAt = Date.now();
  updatingLock.until = Date.now() + 120_000;
  cache = null;
  return { started: true, message: 'Update started. The panel will restart when it is done.' };
}

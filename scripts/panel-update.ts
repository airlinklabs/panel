/**
 * Panel self-update helper. Started in a detached process by
 * POST /api/system/update. It pulls the latest commit, installs dependencies,
 * updates the database and restarts the API and frontend processes.
 *
 * Progress and the final result are written to logs/update.log and
 * logs/update-status.json.
 */
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.argv[2] || join(import.meta.dir, '..');
const LOGS = join(ROOT, 'logs');
mkdirSync(LOGS, { recursive: true });
const LOG_FILE = join(LOGS, 'update.log');
const STATUS_FILE = join(LOGS, 'update-status.json');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(message: string): void {
  const line = `[${new Date().toISOString()}] ${message}`;
  appendFileSync(LOG_FILE, line + '\n');
  console.log(line);
}

function writeStatus(state: 'running' | 'done' | 'error', message: string): void {
  writeFileSync(STATUS_FILE, JSON.stringify({ state, message, at: new Date().toISOString() }, null, 2));
}

async function run(cmd: string[], cwd: string, timeoutMs = 180_000): Promise<{ code: number; output: string }> {
  log(`$ ${cmd.join(' ')}  (in ${cwd})`);
  const proc = Bun.spawn(cmd, {
    cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  const output = `${stdout}\n${stderr}`.trim();
  if (output) log(output);
  if (timedOut) log(`Command timed out after ${timeoutMs}ms`);
  return { code: timedOut ? 1 : code, output };
}

function readDriver(): string {
  const envFile = join(ROOT, 'api', '.env');
  if (!existsSync(envFile)) return 'sqlite';
  try {
    const match = readFileSync(envFile, 'utf8').match(/^\s*DATABASE_DRIVER\s*=\s*"?([a-z]+)"?\s*$/m);
    return match ? match[1].toLowerCase() : 'sqlite';
  } catch {
    return 'sqlite';
  }
}

function readPids(): { api: number | null; frontend: number | null; file: 'split' | 'panel' | 'none' } {
  const apiFile = join(LOGS, 'api.pid');
  const frontFile = join(LOGS, 'frontend.pid');
  if (existsSync(apiFile) || existsSync(frontFile)) {
    const read = (file: string) => {
      if (!existsSync(file)) return null;
      const n = Number(readFileSync(file, 'utf8').trim());
      return Number.isInteger(n) && n > 0 ? n : null;
    };
    return { api: read(apiFile), frontend: read(frontFile), file: 'split' };
  }
  const panelFile = join(LOGS, 'panel.pids');
  if (existsSync(panelFile)) {
    const lines = readFileSync(panelFile, 'utf8')
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    return { api: lines[0] ?? null, frontend: lines[1] ?? null, file: 'panel' };
  }
  return { api: null, frontend: null, file: 'none' };
}

function killPid(pid: number | null): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
      log(`Stopped process ${pid}`);
    } catch {
      // Already stopped.
    }
    return;
  }
  // Stop children first so a `bun run` wrapper cannot leave the server alive.
  try {
    execFileSync('pkill', ['-TERM', '-P', String(pid)], { stdio: 'ignore' });
  } catch {
    // pkill missing or no children.
  }
  try {
    process.kill(pid, 'SIGTERM');
    log(`Stopped process ${pid}`);
  } catch {
    // Already stopped.
  }
}

/**
 * The API process carries api/.env values (for example PORT=3001) in its
 * environment. Remove keys that belong to the target service's own .env so
 * Bun loads that file instead. Without this the frontend inherits PORT=3001
 * and cannot bind its port.
 */
function envForService(name: 'api' | 'frontend'): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const envFile = join(ROOT, name, '.env');
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
      if (match) delete env[match[1]];
    }
  }
  if (name === 'frontend') {
    delete env.PORT;
    if (!existsSync(envFile)) delete env.API_BASE_URL;
  }
  return env;
}

function writePidFiles(apiPid: number, frontPid: number): void {
  writeFileSync(join(LOGS, 'api.pid'), String(apiPid));
  writeFileSync(join(LOGS, 'frontend.pid'), String(frontPid));
  writeFileSync(join(LOGS, 'panel.pids'), `${apiPid}\n${frontPid}\n`);
}

function startProcess(name: 'api' | 'frontend', cwd: string): number {
  const out = openSync(join(LOGS, `${name}.log`), 'a');
  const child = spawn(process.execPath, ['run', 'start'], {
    cwd,
    detached: true,
    stdio: ['ignore', out, out],
    env: envForService(name),
    windowsHide: true,
  });
  child.unref();
  log(`Started ${name} (pid ${child.pid})`);
  return child.pid ?? 0;
}

async function main(): Promise<void> {
  // Let the HTTP response of the update request finish before touching processes.
  await sleep(1500);
  writeStatus('running', 'Pulling the latest changes from GitHub...');
  log('Panel update started');

  const branchResult = await run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], ROOT, 10_000);
  let branch = branchResult.code === 0 ? branchResult.output.split(/\r?\n/).pop()?.trim() || 'main' : 'main';
  if (!branch || branch === 'HEAD') branch = 'main';

  const beforeResult = await run(['git', 'rev-parse', 'HEAD'], ROOT, 10_000);
  const before = beforeResult.code === 0 ? beforeResult.output.trim() : '';

  let pull = await run(['git', 'pull', '--ff-only', 'origin', branch], ROOT, 120_000);
  if (pull.code !== 0) {
    // A rewritten upstream history (force push or rebase) cannot fast-forward.
    // When the checkout has no local edits, move it to the fetched commit.
    const dirtyResult = await run(['git', 'status', '--porcelain', '--untracked-files=no'], ROOT, 10_000);
    const dirty = dirtyResult.code === 0 && dirtyResult.output.trim().length > 0;
    if (dirty) {
      writeStatus('error', 'Could not update: this checkout has local file changes. Commit or remove them, then try again.');
      log('Update failed: local tracked files are modified');
      process.exit(1);
    }
    log('Fast-forward failed; trying a hard reset to origin/' + branch);
    const fetch = await run(['git', 'fetch', 'origin', branch], ROOT, 120_000);
    if (fetch.code === 0) {
      pull = await run(['git', 'reset', '--hard', 'FETCH_HEAD'], ROOT, 60_000);
    } else {
      pull = fetch;
    }
    if (pull.code !== 0) {
      writeStatus('error', 'Could not pull the latest changes. Check logs/update.log or your network connection.');
      log('Update failed: git pull and reset did not succeed');
      process.exit(1);
    }
  }

  const afterResult = await run(['git', 'rev-parse', 'HEAD'], ROOT, 10_000);
  const after = afterResult.code === 0 ? afterResult.output.trim() : '';
  if (before && after && before === after) {
    writeStatus('done', 'Already up to date.');
    log('Already up to date');
    process.exit(0);
  }

  const diff = await run(['git', 'diff', '--name-only', `${before}..HEAD`], ROOT, 10_000);
  const changed = diff.output.split(/\r?\n/).filter(Boolean);
  const apiChanged = changed.some((file) => file.startsWith('api/'));
  const frontChanged = changed.some((file) => file.startsWith('frontend/'));
  const apiDeps = changed.some((file) => file === 'api/package.json' || file === 'api/bun.lock');
  const frontDeps = changed.some((file) => file === 'frontend/package.json' || file === 'frontend/bun.lock');
  const schemaChanged = changed.some((file) => file.startsWith('api/prisma/'));

  if (apiDeps || apiChanged) {
    writeStatus('running', 'Installing API dependencies...');
    const install = await run(['bun', 'install', '--frozen-lockfile'], join(ROOT, 'api'), 300_000);
    if (install.code !== 0) {
      writeStatus('error', 'API dependency install failed. Check logs/update.log.');
      process.exit(1);
    }
  }
  if (frontDeps || frontChanged) {
    writeStatus('running', 'Installing frontend dependencies...');
    const install = await run(['bun', 'install', '--frozen-lockfile'], join(ROOT, 'frontend'), 300_000);
    if (install.code !== 0) {
      writeStatus('error', 'Frontend dependency install failed. Check logs/update.log.');
      process.exit(1);
    }
  }

  if (schemaChanged) {
    const apiDir = join(ROOT, 'api');
    writeStatus('running', 'Updating the database...');
    const generate = await run(['bun', 'run', 'db:generate'], apiDir, 180_000);
    if (generate.code !== 0) {
      writeStatus('error', 'Prisma client generation failed. Check logs/update.log.');
      process.exit(1);
    }
    const driver = readDriver();
    const dbCmd = driver === 'sqlite'
      ? ['bun', 'run', 'db:push', '--skip-generate']
      : ['bun', 'run', 'db:migrate'];
    const db = await run(dbCmd, apiDir, 180_000);
    if (db.code !== 0) {
      writeStatus('error', 'Database update failed. Check logs/update.log.');
      process.exit(1);
    }
  }

  const pids = readPids();
  if (pids.file === 'none' || (!pids.api && !pids.frontend)) {
    writeStatus('done', 'Panel updated. Restart the API and frontend to apply the update.');
    log('No managed API/frontend processes found; dev/watch mode reloads automatically.');
    process.exit(0);
  }

  writeStatus('running', 'Restarting the API and frontend...');
  killPid(pids.api);
  killPid(pids.frontend);
  await sleep(1500);

  const apiPid = pids.api ? startProcess('api', join(ROOT, 'api')) : pids.api ?? 0;
  const frontPid = pids.frontend ? startProcess('frontend', join(ROOT, 'frontend')) : pids.frontend ?? 0;
  if (apiPid || frontPid) writePidFiles(apiPid || pids.api || 0, frontPid || pids.frontend || 0);

  writeStatus('done', 'Panel updated and restarted.');
  log('Panel update finished');
  process.exit(0);
}

main().catch((error) => {
  log(`Update crashed: ${error instanceof Error ? error.message : String(error)}`);
  writeStatus('error', 'The update failed. Check logs/update.log.');
  process.exit(1);
});

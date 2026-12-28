/**
 * Restarts one panel service (api or frontend) in a detached helper process.
 * Started by POST /api/system/restart. It waits for the HTTP response to
 * finish, stops the recorded process, starts it again with `bun src/index.ts`
 * and updates logs/*.pid. Output goes to logs/restart.log.
 */
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.argv[2] || join(import.meta.dir, '..');
const TARGET = process.argv[3];
if (TARGET !== 'api' && TARGET !== 'frontend') {
  console.error('Usage: bun scripts/panel-restart.ts <panel-root> <api|frontend>');
  process.exit(1);
}

const LOGS = join(ROOT, 'logs');
mkdirSync(LOGS, { recursive: true });
const LOG_FILE = join(LOGS, 'restart.log');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(message: string): void {
  const line = `[${new Date().toISOString()}] ${message}`;
  try {
    appendFileSync(LOG_FILE, line + '\n');
  } catch {
    // Best effort.
  }
  console.log(line);
}

function readPidFile(file: string): number | null {
  if (!existsSync(file)) return null;
  const value = Number(readFileSync(file, 'utf8').trim());
  return Number.isInteger(value) && value > 0 ? value : null;
}

function readPids(): { api: number | null; frontend: number | null } {
  const apiFile = join(LOGS, 'api.pid');
  const frontFile = join(LOGS, 'frontend.pid');
  if (existsSync(apiFile) || existsSync(frontFile)) {
    return { api: readPidFile(apiFile), frontend: readPidFile(frontFile) };
  }
  const panelFile = join(LOGS, 'panel.pids');
  if (existsSync(panelFile)) {
    const lines = readFileSync(panelFile, 'utf8')
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    return { api: lines[0] ?? null, frontend: lines[1] ?? null };
  }
  return { api: null, frontend: null };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function signalProcess(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
  if (process.platform === 'win32') {
    // Kill the whole process tree so a `bun run` wrapper cannot leave a child behind.
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      // Already gone or taskkill is unavailable.
    }
    return;
  }
  // Best effort: stop children first (for example a process started through `bun run`).
  try {
    execFileSync('pkill', [`-${signal === 'SIGKILL' ? 'KILL' : 'TERM'}`, '-P', String(pid)], { stdio: 'ignore' });
  } catch {
    // pkill missing or no children.
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone.
  }
}

function writePids(apiPid: number | null, frontPid: number | null): void {
  if (apiPid) writeFileSync(join(LOGS, 'api.pid'), String(apiPid));
  if (frontPid) writeFileSync(join(LOGS, 'frontend.pid'), String(frontPid));
  if (apiPid && frontPid) {
    writeFileSync(join(LOGS, 'panel.pids'), `${apiPid}\n${frontPid}\n`);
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

function startProcess(name: 'api' | 'frontend'): number {
  const out = openSync(join(LOGS, `${name}.log`), 'a');
  const child = spawn(process.execPath, ['src/index.ts'], {
    cwd: join(ROOT, name),
    detached: true,
    stdio: ['ignore', out, out],
    env: envForService(name),
    windowsHide: true,
  });
  child.unref();
  const pid = child.pid ?? 0;
  log(`Started ${name} (pid ${pid})`);
  return pid;
}

async function main(): Promise<void> {
  // Let the HTTP response of the restart request reach the browser first.
  await sleep(1800);
  const pids = readPids();
  const pid = TARGET === 'api' ? pids.api : pids.frontend;
  if (!pid) {
    log(`No pid recorded for ${TARGET}; nothing to restart`);
    process.exit(1);
  }
  log(`Restarting ${TARGET} (pid ${pid})`);
  signalProcess(pid, 'SIGTERM');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && isAlive(pid)) await sleep(100);
  if (isAlive(pid)) {
    log(`${TARGET} (pid ${pid}) did not stop; forcing stop`);
    signalProcess(pid, 'SIGKILL');
    await sleep(400);
  }
  const newPid = startProcess(TARGET);
  writePids(
    TARGET === 'api' ? newPid : pids.api,
    TARGET === 'frontend' ? newPid : pids.frontend,
  );
  log(`Restarted ${TARGET} with pid ${newPid}`);
  process.exit(0);
}

main().catch((error: unknown) => {
  log(`Restart crashed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

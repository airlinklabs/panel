/**
 * Restarts the panel API or frontend process that the panel installer or
 * panel update started (recorded in logs/api.pid, logs/frontend.pid or
 * logs/panel.pids). A detached helper does the stop and start so the HTTP
 * response can finish first.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { AppError } from '../../lib/errors';

export type PanelService = 'api' | 'frontend';

export type RestartResult = {
  started: boolean;
  service: PanelService;
  pid: number;
  message: string;
};

function panelRoot(): string {
  return path.resolve(import.meta.dir, '../../../..');
}

function readPidFile(file: string): number | null {
  if (!existsSync(file)) return null;
  const value = Number(readFileSync(file, 'utf8').trim());
  return Number.isInteger(value) && value > 0 ? value : null;
}

function readPids(root: string): { api: number | null; frontend: number | null } {
  const logs = path.join(root, 'logs');
  const apiFile = path.join(logs, 'api.pid');
  const frontFile = path.join(logs, 'frontend.pid');
  if (existsSync(apiFile) || existsSync(frontFile)) {
    return { api: readPidFile(apiFile), frontend: readPidFile(frontFile) };
  }
  const panelFile = path.join(logs, 'panel.pids');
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

/** Starts the restart helper for the selected service. Returns at once. */
export async function restartPanelService(service: unknown): Promise<RestartResult> {
  if (service !== 'api' && service !== 'frontend') {
    throw new AppError(400, 'INVALID_SERVICE', 'Service must be "api" or "frontend".');
  }
  const root = panelRoot();
  const pids = readPids(root);
  const pid = pids[service];
  if (!pid) {
    throw new AppError(
      409,
      'SERVICE_NOT_MANAGED',
      `The panel has no ${service} process recorded in logs/${service}.pid. Start the panel with the installer or restart the process from your terminal / service manager.`,
    );
  }
  if (!isAlive(pid)) {
    throw new AppError(
      409,
      'SERVICE_NOT_RUNNING',
      `The ${service} process (pid ${pid}) is not running. Start it from your terminal / service manager.`,
    );
  }
  const helper = path.join(root, 'scripts', 'panel-restart.ts');
  if (!existsSync(helper)) {
    throw new AppError(500, 'RESTART_HELPER_MISSING', 'The restart helper script (scripts/panel-restart.ts) is missing.');
  }
  const child = spawn(process.execPath, [helper, root, service], {
    cwd: root,
    detached: true,
    stdio: 'ignore',
    env: process.env,
    windowsHide: true,
  });
  child.unref();
  return {
    started: true,
    service,
    pid,
    message: service === 'api' ? 'The API is restarting.' : 'The frontend is restarting.',
  };
}

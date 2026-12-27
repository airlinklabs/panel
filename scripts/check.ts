/** Typechecks the API and the frontend: `bun run check` in panel-v2/. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');

async function run(label: string, cwd: string): Promise<number> {
  console.log(`[check] ${label} (tsc --noEmit)`);
  const proc = spawn('bun', ['run', 'check'], {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  return new Promise((resolve) => proc.on('close', (code) => resolve(code ?? 1)));
}

const apiCode = await run('api', join(ROOT, 'api'));
const webCode = await run('frontend', join(ROOT, 'frontend'));
process.exit(apiCode === 0 && webCode === 0 ? 0 : 1);

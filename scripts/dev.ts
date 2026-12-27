/**
 * One-command dev runner for panel-v2.
 *
 *   bun dev
 *
 * It does the full setup the first time and is fast on later runs:
 *   1. copies api/.env.example → api/.env and frontend/.env.example → frontend/.env
 *      when the file is missing (and gives the API a random SESSION_SECRET)
 *   2. installs dependencies in api/ and frontend/ when node_modules is missing
 *   3. generates the Prisma client and applies the database schema
 *   4. starts the API and the frontend (both with live reload)
 *
 * Ctrl+C stops both processes.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const API = join(ROOT, 'api');
const FRONTEND = join(ROOT, 'frontend');
const CODENAME = 'NEOCHRON';

function log(message: string): void {
  console.log(`[dev] ${message}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs a setup step. The output is shown only when the step fails. */
async function step(label: string, cmd: string[], cwd: string): Promise<void> {
  log(label);
  const proc = spawn(cmd[0], cmd.slice(1), {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });
  let output = '';
  proc.stdout?.on('data', (chunk) => (output += chunk));
  proc.stderr?.on('data', (chunk) => (output += chunk));
  const code = await new Promise<number>((resolve) => proc.on('close', (value) => resolve(value ?? 1)));
  if (code !== 0) {
    console.error(output.trim());
    console.error(`[dev] Step failed: ${label}`);
    process.exit(code);
  }
}

function readEnv(file: string, key: string): string | undefined {
  if (!existsSync(file)) return undefined;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && match[1] === key) return match[2].replace(/^["']|["']$/g, '');
  }
  return undefined;
}

function ensureEnv(): void {
  const apiEnv = join(API, '.env');
  if (!existsSync(apiEnv)) {
    const example = readFileSync(join(API, '.env.example'), 'utf8');
    const secret = randomBytes(24).toString('hex');
    writeFileSync(apiEnv, example.replace('SESSION_SECRET="change_me"', `SESSION_SECRET="${secret}"`));
    log('Created api/.env from api/.env.example (with a random SESSION_SECRET).');
  }

  const frontendEnv = join(FRONTEND, '.env');
  if (!existsSync(frontendEnv)) {
    copyFileSync(join(FRONTEND, '.env.example'), frontendEnv);
    log('Created frontend/.env from frontend/.env.example.');
  }
}

/** Picks a free port if another program (for example the legacy panel) uses it. */
async function freePort(host: string, preferred: number, reserved: number[] = []): Promise<number> {
  let attempts = 0;
  for (let port = preferred; attempts < 30; port++, attempts++) {
    if (reserved.includes(port)) continue;
    try {
      const server = Bun.serve({ port, hostname: host, fetch: () => new Response('ok') });
      server.stop(true);
      return port;
    } catch {
      log(`Port ${port} is in use, trying ${port + 1}.`);
    }
  }
  return preferred;
}

function pipeOutput(stream: NodeJS.ReadableStream | null, prefix: string, target: NodeJS.WriteStream): void {
  if (!stream) return;
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    rest += chunk;
    const lines = rest.split(/\r?\n/);
    rest = lines.pop() ?? '';
    for (const line of lines) target.write(`${prefix} ${line}\n`);
  });
  stream.on('end', () => {
    if (rest) target.write(`${prefix} ${rest}\n`);
  });
}

async function main(): Promise<void> {
  ensureEnv();

  if (!existsSync(join(API, 'node_modules'))) {
    await step('Installing API dependencies (first run only)...', ['bun', 'install'], API);
  }
  if (!existsSync(join(FRONTEND, 'node_modules'))) {
    await step('Installing frontend dependencies (first run only)...', ['bun', 'install'], FRONTEND);
  }

  const driver = readEnv(join(API, '.env'), 'DATABASE_DRIVER') ?? 'sqlite';
  const schemaFile = driver === 'postgres'
    ? 'schema.postgres.prisma'
    : driver === 'mariadb'
      ? 'schema.mariadb.prisma'
      : 'schema.prisma';
  const clientFile = join(API, 'node_modules', '.prisma', 'client', 'index.js');
  const schemaPath = join(API, 'prisma', schemaFile);
  // Only regenerate when the client is missing or older than the schema. This
  // keeps startup fast and avoids touching the engine DLL while an API runs.
  if (!existsSync(clientFile) || statSync(schemaPath).mtimeMs > statSync(clientFile).mtimeMs) {
    await step('Generating the Prisma client...', ['bun', 'run', 'db:generate'], API);
  } else {
    log('Prisma client is up to date.');
  }

  if (driver === 'sqlite') {
    await step('Updating the SQLite database...', ['bun', 'run', 'db:push', '--skip-generate'], API);
  } else {
    await step('Applying database migrations...', ['bun', 'run', 'db:migrate'], API);
  }

  const apiHost = '127.0.0.1';
  const preferredApiPort = Number(readEnv(join(API, '.env'), 'PORT') ?? 3001);
  const preferredFrontendPort = Number(readEnv(join(FRONTEND, '.env'), 'PORT') ?? 3000);
  const apiPort = await freePort(apiHost, preferredApiPort, [preferredFrontendPort]);
  const frontendPort = await freePort(apiHost, preferredFrontendPort, [apiPort]);

  // Bun gives real environment variables priority over .env files, so these
  // values win without editing the files.
  const api = spawn('bun', ['run', '--watch', 'src/index.ts'], {
    cwd: API,
    env: { ...process.env, PORT: String(apiPort) },
    stdio: ['inherit', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });
  const web = spawn('bun', ['run', '--watch', 'src/index.ts'], {
    cwd: FRONTEND,
    env: { ...process.env, PORT: String(frontendPort), API_BASE_URL: `http://localhost:${apiPort}` },
    stdio: ['inherit', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });

  pipeOutput(api.stdout, '[api]', process.stdout);
  pipeOutput(api.stderr, '[api]', process.stderr);
  pipeOutput(web.stdout, '[web]', process.stdout);
  pipeOutput(web.stderr, '[web]', process.stderr);

  // Wait until the API answers before printing the banner.
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(`http://${apiHost}:${apiPort}/api/health`);
      if (response.ok) break;
    } catch {
      // API not up yet.
    }
    await sleep(500);
  }

  console.log('');
  console.log('='.repeat(64));
  console.log(`  Airlink Panel v2  ·  ${CODENAME}`);
  console.log(`  Open the panel:  http://localhost:${frontendPort}`);
  console.log(`  API:             http://localhost:${apiPort}`);
  console.log('  The factory reset code is printed above as [api] FACTORY RESET CODE.');
  console.log('  Press Ctrl+C to stop both processes.');
  console.log('='.repeat(64));
  console.log('');

  let stopping = false;
  function stop(code = 0): void {
    if (stopping) return;
    stopping = true;
    api.kill();
    web.kill();
    process.exit(code);
  }
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  api.on('close', (code) => {
    if (!stopping) {
      console.error('[dev] The API process stopped.');
      stop(code ?? 1);
    }
  });
  web.on('close', (code) => {
    if (!stopping) {
      console.error('[dev] The frontend process stopped.');
      stop(code ?? 1);
    }
  });
}

main().catch((error) => {
  console.error('[dev] Failed to start:', error);
  process.exit(1);
});

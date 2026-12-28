import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { badRequest } from '../../lib/errors';
import { requireAdmin } from '../../middleware/auth';
import type { AppEnv } from '../../types/app';
import { env } from '../../config/env';

/**
 * Developer tools: an admin switch stored in a small JSON file (no schema
 * migration needed) and a headless-browser screenshot endpoint used by the
 * thumbnail generator in the panel settings.
 */
export const developerRoutes = new Hono<AppEnv>();

const DEV_FILE = path.join(process.cwd(), 'storage', 'developer.json');

function readDeveloperMode(): boolean {
  try {
    const parsed = JSON.parse(readFileSync(DEV_FILE, 'utf8')) as { developerMode?: unknown };
    return parsed.developerMode === true;
  } catch {
    return false;
  }
}

function writeDeveloperMode(value: boolean): void {
  mkdirSync(path.dirname(DEV_FILE), { recursive: true });
  writeFileSync(DEV_FILE, `${JSON.stringify({ developerMode: value }, null, 2)}\n`);
}

developerRoutes.get('/api/settings/developer', requireAdmin, async (c) =>
  c.json({ settings: { developerMode: readDeveloperMode() } }),
);

developerRoutes.put('/api/settings/developer', requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('INVALID_BODY');
  const raw = (body as Record<string, unknown>).developerMode;
  const value = raw === true || raw === 'true' || raw === 'on' || raw === '1';
  writeDeveloperMode(value);
  return c.json({ settings: { developerMode: value } });
});

// ── Headless screenshot ───────────────────────────────────────────────────────

function findBrowser(): string | null {
  const custom = process.env.CHROME_PATH?.trim();
  if (custom && existsSync(custom)) return custom;
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf, 'Chromium', 'Application', 'chrome.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/usr/bin/microsoft-edge',
    );
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'msedge', 'chrome']) {
    const found = Bun.which(name);
    if (found) return found;
  }
  return null;
}

type CdpMessage = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
  sessionId?: string;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readDevToolsUrl(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const timeout = sleep(Math.max(50, deadline - Date.now())).then(() => 'timeout' as const);
    const result = await Promise.race([reader.read(), timeout]);
    if (result === 'timeout') break;
    if (result.done) break;
    buffer += decoder.decode(result.value, { stream: true });
    const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
    if (match) return match[1];
    if (buffer.length > 20_000) buffer = buffer.slice(-8_000);
  }
  throw new Error('The headless browser did not start in time.');
}

async function captureScreenshot(targetUrl: string, origin: string, cookieHeader: string): Promise<Uint8Array> {
  const browser = findBrowser();
  if (!browser) {
    throw new Error('No Chrome or Edge browser was found for screenshots. Install Chrome/Edge or set CHROME_PATH.');
  }
  const profile = path.join(tmpdir(), `airlink-shot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(profile, { recursive: true });
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-dev-shm-usage',
    '--mute-audio',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--window-size=1440,900',
    'about:blank',
  ];
  if (process.platform === 'linux' && process.getuid?.() === 0) args.unshift('--no-sandbox');
  const proc = Bun.spawn([browser, ...args], { stdout: 'ignore', stderr: 'pipe', stdin: 'ignore' });
  let ws: WebSocket | null = null;
  try {
    const browserWs = await readDevToolsUrl(proc.stderr as ReadableStream<Uint8Array>);
    ws = new WebSocket(browserWs);
    await new Promise<void>((resolve, reject) => {
      ws!.onopen = () => resolve();
      ws!.onerror = () => reject(new Error('Could not connect to the headless browser.'));
    });
    let nextId = 1;
    const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
    const listeners = new Set<(message: CdpMessage) => void>();
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as CdpMessage;
      if (message.id !== undefined) {
        const entry = pending.get(message.id);
        if (!entry) return;
        pending.delete(message.id);
        if (message.error) entry.reject(new Error(message.error.message || 'Browser command failed.'));
        else entry.resolve(message.result || {});
        return;
      }
      for (const listener of [...listeners]) listener(message);
    };
    ws.onclose = () => {
      for (const entry of pending.values()) entry.reject(new Error('The headless browser closed unexpectedly.'));
      pending.clear();
    };
    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
      const id = nextId++;
      const payload: Record<string, unknown> = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      ws!.send(JSON.stringify(payload));
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        setTimeout(() => {
          if (pending.delete(id)) reject(new Error(`Browser command ${method} timed out.`));
        }, 20_000);
      });
    };

    const target = await send('Target.createTarget', { url: 'about:blank' });
    const targetId = String(target.targetId || '');
    if (!targetId) throw new Error('The headless browser created no tab.');
    const attached = await send('Target.attachToTarget', { targetId, flatten: true });
    const sessionId = String(attached.sessionId || '');
    if (!sessionId) throw new Error('Could not attach to the browser tab.');

    await send('Page.enable', {}, sessionId);
    await send('Network.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    }, sessionId);

    const cookies = cookieHeader
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .flatMap((pair) => {
        const index = pair.indexOf('=');
        if (index <= 0) return [];
        return [{ name: pair.slice(0, index), value: pair.slice(index + 1), url: origin }];
      });
    if (cookies.length > 0) {
      await send('Network.setCookies', { cookies }, sessionId);
    }

    const loaded = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        listeners.delete(listener);
        resolve();
      }, 15_000);
      const listener = (message: CdpMessage) => {
        if (message.method === 'Page.loadEventFired' && message.sessionId === sessionId) {
          clearTimeout(timer);
          listeners.delete(listener);
          resolve();
        }
      };
      listeners.add(listener);
    });
    await send('Page.navigate', { url: targetUrl }, sessionId);
    await loaded;
    // Give client-side scripts, charts and fonts a moment to render.
    await sleep(1400);

    const shot = await send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
      fromSurface: true,
    }, sessionId);
    const base64 = String(shot.data || '');
    if (!base64) throw new Error('The browser returned an empty screenshot.');
    await send('Browser.close').catch(() => {});
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } finally {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) ws.close();
    } catch {
      // ignore close errors
    }
    try {
      proc.kill();
    } catch {
      // ignore kill errors
    }
    await sleep(150);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // temp profile cleanup is best effort
    }
  }
}

developerRoutes.get('/api/developer/screenshot', requireAdmin, async (c) => {
  if (!readDeveloperMode()) {
    return c.json({ error: 'Developer mode is disabled.', code: 'DEVELOPER_MODE_DISABLED' }, 403);
  }
  const rawPath = (c.req.query('path') || '/dashboard').trim();
  if (!rawPath.startsWith('/') || rawPath.startsWith('//') || rawPath.includes('\\') || rawPath.includes('..')) {
    return c.json({ error: 'Invalid page path.', code: 'INVALID_PATH' }, 400);
  }
  const origin = (() => {
    try {
      return new URL(env.frontendUrl).origin;
    } catch {
      return 'http://localhost:3000';
    }
  })();
  const target = `${origin}${rawPath}`;
  try {
    const bytes = await captureScreenshot(target, origin, c.req.header('cookie') || '');
    c.header('Cache-Control', 'no-store');
    c.header('Content-Type', 'image/png');
    return c.body(bytes as unknown as ArrayBuffer, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Screenshot failed.';
    return c.json({ error: message, code: 'SCREENSHOT_FAILED' }, 502);
  }
});

import path from 'node:path';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { config } from './config';
import { apiFetch, apiJson, errorCode } from './lib/api';
import { servePublicFile } from './lib/static';
import type {
  AdminImage,
  AdminNode,
  AdminUser,
  AnalyticsSummary,
  CreatedNode,
  DaemonReleaseInfo,
  PanelSettings,
  PanelUpdateInfo,
  SearchResult,
  SecuritySettings,
  ServerBackup,
  ServerFolder,
  ServerWorld,
  ServerCreationCatalog,
  ServerCreationSettings,
  ServerFiles,
  ServerStartup,
  ServerStatus,
  ServerSummary,
  SessionUser,
  SftpCredential,
  SmokeState,
  SystemStatus,
  Website,
  WebsiteKindPreset,
} from './lib/types';
import { defaultPanelSettings, defaultServerCreationSettings } from './lib/types';
import { authMessage, setupMessage } from './lib/messages';
import { Layout } from './components/Layout';
import { LoginPage, RegisterPage } from './pages/auth';
import { AccountPage, type LoginHistoryEntry } from './pages/account';
import { AdminApiKeysPage, type ApiKeySummary } from './pages/admin-api-keys';
import { AdminAnalyticsPage } from './pages/admin-analytics';
import { AdminSettingsPage, type SettingsTab } from './pages/admin-settings';
import { SearchPage } from './pages/search';
import { DocsPage } from './pages/docs';
import { DashboardPage } from './pages/dashboard';
import { SetupPage } from './pages/setup';
import { AdminOverviewPage } from './pages/admin';
import { AdminUsersPage, AdminUserDetailPage } from './pages/admin-users';
import { AdminUserFormPage } from './pages/admin-user-form';
import { AdminServerEditPage } from './pages/admin-server-edit';
import { AdminNodesPage } from './pages/admin-nodes';
import { AdminQemuPage } from './pages/admin-qemu';
import { AdminNodeFormPage } from './pages/admin-node-form';
import { AdminImagesPage } from './pages/admin-images';
import { AdminImageFormPage } from './pages/admin-image-form';
import { AdminImageImportPage } from './pages/admin-image-import';
import { AdminImagesStorePage } from './pages/admin-images-store';
import { CreateServerPage } from './pages/create-server';
import { ServersPage } from './pages/servers';
import { WebsiteCreatePage, WebsiteWorkspacePage, WebsitesPage, type WebsiteTab } from './pages/websites';
import { ServerFileEditorPage, ServerWorkspacePage, type ServerTab } from './pages/server-workspace';
import { imageJson, loadCommunityImages } from './images/community-images';
import { ErrorPage, ForbiddenPage, NotFoundPage } from './pages/misc';
import {
  installCommunityTheme,
  installThemeFromUrl,
  listThemes,
  loadCommunityIndex,
  setCommunityIndexSource,
  uninstallTheme,
} from './themes/theme-service';

/** Reads /api/auth/me. A dead API is treated as "logged out", not a crash. */
async function currentUser(c: Context): Promise<SessionUser | null> {
  try {
    const result = await apiJson<{ user: SessionUser | null }>(c, '/api/auth/me');
    return result.ok ? (result.data?.user ?? null) : null;
  } catch {
    return null;
  }
}

/** Public panel settings drive the title, logo and theme links in the SSR shell. */
async function panelSettings(c: Context): Promise<PanelSettings> {
  try {
    const result = await apiJson<{ settings: Partial<PanelSettings> }>(c, '/api/settings/public');
    return { ...defaultPanelSettings, ...(result.data?.settings ?? {}) };
  } catch {
    return defaultPanelSettings;
  }
}

/** True only while the panel has no users - the setup wizard owns that state. */
async function setupRequired(c: Context): Promise<boolean> {
  try {
    const result = await apiJson<{ required: boolean }>(c, '/api/setup/status');
    return result.ok && result.data?.required === true;
  } catch {
    return false;
  }
}

function formValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Shared SSR loader for the daemon-backed server workspace tabs. */
async function loadWorkspaceServer(c: Context, uuid: string) {
  let server: ServerSummary | null = null;
  let error: string | null = null;
  try {
    const result = await apiJson<{ data: ServerSummary }>(
      c,
      `/api/servers/${encodeURIComponent(uuid)}`,
    );
    if (result.ok) server = result.data?.data ?? null;
    else error = 'This server does not exist or you do not have access to it.';
  } catch {
    error = 'The API is unavailable.';
  }
  return { server, error };
}

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : 'The action could not be completed';
}

function formBool(value: unknown): boolean {
  const text = formValue(value);
  return text === 'true' || text === 'on' || text === '1';
}

/** Empty means "use the global default"; invalid text is passed to the API validator. */
function formOptionalNumber(value: unknown): number | null | string {
  const text = formValue(value).trim();
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : text;
}

/** Turns "25565, 25570-25575" into the JSON array the node API expects. */
function parsePortInput(raw: string): number[] {
  const ports: number[] = [];
  for (const part of raw.split(',').map((entry) => entry.trim()).filter(Boolean)) {
    const match = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) continue;
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start || end - start > 1000) continue;
    for (let port = start; port <= end; port++) ports.push(port);
  }
  return [...new Set(ports)];
}

/** The image editor posts one flat form; the API validates each JSON field. */
function imagePayload(body: Record<string, unknown>): Record<string, unknown> {
  return {
    name: formValue(body.name),
    description: formValue(body.description),
    author: formValue(body.author),
    authorName: formValue(body.authorName),
    startup: formValue(body.startup),
    stop: formValue(body.stop),
    startup_done: formValue(body.startup_done),
    config_files: formValue(body.config_files),
    meta: formValue(body.meta),
    dockerImages: formValue(body.dockerImages),
    info: formValue(body.info),
    scripts: formValue(body.scripts),
    variables: formValue(body.variables),
  };
}

/** Shared payload for the user wizard and the admin server form. */
function serverPayload(body: Record<string, unknown>, admin: boolean): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    name: formValue(body.name),
    description: formValue(body.description),
    nodeId: formValue(body.nodeId),
    imageId: formValue(body.imageId),
    dockerImage: formValue(body.dockerImage),
    Memory: formValue(body.Memory),
    Cpu: formValue(body.Cpu),
    Storage: formValue(body.Storage),
  };
  if (admin) {
    payload.ownerId = formValue(body.ownerId);
    payload.port = formValue(body.port);
    payload.allowStartupEdit = formBool(body.allowStartupEdit);
    payload.variables = formValue(body.variables) || '[]';
  }
  return payload;
}

/** An unreachable API renders an empty catalog instead of crashing the screen. */
async function creationCatalog(c: Context): Promise<ServerCreationCatalog> {
  try {
    const result = await apiJson<{ data: ServerCreationCatalog }>(c, '/api/servers/catalog');
    if (result.ok && result.data?.data) return result.data.data;
  } catch {
    // Fall through to the disabled catalog below.
  }
  return {
    canCreate: false,
    reason: null,
    limits: {
      serverLimit: defaultServerCreationSettings.defaultServerLimit,
      currentServers: 0,
      remaining: 0,
      maxMemory: defaultServerCreationSettings.defaultMaxMemory,
      maxCpu: defaultServerCreationSettings.defaultMaxCpu,
      maxStorage: defaultServerCreationSettings.defaultMaxStorage,
    },
    nodes: [],
    images: [],
    users: [],
  };
}

async function creationSettings(c: Context): Promise<ServerCreationSettings> {
  try {
    const result = await apiJson<{ settings: ServerCreationSettings }>(c, '/api/settings/server-creation');
    if (result.ok && result.data?.settings) return result.data.settings;
  } catch {
    // Show the schema defaults if the API is unavailable.
  }
  return defaultServerCreationSettings;
}

async function apiList<T>(c: Context, path: string): Promise<{ items: T[]; loadError: boolean }> {
  try {
    const result = await apiJson<{ data: T[] }>(c, path);
    return result.ok ? { items: result.data?.data ?? [], loadError: false } : { items: [], loadError: true };
  } catch {
    return { items: [], loadError: true };
  }
}

async function apiItem<T>(c: Context, path: string): Promise<{ item: T | null; loadError: boolean }> {
  try {
    const result = await apiJson<{ data: T }>(c, path);
    return result.ok ? { item: result.data?.data ?? null, loadError: false } : { item: null, loadError: true };
  } catch {
    return { item: null, loadError: true };
  }
}

function apiErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const message = (data as { error?: unknown }).error;
    if (typeof message === 'string' && message) return message;
  }
  return fallback;
}

export function createApp() {
  const app = new Hono();

  // ── Static files (classic stylesheet, assets, installable theme packages) ─
  app.get('/styles.css', (c) => servePublicFile(c, c.req.path));
  app.get('/layout-animations.css', (c) => servePublicFile(c, c.req.path));
  app.get('/hide-scrollbars.css', (c) => servePublicFile(c, c.req.path));
  app.get('/v2.css', (c) => servePublicFile(c, c.req.path));
  app.get('/favicon.ico', (c) => servePublicFile(c, c.req.path));
  app.get('/assets/*', (c) => servePublicFile(c, c.req.path));
  app.get('/images/*', (c) => servePublicFile(c, c.req.path));
  app.get('/js/*', (c) => servePublicFile(c, c.req.path));
  app.get('/themes/*', (c) => servePublicFile(c, c.req.path));

  // ── Node installer downloads ───────────────────────────────────────────────
  // Setup commands in Admin -> Nodes point here. The daemon binary comes from
  // the API, which builds it from the latest GitHub source on the panel host
  // and serves it from panel-v2/downloads/<asset>.
  app.get('/install/daemon/:asset', async (c) => {
    const asset = c.req.param('asset');
    if (!/^[a-z0-9_-]+$/.test(asset)) return c.notFound();
    let response: Response;
    try {
      response = await fetch(`${config.apiBaseUrl}/api/install/daemon/${asset}`);
    } catch {
      return c.text('The API is not reachable. Start the API and try again.', 503);
    }
    if (!response.ok || !response.body) {
      let message = 'No daemon binary is available on this panel for this platform yet.';
      try {
        const data = (await response.json()) as { error?: string };
        if (data && typeof data.error === 'string' && data.error) message = data.error;
      } catch {
        // Keep the generic message when the API error is not JSON.
      }
      return c.text(message, response.status === 404 ? 404 : response.status === 503 ? 503 : 502);
    }
    const filename = response.headers.get('x-airlink-filename') || 'airlinkd';
    return new Response(response.body, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  });

  app.get('/install/:script', async (c) => {
    const scripts: Record<string, { file: string; type: string }> = {
      'daemon.sh': { file: 'install-daemon.sh', type: 'text/x-shellscript; charset=utf-8' },
      'daemon.ps1': { file: 'install-daemon.ps1', type: 'text/plain; charset=utf-8' },
    };
    const entry = scripts[c.req.param('script')];
    if (!entry) return c.notFound();
    const file = Bun.file(path.resolve(import.meta.dir, '../../scripts', entry.file));
    if (!(await file.exists())) return c.text('The installer script is missing on the panel.', 404);
    return new Response(file as unknown as BodyInit, {
      headers: { 'Content-Type': entry.type, 'Cache-Control': 'no-store' },
    });
  });

  app.get('/', async (c) => {
    if (await setupRequired(c)) return c.redirect('/setup');
    return c.redirect((await currentUser(c)) ? '/dashboard' : '/login');
  });

  // ── Auth screens ──────────────────────────────────────────────────────────
  // Lightweight health check used while the API or frontend restarts.
  app.get('/healthz', async (c) => {
    let api = false;
    try {
      const res = await fetch(`${config.apiBaseUrl}/api/health`);
      api = res.ok;
    } catch {
      // API is down (restarting).
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, api });
  });

  app.get('/login', async (c) => {
    if (await setupRequired(c)) return c.redirect('/setup');
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (user) return c.redirect('/dashboard');
    const err = authMessage(c.req.query('err'));
    const notice = c.req.query('registered') ? 'Account created. You can log in now.' : null;
    return c.html(<LoginPage user={user} error={err} notice={notice} settings={settings} path={c.req.path} />);
  });

  app.post('/login', async (c) => {
    if (await setupRequired(c)) return c.redirect('/setup');
    const body = await c.req.parseBody();
    try {
      const result = await apiJson<{ code?: string }>(c, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          identifier: formValue(body.identifier),
          password: formValue(body.password),
        }),
      });
      if (result.ok) return c.redirect('/dashboard');
      return c.redirect(`/login?err=${errorCode(result.data)}`);
    } catch {
      return c.redirect('/login?err=api_unavailable');
    }
  });

  app.get('/register', async (c) => {
    if (await setupRequired(c)) return c.redirect('/setup');
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (user) return c.redirect('/dashboard');
    try {
      const status = await apiJson<{
        allowRegistration: boolean;
        isFirstUser: boolean;
        setupRequired: boolean;
      }>(c, '/api/auth/registration-status');
      if (status.data?.setupRequired) return c.redirect('/setup');
      if (!status.data?.allowRegistration) {
        return c.redirect('/login?err=registration_disabled');
      }
    } catch {
      return c.html(
        <RegisterPage user={user} error="The API is unavailable. Try again shortly." settings={settings} path={c.req.path} />,
      );
    }
    return c.html(
      <RegisterPage user={user} error={authMessage(c.req.query('err'))} settings={settings} path={c.req.path} />,
    );
  });

  app.post('/register', async (c) => {
    const body = await c.req.parseBody();
    try {
      const result = await apiJson<{ code?: string }>(c, '/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          email: formValue(body.email),
          username: formValue(body.username),
          password: formValue(body.password),
        }),
      });
      if (result.ok) return c.redirect('/login?registered=1');
      return c.redirect(`/register?err=${errorCode(result.data)}`);
    } catch {
      return c.redirect('/register?err=api_unavailable');
    }
  });

  // ── First-run onboarding ──────────────────────────────────────────────────
  app.get('/setup', async (c) => {
    if (!(await setupRequired(c))) return c.redirect('/');
    const settings = await panelSettings(c);
    return c.html(<SetupPage error={setupMessage(c.req.query('err'))} settings={settings} path={c.req.path} />);
  });

  app.post('/setup', async (c) => {
    if (!(await setupRequired(c))) return c.redirect('/');
    const body = await c.req.parseBody();
    try {
      const result = await apiJson<{ code?: string }>(c, '/api/setup/admin', {
        method: 'POST',
        body: JSON.stringify({
          email: formValue(body.email),
          username: formValue(body.username),
          password: formValue(body.password),
          confirmPassword: formValue(body.confirmPassword),
          panelName: formValue(body.panelName),
          language: formValue(body.language),
        }),
      });
      if (result.ok) return c.redirect('/dashboard?welcome=1');
      return c.redirect(`/setup?err=${errorCode(result.data)}`);
    } catch {
      return c.redirect('/setup?err=api_unavailable');
    }
  });

  app.post('/logout', async (c) => {
    try {
      await apiFetch(c, '/api/auth/logout', { method: 'POST' });
    } catch {
      // Still clear the local flow - the API session expires on its own.
    }
    return c.redirect('/login');
  });

  // ── Core screens ──────────────────────────────────────────────────────────
  app.get('/dashboard', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    const [serversResult, catalog, foldersResult, websitesResult, updateResult] = await Promise.all([
      apiJson<{ data: ServerSummary[] }>(c, '/api/servers').catch(() => null),
      creationCatalog(c),
      apiJson<{ data: ServerFolder[] }>(c, '/api/folders').catch(() => null),
      apiJson<{ data: Website[] }>(c, '/api/websites').catch(() => null),
      user.isAdmin ? apiJson<PanelUpdateInfo>(c, '/api/system/update').catch(() => null) : Promise.resolve(null),
    ]);
    const servers = serversResult?.ok ? (serversResult.data?.data ?? []) : [];
    const folders = foldersResult?.ok ? (foldersResult.data?.data ?? []) : [];
    const websites = websitesResult?.ok ? (websitesResult.data?.data ?? []) : [];
    const update = updateResult?.ok ? (updateResult.data ?? null) : null;
    const loadError = !serversResult?.ok;
    return c.html(
      <DashboardPage
        user={user}
        servers={servers}
        websites={websites}
        folders={folders}
        update={update}
        loadError={loadError}
        welcome={c.req.query('welcome') === '1'}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        canCreateServer={catalog.canCreate}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  // ── Dashboard folders ─────────────────────────────────────────────────────
  app.post('/dashboard/folders', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, '/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name: formValue(body.name) }),
    });
    if (!result.ok) {
      return c.redirect(`/dashboard?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not create the folder.'))}`);
    }
    return c.redirect('/dashboard?notice=Folder created.');
  });

  app.post('/dashboard/folders/:id/rename', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, `/api/folders/${encodeURIComponent(c.req.param('id'))}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: formValue(body.name) }),
    });
    if (!result.ok) {
      return c.redirect(`/dashboard?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not rename the folder.'))}`);
    }
    return c.redirect('/dashboard?notice=Folder renamed.');
  });

  app.post('/dashboard/folders/:id/delete', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const result = await apiJson<{ error?: string }>(c, `/api/folders/${encodeURIComponent(c.req.param('id'))}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      return c.redirect(`/dashboard?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not delete the folder.'))}`);
    }
    return c.redirect('/dashboard?notice=Folder deleted.');
  });

  app.post('/dashboard/servers/folder', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const body = await c.req.parseBody();
    const serverUUID = formValue(body.serverUUID);
    const folderId = formValue(body.folderId);
    if (!serverUUID) return c.redirect('/dashboard?error=Missing%20server.');
    const result = folderId && folderId !== '0'
      ? await apiJson<{ error?: string }>(c, `/api/folders/${encodeURIComponent(folderId)}/servers`, {
        method: 'POST',
        body: JSON.stringify({ serverUUID }),
      })
      : await apiJson<{ error?: string }>(c, `/api/folders/servers/${encodeURIComponent(serverUUID)}`, {
        method: 'DELETE',
      });
    if (!result.ok) {
      return c.redirect(`/dashboard?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not move the server.'))}`);
    }
    return c.redirect('/dashboard?notice=Server moved.');
  });

  // ── Account + API documentation ───────────────────────────────────────────
  // ── Website hosting ───────────────────────────────────────────────────────

  /** Parse "KEY=VALUE" lines from an env textarea. */
  const envLines = (raw: unknown): Record<string, string> => {
    const env: Record<string, string> = {};
    for (const line of formValue(raw).split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const at = trimmed.indexOf('=');
      if (at < 1) continue;
      env[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim();
    }
    return env;
  };

  app.get('/websites', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    const result = await apiJson<{ data?: Website[] }>(c, '/api/websites').catch(() => null);
    const websites = result?.ok ? (result.data?.data ?? []) : [];
    return c.html(
      <WebsitesPage
        user={user}
        websites={websites}
        loadError={!result?.ok}
        settings={settings}
        path={c.req.path}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
      />,
    );
  });

  app.get('/websites/create', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.redirect('/dashboard');
    const kindsResult = await apiJson<{ data: WebsiteKindPreset[] }>(c, '/api/websites/kinds').catch(() => null);
    const kinds = kindsResult?.ok ? (kindsResult.data?.data ?? []) : [];
    let nodes: Array<{ id: number; name: string; address: string }> = [];
    if (user.isAdmin) {
      const result = await apiList<{ id: number; name: string; address: string }>(c, '/api/nodes');
      nodes = result.items;
    }
    return c.html(
      <WebsiteCreatePage
        user={user}
        kinds={kinds}
        nodes={nodes}
        isAdmin={user.isAdmin}
        settings={settings}
        path={c.req.path}
        error={c.req.query('error')}
      />,
    );
  });

  app.post('/websites/create', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.redirect('/dashboard');
    const body = await c.req.parseBody();
    const payload: Record<string, unknown> = {
      name: formValue(body.name),
      kind: formValue(body.kind),
      env: envLines(body.env),
    };
    for (const key of ['image', 'command', 'upstream', 'containerPort', 'hostPort', 'nodeId']) {
      const value = formValue(body[key]);
      if (value) payload[key] = value;
    }
    const result = await apiJson<{ data?: Website }>(c, '/api/websites', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const createdId = result.data?.data?.id;
    if (!result.ok || !createdId) {
      return c.redirect(`/websites/create?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not create the website.'))}`);
    }
    return c.redirect(`/websites/${createdId}?notice=${encodeURIComponent('Website created and deployed.')}`);
  });

  async function renderWebsiteWorkspace(c: Context, tab: WebsiteTab) {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    const id = c.req.param('id') ?? '';
    if (!/^\d+$/.test(id)) return c.redirect('/websites');
    const result = await apiJson<{ data?: Website }>(c, `/api/websites/${id}`).catch(() => null);
    const site = result?.ok ? (result.data?.data ?? null) : null;
    if (!site) return c.redirect(`/websites?error=${encodeURIComponent('Website not found.')}`);
    let logs = '';
    let logsError = '';
    let files: ServerFiles | null = null;
    if (site.kind !== 'proxy' && tab === 'console') {
      const logResult = await apiJson<{ data?: { logs?: string } }>(c, `/api/websites/${id}/logs?lines=200`).catch(() => null);
      if (logResult?.ok) logs = logResult.data?.data?.logs ?? '';
      else logsError = apiErrorMessage(logResult?.data, 'Could not load logs. Is the node daemon online?');
    }
    if (tab === 'files') {
      const path = c.req.query('path') || '/';
      const fileResult = await apiJson<{ data: ServerFiles }>(c, `/api/websites/${id}/files?path=${encodeURIComponent(path)}`).catch(() => null);
      if (fileResult?.ok) files = fileResult.data?.data ?? null;
      else files = { reachable: false, path, entries: [], error: 'Could not load files. Is the node daemon online?' };
    }
    return c.html(
      <WebsiteWorkspacePage
        user={user}
        site={site}
        tab={tab}
        logs={logs}
        logsError={logsError}
        files={files}
        settings={settings}
        path={c.req.path}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
      />,
    );
  }

  app.get('/websites/:id', async (c) => renderWebsiteWorkspace(c, 'console'));
  app.get('/websites/:id/:tab', async (c) => {
    const requested = c.req.param('tab');
    const tabs = ['console', 'files', 'domains', 'software', 'settings'];
    if (!tabs.includes(requested)) return c.notFound();
    return renderWebsiteWorkspace(c, requested as WebsiteTab);
  });

  app.post('/websites/:id/action', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const action = formValue(body.action);
    const result = action === 'deploy'
      ? await apiJson<{ data?: Website }>(c, `/api/websites/${id}/deploy`, { method: 'POST' })
      : await apiJson<{ data?: Website }>(c, `/api/websites/${id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
    if (!result.ok) {
      return c.redirect(`/websites/${id}?error=${encodeURIComponent(apiErrorMessage(result.data, `Could not ${action} the website.`))}`);
    }
    const message = action === 'deploy' ? 'Website deployed.' : `Website action done: ${action}.`;
    return c.redirect(`/websites/${id}?notice=${encodeURIComponent(message)}`);
  });

  app.post('/websites/:id/settings', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const payload: Record<string, unknown> = { name: formValue(body.name) };
    if ('env' in body) payload.env = envLines(body.env);
    for (const key of ['kind', 'image', 'command', 'upstream', 'containerPort', 'hostPort']) {
      if (key in body) payload[key] = formValue(body[key]);
    }
    const result = await apiJson<{ data?: Website }>(c, `/api/websites/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (!result.ok) {
      return c.redirect(`/websites/${id}/settings?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save the website settings.'))}`);
    }
    return c.redirect(`/websites/${id}/settings?notice=${encodeURIComponent('Settings saved.')}`);
  });

  app.post('/websites/:id/software', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const kind = formValue(body.kind);
    const payload: Record<string, unknown> = {
      image: formValue(body.image),
      command: formValue(body.command),
      env: envLines(body.env),
    };
    if (kind) payload.kind = kind;
    for (const key of ['upstream', 'containerPort', 'hostPort']) {
      payload[key] = formValue(body[key]);
    }
    const result = await apiJson<{ data?: Website }>(c, `/api/websites/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (!result.ok) {
      return c.redirect(`/websites/${id}/software?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save the website software.'))}`);
    }
    return c.redirect(`/websites/${id}/software?notice=${encodeURIComponent('Software saved. Deploy the website to apply changes.')}`);
  });

  app.post('/websites/:id/files', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const path = formValue(body.path);
    const result = formValue(body.action) === 'delete'
      ? await apiJson(c, `/api/websites/${id}/files`, { method: 'DELETE', body: JSON.stringify({ path }) })
      : await apiJson(c, `/api/websites/${id}/files`, {
        method: 'POST',
        body: JSON.stringify({ files: [{ path, content: String(body.content ?? '') }] }),
      });
    if (!result.ok) {
      return c.redirect(`/websites/${id}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not change the website files.'))}`);
    }
    return c.redirect(`/websites/${id}?notice=${encodeURIComponent(`File ${path} saved.`)}`);
  });

  app.post('/websites/:id/domains', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const result = await apiJson<{ data?: Website }>(c, `/api/websites/${id}/domains`, {
      method: 'POST',
      body: JSON.stringify({ domain: formValue(body.domain), ssl: formValue(body.ssl) || 'letsencrypt' }),
    });
    if (!result.ok) {
      return c.redirect(`/websites/${id}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not add the domain.'))}`);
    }
    return c.redirect(`/websites/${id}?notice=${encodeURIComponent('Domain added. The node proxy now serves it.')}#domains`);
  });

  app.post('/websites/:id/domains/sync', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const id = c.req.param('id');
    const result = await apiJson(c, `/api/websites/${id}/domains/sync`, { method: 'POST' });
    if (!result.ok) {
      return c.redirect(`/websites/${id}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not sync the domains to the node proxy.'))}`);
    }
    return c.redirect(`/websites/${id}?notice=${encodeURIComponent('Domains synced to the node proxy.')}#domains`);
  });

  app.post('/websites/:id/domains/:domainId/delete', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const id = c.req.param('id');
    const result = await apiJson(c, `/api/websites/${id}/domains/${c.req.param('domainId')}`, { method: 'DELETE' });
    if (!result.ok) {
      return c.redirect(`/websites/${id}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not remove the domain.'))}`);
    }
    return c.redirect(`/websites/${id}?notice=${encodeURIComponent('Domain removed.')}#domains`);
  });

  app.post('/websites/:id/delete', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const id = c.req.param('id');
    const result = await apiJson(c, `/api/websites/${id}`, { method: 'DELETE' });
    if (!result.ok) {
      return c.redirect(`/websites/${id}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not delete the website.'))}`);
    }
    return c.redirect(`/websites?notice=${encodeURIComponent('Website deleted.')}`);
  });

  app.get('/account', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    const { items: history } = await apiList<LoginHistoryEntry>(c, '/api/account/login-history');
    const { items: keys } = await apiList<ApiKeySummary>(c, '/api/account/keys');
    return c.html(
      <AccountPage
        user={user}
        settings={settings}
        path={c.req.path}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        history={history}
        keys={keys}
      />,
    );
  });

  // Own API keys for the Client API and MCP. Any signed-in user can create them.
  app.post('/account/keys', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    const body = await c.req.parseBody({ all: true });
    const field = (value: unknown): string => {
      if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : '';
      return formValue(value);
    };
    const raw = body.permissions;
    const permissions = (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((entry) => (typeof entry === 'string' ? entry : ''))
      .filter(Boolean);
    const result = await apiJson<{ data?: ApiKeySummary }>(c, '/api/account/keys', {
      method: 'POST',
      body: JSON.stringify({
        name: field(body.name),
        description: field(body.description),
        permissions,
      }),
    });
    if (!result.ok || !result.data?.data?.key) {
      return c.redirect(`/account?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not create the API key.'))}#api-keys`);
    }
    const { items: history } = await apiList<LoginHistoryEntry>(c, '/api/account/login-history');
    const { items: keys } = await apiList<ApiKeySummary>(c, '/api/account/keys');
    c.header('Cache-Control', 'no-store');
    return c.html(
      <AccountPage
        user={user}
        settings={settings}
        path={c.req.path}
        notice="API key created."
        history={history}
        keys={keys}
        createdKey={result.data.data.key}
      />,
    );
  });

  app.post('/account/keys/:id/delete', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const result = await apiJson<{ error?: string }>(c, `/api/account/keys/${encodeURIComponent(c.req.param('id'))}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      return c.redirect(`/account?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not delete the API key.'))}#api-keys`);
    }
    return c.redirect('/account?notice=API key deleted.#api-keys');
  });

  app.post('/account/profile', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, '/api/account/profile', {
      method: 'PUT',
      body: JSON.stringify({
        username: formValue(body.username),
        email: formValue(body.email),
        description: formValue(body.description),
      }),
    });
    if (!result.ok) {
      return c.redirect(`/account?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save the profile.'))}`);
    }
    return c.redirect('/account?notice=Profile saved.');
  });

  app.post('/account/password', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, '/api/account/password', {
      method: 'PUT',
      body: JSON.stringify({
        currentPassword: formValue(body.currentPassword),
        newPassword: formValue(body.newPassword),
      }),
    });
    if (!result.ok) {
      return c.redirect(`/account?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not change the password.'))}`);
    }
    return c.redirect('/account?notice=Password changed.');
  });

  app.get('/docs', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    let doc = null;
    try {
      const result = await apiJson<Record<string, unknown>>(c, '/api/openapi.json');
      if (result.ok) doc = result.data;
    } catch {
      // The docs page renders a clear fallback when the API is unreachable.
    }
    return c.html(<DocsPage user={user} settings={settings} path={c.req.path} doc={doc as never} />);
  });

  // ── Server creation (the dashboard lists the user's servers) ─────────────
  app.get('/servers', (c) => {
    const params = new URLSearchParams();
    const notice = c.req.query('notice');
    const error = c.req.query('error');
    if (notice) params.set('notice', notice);
    if (error) params.set('error', error);
    const query = params.toString();
    return c.redirect(`/dashboard${query ? `?${query}` : ''}`);
  });

  const renderUserCreate = async (c: Context) => {
    const [user, settings, catalog] = await Promise.all([
      currentUser(c),
      panelSettings(c),
      creationCatalog(c),
    ]);
    if (!user) return c.redirect('/login');
    return c.html(
      <CreateServerPage
        user={user}
        mode="user"
        catalog={catalog}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  };

  const submitUserCreate = async (c: Context) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const body = await c.req.parseBody();
    const result = await apiJson<{ data?: ServerSummary; error?: string }>(c, '/api/servers', {
      method: 'POST',
      body: JSON.stringify(serverPayload(body, false)),
    });
    if (!result.ok) {
      return c.redirect(`/servers/create?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not create the server.'))}`);
    }
    const uuid = result.data?.data?.UUID;
    return c.redirect(uuid
      ? `/server/${encodeURIComponent(uuid)}/?created=1`
      : '/dashboard?notice=Server created.');
  };

  app.get('/servers/create', renderUserCreate);
  app.post('/servers/create', submitUserCreate);
  /** Keep the standalone phase-6a URL as an alias for existing links/bookmarks. */
  app.get('/create-server', renderUserCreate);
  app.post('/create-server', submitUserCreate);

  app.get('/admin', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const statusResult = await apiJson<SystemStatus>(c, '/api/system/status').catch(() => null);
    const status = statusResult?.ok ? (statusResult.data ?? null) : null;
    const updateResult = await apiJson<PanelUpdateInfo>(c, '/api/system/update').catch(() => null);
    const update = updateResult?.ok ? (updateResult.data ?? null) : null;
    return c.html(
      <AdminOverviewPage
        user={user}
        status={status}
        update={update}
        loadError={!statusResult?.ok}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/update', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const result = await apiJson<{ started?: boolean; message?: string }>(c, '/api/system/update', {
      method: 'POST',
    }).catch(() => null);
    if (!result?.ok) {
      return c.redirect(`/admin?error=${encodeURIComponent(apiErrorMessage(result?.data, 'Could not start the update.'))}`);
    }
    return c.redirect('/admin?updating=1');
  });

  // ── Admin settings (one page, tabs per settings group) ───────────────────
  app.get('/admin/settings', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);

    const developerResult = await apiJson<{ settings: { developerMode: boolean } }>(
      c,
      '/api/settings/developer',
    ).catch(() => null);
    const developerMode = developerResult?.ok ? developerResult.data?.settings?.developerMode === true : false;

    const rawTab = c.req.query('tab');
    const tab: SettingsTab =
      rawTab === 'security' ||
      rawTab === 'appearance' ||
      rawTab === 'danger' ||
      (rawTab === 'developer' && developerMode)
        ? rawTab
        : 'general';

    const creation = tab === 'general' ? await creationSettings(c) : null;
    const securityResult = tab === 'security'
      ? await apiJson<{ settings: SecuritySettings }>(c, '/api/settings/security').catch(() => null)
      : null;
    const [themes, community] = tab === 'appearance'
      ? await Promise.all([listThemes(), loadCommunityIndex()])
      : [null, null];

    return c.html(
      <AdminSettingsPage
        user={user}
        settings={settings}
        path={c.req.path}
        tab={tab}
        creationSettings={creation}
        developerMode={developerMode}
        security={securityResult?.ok ? (securityResult.data?.settings ?? null) : null}
        themes={themes}
        community={community}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
      />,
    );
  });

  const submitServerCreation = async (c: Context) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    if (formValue(body.action) === 'developer-mode') {
      const result = await apiJson<{ error?: string }>(c, '/api/settings/developer', {
        method: 'PUT',
        body: JSON.stringify({ developerMode: formBool(body.developerMode) }),
      });
      if (!result.ok) {
        return c.redirect(`/admin/settings?tab=general&error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save developer mode.'))}`);
      }
      return c.redirect('/admin/settings?tab=general&notice=Developer mode saved.');
    }
    if (formValue(body.action) !== 'server-creation') {
      return c.redirect('/admin/settings?tab=general&error=Unknown admin action.');
    }
    const result = await apiJson<{ error?: string }>(c, '/api/settings/server-creation', {
      method: 'PUT',
      body: JSON.stringify({
        allowUserCreateServer: formBool(body.allowUserCreateServer),
        defaultServerLimit: formValue(body.defaultServerLimit),
        defaultMaxMemory: formValue(body.defaultMaxMemory),
        defaultMaxCpu: formValue(body.defaultMaxCpu),
        defaultMaxStorage: formValue(body.defaultMaxStorage),
      }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/settings?tab=general&error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save server creation settings.'))}`);
    }
    return c.redirect('/admin/settings?tab=general&notice=Server creation settings saved.');
  };
  app.post('/admin', submitServerCreation);
  app.post('/admin/settings', submitServerCreation);

  // Admin-only restart of the API or frontend process (started by the installer).
  app.post('/admin/settings/restart', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    const service = formValue(body.service);
    if (service !== 'api' && service !== 'frontend') {
      return c.redirect('/admin/settings?tab=general&error=Unknown%20service.');
    }
    const result = await apiJson<{ started?: boolean }>(c, '/api/system/restart', {
      method: 'POST',
      body: JSON.stringify({ service }),
    }).catch(() => null);
    if (!result || !result.ok) {
      return c.redirect(`/admin/settings?tab=general&error=${encodeURIComponent(apiErrorMessage(result?.data, 'Could not restart the service.'))}`);
    }
    const label = service === 'api' ? 'API' : 'Frontend';
    const notice = `${label} restarted.`;
    const target = `/admin/settings?tab=general&notice=${encodeURIComponent(notice)}`;
    const script = `(function(){var attempts=0;function redirect(){window.location.href=${JSON.stringify(target)};}function retry(){if(attempts<90){setTimeout(check,1000);}else{window.location.href='/admin/settings?tab=general';}}function check(){attempts+=1;fetch('/healthz',{cache:'no-store'}).then(function(r){return r.json();}).then(function(data){if(data&&data.ok&&data.api){redirect();return;}retry();}).catch(retry);}setTimeout(check,1800);})();`;
    return c.html(
      <Layout title="Restarting" user={user} settings={settings} path="/admin/settings">
        <section class="card section-spacing">
          <h2>Restarting the {label.toLowerCase()}...</h2>
          <p class="muted">This page reloads automatically when the service is back.</p>
          <script dangerouslySetInnerHTML={{ __html: script }} />
        </section>
      </Layout>,
    );
  });

  // Admin-only factory reset. The code is printed by the API terminal (CLI).
  app.post('/admin/factory-reset', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    const result = await apiJson<{ success?: boolean }>(c, '/api/admin/factory-reset', {
      method: 'POST',
      body: JSON.stringify({ code: formValue(body.code).trim() }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/settings?tab=danger&error=${encodeURIComponent(apiErrorMessage(result.data, 'Factory reset failed. Check the panel terminal.'))}`);
    }
    // All users and sessions are gone now: the panel opens the first-run setup.
    return c.redirect('/setup?reset=1');
  });

  // ── Admin users ───────────────────────────────────────────────────────────
  app.get('/admin/users', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const { items, loadError } = await apiList<AdminUser>(c, '/api/users');
    return c.html(
      <AdminUsersPage
        user={user}
        users={items}
        loadError={loadError}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.get('/admin/users/create', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    return c.html(
      <AdminUserFormPage user={user} error={c.req.query('error')} settings={settings} path={c.req.path} />,
    );
  });

  app.post('/admin/users/create', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, '/api/users', {
      method: 'POST',
      body: JSON.stringify({
        email: formValue(body.email),
        username: formValue(body.username),
        password: formValue(body.password),
        description: formValue(body.description),
        isAdmin: formBool(body.isAdmin),
      }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/users/create?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not create the user.'))}`);
    }
    return c.redirect('/admin/users?notice=User created.');
  });

  app.get('/admin/users/:id', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const { item, loadError } = await apiItem<AdminUser>(c, `/api/users/${encodeURIComponent(c.req.param('id'))}`);
    if (loadError) {
      return c.html(<ErrorPage message="Could not load the user from the API." user={user} settings={settings} path={c.req.path} />, 500);
    }
    if (!item) return c.html(<NotFoundPage user={user} settings={settings} path={c.req.path} />, 404);
    return c.html(
      <AdminUserDetailPage
        user={user}
        target={item}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.get('/admin/users/:id/edit', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const { item, loadError } = await apiItem<AdminUser>(c, `/api/users/${encodeURIComponent(c.req.param('id'))}`);
    if (loadError) {
      return c.html(<ErrorPage message="Could not load the user from the API." user={user} settings={settings} path={c.req.path} />, 500);
    }
    if (!item) return c.html(<NotFoundPage user={user} settings={settings} path={c.req.path} />, 404);
    return c.html(
      <AdminUserFormPage user={user} target={item} error={c.req.query('error')} settings={settings} path={c.req.path} />,
    );
  });

  app.post('/admin/users/:id/edit', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, `/api/users/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        email: formValue(body.email),
        username: formValue(body.username),
        description: formValue(body.description),
        password: formValue(body.password),
        isAdmin: formBool(body.isAdmin),
        serverLimit: formOptionalNumber(body.serverLimit),
        maxMemory: formOptionalNumber(body.maxMemory),
        maxCpu: formOptionalNumber(body.maxCpu),
        maxStorage: formOptionalNumber(body.maxStorage),
      }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/users/${encodeURIComponent(id)}/edit?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save the user.'))}`);
    }
    return c.redirect('/admin/users?notice=User updated.');
  });

  app.post('/admin/users/:id/delete', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const result = await apiJson<{ error?: string }>(c, `/api/users/${encodeURIComponent(c.req.param('id'))}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      return c.redirect(`/admin/users?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not delete the user.'))}`);
    }
    return c.redirect('/admin/users?notice=User deleted.');
  });

  // ── Admin virtualization (experimental QEMU nodes) ────────────────────────
  app.get('/admin/qemu', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    return c.html(<AdminQemuPage user={user} settings={settings} path={c.req.path} />);
  });

  // ── Admin nodes ───────────────────────────────────────────────────────────
  app.get('/admin/nodes', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    // System status runs the signed daemon health check for each node.
    const [statusResult, daemonResult] = await Promise.all([
      apiJson<SystemStatus>(c, '/api/system/status').catch(() => null),
      apiJson<{ data: DaemonReleaseInfo }>(c, '/api/install/daemon/status').catch(() => null),
    ]);
    const loadError = !statusResult?.ok;
    const daemon = daemonResult?.ok ? daemonResult.data?.data ?? null : null;
    const nodes = (statusResult?.ok ? statusResult.data?.nodes ?? [] : []).map((node) => ({
      ...node,
      createdAt: '',
      allocatedPorts: [],
      sftpPort: 3003,
    })) as AdminNode[];
    return c.html(
      <AdminNodesPage
        user={user}
        nodes={nodes}
        daemon={daemon}
        loadError={loadError}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/nodes/daemon/rebuild', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const result = await apiJson<{ started?: boolean; message?: string }>(c, '/api/install/daemon/rebuild', {
      method: 'POST',
    }).catch(() => null);
    if (!result?.ok && result?.status !== 409) {
      return c.redirect(`/admin/nodes?error=${encodeURIComponent(apiErrorMessage(result?.data, 'Could not start the daemon build.'))}`);
    }
    return c.redirect('/admin/nodes?daemon=1');
  });

  app.get('/admin/nodes/create', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    return c.html(
      <AdminNodeFormPage user={user} error={c.req.query('error')} settings={settings} path={c.req.path} />,
    );
  });

  app.post('/admin/nodes/create', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    const result = await apiJson<{ data?: CreatedNode; error?: string }>(c, '/api/nodes', {
      method: 'POST',
      body: JSON.stringify({
        name: formValue(body.name),
        address: formValue(body.address),
        ram: formValue(body.ram),
        cpu: formValue(body.cpu),
        disk: formValue(body.disk),
        port: formValue(body.port),
      }),
    });
    if (!result.ok || !result.data?.data) {
      return c.redirect(`/admin/nodes/create?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not create the node.'))}`);
    }
    /** Show the one-time key in a no-store response instead of a redirect. */
    c.header('Cache-Control', 'no-store');
    return c.html(
      <AdminNodeFormPage
        user={user}
        created={result.data.data}
        panelUrl={new URL(c.req.url).origin}
        notice="Node created."
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.get('/admin/nodes/:id/edit', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const { item, loadError } = await apiItem<AdminNode>(c, `/api/nodes/${encodeURIComponent(c.req.param('id'))}`);
    if (loadError) {
      return c.html(<ErrorPage message="Could not load the node from the API." user={user} settings={settings} path={c.req.path} />, 500);
    }
    if (!item) return c.html(<NotFoundPage user={user} settings={settings} path={c.req.path} />, 404);
    return c.html(
      <AdminNodeFormPage
        user={user}
        target={item}
        panelUrl={new URL(c.req.url).origin}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/nodes/:id/setup', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const id = c.req.param('id');
    const [nodeResult, keyResult] = await Promise.all([
      apiItem<AdminNode>(c, `/api/nodes/${encodeURIComponent(id)}`),
      apiJson<{ data?: { key?: string }; error?: string }>(c, `/api/nodes/${encodeURIComponent(id)}/key`),
    ]);
    const key = keyResult.ok ? keyResult.data?.data?.key : undefined;
    if (!nodeResult.item || !key) {
      return c.redirect(
        `/admin/nodes/${encodeURIComponent(id)}/edit?error=${encodeURIComponent(apiErrorMessage(keyResult.data, 'Could not load the node key.'))}`,
      );
    }
    c.header('Cache-Control', 'no-store');
    return c.html(
      <AdminNodeFormPage
        user={user}
        target={nodeResult.item}
        setupKey={key}
        panelUrl={new URL(c.req.url).origin}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/nodes/:id/key', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const action = formValue(body.action);
    const payload = action === 'custom' ? { key: formValue(body.key).trim() } : {};
    const result = await apiJson<{ data?: CreatedNode; error?: string }>(c, `/api/nodes/${encodeURIComponent(id)}/key`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (!result.ok || !result.data?.data?.key) {
      return c.redirect(
        `/admin/nodes/${encodeURIComponent(id)}/edit?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not change the node key.'))}`,
      );
    }
    c.header('Cache-Control', 'no-store');
    return c.html(
      <AdminNodeFormPage
        user={user}
        target={result.data.data}
        setupKey={result.data.data.key}
        panelUrl={new URL(c.req.url).origin}
        notice={action === 'custom' ? 'Node key updated.' : 'New node key generated.'}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/nodes/:id/edit', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, `/api/nodes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: formValue(body.name),
        address: formValue(body.address),
        ram: formValue(body.ram),
        cpu: formValue(body.cpu),
        disk: formValue(body.disk),
        port: formValue(body.port),
        allocatedPorts: parsePortInput(formValue(body.allocatedPorts)),
      }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/nodes/${encodeURIComponent(id)}/edit?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save the node.'))}`);
    }
    return c.redirect('/admin/nodes?notice=Node updated.');
  });

  app.post('/admin/nodes/:id/delete', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const result = await apiJson<{ error?: string }>(c, `/api/nodes/${encodeURIComponent(c.req.param('id'))}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      return c.redirect(`/admin/nodes?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not delete the node.'))}`);
    }
    return c.redirect('/admin/nodes?notice=Node deleted.');
  });

  // ── Admin images / eggs ────────────────────────────────────────────────────
  app.get('/admin/images', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const { items, loadError } = await apiList<AdminImage>(c, '/api/images');
    return c.html(
      <AdminImagesPage
        user={user}
        images={items}
        loadError={loadError}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.get('/admin/images/create', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    return c.html(
      <AdminImageFormPage user={user} error={c.req.query('error')} settings={settings} path={c.req.path} />,
    );
  });

  app.post('/admin/images/create', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    const result = await apiJson<{ data?: AdminImage; error?: string }>(c, '/api/images', {
      method: 'POST',
      body: JSON.stringify(imagePayload(body)),
    });
    if (!result.ok) {
      return c.redirect(`/admin/images/create?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not create the image.'))}`);
    }
    const id = result.data?.data?.id;
    return c.redirect(id ? `/admin/images/${id}/edit?notice=Image created.` : '/admin/images?notice=Image created.');
  });

  app.get('/admin/images/import', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    return c.html(
      <AdminImageImportPage user={user} error={c.req.query('error')} settings={settings} path={c.req.path} />,
    );
  });

  app.post('/admin/images/import', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    const result = await apiJson<{ data?: AdminImage; error?: string }>(c, '/api/images/import', {
      method: 'POST',
      body: JSON.stringify({ json: formValue(body.json) }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/images/import?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not import the egg JSON.'))}`);
    }
    const id = result.data?.data?.id;
    return c.redirect(id ? `/admin/images/${id}/edit?notice=Image imported.` : '/admin/images?notice=Image imported.');
  });

  // ── Admin community image store ───────────────────────────────────────────
  app.get('/admin/images/store', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const [catalogResult, installed] = await Promise.all([
      loadCommunityImages(),
      apiList<AdminImage>(c, '/api/images'),
    ]);
    return c.html(
      <AdminImagesStorePage
        user={user}
        images={catalogResult.catalog.images}
        sources={catalogResult.catalog.sources}
        installedNames={installed.items
          .map((image) => image.name)
          .filter((name): name is string => typeof name === 'string' && name.length > 0)}
        updatedAt={catalogResult.catalog.updatedAt}
        description={catalogResult.catalog.description}
        catalogError={catalogResult.error}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/images/store/install', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    const { catalog } = await loadCommunityImages();
    const entry = catalog.images.find((image) => image.name === formValue(body.name));
    if (!entry) {
      return c.redirect(`/admin/images/store?error=${encodeURIComponent('That image is no longer in the catalog.')}`);
    }
    const result = await apiJson<{ data?: AdminImage; error?: string }>(c, '/api/images/import', {
      method: 'POST',
      body: JSON.stringify({ json: imageJson(entry) }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/images/store?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not install the Airlink image.'))}`);
    }
    return c.redirect(`/admin/images?notice=${encodeURIComponent(`${entry.name} installed.`)}`);
  });

  app.get('/admin/images/:id/edit', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const { item, loadError } = await apiItem<AdminImage>(c, `/api/images/${encodeURIComponent(c.req.param('id'))}`);
    if (loadError) {
      return c.html(<ErrorPage message="Could not load the image from the API." user={user} settings={settings} path={c.req.path} />, 500);
    }
    if (!item) return c.html(<NotFoundPage user={user} settings={settings} path={c.req.path} />, 404);
    return c.html(
      <AdminImageFormPage
        user={user}
        target={item}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/images/:id/edit', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const id = c.req.param('id');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, `/api/images/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(imagePayload(body)),
    });
    if (!result.ok) {
      return c.redirect(`/admin/images/${encodeURIComponent(id)}/edit?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save the image.'))}`);
    }
    return c.redirect(`/admin/images/${encodeURIComponent(id)}/edit?notice=Changes saved.`);
  });

  app.post('/admin/images/:id/delete', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const result = await apiJson<{ error?: string }>(c, `/api/images/${encodeURIComponent(c.req.param('id'))}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      return c.redirect(`/admin/images?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not delete the image.'))}`);
    }
    return c.redirect('/admin/images?notice=Image deleted.');
  });

  // ── Admin servers directory + creation ────────────────────────────────────
  app.get('/admin/servers', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const { items, loadError } = await apiList<ServerSummary>(c, '/api/servers');
    return c.html(
      <ServersPage
        user={user}
        servers={items}
        admin
        loadError={loadError}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  // ── Admin server creation ─────────────────────────────────────────────────
  app.get('/admin/servers/create', async (c) => {
    const [user, settings, catalog] = await Promise.all([
      currentUser(c),
      panelSettings(c),
      creationCatalog(c),
    ]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    return c.html(
      <CreateServerPage
        user={user}
        mode="admin"
        catalog={catalog}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/servers/create', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    const result = await apiJson<{ data?: ServerSummary; error?: string }>(c, '/api/servers', {
      method: 'POST',
      body: JSON.stringify(serverPayload(body, true)),
    });
    if (!result.ok) {
      return c.redirect(`/admin/servers/create?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not create the server.'))}`);
    }
    const uuid = result.data?.data?.UUID;
    return c.redirect(uuid
      ? `/server/${encodeURIComponent(uuid)}/?created=1`
      : '/admin?notice=Server created.');
  });

  // ── Admin server edit ─────────────────────────────────────────────────────
  app.get('/admin/servers/:uuid/edit', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const uuid = c.req.param('uuid');
    const serverResult = await apiJson<{ data: ServerSummary }>(c, `/api/servers/${encodeURIComponent(uuid)}`);
    if (!serverResult.ok) return c.redirect('/admin/servers?error=Server not found.');
    const server = serverResult.data?.data;
    if (!server) return c.redirect('/admin/servers?error=Server not found.');

    const [nodesResult, usersResult, imagesResult] = await Promise.all([
      apiJson<{ data: Array<{ id: number; name: string; address: string }> }>(c, '/api/nodes'),
      apiJson<{ data: Array<{ id: number; username: string | null; email: string }> }>(c, '/api/users'),
      apiJson<{ data: Array<{ id: number; name: string }> }>(c, '/api/images'),
    ]);
    const nodes = nodesResult.ok ? nodesResult.data?.data ?? [] : [];
    const users = usersResult.ok ? usersResult.data?.data ?? [] : [];
    const images = imagesResult.ok ? imagesResult.data?.data ?? [] : [];

    return c.html(
      <AdminServerEditPage
        user={user}
        server={server}
        nodes={nodes}
        users={users}
        images={images}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/servers/:uuid/edit', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const uuid = c.req.param('uuid');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: formValue(body.name),
        description: formValue(body.description),
        ownerId: formValue(body.ownerId),
        nodeId: formValue(body.nodeId),
        imageId: formValue(body.imageId),
        Memory: formValue(body.Memory),
        Cpu: formValue(body.Cpu),
        Storage: formValue(body.Storage),
        StartCommand: formValue(body.StartCommand),
        allowStartupEdit: body.allowStartupEdit === 'true',
        Suspended: body.Suspended === 'true',
      }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/servers/${encodeURIComponent(uuid)}/edit?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not update the server.'))}`);
    }
    return c.redirect(`/admin/servers/${encodeURIComponent(uuid)}/edit?notice=Server updated.`);
  });

  app.post('/admin/servers/:uuid/reinstall', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const uuid = c.req.param('uuid');
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/reinstall`, {
      method: 'POST',
    });
    if (!result.ok) {
      return c.redirect(`/admin/servers/${encodeURIComponent(uuid)}/edit?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not reinstall the server.'))}`);
    }
    return c.redirect(`/admin/servers/${encodeURIComponent(uuid)}/edit?notice=Reinstall started.`);
  });

  app.post('/admin/servers/bulk', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const form = await c.req.formData();
    const uuids = form.getAll('uuids').map((value) => String(value)).filter(Boolean);
    const action = String(form.get('action') || '');
    if (!uuids.length) return c.redirect('/admin/servers?error=No servers selected.');
    const result = await apiJson<{ data?: { affected?: number }; error?: string }>(c, '/api/servers/bulk', {
      method: 'POST',
      body: JSON.stringify({ uuids, action }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/servers?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not apply the bulk action.'))}`);
    }
    const affected = result.data?.data?.affected ?? 0;
    const label = action === 'delete' ? 'deleted' : action === 'suspend' ? 'suspended' : 'unsuspended';
    return c.redirect(`/admin/servers?notice=${encodeURIComponent(`${affected} server${affected === 1 ? '' : 's'} ${label}.`)}`);
  });

  app.post('/admin/servers/:uuid/delete', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const uuid = c.req.param('uuid');
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      return c.redirect(`/admin/servers/${encodeURIComponent(uuid)}/edit?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not delete the server.'))}`);
    }
    return c.redirect('/admin/servers?notice=Server deleted.');
  });

  async function renderServerWorkspace(c: Context, tab: ServerTab) {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid') ?? '';
    const { server, error } = await loadWorkspaceServer(c, uuid);
    let status: ServerStatus | null = null;
    let files: ServerFiles | null = null;
    let startup: ServerStartup | null = null;
    let backups: ServerBackup[] = [];
    let sftp: SftpCredential | null = null;
    let worlds: ServerWorld[] | null = null;
    let panel: import('./lib/types').ServerPanelInfo | null = null;
    let panelData: unknown = null;
    let loadError: string | null = null;
    const base = `/api/servers/${encodeURIComponent(uuid)}`;
    if (server) {
      try {
        const panelResult = await apiJson<{ data: import('./lib/types').ServerPanelInfo }>(c, `${base}/panel`);
        if (panelResult.ok) panel = panelResult.data?.data ?? null;
        if (String(tab).startsWith('panel-')) {
          const screenId = String(tab).slice(6);
          const screen = panel?.config?.screens.find((entry: { id: string }) => entry.id === screenId) ?? null;
          if (screen) {
            if (screen.type === 'plugins') {
              const pluginsResult = await apiJson<{ data: unknown }>(c, `${base}/plugins`);
              if (pluginsResult.ok) panelData = pluginsResult.data?.data ?? null;
            } else if (screen.type === 'players') {
              const playersResult = await apiJson<{ data: unknown }>(c, `${base}/players`);
              if (playersResult.ok) panelData = playersResult.data?.data ?? null;
            } else {
              const propsResult = await apiJson<{ data: unknown }>(c, `${base}/panel/properties?screen=${encodeURIComponent(screen.id)}`);
              if (propsResult.ok) panelData = propsResult.data?.data ?? null;
            }
          }
        }
        if (tab === 'console') {
          const result = await apiJson<{ data: ServerStatus }>(c, `${base}/status`);
          if (result.ok) status = result.data?.data ?? null;
        } else if (tab === 'files') {
          const path = c.req.query('path') || '/';
          const result = await apiJson<{ data: ServerFiles }>(
            c,
            `${base}/files?path=${encodeURIComponent(path)}`,
          );
          if (result.ok) files = result.data?.data ?? null;
        } else if (tab === 'startup') {
          const result = await apiJson<{ data: ServerStartup }>(c, `${base}/startup`);
          if (result.ok) startup = result.data?.data ?? null;
        } else if (tab === 'backups') {
          const result = await apiJson<{ data: ServerBackup[] }>(c, `${base}/backups`);
          if (result.ok) backups = result.data?.data ?? [];
        } else if (tab === 'sftp') {
          const result = await apiJson<{ data: SftpCredential | null }>(c, `${base}/sftp`);
          if (result.ok) sftp = result.data?.data ?? null;
        } else if (tab === 'worlds') {
          const result = await apiJson<{ data: ServerWorld[] }>(c, `${base}/worlds`);
          if (result.ok) worlds = result.data?.data ?? [];
        }
      } catch {
        // The workspace still renders with its offline/empty state.
      }
    }
    if (c.req.query('error')) loadError = c.req.query('error') ?? null;
    const notice = c.req.query('created') === '1'
      ? 'Server created. Use the console and file manager once the daemon is configured.'
      : c.req.query('notice');
    const canDelete = user.isAdmin || settings.allowUserDeleteServer === true;
    return c.html(
      <ServerWorkspacePage
        user={user}
        server={server}
        tab={tab}
        error={error ?? loadError}
        notice={notice}
        status={status}
        files={files}
        startup={startup}
        backups={backups}
        sftp={sftp}
        worlds={worlds}
        panel={panel}
        panelData={panelData}
        canDelete={canDelete}
        settings={settings}
        path={c.req.path}
      />,
    );
  }

  app.get('/server/:uuid/', async (c) => renderServerWorkspace(c, 'console'));
  app.get('/server/:uuid/:tab', async (c) => {
    const requested = c.req.param('tab');
    const known = ['console', 'files', 'worlds', 'startup', 'backups', 'sftp', 'settings'];
    const tab = known.includes(requested) || requested.startsWith('panel-')
      ? requested as ServerTab
      : null;
    if (!tab) return c.notFound();
    return renderServerWorkspace(c, tab);
  });

  /** Image panel properties: field_* inputs are written to the screen's properties file. */
  app.post('/server/:uuid/panel/properties', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const body = await c.req.parseBody();
    const screen = formValue(body.screen);
    const values: Record<string, string> = {};
    for (const [key, raw] of Object.entries(body)) {
      if (!key.startsWith('field_')) continue;
      values[key.slice(6)] = formValue(raw);
    }
    const back = `/server/${encodeURIComponent(uuid)}/panel-${encodeURIComponent(screen)}?tab=properties`;
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/panel/properties`, {
      method: 'PUT',
      body: JSON.stringify({ screen, values }),
    });
    if (!result.ok) {
      return c.redirect(`/server/${encodeURIComponent(uuid)}/panel-${encodeURIComponent(screen)}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save the settings.'))}`);
    }
    return c.redirect(`/server/${encodeURIComponent(uuid)}/panel-${encodeURIComponent(screen)}?notice=${encodeURIComponent('Settings saved. Restart the server to apply changes.')}`);
  });

  app.post('/server/:uuid/plugins/install', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const body = await c.req.parseBody();
    const result = await apiJson<{ data?: { fileName?: string; assignedPorts?: Array<{ label: string; port: string }> }; error?: string; code?: string }>(
      c,
      `/api/servers/${encodeURIComponent(uuid)}/plugins/install`,
      { method: 'POST', body: JSON.stringify({ pluginId: formValue(body.pluginId) }) },
    );
    if (!result.ok) {
      return c.redirect(`/server/${encodeURIComponent(uuid)}/panel-plugins?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not install the plugin.'))}`);
    }
    const ports = result.data?.data?.assignedPorts ?? [];
    const portText = ports.length > 0
      ? ` Assigned ${ports.map((entry: { label: string; port: string }) => `${entry.label} port ${entry.port}`).join(', ')}.`
      : '';
    return c.redirect(`/server/${encodeURIComponent(uuid)}/panel-plugins?notice=${encodeURIComponent(`Plugin installed.${portText} Restart the server to load it.`)}`);
  });

  app.post('/server/:uuid/plugins/:file/delete', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const file = c.req.param('file') ?? '';
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/plugins/${encodeURIComponent(file)}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      return c.redirect(`/server/${encodeURIComponent(uuid)}/panel-plugins?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not remove the plugin.'))}`);
    }
    return c.redirect(`/server/${encodeURIComponent(uuid)}/panel-plugins?notice=${encodeURIComponent('Plugin removed. Restart the server to apply.')}`);
  });

  app.post('/server/:uuid/players/action', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const body = await c.req.parseBody();
    const action = formValue(body.action);
    const player = formValue(body.player);
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/players/action`, {
      method: 'POST',
      body: JSON.stringify({
        action,
        player,
        item: formValue(body.item),
        count: formValue(body.count),
        reason: formValue(body.reason),
      }),
    });
    if (!result.ok) {
      return c.redirect(`/server/${encodeURIComponent(uuid)}/panel-players?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not run the player action.'))}`);
    }
    return c.redirect(`/server/${encodeURIComponent(uuid)}/panel-players?notice=${encodeURIComponent(`Sent ${action} for ${player}.`)}`);
  });

  /** Server startup edits: the form posts flat fields; variables become an array. */
  app.post('/server/:uuid/startup', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const base = `/server/${encodeURIComponent(uuid)}`;
    const body = await c.req.parseBody();
    const current = await apiJson<{ data: ServerStartup }>(c, `/api/servers/${encodeURIComponent(uuid)}/startup`);
    const startup = current.ok ? current.data?.data : null;
    const variables = (startup?.variables ?? []).map((variable) => ({
      env_variable: variable.env,
      value: formValue(body[`value_${variable.env}`]),
    }));
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/startup`, {
      method: 'PUT',
      body: JSON.stringify({
        startCommand: formValue(body.startCommand),
        dockerImage: formValue(body.dockerImage),
        variables,
      }),
    });
    if (!result.ok) {
      return c.redirect(`${base}/startup?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save startup settings.'))}`);
    }
    return c.redirect(`${base}/startup?notice=Startup settings saved.`);
  });

  /** Server version selection: updates the image variables or Docker image from the live list. */
  app.post('/server/:uuid/version', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const base = `/server/${encodeURIComponent(uuid)}`;
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/version`, {
      method: 'PUT',
      body: JSON.stringify({ version: formValue(body.version) }),
    });
    if (!result.ok) {
      return c.redirect(`${base}/startup?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not change the server version.'))}`);
    }
    return c.redirect(`${base}/startup?notice=Server version updated.`);
  });

  app.post('/server/:uuid/delete', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      return c.redirect(`/server/${encodeURIComponent(uuid)}/settings?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not delete the server.'))}`);
    }
    return c.redirect('/dashboard?notice=Server deleted.');
  });

  app.post('/server/:uuid/eula', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const base = `/server/${encodeURIComponent(uuid)}/settings`;
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/eula`, {
      method: 'POST',
      body: JSON.stringify({ accept: true }),
    });
    if (!result.ok) {
      return c.redirect(`${base}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not write eula.txt.'))}`);
    }
    return c.redirect(`/server/${encodeURIComponent(uuid)}/?notice=${encodeURIComponent('Minecraft EULA accepted. Start the server again.')}`);
  });

  app.post('/server/:uuid/reinstall', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const base = `/server/${encodeURIComponent(uuid)}/settings`;
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/reinstall`, {
      method: 'POST',
    });
    if (!result.ok) {
      return c.redirect(`${base}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not reinstall the server.'))}`);
    }
    return c.redirect(`/server/${encodeURIComponent(uuid)}/settings?notice=Reinstall started.`);
  });

  // ── Server backups + SFTP (daemon-backed) ─────────────────────────────────
  app.post('/server/:uuid/backups/create', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const base = `/server/${encodeURIComponent(uuid)}/backups`;
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/backups`, {
      method: 'POST',
      body: JSON.stringify({ name: formValue(body.name) }),
    });
    if (!result.ok) {
      return c.redirect(`${base}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not create the backup.'))}`);
    }
    return c.redirect(`${base}?notice=Backup created.`);
  });

  app.post('/server/:uuid/backups/:id/restore', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const base = `/server/${encodeURIComponent(uuid)}/backups`;
    const result = await apiJson<{ error?: string }>(
      c,
      `/api/servers/${encodeURIComponent(uuid)}/backups/${encodeURIComponent(c.req.param('id'))}/restore`,
      { method: 'POST' },
    );
    if (!result.ok) {
      return c.redirect(`${base}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not restore the backup.'))}`);
    }
    return c.redirect(`${base}?notice=Backup restored.`);
  });

  app.post('/server/:uuid/backups/:id/delete', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const base = `/server/${encodeURIComponent(uuid)}/backups`;
    const result = await apiJson<{ error?: string }>(
      c,
      `/api/servers/${encodeURIComponent(uuid)}/backups/${encodeURIComponent(c.req.param('id'))}`,
      { method: 'DELETE' },
    );
    if (!result.ok) {
      return c.redirect(`${base}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not delete the backup.'))}`);
    }
    return c.redirect(`${base}?notice=Backup deleted.`);
  });

  app.post('/server/:uuid/sftp/create', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const base = `/server/${encodeURIComponent(uuid)}/sftp`;
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/sftp`, {
      method: 'POST',
    });
    if (!result.ok) {
      return c.redirect(`${base}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not generate SFTP credentials.'))}`);
    }
    return c.redirect(`${base}?notice=SFTP credentials generated.`);
  });

  app.post('/server/:uuid/sftp/delete', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid');
    const base = `/server/${encodeURIComponent(uuid)}/sftp`;
    const result = await apiJson<{ error?: string }>(c, `/api/servers/${encodeURIComponent(uuid)}/sftp`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      return c.redirect(`${base}?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not revoke SFTP credentials.'))}`);
    }
    return c.redirect(`${base}?notice=SFTP access revoked.`);
  });

  app.get('/server/:uuid/files/edit/*', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid') ?? '';
    const { server, error } = await loadWorkspaceServer(c, uuid);
    if (!server) {
      return c.html(
        <ServerWorkspacePage user={user} server={null} tab="files" error={error} settings={settings} path={c.req.path} />,
        404,
      );
    }
    const rawPath = c.req.path.split('/files/edit/')[1] ?? '';
    const filePath = `/${decodeURIComponent(rawPath).replace(/^\/+/, '')}`;
    let content = '';
    let loadError: string | null = null;
    try {
      const response = await apiFetch(
        c,
        `/api/servers/${encodeURIComponent(uuid)}/files/content?path=${encodeURIComponent(filePath)}`,
      );
      if (response.ok) content = await response.text();
      else loadError = 'The file could not be read. It may have been removed on the node.';
    } catch {
      loadError = 'The daemon is unavailable.';
    }
    return c.html(
      <ServerFileEditorPage
        user={user}
        server={server}
        filePath={filePath}
        content={content}
        error={loadError}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/server/:uuid/settings', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    const uuid = c.req.param('uuid') ?? '';
    const body = await c.req.parseBody();
    const result = await apiJson<{ data?: ServerSummary; error?: string }>(
      c,
      `/api/servers/${encodeURIComponent(uuid)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ name: formValue(body.name), description: formValue(body.description) }),
      },
    );
    if (!result.ok) {
      return c.redirect(`/server/${encodeURIComponent(uuid)}/settings?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save settings.'))}`);
    }
    return c.redirect(`/server/${encodeURIComponent(uuid)}/settings?notice=Settings saved.`);
  });

  // ── Admin analytics ───────────────────────────────────────────────────────
  app.get('/admin/analytics', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const tab = c.req.query('tab') === 'smoke' ? 'smoke' : 'overview';
    const [result, smokeResult] = await Promise.all([
      tab === 'overview'
        ? apiJson<{ data: AnalyticsSummary }>(c, '/api/admin/analytics/summary').catch(() => null)
        : Promise.resolve(null),
      apiJson<{ data: SmokeState }>(c, '/api/admin/analytics/smoke').catch(() => null),
    ]);
    return c.html(
      <AdminAnalyticsPage
        user={user}
        summary={result?.ok ? (result.data?.data ?? null) : null}
        smoke={smokeResult?.ok ? (smokeResult.data?.data ?? null) : null}
        tab={tab}
        settings={settings}
        path={c.req.path}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
      />,
    );
  });

  app.post('/admin/analytics/collect', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.redirect('/admin');
    const result = await apiJson<{ error?: string }>(c, '/api/admin/analytics/collect', { method: 'POST' });
    if (!result.ok) {
      return c.redirect(`/admin/analytics?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not collect player stats.'))}`);
    }
    return c.redirect('/admin/analytics?notice=Player stats sample saved.');
  });

  app.post('/admin/analytics/smoke', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    const raw = body.scenario;
    const scenarios = Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : [];
    const result = await apiJson<{ error?: string }>(c, '/api/admin/analytics/smoke', {
      method: 'POST',
      body: JSON.stringify({ scenarios }),
    }).catch(() => null);
    if (!result?.ok) {
      return c.redirect(`/admin/analytics?tab=smoke&error=${encodeURIComponent(apiErrorMessage(result?.data, 'Could not start the smoke test.'))}`);
    }
    return c.redirect('/admin/analytics?tab=smoke&notice=Smoke test started. It ramps each selected scenario and stops at the first failing level.');
  });

  app.post('/admin/analytics/smoke/stop', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const result = await apiJson<{ error?: string }>(c, '/api/admin/analytics/smoke/stop', { method: 'POST' }).catch(() => null);
    if (!result?.ok) {
      return c.redirect(`/admin/analytics?tab=smoke&error=${encodeURIComponent(apiErrorMessage(result?.data, 'Could not stop the smoke test.'))}`);
    }
    return c.redirect('/admin/analytics?tab=smoke&notice=Smoke test stopped. Partial results are saved below.');
  });

  // ── Admin security settings ───────────────────────────────────────────────
  // Old security URL: security lives in the Settings page now.
  app.get('/admin/security', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    return c.redirect(user.isAdmin ? '/admin/settings?tab=security' : '/dashboard');
  });

  app.post('/admin/security', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.redirect('/admin');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, '/api/settings/security', {
      method: 'PUT',
      body: JSON.stringify({
        allowRegistration: formBool(body.allowRegistration),
        rateLimitEnabled: formBool(body.rateLimitEnabled),
        rateLimitRpm: formValue(body.rateLimitRpm),
        loginMaxAttempts: formValue(body.loginMaxAttempts),
        loginLockoutMinutes: formValue(body.loginLockoutMinutes),
        uploadLimit: formValue(body.uploadLimit),
        hashApiKeys: formBool(body.hashApiKeys),
        enforceDaemonHttps: formBool(body.enforceDaemonHttps),
        behindReverseProxy: formBool(body.behindReverseProxy),
      }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/settings?tab=security&error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not save security settings.'))}`);
    }
    return c.redirect('/admin/settings?tab=security&notice=Security settings saved.');
  });

  app.post('/admin/security/ban', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.redirect('/admin');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, '/api/settings/security/ban-ip', {
      method: 'POST',
      body: JSON.stringify({ ip: formValue(body.ip) }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/settings?tab=security&error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not ban the IP address.'))}`);
    }
    return c.redirect('/admin/settings?tab=security&notice=IP address banned.');
  });

  app.post('/admin/security/unban', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.redirect('/admin');
    const body = await c.req.parseBody();
    const result = await apiJson<{ error?: string }>(c, '/api/settings/security/unban-ip', {
      method: 'POST',
      body: JSON.stringify({ ip: formValue(body.ip) }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/settings?tab=security&error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not unban the IP address.'))}`);
    }
    return c.redirect('/admin/settings?tab=security&notice=IP address unbanned.');
  });

  // ── Global search ─────────────────────────────────────────────────────────
  app.get('/search', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    const query = (c.req.query('q') ?? '').trim();
    let results: SearchResult[] = [];
    let loadError = false;
    if (query) {
      const result = await apiJson<{ results: SearchResult[] }>(
        c,
        `/api/search?q=${encodeURIComponent(query)}`,
      ).catch(() => null);
      loadError = !result?.ok;
      results = result?.ok ? (result.data?.results ?? []) : [];
    }
    return c.html(
      <SearchPage
        user={user}
        query={query}
        results={results}
        loadError={loadError}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  // ── Admin API keys ────────────────────────────────────────────────────────
  app.get('/admin/api-keys', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const { items, loadError } = await apiList<ApiKeySummary>(c, '/api/keys');
    return c.html(
      <AdminApiKeysPage
        user={user}
        keys={items}
        loadError={loadError}
        notice={c.req.query('notice')}
        error={c.req.query('error')}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/api-keys', async (c) => {
    const [user, settings] = await Promise.all([currentUser(c), panelSettings(c)]);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} settings={settings} path={c.req.path} />, 403);
    const body = await c.req.parseBody({ all: true });
    // With `all: true` every field is an array; take the first text value.
    const field = (value: unknown): string => {
      if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : '';
      return formValue(value);
    };
    const raw = body.permissions;
    const permissions = (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((entry) => (typeof entry === 'string' ? entry : ''))
      .filter(Boolean);
    const result = await apiJson<{ data?: ApiKeySummary; error?: string }>(c, '/api/keys', {
      method: 'POST',
      body: JSON.stringify({
        name: field(body.name),
        description: field(body.description),
        permissions,
      }),
    });
    if (!result.ok || !result.data?.data) {
      return c.redirect(`/admin/api-keys?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not create the API key.'))}`);
    }
    /** The raw key is returned only on this no-store response. */
    const { items, loadError } = await apiList<ApiKeySummary>(c, '/api/keys');
    c.header('Cache-Control', 'no-store');
    return c.html(
      <AdminApiKeysPage
        user={user}
        keys={items}
        loadError={loadError}
        notice="API key created."
        createdKey={result.data.data.key}
        createdName={result.data.data.name}
        settings={settings}
        path={c.req.path}
      />,
    );
  });

  app.post('/admin/api-keys/:id/toggle', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} path={c.req.path} />, 403);
    const body = await c.req.parseBody();
    const active = formValue(body.active) === 'true';
    const result = await apiJson<{ error?: string }>(c, `/api/keys/${encodeURIComponent(c.req.param('id'))}`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    });
    if (!result.ok) {
      return c.redirect(`/admin/api-keys?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not update the API key.'))}`);
    }
    return c.redirect(`/admin/api-keys?notice=${active ? 'API key enabled.' : 'API key disabled.'}`);
  });

  app.post('/admin/api-keys/:id/delete', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} path={c.req.path} />, 403);
    const result = await apiJson<{ error?: string }>(c, `/api/keys/${encodeURIComponent(c.req.param('id'))}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      return c.redirect(`/admin/api-keys?error=${encodeURIComponent(apiErrorMessage(result.data, 'Could not delete the API key.'))}`);
    }
    return c.redirect('/admin/api-keys?notice=API key deleted.');
  });

  // ── Admin theme settings ──────────────────────────────────────────────────
  // Old themes URL: themes live in the Appearance tab of the Settings page now.
  app.get('/admin/settings/themes', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    return c.redirect(user.isAdmin ? '/admin/settings?tab=appearance' : '/dashboard');
  });

  app.post('/admin/settings/themes', async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect('/login');
    if (!user.isAdmin) return c.html(<ForbiddenPage user={user} path={c.req.path} />, 403);

    const back = (query: string) => c.redirect(`/admin/settings?tab=appearance&${query}`);
    const ok = (notice: string) => back(`notice=${encodeURIComponent(notice)}`);
    const fail = (error: string) => back(`error=${encodeURIComponent(error)}`);

    try {
      const body = await c.req.parseBody();
      const action = formValue(body.action);

      if (action === 'activate') {
        const appearance: Record<string, string> = {};
        for (const field of ['theme', 'lightTheme', 'darkTheme']) {
          const value = formValue(body[field]);
          if (value) appearance[field] = value;
        }
        if (Object.keys(appearance).length === 0) return fail('Choose at least one theme to activate.');
        const result = await apiJson(c, '/api/settings/appearance', {
          method: 'PUT',
          body: JSON.stringify(appearance),
        });
        if (!result.ok) return fail(`Could not save appearance (${result.status}).`);
        return ok('Appearance saved.');
      }

      if (action === 'install') {
        const themeId = formValue(body.themeId);
        const community = await loadCommunityIndex();
        const entry = community.themes.find((theme) => theme.id === themeId);
        if (!entry) return fail(`Theme ${themeId || '(unknown)'} is not in the community index.`);
        const installed = await installCommunityTheme(entry);
        return ok(`${installed.name} installed. Select it above to activate it.`);
      }

      if (action === 'install-url') {
        const installed = await installThemeFromUrl(formValue(body.manifestUrl));
        return ok(`${installed.name} installed from URL.`);
      }

      if (action === 'uninstall') {
        const themeId = formValue(body.themeId);
        await uninstallTheme(themeId);
        const settings = await panelSettings(c);
        const reset: Record<string, string> = {};
        for (const field of ['theme', 'lightTheme', 'darkTheme'] as const) {
          if (settings[field] === themeId) reset[field] = 'default';
        }
        if (Object.keys(reset).length > 0) {
          await apiJson(c, '/api/settings/appearance', { method: 'PUT', body: JSON.stringify(reset) });
        }
        return ok(`${themeId} uninstalled.`);
      }

      if (action === 'set-index') {
        await setCommunityIndexSource(formValue(body.indexUrl));
        return ok('Community index updated.');
      }

      return fail('Unknown theme action.');
    } catch (error) {
      return fail(messageFrom(error));
    }
  });

  /**
   * Same-origin API bridge. Lets future browser JS call `/api/...` regardless
   * of which process actually serves it, without duplicating auth logic.
   */
  app.all('/api/*', async (c) => {
    const headers = new Headers();
    for (const name of ['Cookie', 'Content-Type', 'Authorization']) {
      const value = c.req.header(name);
      if (value) headers.set(name, value);
    }
    const method = c.req.method;
    const body = method === 'GET' || method === 'HEAD' ? undefined : await c.req.arrayBuffer();

    try {
      const upstream = await fetch(`${config.apiBaseUrl}${c.req.path}`, {
        method,
        headers,
        body,
        redirect: 'manual',
      });
      const responseHeaders = new Headers();
      for (const name of ['Content-Type', 'Content-Disposition', 'Set-Cookie', 'Location', 'X-Request-Id']) {
        const value = upstream.headers.get(name);
        if (value) responseHeaders.set(name, value);
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: responseHeaders,
      });
    } catch {
      return c.json({ error: 'API unavailable', code: 'API_UNAVAILABLE' }, 502);
    }
  });

  app.notFound(async (c) => {
    return c.html(<NotFoundPage settings={await panelSettings(c)} path={c.req.path} />, 404);
  });
  app.onError(async (error, c) => {
    console.error('[frontend]', error);
    return c.html(
      <ErrorPage message="Please try again or check the logs." settings={await panelSettings(c)} path={c.req.path} />,
      500,
    );
  });

  return app;
}

export default createApp();

import { EmptyState } from '../components/EmptyState';
import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type {
  PanelSettings,
  ServerFiles,
  SessionUser,
  Website,
  WebsiteDomain,
  WebsiteKind,
  WebsiteKindPreset,
} from '../lib/types';
import { config } from '../config';
import { FilesTab, workspaceShellScript } from './server-workspace';

const KIND_GLYPH: Record<WebsiteKind, string> = {
  static: '</>',
  php: 'php',
  node: 'JS',
  python: 'Py',
  docker: 'Docker',
  proxy: 'Proxy',
};

const KIND_LABEL: Record<WebsiteKind, string> = {
  static: 'Static site',
  php: 'PHP / Apache',
  node: 'Node.js',
  python: 'Python',
  docker: 'Docker image',
  proxy: 'Reverse proxy',
};

const KIND_DETAIL: Record<WebsiteKind, string> = {
  static: 'HTML, CSS and JS served by nginx.',
  php: 'PHP 8.3 on Apache with .htaccess support.',
  node: 'Node.js app: npm install, then npm start.',
  python: 'Python app started from app.py.',
  docker: 'Any Docker image that listens on a port.',
  proxy: 'Forward a domain to an external address.',
};

const KIND_PRESETS: Record<WebsiteKind, string[]> = {
  static: ['nginx:alpine', 'nginx:stable-alpine', 'httpd:2.4-alpine'],
  php: ['php:8.3-apache', 'php:8.4-apache', 'php:8.2-apache'],
  node: ['node:22-alpine', 'node:20-alpine', 'node:18-alpine'],
  python: ['python:3.12-slim', 'python:3.13-slim', 'python:3.11-slim'],
  docker: [],
  proxy: [],
};

const SSL_LABEL: Record<string, string> = {
  letsencrypt: "Let's Encrypt",
  internal: 'Self-signed (internal)',
  none: 'No HTTPS (http only)',
};

function statusTone(status: string): string {
  if (status === 'running') return 'running';
  if (status === 'error') return 'error';
  if (status === 'not deployed') return 'pending';
  return 'stopped';
}

type ListProps = {
  user: SessionUser;
  websites: Website[];
  loadError?: boolean;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

/** Website hosting overview: every website the user owns. */
export function WebsitesPage({ user, websites, loadError, settings, path, notice, error }: ListProps) {
  const running = websites.filter((site) => site.status === 'running').length;
  const domains = websites.reduce((count, site) => count + site.domains.length, 0);

  return (
    <Layout title="Websites" user={user} settings={settings} path={path}>
      <PageHeader
        title="Websites"
        subtitle="Host static sites, PHP, Node.js, Python and Docker apps on your nodes, with domains and free HTTPS."
        action={user.isAdmin ? { label: 'New website', href: '/websites/create', primary: true } : undefined}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      {loadError ? (
        <EmptyState
          title="Could not load websites"
          description="The API did not answer. Check that the API process is running and API_BASE_URL is correct."
        />
      ) : (
        <>
          <section class="card-grid">
            <div class="card"><h2>{websites.length}</h2><p class="muted">Websites</p></div>
            <div class="card"><h2>{running}</h2><p class="muted">Running</p></div>
            <div class="card"><h2>{domains}</h2><p class="muted">Domains</p></div>
          </section>

          {websites.length === 0 ? (
            <section class="card section-spacing website-empty">
              <h2>No websites yet</h2>
              <p class="muted section-spacing">
                Pick a website type, add your files, and connect a domain. The node daemon runs
                the site in a container and Caddy gives every domain its HTTPS certificate.
              </p>
              {user.isAdmin && <a class="button button-primary" href="/websites/create">Create your first website</a>}
            </section>
          ) : (
            <section class="website-grid section-spacing">
              {websites.map((site) => (
                <a class="card website-card" href={`/websites/${site.id}`} key={site.id}>
                  <span class={`website-tile kind-${site.kind}`} aria-hidden="true">{KIND_GLYPH[site.kind]}</span>
                  <span class="website-card-main">
                    <span class="website-card-top">
                      <strong>{site.name}</strong>
                      <span class={`badge badge-${statusTone(site.status)}`}>{site.status}</span>
                    </span>
                    <span class="muted small">{KIND_LABEL[site.kind]} · {site.nodeName || 'node'}</span>
                    {site.url ? (
                      <span class="website-url small mono">{site.url}</span>
                    ) : (
                      <span class="muted small">No domain yet · port {site.hostPort}</span>
                    )}
                    {site.domains.length > 0 && (
                      <span class="website-domain-row">
                        {site.domains.slice(0, 3).map((domain) => (
                          <span class="badge badge-neutral" key={domain.id}>{domain.domain}</span>
                        ))}
                        {site.domains.length > 3 && (
                          <span class="muted small">+{site.domains.length - 3} more</span>
                        )}
                      </span>
                    )}
                  </span>
                </a>
              ))}
            </section>
          )}
        </>
      )}
    </Layout>
  );
}

const KIND_SCRIPT = `
(function () {
  var inputs = document.querySelectorAll('input[name="kind"]');
  function sync() {
    var kind = 'static';
    inputs.forEach(function (input) { if (input.checked) kind = input.value; });
    document.querySelectorAll('[data-kind-only]').forEach(function (block) {
      var list = (block.getAttribute('data-kind-only') || '').split(' ');
      block.hidden = list.indexOf(kind) === -1;
    });
    document.querySelectorAll('.website-kind-card').forEach(function (card) {
      var input = card.querySelector('input');
      card.classList.toggle('selected', !!(input && input.checked));
    });
  }
  inputs.forEach(function (input) { input.addEventListener('change', sync); });
  sync();
})();`;

type CreateProps = {
  user: SessionUser;
  kinds: WebsiteKindPreset[];
  nodes: Array<{ id: number; name: string; address: string }>;
  isAdmin?: boolean;
  settings?: PanelSettings;
  path?: string;
  error?: string;
};

/** New website form: choose a type, name it and deploy. */
export function WebsiteCreatePage({ user, kinds, nodes, isAdmin, settings, path, error }: CreateProps) {
  const selected = kinds[0]?.id ?? 'static';

  return (
    <Layout title="New website" user={user} settings={settings} path={path}>
      <PageHeader
        title="New website"
        subtitle="Choose what kind of website you want to host. You can add files and domains right after."
        action={{ label: 'Back to websites', href: '/websites' }}
      />
      <Flash message={error} />

      <form method="post" action="/websites/create" class="card website-form section-spacing">
        <h2>Website type</h2>
        <div class="website-kind-grid">
          {kinds.map((kind) => (
            <label class="website-kind-card" key={kind.id}>
              <input type="radio" name="kind" value={kind.id} checked={kind.id === selected} />
              <span class={`website-tile kind-${kind.id}`} aria-hidden="true">{KIND_GLYPH[kind.id]}</span>
              <span class="website-kind-copy">
                <strong>{kind.label}</strong>
                <span class="muted small">{kind.description}</span>
              </span>
            </label>
          ))}
        </div>

        <h2 class="section-spacing">Details</h2>
        <div class="form-grid section-spacing">
          <label>
            Website name <span class="required">*</span>
            <input name="name" type="text" placeholder="e.g. Portfolio" required maxlength={80} />
          </label>
          {isAdmin && (
            <label>
              Node
              <select name="nodeId">
                {nodes.map((node) => (
                  <option value={node.id} key={node.id}>{node.name} - {node.address}</option>
                ))}
              </select>
            </label>
          )}
          <label data-kind-only="docker">
            Docker image <span class="required">*</span>
            <input name="image" type="text" placeholder="e.g. ghcr.io/me/my-app:latest" />
          </label>
          <label data-kind-only="static php node python docker">
            Container port
            <input name="containerPort" type="number" min="1" max="65535" placeholder="Preset port" />
            <span class="muted small">The port your app listens on inside the container.</span>
          </label>
          <label data-kind-only="static php node python docker">
            Public port
            <input name="hostPort" type="number" min="1" max="65535" placeholder="Auto" />
            <span class="muted small">The port the website is reachable on. Leave empty to auto-assign.</span>
          </label>
          <label class="form-span" data-kind-only="proxy">
            Upstream URL <span class="required">*</span>
            <input name="upstream" type="text" placeholder="http://192.168.1.20:8080" />
            <span class="muted small">The domain forwards to this http(s) address. No container is started.</span>
          </label>
          <label class="form-span" data-kind-only="static php node python docker">
            Start command
            <input name="command" type="text" placeholder="Leave empty to use the preset command" />
            <span class="muted small">Optional. Node.js runs npm start and Python runs app.py by default.</span>
          </label>
          <label class="form-span" data-kind-only="static php node python docker">
            Environment variables
            <textarea name="env" rows={4} spellcheck={false} class="mono" placeholder={'NODE_ENV=production\nAPI_KEY=...'} />
            <span class="muted small">One KEY=VALUE per line. PORT is set automatically.</span>
          </label>
        </div>

        <div class="form-actions">
          <button type="submit" class="button button-primary">Create &amp; deploy</button>
          <a class="button" href="/websites">Cancel</a>
        </div>
      </form>
      <script dangerouslySetInnerHTML={{ __html: KIND_SCRIPT }} />
    </Layout>
  );
}

export type WebsiteTab = 'console' | 'files' | 'domains' | 'software' | 'settings';

const WEBSITE_TABS: Array<{ id: WebsiteTab; label: string }> = [
  { id: 'console', label: 'Console' },
  { id: 'files', label: 'Files' },
  { id: 'domains', label: 'Domains' },
  { id: 'software', label: 'Software' },
  { id: 'settings', label: 'Settings' },
];

const DETAIL_SCRIPT = `
(function () {
  function toast(kind, title, text) {
    if (window.notifications && window.notifications.push) {
      window.notifications.push({ kind: kind, title: title, message: text });
    }
  }
  function copyText(text) {
    if (!text) return;
    function done() { toast('success', 'Copied', text.length > 80 ? text.slice(0, 80) + '…' : text); }
    function fallback() {
      var area = document.createElement('textarea');
      area.value = text; area.setAttribute('readonly', '');
      area.style.position = 'fixed'; area.style.top = '-1000px'; area.style.opacity = '0';
      document.body.appendChild(area); area.select();
      try { document.execCommand('copy'); } catch (e) { /* ignore */ }
      document.body.removeChild(area);
      done();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { toast('error', 'Copy failed', 'Your browser blocked the clipboard.'); });
    } else {
      fallback();
    }
  }
  document.querySelectorAll('[data-copy-value]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var value = btn.getAttribute('data-copy-value') || '';
      var original = btn.textContent;
      copyText(value);
      btn.textContent = 'Copied';
      setTimeout(function () { btn.textContent = original; }, 1400);
    });
  });
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented) return;
    var row = event.target && event.target.closest ? event.target.closest('[data-copy-target]') : null;
    if (!row) return;
    var el = document.getElementById(row.getAttribute('data-copy-target') || '');
    if (el) copyText(el.textContent || '');
  });
  // Live container logs on the Console tab.
  var out = document.getElementById('console-output');
  if (out && out.getAttribute('data-site-id')) {
    var siteId = out.getAttribute('data-site-id');
    var API = window.__AIRLINK_API_BASE__ || '';
    var timer = null;
    var lastText = null;
    function render(text) {
      if (text === lastText) return;
      lastText = text;
      out.textContent = '';
      var lines = String(text || '').split(/\\r?\\n/);
      var shown = 0;
      lines.forEach(function (line) {
        if (!line.trim()) return;
        shown += 1;
        var span = document.createElement('span');
        span.textContent = line;
        var lower = line.toLowerCase();
        if (lower.indexOf('error') !== -1 || lower.indexOf('exception') !== -1 || lower.indexOf('failed') !== -1) span.className = 'line-error';
        else if (lower.indexOf('warn') !== -1) span.className = 'line-warn';
        else if (lower.indexOf('started') !== -1 || lower.indexOf('listening') !== -1 || lower.indexOf('ready') !== -1 || lower.indexOf('info') !== -1) span.className = 'line-info';
        out.appendChild(span);
      });
      if (!shown) {
        var empty = document.createElement('span');
        empty.textContent = 'No log output yet.';
        out.appendChild(empty);
      }
      out.scrollTop = out.scrollHeight;
    }
    function load() {
      fetch(API + '/api/websites/' + encodeURIComponent(siteId) + '/logs?lines=300', { credentials: 'include' })
        .then(function (response) { return response.json(); })
        .then(function (body) {
          if (body && body.data && typeof body.data.logs === 'string') render(body.data.logs);
        })
        .catch(function () {});
    }
    load();
    timer = setInterval(load, 4000);
    var refreshBtn = document.getElementById('website-logs-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', function () { lastText = null; load(); });
    window.addEventListener('airlink:page-leave', function () {
      window.removeEventListener('airlink:page-leave', arguments.callee);
      if (timer) clearInterval(timer);
    });
  }
})();`;

const SOFTWARE_SCRIPT = `
(function () {
  var inputs = document.querySelectorAll('input[name="kind"]');
  var datalist = document.getElementById('websiteImagePresets');
  var PRESETS = ${''}window.__WEBSITE_PRESETS__ || {};
  if (!inputs.length) return;
  function current() {
    var kind = 'static';
    inputs.forEach(function (input) { if (input.checked) kind = input.value; });
    return kind;
  }
  function sync() {
    var kind = current();
    document.querySelectorAll('[data-kind-only]').forEach(function (block) {
      var list = (block.getAttribute('data-kind-only') || '').split(' ');
      block.hidden = list.indexOf(kind) === -1;
    });
    document.querySelectorAll('.website-kind-card').forEach(function (card) {
      var input = card.querySelector('input');
      card.classList.toggle('selected', !!(input && input.checked));
    });
    if (datalist) {
      datalist.textContent = '';
      (PRESETS[kind] || []).forEach(function (value) {
        var opt = document.createElement('option');
        opt.value = value;
        datalist.appendChild(opt);
      });
    }
  }
  inputs.forEach(function (input) { input.addEventListener('change', sync); });
  sync();
})();`;

type ConsoleProps = { site: Website; logs: string; logsError?: string };

function WebsiteConsoleTab({ site, logs, logsError }: ConsoleProps) {
  const needsContainer = site.kind !== 'proxy';
  const base = `/websites/${site.id}`;
  const actionButton = (action: string, label: string, primary = false) => (
    <form method="post" action={`${base}/action`} class="inline-form">
      <input type="hidden" name="action" value={action} />
      <button type="submit" class={`button button-small${primary ? ' button-primary' : ''}`}>{label}</button>
    </form>
  );
  return (
    <div class="flex flex-col lg:flex-row gap-5 mt-6">
      <div class="w-full lg:w-2/3 flex flex-col min-w-0 gap-4">
        {needsContainer ? (
          <>
            {logsError && <p class="flash flash-error">{logsError}</p>}
            <section class="console-card flex-1">
              <div class="website-console-head">
                <span class="muted small">Container logs</span>
                <button type="button" id="website-logs-refresh" class="button button-small">Refresh logs</button>
              </div>
              <div id="console-output" class="console-output mono" data-site-id={site.id} aria-live="polite">{logs}</div>
            </section>
          </>
        ) : (
          <section class="card flex-1">
            <div class="card-heading">
              <div>
                <h2>Reverse proxy</h2>
                <p class="muted small website-card-sub">This website forwards its domains to an upstream address. No container runs for it.</p>
              </div>
            </div>
            <dl class="stats-grid website-dl">
              <div><dt>Upstream</dt><dd class="mono small">{site.upstream}</dd></div>
            </dl>
          </section>
        )}
      </div>

      <div class="w-full lg:w-1/3 mt-4 lg:mt-0 flex flex-col space-y-3">
        <div class="stats-card overflow-hidden card relative" style="--i:0">
          <div class="relative z-10">
            <h2 class="text-sm font-medium text-neutral-500 dark:text-neutral-400">Status</h2>
            <p class="mt-1 text-lg font-medium tracking-tight text-neutral-800 dark:text-white leading-snug">
              <span class={`badge badge-${statusTone(site.status)}`}>{site.status}</span>
            </p>
            {needsContainer ? (
              <div class="power-buttons mt-3 flex flex-wrap gap-2">
                {actionButton('deploy', 'Deploy', true)}
                {actionButton('start', 'Start')}
                {actionButton('stop', 'Stop')}
                {actionButton('restart', 'Restart')}
              </div>
            ) : (
              <form method="post" action={`${base}/domains/sync`} class="inline-form mt-3">
                <button type="submit" class="button button-primary button-small">Sync domains</button>
              </form>
            )}
          </div>
        </div>

        <div class="stats-card overflow-hidden card relative" style="--i:1">
          <div class="relative z-10">
            <h2 class="text-sm font-medium text-neutral-500 dark:text-neutral-400">Address</h2>
            <div class="ip-line">
              <p class="text-sm font-medium font-mono tracking-tight text-neutral-800 dark:text-white break-all">
                {site.url || (site.hostPort ? `public port ${site.hostPort}` : 'no domain yet')}
              </p>
              {site.url && <button type="button" class="button button-small" data-copy-value={site.url}>Copy</button>}
            </div>
          </div>
        </div>

        <div class="stats-card overflow-hidden card relative" style="--i:2">
          <div class="relative z-10">
            <h2 class="text-sm font-medium text-neutral-500 dark:text-neutral-400">Software</h2>
            <p class="mt-1 text-sm font-medium tracking-tight text-neutral-800 dark:text-white leading-snug">{KIND_LABEL[site.kind]}</p>
            {needsContainer && <p class="muted small mono">{site.image}</p>}
          </div>
        </div>

        <div class="stats-card overflow-hidden card relative" style="--i:3">
          <div class="relative z-10">
            <h2 class="text-sm font-medium text-neutral-500 dark:text-neutral-400">Node</h2>
            <p class="mt-1 text-sm font-medium tracking-tight text-neutral-800 dark:text-white leading-snug">{site.nodeName || `#${site.nodeId}`}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

function WebsiteDomainsTab({ site }: { site: Website }) {
  return (
    <section class="card website-tab-card" id="domains">
      <div class="card-heading">
        <div>
          <h2>Domains &amp; HTTPS</h2>
          <p class="muted small website-card-sub">
            Point the domain&apos;s DNS A record at the node address first. The node proxy
            (Caddy) gets and renews the certificate automatically.
          </p>
        </div>
        {site.domains.length > 0 && (
          <form method="post" action={`/websites/${site.id}/domains/sync`} class="inline-form">
            <button type="submit" class="button button-small">Sync domains</button>
          </form>
        )}
      </div>
      {site.domains.length === 0 ? (
        <p class="muted small section-spacing">No domains yet. Add one below.</p>
      ) : (
        <div class="website-domain-list section-spacing">
          {site.domains.map((domain: WebsiteDomain) => (
            <div class="website-domain-item" key={domain.id}>
              <div class="website-domain-info">
                <strong class="mono">{domain.domain}</strong>
                <span class="badge badge-neutral">{SSL_LABEL[domain.ssl] || domain.ssl}</span>
              </div>
              <div class="row-actions">
                <button type="button" class="button button-small" data-copy-value={domain.domain}>Copy</button>
                <form method="post" action={`/websites/${site.id}/domains/${domain.id}/delete`} class="inline-form">
                  <button type="submit" class="button button-small button-danger">Remove</button>
                </form>
              </div>
            </div>
          ))}
        </div>
      )}
      <form method="post" action={`/websites/${site.id}/domains`} class="website-domain-form section-spacing">
        <input name="domain" type="text" placeholder="www.example.com" required maxlength={253} autocomplete="off" />
        <select name="ssl">
          <option value="letsencrypt">HTTPS - Let&apos;s Encrypt</option>
          <option value="internal">HTTPS - self-signed</option>
          <option value="none">No HTTPS (http only)</option>
        </select>
        <button type="submit" class="button button-primary button-small">Add domain</button>
      </form>
    </section>
  );
}

function WebsiteSoftwareTab({ site }: { site: Website }) {
  const envLines = Object.entries(site.env).map(([key, value]) => `${key}=${value}`).join('\n');
  const presets = KIND_PRESETS[site.kind] || [];
  const kindIds = Object.keys(KIND_LABEL) as WebsiteKind[];
  const presetsJson = JSON.stringify(KIND_PRESETS).replace(/</g, '\\u003c');
  return (
    <>
      <form method="post" action={`/websites/${site.id}/software`} class="card website-form stack website-tab-card">
        <div class="card-heading">
          <div>
            <h2>Software</h2>
            <p class="muted small website-card-sub">
              Choose what runs your website: the type, Docker image, ports, start command and
              environment. Save, then deploy from the Console tab to apply changes.
            </p>
          </div>
        </div>
        <div>
          <h2 class="website-form-label">Website type</h2>
          <div class="website-kind-grid">
            {kindIds.map((id) => (
              <label class="website-kind-card" key={id}>
                <input type="radio" name="kind" value={id} checked={site.kind === id} />
                <span class={`website-tile kind-${id}`} aria-hidden="true">{KIND_GLYPH[id]}</span>
                <span class="website-kind-copy">
                  <strong>{KIND_LABEL[id]}</strong>
                  <span class="muted small">{KIND_DETAIL[id]}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
        <div class="form-grid">
          <label data-kind-only="static php node python docker">
            Docker image
            <input name="image" type="text" value={site.image} list="websiteImagePresets" spellcheck={false} placeholder="e.g. node:22-alpine" autocomplete="off" />
            <span class="muted small">Pick a preset or type any image name.</span>
          </label>
          <datalist id="websiteImagePresets">
            {presets.map((preset) => <option value={preset} />)}
          </datalist>
          <label data-kind-only="static php node python docker">
            Container port
            <input name="containerPort" type="number" min="1" max="65535" value={site.containerPort} />
            <span class="muted small">The port your app listens on inside the container.</span>
          </label>
          <label data-kind-only="static php node python docker">
            Public port
            <input name="hostPort" type="number" min="1" max="65535" value={site.hostPort} />
            <span class="muted small">The port Caddy forwards domain traffic to.</span>
          </label>
          <label class="form-span" data-kind-only="proxy">
            Upstream URL
            <input name="upstream" type="text" value={site.upstream} spellcheck={false} placeholder="http://192.168.1.20:8080" />
            <span class="muted small">The domain forwards to this http(s) address. No container is started.</span>
          </label>
          <label class="form-span" data-kind-only="static php node python docker">
            Start command
            <input name="command" type="text" value={site.command} spellcheck={false} placeholder="Leave empty to use the preset command" />
            <span class="muted small">Node.js runs npm start and Python runs app.py by default.</span>
          </label>
          <label class="form-span" data-kind-only="static php node python docker">
            Environment variables
            <textarea name="env" rows={5} spellcheck={false} class="mono">{envLines}</textarea>
            <span class="muted small">One KEY=VALUE per line. PORT is filled in automatically.</span>
          </label>
        </div>
        <div class="form-actions">
          <button type="submit" class="button button-primary">Save software</button>
          <a class="button" href={`/websites/${site.id}/console`}>Go to console</a>
        </div>
      </form>
      <script dangerouslySetInnerHTML={{ __html: `window.__WEBSITE_PRESETS__=${presetsJson};` }} />
      <script dangerouslySetInnerHTML={{ __html: SOFTWARE_SCRIPT }} />
    </>
  );
}

function WebsiteSettingsTab({ site }: { site: Website }) {
  return (
    <>
      <form method="post" action={`/websites/${site.id}/settings`} class="card website-form stack">
        <div class="card-heading">
          <div>
            <h2>General</h2>
            <p class="muted small website-card-sub">Rename this website. The name is only shown in the panel.</p>
          </div>
        </div>
        <div class="form-grid">
          <label>
            Website name
            <input name="name" type="text" value={site.name} required maxlength={80} />
          </label>
        </div>
        <div class="form-actions">
          <button type="submit" class="button button-primary">Save settings</button>
        </div>
      </form>
      <section class="card danger-zone section-spacing">
        <div class="card-heading">
          <div>
            <h2>Delete website</h2>
            <p class="muted small website-card-sub">Removes the website, its container, files and domains. This cannot be undone.</p>
          </div>
          <form
            method="post"
            action={`/websites/${site.id}/delete`}
            class="inline-form"
            data-confirm="Delete this website, its container, files and domains?"
          >
            <button type="submit" class="button button-danger">Delete website</button>
          </form>
        </div>
      </section>
    </>
  );
}

type WorkspaceProps = {
  user: SessionUser;
  site: Website;
  tab: WebsiteTab;
  logs: string;
  logsError?: string;
  files?: ServerFiles | null;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

/** One website workspace: same tab layout as a server, with console, files and domains. */
export function WebsiteWorkspacePage({
  user,
  site,
  tab,
  logs,
  logsError,
  files,
  settings,
  path,
  notice,
  error,
}: WorkspaceProps) {
  const base = `/websites/${site.id}`;
  const tabLabel = WEBSITE_TABS.find((entry) => entry.id === tab)?.label ?? '';
  return (
    <Layout title={`${site.name} · ${tabLabel}`} user={user} settings={settings} path={path}>
      <script dangerouslySetInnerHTML={{ __html: `window.__AIRLINK_API_BASE__=${JSON.stringify(config.apiBaseUrl)};` }} />
      <PageHeader
        title={site.name}
        subtitle={`${KIND_LABEL[site.kind]} · ${site.nodeName || 'node'} · ${site.url || (site.hostPort ? `public port ${site.hostPort}` : 'no domain yet')}`}
        action={{ label: 'Back to websites', href: '/websites' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      <nav class="server-tabs" aria-label="Website sections">
        {WEBSITE_TABS.map((entry) => (
          <a
            href={`${base}/${entry.id}`}
            class={`server-tab${entry.id === tab ? ' active' : ''}`}
            aria-current={entry.id === tab ? 'page' : undefined}
          >
            {entry.label}
          </a>
        ))}
      </nav>

      {tab === 'console' && <WebsiteConsoleTab site={site} logs={logs} logsError={logsError} />}
      {tab === 'files' && (
        <FilesTab
          files={files}
          filesApi={`/api/websites/${site.id}/files`}
          editBase={`${base}/files`}
        />
      )}
      {tab === 'domains' && <WebsiteDomainsTab site={site} />}
      {tab === 'software' && <WebsiteSoftwareTab site={site} />}
      {tab === 'settings' && <WebsiteSettingsTab site={site} />}

      <script dangerouslySetInnerHTML={{ __html: workspaceShellScript(String(site.id), 'website') }} />
      <script dangerouslySetInnerHTML={{ __html: DETAIL_SCRIPT }} />
    </Layout>
  );
}

import { EmptyState } from '../components/EmptyState';
import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type {
  PanelSettings,
  SessionUser,
  Website,
  WebsiteDomain,
  WebsiteKind,
  WebsiteKindPreset,
} from '../lib/types';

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
  document.querySelectorAll('[data-copy-target]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var el = document.getElementById(btn.getAttribute('data-copy-target') || '');
      if (el) copyText(el.textContent || '');
    });
  });
  var pick = document.getElementById('website-file-pick');
  if (pick) pick.addEventListener('change', function () {
    var file = pick.files && pick.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast('error', 'File too large', 'Pick a text file up to 5 MB.');
      pick.value = '';
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var pathInput = document.getElementById('website-file-path');
      var contentInput = document.getElementById('website-file-content');
      if (pathInput && !pathInput.value) pathInput.value = file.name;
      if (contentInput) contentInput.value = String(reader.result || '');
      toast('info', 'File loaded', file.name + ' is now in the editor. Press "Write file" to save it to the site.');
    };
    reader.onerror = function () { toast('error', 'Could not read file', file.name); };
    reader.readAsText(file);
    pick.value = '';
  });
})();`;

type DetailProps = {
  user: SessionUser;
  site: Website;
  logs: string;
  logsError?: string;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

/** One website: live state, power actions, domains + HTTPS, files, env and logs. */
export function WebsiteDetailPage({ user, site, logs, logsError, settings, path, notice, error }: DetailProps) {
  const needsContainer = site.kind !== 'proxy';
  const envLines = Object.entries(site.env).map(([key, value]) => `${key}=${value}`).join('\n');
  const back = (query: string) => `/websites/${site.id}?${query}`;

  return (
    <Layout title={site.name} user={user} settings={settings} path={path}>
      <PageHeader
        title={site.name}
        subtitle={`${KIND_LABEL[site.kind]} · ${site.nodeName || 'node'} · ${site.url || `public port ${site.hostPort}`}`}
        action={{ label: 'Back to websites', href: '/websites' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      <section class="card website-summary">
        <div class="website-summary-main">
          <div class="website-status-line">
            <span class={`badge badge-${statusTone(site.status)}`}>{site.status}</span>
            <span class="muted small">{KIND_LABEL[site.kind]} · {site.nodeName || `node #${site.nodeId}`}</span>
          </div>
          {site.url ? (
            <div class="website-url-line">
              <a class="website-url mono" href={site.url} target="_blank" rel="noreferrer">{site.url}</a>
              <button type="button" class="button button-small" data-copy-value={site.url}>Copy URL</button>
            </div>
          ) : (
            <p class="muted small website-no-url">Add a domain below to serve this site on a hostname with HTTPS.</p>
          )}
        </div>
        <div class="website-actions-row">
          {needsContainer && (
            <>
              <form method="post" action={`/websites/${site.id}/action`} class="inline-form">
                <input type="hidden" name="action" value="deploy" />
                <button type="submit" class="button button-primary button-small">Deploy</button>
              </form>
              <form method="post" action={`/websites/${site.id}/action`} class="inline-form">
                <input type="hidden" name="action" value="start" />
                <button type="submit" class="button button-small">Start</button>
              </form>
              <form method="post" action={`/websites/${site.id}/action`} class="inline-form">
                <input type="hidden" name="action" value="stop" />
                <button type="submit" class="button button-small">Stop</button>
              </form>
              <form method="post" action={`/websites/${site.id}/action`} class="inline-form">
                <input type="hidden" name="action" value="restart" />
                <button type="submit" class="button button-small">Restart</button>
              </form>
            </>
          )}
          <form
            method="post"
            action={`/websites/${site.id}/delete`}
            class="inline-form"
            data-confirm="Delete this website, its container, files and domains?"
          >
            <button type="submit" class="button button-small button-danger">Delete website</button>
          </form>
        </div>
      </section>
      {site.lastError && <p class="flash flash-error section-spacing">{site.lastError}</p>}

      <div class="website-layout">
        <div class="website-main">
          <section class="card" id="domains">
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

          {needsContainer && (
            <section class="card" id="files">
              <div class="card-heading">
                <div>
                  <h2>Files</h2>
                  <p class="muted small website-card-sub">
                    Write a file into the website folder. Static and PHP sites show it at once;
                    restart Node.js, Python and Docker sites to pick it up. AI agents can send
                    many files in one call with the <code>put_website_files</code> MCP tool.
                  </p>
                </div>
              </div>
              <form method="post" action={`/websites/${site.id}/files`} class="stack section-spacing" id="website-file-form">
                <input type="hidden" name="action" value="write" />
                <div class="website-file-row">
                  <label>
                    File path
                    <input id="website-file-path" name="path" type="text" placeholder="index.html" required spellcheck={false} autocomplete="off" />
                  </label>
                  <label class="website-file-pick" title="Load a file from your computer into the editor">
                    Choose local file…
                    <input id="website-file-pick" type="file" hidden />
                  </label>
                </div>
                <label>
                  File content
                  <textarea id="website-file-content" name="content" rows={10} spellcheck={false} class="mono" placeholder="<!doctype html> ..." />
                </label>
                <div class="form-actions">
                  <button type="submit" class="button button-primary button-small">Write file</button>
                  <span class="muted small">Text files up to 5 MB are loaded into the editor.</span>
                </div>
              </form>
              <details class="website-delete-file">
                <summary>Delete a file</summary>
                <form method="post" action={`/websites/${site.id}/files`} class="website-delete-line">
                  <input type="hidden" name="action" value="delete" />
                  <input name="path" type="text" placeholder="old-file.txt" required spellcheck={false} autocomplete="off" aria-label="File path to delete" />
                  <button type="submit" class="button button-small button-danger">Delete file</button>
                </form>
              </details>
            </section>
          )}

          {needsContainer && (
            <section class="card website-logs-card">
              <div class="card-heading">
                <div>
                  <h2>Logs</h2>
                  <p class="muted small website-card-sub">Last 200 log lines from the website container.</p>
                </div>
                <div class="website-log-actions">
                  <button type="button" class="button button-small" data-copy-target="website-logs">Copy logs</button>
                  <form method="get" action={back('')} class="inline-form">
                    <input type="hidden" name="tab" value="logs" />
                    <button type="submit" class="button button-small">Refresh</button>
                  </form>
                </div>
              </div>
              {logsError ? (
                <p class="flash flash-error section-spacing">{logsError}</p>
              ) : (
                <pre id="website-logs" class="mono website-logs">{logs || 'No log output yet.'}</pre>
              )}
            </section>
          )}
        </div>

        <aside class="website-side">
          <section class="card">
            <h2>Overview</h2>
            <dl class="stats-grid website-dl">
              <div><dt>Type</dt><dd>{KIND_LABEL[site.kind]}</dd></div>
              <div><dt>Node</dt><dd>{site.nodeName || `#${site.nodeId}`}</dd></div>
              {needsContainer && <div><dt>Docker image</dt><dd class="mono small">{site.image}</dd></div>}
              {needsContainer && <div><dt>Container port</dt><dd>{site.containerPort}</dd></div>}
              {needsContainer && <div><dt>Public port</dt><dd>{site.hostPort}</dd></div>}
              {site.kind === 'proxy' && <div><dt>Upstream</dt><dd class="mono small">{site.upstream}</dd></div>}
              {needsContainer && site.command && <div><dt>Start command</dt><dd class="mono small">{site.command}</dd></div>}
              <div><dt>Created</dt><dd>{new Date(site.createdAt).toLocaleDateString()}</dd></div>
            </dl>
          </section>

          <section class="card">
            <h2>Settings</h2>
            <form method="post" action={`/websites/${site.id}/settings`} class="stack website-dl">
              <div class="form-grid">
                <label>
                  Website name
                  <input name="name" type="text" value={site.name} required maxlength={80} />
                </label>
                {needsContainer && (
                  <label>
                    Docker image
                    <input name="image" type="text" value={site.image} spellcheck={false} />
                  </label>
                )}
                {needsContainer && (
                  <label>
                    Container port
                    <input name="containerPort" type="number" min="1" max="65535" value={site.containerPort} />
                  </label>
                )}
                {needsContainer && (
                  <label>
                    Public port
                    <input name="hostPort" type="number" min="1" max="65535" value={site.hostPort} />
                  </label>
                )}
                {site.kind === 'proxy' && (
                  <label>
                    Upstream URL
                    <input name="upstream" type="text" value={site.upstream} spellcheck={false} />
                  </label>
                )}
                {needsContainer && (
                  <label class="form-span">
                    Start command
                    <input name="command" type="text" value={site.command} spellcheck={false} />
                  </label>
                )}
                {needsContainer && (
                  <label class="form-span">
                    Environment variables
                    <textarea name="env" rows={5} spellcheck={false} class="mono">{envLines}</textarea>
                    <span class="muted small">One KEY=VALUE per line. PORT is filled in automatically.</span>
                  </label>
                )}
              </div>
              <div class="form-actions">
                <button type="submit" class="button button-primary button-small">Save settings</button>
                <span class="muted small">Deploy again to apply changes.</span>
              </div>
            </form>
          </section>
        </aside>
      </div>
      <script dangerouslySetInnerHTML={{ __html: DETAIL_SCRIPT }} />
    </Layout>
  );
}

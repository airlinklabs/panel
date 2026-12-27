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
        action={{ label: 'New website', href: '/websites/create', primary: true }}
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
              <a class="button button-primary" href="/websites/create">Create your first website</a>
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

      <section class="card website-actions section-spacing">
        <div class="website-status-line">
          <span class={`badge badge-${statusTone(site.status)}`}>{site.status}</span>
          {site.url && (
            <a class="website-url mono" href={site.url} target="_blank" rel="noreferrer">{site.url}</a>
          )}
          {!site.url && <span class="muted small">Add a domain below to serve this site on a hostname with HTTPS.</span>}
        </div>
        {site.lastError && <p class="flash flash-error section-spacing">{site.lastError}</p>}
        <div class="row-actions section-spacing">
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

      <div class="website-columns">
        <section class="card section-spacing">
          <h2>Overview</h2>
          <dl class="stats-grid">
            <div><dt>Type</dt><dd>{KIND_LABEL[site.kind]}</dd></div>
            <div><dt>Node</dt><dd>{site.nodeName || `#${site.nodeId}`}</dd></div>
            {needsContainer && <div><dt>Docker image</dt><dd class="mono small">{site.image}</dd></div>}
            {needsContainer && <div><dt>Container port</dt><dd>{site.containerPort}</dd></div>}
            {needsContainer && <div><dt>Public port</dt><dd>{site.hostPort}</dd></div>}
            {site.kind === 'proxy' && <div><dt>Upstream</dt><dd class="mono small">{site.upstream}</dd></div>}
            {needsContainer && site.command && <div><dt>Start command</dt><dd class="mono small">{site.command}</dd></div>}
            <div><dt>Created</dt><dd>{new Date(site.createdAt).toLocaleDateString()}</dd></div>
          </dl>
          {site.url && <p class="muted small section-spacing">Website URL: <a href={site.url} target="_blank" rel="noreferrer">{site.url}</a></p>}
        </section>

        <section class="card section-spacing" id="domains">
          <h2>Domains &amp; HTTPS</h2>
          <p class="muted small section-spacing">
            Point the domain's DNS A record at the node address first. The node proxy (Caddy) gets
            and renews the certificate automatically.
          </p>
          <form method="post" action={`/websites/${site.id}/domains`} class="website-domain-form section-spacing">
            <input name="domain" type="text" placeholder="www.example.com" required maxlength={253} />
            <select name="ssl">
              <option value="letsencrypt">HTTPS - Let&apos;s Encrypt</option>
              <option value="internal">HTTPS - self-signed</option>
              <option value="none">No HTTPS (http only)</option>
            </select>
            <button type="submit" class="button button-primary button-small">Add domain</button>
          </form>
          <div class="table-wrap">
            <table class="table admin-table">
              <thead><tr><th>Domain</th><th>HTTPS</th><th>Actions</th></tr></thead>
              <tbody>
                {site.domains.length === 0 ? (
                  <tr><td colspan={3} class="muted">No domains yet.</td></tr>
                ) : site.domains.map((domain: WebsiteDomain) => (
                  <tr key={domain.id}>
                    <td class="mono">{domain.domain}</td>
                    <td><span class="badge badge-neutral">{SSL_LABEL[domain.ssl] || domain.ssl}</span></td>
                    <td>
                      <form method="post" action={`/websites/${site.id}/domains/${domain.id}/delete`} class="inline-form">
                        <button type="submit" class="button button-small button-danger">Remove</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {site.domains.length > 0 && (
            <form method="post" action={`/websites/${site.id}/domains/sync`} class="section-spacing">
              <button type="submit" class="button button-small">Sync domains to node proxy</button>
            </form>
          )}
        </section>

        {needsContainer && (
          <section class="card section-spacing" id="files">
            <h2>Files</h2>
            <p class="muted small section-spacing">
              Write a file into the website folder. Static and PHP sites show it at once; restart
              Node.js, Python and Docker sites to pick it up. AI agents can send many files in one
              call with the <code>put_website_files</code> MCP tool.
            </p>
            <form method="post" action={`/websites/${site.id}/files`} class="stack section-spacing">
              <input type="hidden" name="action" value="write" />
              <label>
                File path
                <input name="path" type="text" placeholder="index.html" required spellcheck={false} />
              </label>
              <label>
                File content
                <textarea name="content" rows={8} spellcheck={false} class="mono" placeholder="&lt;!doctype html&gt; ..." />
              </label>
              <div class="form-actions">
                <button type="submit" class="button button-primary button-small">Write file</button>
              </div>
            </form>
            <form method="post" action={`/websites/${site.id}/files`} class="inline-form section-spacing">
              <input type="hidden" name="action" value="delete" />
              <input name="path" type="text" placeholder="old-file.txt" required spellcheck={false} />
              <button type="submit" class="button button-small button-danger">Delete file</button>
            </form>
          </section>
        )}

        <section class="card section-spacing">
          <h2>Settings</h2>
          <form method="post" action={`/websites/${site.id}/settings`} class="stack section-spacing">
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
              <span class="muted small">Deploy again after saving to apply the changes.</span>
            </div>
          </form>
        </section>

        {needsContainer && (
          <section class="card section-spacing">
            <h2>Logs</h2>
            {logsError ? (
              <p class="flash flash-error">{logsError}</p>
            ) : (
              <pre class="mono website-logs">{logs || 'No log output yet.'}</pre>
            )}
            <form method="get" action={back('')} class="section-spacing">
              <input type="hidden" name="tab" value="logs" />
              <button type="submit" class="button button-small">Refresh logs</button>
            </form>
          </section>
        )}
      </div>
    </Layout>
  );
}

import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { PanelSettings, SessionUser } from '../lib/types';

type ApiParameter = { name: string; in?: string; required?: boolean };
type ApiOperation = {
  summary?: string;
  tags?: string[];
  description?: string;
  parameters?: ApiParameter[];
};
type ApiDocument = {
  info?: { title?: string; version?: string; description?: string };
  servers?: Array<{ url: string; description?: string }>;
  tags?: Array<{ name: string }>;
  paths?: Record<string, Record<string, ApiOperation>>;
};

type Props = {
  user?: SessionUser | null;
  settings?: PanelSettings;
  path?: string;
  doc: ApiDocument | null;
};

type McpTool = { name: string; auth: string; description: string; group: 'Websites' | 'Servers' | 'Panel' };

const MCP_TOOLS: McpTool[] = [
  // Websites
  { group: 'Websites', name: 'deploy_website', auth: 'websites.write', description: 'One-step publish: create the site, write all files, start the container and attach a domain with HTTPS.' },
  { group: 'Websites', name: 'list_websites', auth: 'websites.read', description: 'List websites with their domains, status and URLs.' },
  { group: 'Websites', name: 'get_website', auth: 'websites.read', description: 'Get one website by id, including domains, container status and URL.' },
  { group: 'Websites', name: 'create_website', auth: 'websites.write', description: 'Create a website without files. Kinds: static, php, node, python, docker, proxy.' },
  { group: 'Websites', name: 'put_website_files', auth: 'websites.write', description: 'Write files into a website folder (path + content, utf8 or base64).' },
  { group: 'Websites', name: 'website_action', auth: 'websites.write', description: 'Start, stop, restart or deploy a website container.' },
  { group: 'Websites', name: 'add_website_domain', auth: 'websites.write', description: 'Attach a domain with ssl: letsencrypt, internal or none.' },
  { group: 'Websites', name: 'remove_website_domain', auth: 'websites.write', description: 'Remove a domain from a website by domain id.' },
  { group: 'Websites', name: 'sync_website_domains', auth: 'websites.write', description: 'Push all node domains to the Caddy proxy again (reloads HTTPS routes).' },
  { group: 'Websites', name: 'website_logs', auth: 'websites.read', description: 'Read the last log lines of a website container.' },
  { group: 'Websites', name: 'delete_website', auth: 'websites.write', description: 'Delete a website, its container, files and domains (needs confirm: true).' },
  // Servers
  { group: 'Servers', name: 'list_servers', auth: 'servers.read', description: 'List all servers.' },
  { group: 'Servers', name: 'get_server', auth: 'servers.read', description: 'Get one server by UUID.' },
  { group: 'Servers', name: 'list_backups', auth: 'servers.read', description: 'List backups stored for a server (id, name, size, created time).' },
  { group: 'Servers', name: 'server_power', auth: 'servers.write', description: 'Start, stop, kill or restart a server.' },
  { group: 'Servers', name: 'server_command', auth: 'servers.write', description: 'Send a console command to a running server.' },
  { group: 'Servers', name: 'server_files_list', auth: 'servers.write', description: 'List files and folders in a server volume.' },
  { group: 'Servers', name: 'server_file_read', auth: 'servers.write', description: 'Read one text file from a server volume.' },
  { group: 'Servers', name: 'server_file_write', auth: 'servers.write', description: 'Create or replace a text file in a server volume.' },
  // Panel
  { group: 'Panel', name: 'panel_status', auth: 'any key', description: 'Panel counts: users, nodes, servers, images.' },
  { group: 'Panel', name: 'list_nodes', auth: 'nodes.read', description: 'List nodes without daemon keys.' },
  { group: 'Panel', name: 'get_node', auth: 'nodes.read', description: 'Get one node by id.' },
  { group: 'Panel', name: 'list_users', auth: 'users.read', description: 'List users without password hashes.' },
  { group: 'Panel', name: 'get_user', auth: 'users.read', description: 'Get one user by id.' },
  { group: 'Panel', name: 'list_images', auth: 'images.read', description: 'List images and eggs.' },
];

const MCP_PROMPTS = [
  { name: 'create_and_deploy_website', description: 'Full workflow to build a site from generated files and publish it with a domain and HTTPS.' },
  { name: 'manage_server', description: 'Check, control and edit a game server with the server tools.' },
];

const WEBSITE_KINDS = [
  { glyph: '</>', kind: 'static', label: 'Static site', detail: 'HTML, CSS and JS served by nginx.' },
  { glyph: 'PHP', kind: 'php', label: 'PHP / Apache', detail: 'PHP 8.3 on Apache with .htaccess support.' },
  { glyph: 'JS', kind: 'node', label: 'Node.js', detail: 'Node 22 app: npm install and npm start.' },
  { glyph: 'PY', kind: 'python', label: 'Python', detail: 'Python 3.12 app from app.py.' },
  { glyph: 'DK', kind: 'docker', label: 'Docker image', detail: 'Any image you already built.' },
  { glyph: 'RX', kind: 'proxy', label: 'Reverse proxy', detail: 'Forward a domain to any upstream URL.' },
];

function methodClass(method: string): string {
  return `docs-method m-${method.toLowerCase()}`;
}

function authLabel(description: string | undefined): string {
  const match = description?.match(/Auth:\s*([a-z-]+)/i);
  return match ? match[1] : '';
}

function cleanDescription(description: string | undefined): string {
  return (description ?? '').replace(/^Auth:\s*[a-z-]+\s*\.?\s*/i, '').trim();
}

function tagSlug(tag: string): string {
  return `api-${tag.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <div class="docs-code-wrap">
      <div class="docs-code-head">
        <span class="docs-code-label">{label || 'Code'}</span>
        <button type="button" class="docs-copy">Copy</button>
      </div>
      <pre class="docs-code">{code}</pre>
    </div>
  );
}

const DOCS_SCRIPT = `
(function () {
  document.querySelectorAll('.docs-copy').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var wrap = btn.closest('.docs-code-wrap') || btn.parentElement;
      var pre = wrap && wrap.querySelector('pre');
      if (!pre) return;
      var text = pre.textContent || '';
      var done = function () {
        btn.textContent = 'Copied';
        setTimeout(function () { btn.textContent = 'Copy'; }, 1400);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, done);
      }
    });
  });

  var filter = document.getElementById('docsEndpointFilter');
  if (filter) {
    filter.addEventListener('input', function () {
      var q = (filter.value || '').toLowerCase().trim();
      document.querySelectorAll('[data-endpoint-group]').forEach(function (section) {
        var visible = 0;
        section.querySelectorAll('[data-endpoint]').forEach(function (row) {
          var hit = !q || (row.getAttribute('data-search') || '').indexOf(q) !== -1;
          row.hidden = !hit;
          if (hit) visible++;
        });
        section.hidden = visible === 0;
        var count = section.querySelector('.docs-group-count');
        if (count) count.textContent = String(visible);
      });
      var empty = document.getElementById('docsNoResults');
      if (empty) {
        var any = Array.prototype.slice.call(document.querySelectorAll('[data-endpoint-group]')).some(function (s) { return !s.hidden; });
        empty.hidden = any;
      }
    });
  }

  var navLinks = Array.prototype.slice.call(document.querySelectorAll('.docs-nav a[href^="#"]'));
  if ('IntersectionObserver' in window && navLinks.length) {
    var map = {};
    navLinks.forEach(function (a) {
      var el = document.getElementById(a.getAttribute('href').slice(1));
      if (el) map[el.id] = a;
    });
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        navLinks.forEach(function (a) { a.classList.remove('active'); });
        var link = map[entry.target.id];
        if (link) link.classList.add('active');
      });
    }, { rootMargin: '-10% 0px -70% 0px' });
    Object.keys(map).forEach(function (id) { observer.observe(document.getElementById(id)); });
  }
})();`;

export function DocsPage({ user, settings, path, doc }: Props) {
  const origin = (doc?.servers?.[0]?.url ?? '').replace(/\/$/, '') || 'https://panel.example.com';
  const mcpUrl = `${origin}/api/mcp`;

  const groups: Array<{ tag: string; rows: Array<{ method: string; path: string; op: ApiOperation }> }> = [];
  const paths = doc?.paths ?? {};
  const tagOrder = (doc?.tags ?? []).map((tag) => tag.name);
  let totalEndpoints = 0;
  for (const [route, operations] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(operations)) {
      totalEndpoints++;
      const tag = operation.tags?.[0] ?? 'Other';
      let group = groups.find((entry) => entry.tag === tag);
      if (!group) {
        // Keep the documented tag order so new groups never jump above the list.
        const order = tagOrder.indexOf(tag);
        const at = groups.findIndex((entry) => {
          const index = tagOrder.indexOf(entry.tag);
          return (index === -1 ? 999 : index) > (order === -1 ? 999 : order);
        });
        group = { tag, rows: [] };
        if (at === -1) groups.push(group);
        else groups.splice(at, 0, group);
      }
      group.rows.push({ method, path: route, op: operation });
    }
  }

  const mcpHttpConfig = JSON.stringify(
    {
      mcpServers: {
        airlink: {
          type: 'http',
          url: mcpUrl,
          headers: { Authorization: 'Bearer al_your_api_key' },
        },
      },
    },
    null,
    2,
  );

  const mcpStdioConfig = JSON.stringify(
    {
      mcpServers: {
        airlink: {
          command: 'npx',
          args: [
            '-y', 'mcp-remote', mcpUrl,
            '--header', 'Authorization: Bearer al_your_api_key',
          ],
        },
      },
    },
    null,
    2,
  );

  const agentPrompt =
    'Create me a portfolio website with a dark theme and three sections, then deploy it on Airlink at portfolio.example.com with HTTPS.';

  const curlExample = `curl -X POST ${origin}/api/websites \\
  -H "Authorization: Bearer al_your_api_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "Portfolio",
    "kind": "static",
    "files": [
      { "path": "index.html", "content": "<h1>Hello from Airlink</h1>" }
    ],
    "domain": "portfolio.example.com",
    "ssl": "letsencrypt"
  }'`;

  const clientExample = `<script src="${origin}/js/airlink.js"></script>
<script>
  const airlink = new Airlink({ baseUrl: '${origin}', apiKey: 'al_...' });
  const { data: servers } = await airlink.listServers();
  await airlink.serverPower(servers[0].UUID, 'restart');
  const mcp = await airlink.mcp('tools/list');
</script>`;

  const clientCurlExample = `# List your own servers
curl -H "Authorization: Bearer al_your_api_key" \\
  ${origin}/api/client/servers

# Restart one of your servers
curl -X POST -H "Authorization: Bearer al_your_api_key" \\
  ${origin}/api/client/servers/<uuid>/power/restart

# Write a file on one of your servers
curl -X POST -H "Authorization: Bearer al_your_api_key" \\
  -H "Content-Type: application/json" \\
  -d '{"path":"/server.properties","content":"motd=Hello"}' \\
  ${origin}/api/client/servers/<uuid>/files/save`;

  const applicationCurlExample = `# List all users (admin key only)
curl -H "Authorization: Bearer al_admin_key" \\
  ${origin}/api/application/users

# Create a user
curl -X POST -H "Authorization: Bearer al_admin_key" \\
  -H "Content-Type: application/json" \\
  -d '{"email":"new@example.com","username":"newuser","password":"..."}' \\
  ${origin}/api/application/users`;

  const mcpCallExample = JSON.stringify(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'deploy_website',
        arguments: {
          name: 'Portfolio',
          kind: 'static',
          files: [{ path: 'index.html', content: '<h1>Hello from Airlink</h1>' }],
          domain: 'portfolio.example.com',
          ssl: 'letsencrypt',
        },
      },
    },
    null,
    2,
  );

  const base = origin.startsWith('http') ? origin : '/api';
  const toolGroups: Array<McpTool['group']> = ['Websites', 'Servers', 'Panel'];
  const openApiHref = doc ? `${origin}/api/openapi.json` : '/api/openapi.json';

  return (
    <Layout title="API docs" user={user} settings={settings} path={path}>
      <PageHeader
        title="API docs"
        subtitle="The Airlink REST API, the MCP server for AI agents and the website hosting workflow."
        action={{ label: 'OpenAPI JSON', href: doc ? openApiHref : '/api/openapi.json' }}
      />

      <div class="docs-shell">
        <aside class="docs-nav" aria-label="Docs sections">
          <span class="docs-nav-title">On this page</span>
          <a href="#overview">Overview</a>
          <a href="#auth">Authentication</a>
          <a href="#quickstart">Quick start</a>
          <a href="#websites">Website hosting</a>
          <a href="#apis">Client &amp; Application API</a>
          <a href="#mcp">MCP for AI agents</a>
          <a href="#endpoints">REST endpoints</a>
          {groups.length > 0 && (
            <>
              <span class="docs-nav-title docs-nav-title-sub">Endpoint groups</span>
              {groups.map((group) => (
                <a href={`#${tagSlug(group.tag)}`} class="docs-nav-sub">
                  {group.tag} <span>{group.rows.length}</span>
                </a>
              ))}
            </>
          )}
        </aside>

        <div class="docs-content">
          <section class="card docs-section" id="overview">
            <p class="docs-lead">
              Every panel screen uses the same JSON API. The built-in MCP server lets an AI client
              deploy websites, add domains with HTTPS and control servers from one prompt.
            </p>
            <dl class="docs-facts">
              <div><dt>Base URL</dt><dd class="mono">{base}</dd></div>
              <div><dt>MCP endpoint</dt><dd class="mono">POST /api/mcp</dd></div>
              <div><dt>REST endpoints</dt><dd>{totalEndpoints}</dd></div>
              <div><dt>Version</dt><dd>{doc?.info?.version ?? '-'}</dd></div>
            </dl>
          </section>

          {!doc && (
            <section class="card docs-section">
              <div class="docs-section-head">
                <h2>OpenAPI document unavailable</h2>
              </div>
              <p class="muted small">
                The frontend could not load <code>/api/openapi.json</code>. Check that the API is running.
              </p>
            </section>
          )}

          <section class="card docs-section" id="auth">
            <div class="docs-section-head">
              <h2>Authentication</h2>
              <p class="muted small">
                Use the session cookie inside this panel, or an API key from scripts and agents.
                Responses use <code>{'{ data }'}</code> on success and <code>{'{ error, code }'}</code> on failure.
              </p>
            </div>
            <div class="docs-two-col">
              <div class="docs-tile">
                <span class="docs-tile-tag">Browser session</span>
                <strong class="mono">Cookie: connect.sid</strong>
                <p class="muted small">Sent automatically by the panel. Every panel screen uses this.</p>
              </div>
              <div class="docs-tile">
                <span class="docs-tile-tag">API key</span>
                <strong class="mono">Authorization: Bearer al_…</strong>
                <p class="muted small">
                  Create keys in <a href="/admin/api-keys">API keys</a>. Each key holds permissions
                  such as <code>airlink.api.websites.write</code>, <code>airlink.api.servers.*</code>{' '}
                  or <code>airlink.api.*</code>.
                </p>
              </div>
            </div>
          </section>

          <section class="card docs-section" id="quickstart">
            <div class="docs-section-head">
              <h2>Quick start</h2>
              <p class="muted small">Deploy a website from the command line with one request.</p>
            </div>
            <CodeBlock label="cURL" code={curlExample} />
            <h3 class="docs-subhead">Browser client library</h3>
            <p class="muted small">
              Include <code>/js/airlink.js</code> in any page. It has no dependencies and wraps the
              same endpoints.
            </p>
            <CodeBlock label="HTML" code={clientExample} />
          </section>

          <section class="card docs-section" id="websites">
            <div class="docs-section-head">
              <h2>Website hosting</h2>
              <p class="muted small">
                Each website runs as one container on a node (<code>airlink-web-&lt;id&gt;</code>).
                Domains are routed through one Caddy proxy per node (<code>airlink-proxy</code>),
                which gets and renews HTTPS certificates. Manage sites in the{' '}
                <a href="/websites">Websites</a> screen.
              </p>
            </div>
            <div class="docs-kind-grid">
              {WEBSITE_KINDS.map((entry) => (
                <div class="docs-kind" key={entry.kind}>
                  <span class="docs-kind-glyph" aria-hidden="true">{entry.glyph}</span>
                  <div>
                    <strong>{entry.label}</strong>
                    <p class="muted small">{entry.detail}</p>
                  </div>
                </div>
              ))}
            </div>
            <ol class="docs-steps">
              <li><strong>Point DNS.</strong> Set the domain A record to the node address.</li>
              <li><strong>Deploy.</strong> Create the site with files, or upload them later.</li>
              <li><strong>Add the domain.</strong> Choose Let&apos;s Encrypt, self-signed, or no HTTPS.</li>
              <li><strong>Go live.</strong> Caddy serves the domain and renews the certificate.</li>
            </ol>
          </section>

          <section class="card docs-section" id="apis">
            <div class="docs-section-head">
              <h2>Client API and Application API</h2>
              <p class="muted small">
                Two API-key APIs for tools, bots and scripts. Both take the key as{' '}
                <code>Authorization: Bearer al_…</code> and return the same <code>{'{ data }'}</code>{' '}
                envelopes as the panel API. Every key runs as its owner: a key only reaches what
                its owner can reach.
              </p>
            </div>
            <div class="docs-two-col">
              <div class="docs-tile">
                <span class="docs-tile-tag">Client API: every user</span>
                <strong class="mono">/api/client</strong>
                <p class="muted small">
                  For users without admin. Sees and controls only the owner&apos;s own servers and
                  websites: list, power, console, files, startup, backups, SFTP, players, websites,
                  domains, HTTPS, logs and the owner&apos;s profile.
                </p>
                <p class="muted small">
                  Each user creates keys on the <a href="/account#api-keys">Account</a> page. Own
                  keys can only hold the server and website permissions.
                </p>
              </div>
              <div class="docs-tile">
                <span class="docs-tile-tag">Application API: admin only</span>
                <strong class="mono">/api/application</strong>
                <p class="muted small">
                  For admin keys. Full access to users, nodes, images, servers, websites, API keys
                  and settings. A key that belongs to a non-admin user is refused with{' '}
                  <code>API_KEY_NOT_ADMIN</code>.
                </p>
                <p class="muted small">
                  Admins create these keys on the <a href="/admin/api-keys">API keys</a> page with
                  the permissions the key may use.
                </p>
              </div>
            </div>
            <h3 class="docs-subhead">Client API examples</h3>
            <CodeBlock label="cURL" code={clientCurlExample} />
            <h3 class="docs-subhead">Application API examples</h3>
            <CodeBlock label="cURL" code={applicationCurlExample} />
            <p class="muted small">
              Every endpoint under <code>/api/servers</code>, <code>/api/websites</code> and{' '}
              <code>/api/account</code> is also at <code>/api/client/…</code> (own resources) and{' '}
              <code>/api/application/…</code> (admin resources). See the groups below for the main
              routes.
            </p>
          </section>

          <section class="card docs-section" id="mcp">
            <div class="docs-section-head">
              <h2>MCP for AI agents</h2>
              <p class="muted small">
                Airlink runs a Model Context Protocol server at <code>POST /api/mcp</code> (JSON-RPC 2.0
                over HTTP). It supports <code>initialize</code>, <code>tools/list</code>,{' '}
                <code>tools/call</code>, <code>prompts/list</code> and <code>prompts/get</code>. Give an
                AI client an API key with <code>airlink.api.websites.*</code> (and{' '}
                <code>airlink.api.servers.*</code> for game servers) and tell it what you want.
                An own key from the <a href="/account#api-keys">Account</a> page works too: the
                tools then only see the owner&apos;s own servers and websites.
              </p>
            </div>

            <div class="docs-prompt">
              <span class="docs-tile-tag">Example prompt to your AI</span>
              <blockquote>&ldquo;{agentPrompt}&rdquo;</blockquote>
              <p class="muted small">
                The agent calls <code>list_nodes</code>, writes the site files, then calls{' '}
                <code>deploy_website</code> with the name, files and domain. Airlink creates the
                container, writes the files, starts the site and adds the domain with HTTPS.
              </p>
            </div>

            <h3 class="docs-subhead">Connect a client</h3>
            <p class="muted small">Clients that speak Streamable HTTP (Claude Code, Cursor, Windsurf and others):</p>
            <CodeBlock label="JSON" code={mcpHttpConfig} />
            <p class="muted small">Clients that only start stdio servers (Claude Desktop and others) with <code>mcp-remote</code>:</p>
            <CodeBlock label="JSON" code={mcpStdioConfig} />
            <p class="muted small">Claude Code one-liner:</p>
            <CodeBlock label="Shell" code={`claude mcp add --transport http airlink ${mcpUrl} \\\n  --header "Authorization: Bearer al_your_api_key"`} />

            <h3 class="docs-subhead">What a tool call looks like</h3>
            <CodeBlock label="JSON" code={mcpCallExample} />

            <h3 class="docs-subhead">Tools ({MCP_TOOLS.length})</h3>
            {toolGroups.map((toolGroup) => (
              <div class="docs-tool-group" key={toolGroup}>
                <span class="docs-tool-group-title">{toolGroup}</span>
                <div class="docs-table-wrap">
                  <table class="table docs-table">
                    <thead>
                      <tr><th>Tool</th><th>Permission</th><th>What it does</th></tr>
                    </thead>
                    <tbody>
                      {MCP_TOOLS.filter((tool) => tool.group === toolGroup).map((tool) => (
                        <tr key={tool.name}>
                          <td class="mono">{tool.name}</td>
                          <td class="mono muted small">{tool.auth}</td>
                          <td>{tool.description}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}

            <h3 class="docs-subhead">Prompts ({MCP_PROMPTS.length})</h3>
            <div class="docs-table-wrap">
              <table class="table docs-table">
                <thead><tr><th>Prompt</th><th>What it prepares</th></tr></thead>
                <tbody>
                  {MCP_PROMPTS.map((prompt) => (
                    <tr key={prompt.name}>
                      <td class="mono">{prompt.name}</td>
                      <td>{prompt.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section id="endpoints" class="docs-endpoints">
            <div class="docs-endpoints-head">
              <div>
                <h2>REST endpoints</h2>
                <p class="muted small">
                  {totalEndpoints} operations from the OpenAPI document. Open a row for details.
                </p>
              </div>
              <label class="docs-filter">
                <input id="docsEndpointFilter" type="search" placeholder="Filter endpoints…" autocomplete="off" aria-label="Filter endpoints" />
              </label>
            </div>
            <p id="docsNoResults" class="muted small" hidden>No endpoints match your filter.</p>

            {groups.map((group) => (
              <section class="card docs-group" id={tagSlug(group.tag)} data-endpoint-group key={group.tag}>
                <div class="docs-group-head">
                  <h3>{group.tag}</h3>
                  <span class="docs-group-count">{group.rows.length}</span>
                </div>
                {group.rows.map((row) => {
                  const auth = authLabel(row.op.description);
                  const description = cleanDescription(row.op.description);
                  return (
                    <details
                      class="docs-endpoint"
                      data-endpoint
                      data-search={`${row.method} ${row.path} ${row.op.summary ?? ''} ${group.tag}`.toLowerCase()}
                      key={`${row.method}-${row.path}`}
                    >
                      <summary>
                        <span class={methodClass(row.method)}>{row.method}</span>
                        <span class="docs-endpoint-main">
                          <span class="docs-path">{row.path}</span>
                          {row.op.summary && <span class="docs-summary">{row.op.summary}</span>}
                        </span>
                        <span class="docs-chevron" aria-hidden="true">›</span>
                      </summary>
                      <div class="docs-endpoint-body">
                        <div class="docs-endpoint-meta">
                          {auth && <span class="docs-auth-badge">{auth}</span>}
                          {description && <span class="docs-endpoint-desc">{description}</span>}
                        </div>
                        {row.op.parameters && row.op.parameters.length > 0 && (
                          <div class="docs-params">
                            {row.op.parameters.map((parameter) => (
                              <span class="docs-param mono small">
                                {parameter.in === 'query' ? '?' : ':'}{parameter.name}
                                {parameter.required ? '' : ' (optional)'}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </details>
                  );
                })}
              </section>
            ))}
          </section>
        </div>
      </div>
      <script dangerouslySetInnerHTML={{ __html: DOCS_SCRIPT }} />
    </Layout>
  );
}

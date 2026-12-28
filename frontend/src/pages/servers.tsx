import { EmptyState } from '../components/EmptyState';
import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { PanelSettings, ServerSummary, SessionUser, Website } from '../lib/types';

type Props = {
  user: SessionUser;
  servers: ServerSummary[];
  websites?: Website[];
  admin?: boolean;
  loadError?: boolean;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

/** v1 stores ports as JSON, with the first/primary entry formatted `host:container`. */
function primaryPort(value: string): string {
  if (!value) return '-';
  try {
    const ports = JSON.parse(value);
    if (Array.isArray(ports) && ports.length > 0) {
      const entry = ports.find((item) => item?.primary) ?? ports[0];
      if (entry && typeof entry.Port === 'string') return entry.Port.split(':')[0] || entry.Port;
    }
  } catch {
    // A plain string is still usable as-is.
  }
  return value;
}

function serverStatus(server: ServerSummary): 'Installing' | 'Suspended' | 'Ready' {
  if (server.Installing) return 'Installing';
  if (server.Suspended) return 'Suspended';
  return 'Ready';
}

const FILTER_SCRIPT = `
(function () {
  var input = document.getElementById('serverFilterInput');
  if (!input) return;
  input.addEventListener('input', function () {
    var query = input.value.toLowerCase().trim();
    var visible = 0;
    document.querySelectorAll('.server-row').forEach(function (row) {
      var match = !query || (row.getAttribute('data-search') || '').indexOf(query) !== -1;
      row.style.display = match ? '' : 'none';
      if (match) visible++;
    });
    var empty = document.getElementById('serverNoResults');
    if (empty) empty.style.display = visible === 0 && query ? 'block' : 'none';
  });
})();`;

/**
 * Classic v1-style Servers directory. The same table serves the user's own
 * servers and the admin-wide list; only the owner column and create link differ.
 */
export function ServersPage({
  user,
  servers,
  websites = [],
  admin = false,
  loadError,
  settings,
  path,
  notice,
  error,
}: Props) {
  const createHref = admin ? '/admin/servers/create' : '/servers/create';
  const canCreate = user.isAdmin;
  const actions = [
    ...(canCreate ? [{ label: 'Create new server', href: createHref, primary: true }] : []),
    ...(canCreate ? [{ label: 'New website', href: '/websites/create' }] : []),
  ];
  const installing = servers.filter((server) => server.Installing).length;
  const suspended = servers.filter((server) => server.Suspended).length;
  const ready = servers.length - installing - suspended;

  return (
    <Layout title="Servers" user={user} settings={settings} path={path}>
      <PageHeader
        title="Servers"
        subtitle={admin
          ? 'Every server on this panel, with its owner, node and assigned resources.'
          : 'Servers you own, migrated from the legacy panel server list.'}
        actions={actions.length > 0 ? actions : undefined}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      {loadError ? (
        <EmptyState
          title="Could not load servers"
          description="The API did not answer. Check that the API process is running and API_BASE_URL is correct."
        />
      ) : (
        <>
          <section class="card-grid">
            <div class="card"><h2>{servers.length}</h2><p class="muted">Total servers</p></div>
            <div class="card"><h2>{ready}</h2><p class="muted">Ready</p></div>
            <div class="card"><h2>{installing}</h2><p class="muted">Installing</p></div>
            <div class="card"><h2>{suspended}</h2><p class="muted">Suspended</p></div>
          </section>

          <label class="image-filter section-spacing">
            <input
              id="serverFilterInput"
              type="search"
              placeholder="Filter servers…"
              autocomplete="off"
            />
          </label>

          <section class="card table-card section-spacing">
            <div class="admin-table-head">
              <h2>All servers</h2>
              <span class="muted small">Live console and power actions arrive with the daemon phase.</span>
            </div>
            <div class="table-wrap">
              <table class="table admin-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    {admin && <th>Owner</th>}
                    <th>Node</th>
                    <th>Primary port</th>
                    <th>Resources</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {servers.length === 0 ? (
                    <tr><td colspan={admin ? 7 : 6} class="muted">No servers found.</td></tr>
                  ) : servers.map((server) => {
                    const status = serverStatus(server);
                    return (
                      <tr
                        key={server.UUID}
                        class="server-row"
                        data-search={`${server.name} ${server.description ?? ''} ${server.node.name} ${server.owner.username ?? server.owner.email} ${primaryPort(server.Ports)}`.toLowerCase()}
                      >
                        <td>
                          <strong><a href={`/server/${server.UUID}/`}>{server.name}</a></strong>
                          <span class="cell-sub">{server.description || 'No description'}</span>
                        </td>
                        {admin && (
                          <td>
                            <strong>{server.owner.username || server.owner.email}</strong>
                            <span class="cell-sub">{server.owner.email}</span>
                          </td>
                        )}
                        <td>{server.node.name}</td>
                        <td class="mono small">{primaryPort(server.Ports)}</td>
                        <td class="small">
                          {server.Memory} MB · {server.Cpu}% CPU · {server.Storage} GB
                        </td>
                        <td><span class={`badge badge-${status.toLowerCase()}`}>{status}</span></td>
                        <td>
                          <div class="row-actions">
                            <a class="button button-small" href={`/server/${server.UUID}/`}>View</a>
                            {admin && <a class="button button-small" href={`/admin/servers/${server.UUID}/edit`}>Edit</a>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p id="serverNoResults" class="muted small image-no-results">No servers match your search.</p>
          </section>

          {websites.length > 0 && (
            <section class="card table-card section-spacing">
              <div class="admin-table-head">
                <h2>Websites</h2>
                <span class="muted small">Hosted websites on your nodes.</span>
              </div>
              <div class="table-wrap">
                <table class="table admin-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Type</th>
                      <th>Node</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {websites.map((site) => (
                      <tr key={site.id} class="server-row">
                        <td>
                          <strong><a href={`/websites/${site.id}`}>{site.name}</a></strong>
                          <span class="cell-sub">{site.url || `port ${site.hostPort}`}</span>
                        </td>
                        <td>{site.kind}</td>
                        <td>{site.nodeName || 'node'}</td>
                        <td><span class={`badge badge-${site.status === 'running' ? 'running' : site.status === 'error' ? 'error' : 'stopped'}`}>{site.status}</span></td>
                        <td>
                          <div class="row-actions">
                            <a class="button button-small" href={`/websites/${site.id}`}>View</a>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <p class="muted small section-spacing">
            {admin
              ? 'Use Create new server to provision a server for any owner. User creation is controlled in the admin overview.'
              : 'Use Create new server to add another instance, if creation is enabled for your account.'}
          </p>
        </>
      )}
      <script dangerouslySetInnerHTML={{ __html: FILTER_SCRIPT }} />
    </Layout>
  );
}

import { EmptyState } from '../components/EmptyState';
import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { AdminNode, DaemonReleaseInfo, PanelSettings, SessionUser, SystemNode } from '../lib/types';

type Props = {
  user: SessionUser;
  nodes: Array<AdminNode & Partial<Pick<SystemNode, 'status' | 'versionRelease' | 'latencyMs'>>>;
  daemon?: DaemonReleaseInfo | null;
  loadError?: boolean;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

const DAEMON_SCRIPT = `(function () {
  var params = new URLSearchParams(window.location.search);
  if (!params.get('daemon')) return;
  var attempts = 0;
  function check() {
    attempts += 1;
    var marker = 'data-daemon-building=' + '"1"';
    fetch('/admin/nodes', { cache: 'no-store' }).then(function (response) { return response.text(); }).then(function (html) {
      if (html.indexOf(marker) === -1) {
        window.location.href = '/admin/nodes';
      } else if (attempts < 180) {
        setTimeout(check, 3000);
      }
    }).catch(function () {
      if (attempts < 180) setTimeout(check, 3000);
    });
  }
  setTimeout(check, 3000);
})();`;

export function AdminNodesPage({ user, nodes, daemon, loadError, settings, path, notice, error }: Props) {
  const instances = nodes.reduce((sum, node) => sum + node._count.servers, 0);
  const density = nodes.length ? (instances / nodes.length).toFixed(1) : '0.0';
  const daemonBuilding = Boolean(daemon?.building);
  return (
    <Layout title="Nodes" user={user} settings={settings} path={path}>
      <PageHeader
        title="Nodes"
        subtitle="Daemon nodes migrated from the legacy admin panel."
        action={{ label: 'Create node', href: '/admin/nodes/create' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      {loadError ? (
        <EmptyState
          title="Could not load nodes"
          description="The API did not answer. Check that the API process is running and API_BASE_URL is correct."
        />
      ) : (
        <>
          <section class="card-grid">
            <div class="card"><h2>{nodes.length}</h2><p class="muted">Total nodes</p></div>
            <div class="card"><h2>{instances}</h2><p class="muted">Server count</p></div>
            <div class="card"><h2>{density}</h2><p class="muted">Average instance density</p></div>
          </section>

          <section class="card table-card section-spacing">
            <div class="admin-table-head">
              <h2>All nodes</h2>
              <span class="muted small">Status comes from a signed health check to each daemon.</span>
            </div>
            <div class="table-wrap">
              <table class="table admin-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Connection</th>
                    <th>Instances</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {nodes.length === 0 ? (
                    <tr><td colspan={4} class="muted">No nodes configured yet.</td></tr>
                  ) : nodes.map((node) => (
                    <tr key={node.id}>
                      <td>
                        <strong>{node.name}</strong>
                        <span class="cell-sub">@{node.id.toString().padStart(4, '0')}</span>
                      </td>
                      <td>
                        <span class={`badge ${node.status === 'Online' ? 'badge-ready' : 'badge-suspended'}`}>
                          {node.status ?? 'Not checked'}
                        </span>
                        <span class="cell-sub">{node.address}:{node.port}</span>
                        {node.versionRelease && <span class="cell-sub">{node.versionRelease}</span>}
                      </td>
                      <td>{node._count.servers}</td>
                      <td>
                        <div class="row-actions">
                          <a class="button button-small" href={`/admin/nodes/${node.id}/edit`}>Edit</a>
                          <form
                            method="post"
                            action={`/admin/nodes/${node.id}/delete`}
                            class="inline-form"
                            data-confirm="Delete this node? Servers must be removed from it first."
                          >
                            <button type="submit" class="button button-small button-danger">Delete</button>
                          </form>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {daemon && (
        <section
          class="card section-spacing"
          data-daemon-building={daemonBuilding ? '1' : '0'}
        >
          <div class="card-heading">
            <div>
              <h2>Daemon release</h2>
              <p class="muted small">
                The panel pulls the latest daemon source from GitHub and builds it automatically.
              </p>
            </div>
            <form method="post" action="/admin/nodes/daemon/rebuild" class="inline-form">
              <button type="submit" class="button button-primary" disabled={daemonBuilding}>
                {daemonBuilding ? 'Building...' : 'Pull latest & build'}
              </button>
            </form>
          </div>
          <dl class="stats-grid">
            <div>
              <dt>Status</dt>
              <dd>
                {daemonBuilding
                  ? 'Building'
                  : daemon.state === 'error'
                    ? 'Build failed'
                    : daemon.version
                      ? 'Ready'
                      : 'Not built'}
              </dd>
            </div>
            <div>
              <dt>Version</dt>
              <dd>{daemon.version ? (daemon.versionLabel || `v${daemon.version}`) : '-'}</dd>
            </div>
            <div>
              <dt>Asset</dt>
              <dd>{daemon.asset || '-'}</dd>
            </div>
            <div>
              <dt>Built</dt>
              <dd>{daemon.builtAt ? new Date(daemon.builtAt).toLocaleString() : '-'}</dd>
            </div>
          </dl>
          {daemonBuilding && (
            <p class="muted small">{daemon.message || 'Building the daemon from the latest GitHub source...'}</p>
          )}
          {!daemonBuilding && daemon.state === 'error' && (
            <p class="muted small">{daemon.message || 'The last daemon build failed.'}</p>
          )}
          {!daemonBuilding && !daemon.version && daemon.state !== 'error' && (
            <p class="muted small">
              {daemon.message ||
                'No daemon build yet. The panel clones the daemon repository from GitHub and builds it on start.'}
            </p>
          )}
          {daemon.state === 'error' && daemon.log.length > 0 && (
            <pre class="update-commits mono small">{daemon.log.join('\n')}</pre>
          )}
          {daemon.hostAsset && (
            <p class="muted small">
              Nodes download this build from{' '}
              <a href={`/install/daemon/${daemon.hostAsset}`}>/install/daemon/{daemon.hostAsset}</a>. To update a node,
              run its setup command again on the node machine.
            </p>
          )}
        </section>
      )}
      <script dangerouslySetInnerHTML={{ __html: DAEMON_SCRIPT }} />
    </Layout>
  );
}

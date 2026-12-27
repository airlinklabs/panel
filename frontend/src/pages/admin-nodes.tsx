import { EmptyState } from '../components/EmptyState';
import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { AdminNode, PanelSettings, SessionUser, SystemNode } from '../lib/types';

type Props = {
  user: SessionUser;
  nodes: Array<AdminNode & Partial<Pick<SystemNode, 'status' | 'versionRelease' | 'latencyMs'>>>;
  loadError?: boolean;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

export function AdminNodesPage({ user, nodes, loadError, settings, path, notice, error }: Props) {
  const instances = nodes.reduce((sum, node) => sum + node._count.servers, 0);
  const density = nodes.length ? (instances / nodes.length).toFixed(1) : '0.0';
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
    </Layout>
  );
}

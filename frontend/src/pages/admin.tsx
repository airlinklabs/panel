import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { PanelSettings, SessionUser, SystemStatus } from '../lib/types';

type AdminProps = {
  user: SessionUser;
  status: SystemStatus | null;
  loadError?: boolean;
  notice?: string;
  error?: string;
  settings?: PanelSettings;
  path?: string;
};

/** Admin overview: read-only information about the panel. Settings live on /admin/settings. */
export function AdminOverviewPage({
  user,
  status,
  loadError,
  notice,
  error,
  settings,
  path,
}: AdminProps) {
  return (
    <Layout title="Admin overview" user={user} settings={settings} path={path}>
      <PageHeader
        title="Admin overview"
        subtitle="Quick counts, first-run steps and host information."
        actions={[
          { label: 'Servers', href: '/admin/servers', primary: true },
          { label: 'Create server', href: '/admin/servers/create' },
        ]}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />
      {loadError || !status ? (
        <p class="flash flash-error">Could not load system status from the API.</p>
      ) : (
        <>
          <section class="card-grid">
            <div class="card"><h2>{status.stats.servers}</h2><p class="muted">Servers</p></div>
            <div class="card"><h2>{status.stats.users}</h2><p class="muted">Users</p></div>
            <div class="card"><h2>{status.stats.nodes}</h2><p class="muted">Nodes</p></div>
            <div class="card"><h2>{status.stats.images}</h2><p class="muted">Images</p></div>
          </section>

          {(() => {
            const steps = [
              {
                href: '/admin/nodes',
                label: 'Add a node',
                done: status.stats.nodes > 0,
                hint: 'A node is a machine that runs your servers. Install the daemon there, then add it here.',
              },
              {
                href: '/admin/images',
                label: 'Add a game image',
                done: status.stats.images > 0,
                hint: 'A game image tells the panel how to run a game. Pick one from the store or make your own.',
              },
              {
                href: '/admin/servers',
                label: 'Create a server',
                done: status.stats.servers > 0,
                hint: 'Choose the image, node and memory. Your server starts on the node.',
              },
            ];
            const done = steps.filter((item) => item.done).length;
            if (done === steps.length) return null;
            return (
              <section class="card section-spacing">
                <div class="card-heading">
                  <div>
                    <h2>Getting started</h2>
                    <p class="muted small">Three steps to your first server. {done} of {steps.length} done.</p>
                  </div>
                </div>
                <div class="setup-steps">
                  {steps.map((item, index) => (
                    <a href={item.href} class={`setup-step${item.done ? ' done' : ''}`} key={item.href}>
                      <span class="setup-step-top">
                        <span class="muted small">Step {index + 1}</span>
                        <span class={`setup-step-state${item.done ? ' done' : ''}`}>{item.done ? 'Done' : 'To do'}</span>
                      </span>
                      <strong>{item.label}</strong>
                      <span class="muted small">{item.hint}</span>
                    </a>
                  ))}
                </div>
              </section>
            );
          })()}

          <section class="card section-spacing">
            <h2>Panel host <span class="codename-badge">{settings?.codename || 'NEOCHRON'}</span></h2>
            <dl class="stats-grid">
              <div><dt>Hostname</dt><dd>{status.system.hostname}</dd></div>
              <div><dt>Platform</dt><dd>{status.system.platform} ({status.system.cpus} CPUs)</dd></div>
              <div><dt>Uptime</dt><dd>{status.system.uptimeMinutes} min</dd></div>
            </dl>
          </section>

          <section class="card section-spacing">
            <h2>Nodes</h2>
            {status.nodes.length === 0 ? (
              <p class="muted">No nodes configured yet.</p>
            ) : (
              <table class="table">
                <thead><tr><th>Name</th><th>Address</th><th>Servers</th></tr></thead>
                <tbody>
                  {status.nodes.map((node) => (
                    <tr key={node.id}>
                      <td>{node.name}</td>
                      <td>{node.address}:{node.port}</td>
                      <td>{node._count.servers}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <p class="muted small section-spacing">
            Panel settings are on the <a href="/admin/settings">Settings</a> page.
          </p>
        </>
      )}
    </Layout>
  );
}

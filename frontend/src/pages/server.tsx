import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { PanelSettings, ServerSummary, SessionUser } from '../lib/types';

type ServerPageProps = {
  user: SessionUser;
  server: ServerSummary | null;
  error?: string | null;
  notice?: string | null;
  settings?: PanelSettings;
  path?: string;
};

function primaryPort(server: ServerSummary): string {
  try {
    const entries: unknown = JSON.parse(server.Ports || '[]');
    if (!Array.isArray(entries)) return '-';
    const first = entries[0] as { Port?: unknown } | undefined;
    return first && first.Port ? String(first.Port) : '-';
  } catch {
    return '-';
  }
}

/**
 * Placeholder detail screen: real console/files/settings tabs arrive with the
 * daemon-backed phase. It uses the migrated read API so created servers work.
 */
export function ServerDetailPage({ user, server, error, notice, settings, path }: ServerPageProps) {
  return (
    <Layout title={server ? server.name : 'Server'} user={user} settings={settings} path={path}>
      <PageHeader
        title={server ? server.name : 'Server not found'}
        subtitle="The server record is live in v2. Console and files arrive with the daemon client."
        action={{ label: 'Back to dashboard', href: '/dashboard' }}
      />
      <Flash message={notice} kind="success" />
      {error && <p class="flash flash-error">{error}</p>}
      {server && (
        <section class="card">
          <dl class="stats-grid">
            <div><dt>UUID</dt><dd>{server.UUID}</dd></div>
            <div><dt>Node</dt><dd>{server.node.name}</dd></div>
            <div><dt>Owner</dt><dd>{server.owner.username || server.owner.email}</dd></div>
            <div><dt>Primary port</dt><dd>{primaryPort(server)}</dd></div>
            <div><dt>Memory</dt><dd>{server.Memory} MB</dd></div>
            <div><dt>CPU</dt><dd>{server.Cpu}%</dd></div>
            <div><dt>Disk</dt><dd>{server.Storage} GB</dd></div>
          </dl>
          <p class="muted small section-spacing">
            {server.Installing
              ? 'Installation is queued. The v2 daemon client will run install scripts and manage the container in phase 5.'
              : 'This server is marked as installed in the legacy database.'}
          </p>
        </section>
      )}
    </Layout>
  );
}

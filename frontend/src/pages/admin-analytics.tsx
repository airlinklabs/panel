import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { AnalyticsSummary, PanelSettings, PlayerStatsPoint, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  summary: AnalyticsSummary | null;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

function gigabytes(megabytes: number): string {
  if (!Number.isFinite(megabytes) || megabytes <= 0) return '0 MB';
  if (megabytes >= 1024) return `${(megabytes / 1024).toFixed(1)} GB`;
  return `${Math.round(megabytes)} MB`;
}

function shortTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Simple inline SVG line for the player history. No chart library. */
function PlayerChart({ points }: { points: PlayerStatsPoint[] }) {
  if (points.length < 2) {
    return <p class="muted small">Not enough samples yet. A sample is saved every 5 minutes, or use “Collect now”.</p>;
  }
  const width = 640;
  const height = 140;
  const peak = Math.max(1, ...points.map((point) => Math.max(point.totalPlayers, point.maxPlayers)));
  const coords = points.map((point, index) => {
    const x = (index / (points.length - 1)) * width;
    const y = height - 12 - (point.totalPlayers / peak) * (height - 24);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const first = shortTime(points[0].timestamp);
  const last = shortTime(points[points.length - 1].timestamp);
  return (
    <div class="chart-wrap">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Online players over time" preserveAspectRatio="none">
        <line x1="0" y1={height - 12} x2={width} y2={height - 12} class="chart-axis" />
        <polyline points={coords.join(' ')} class="chart-line" fill="none" />
      </svg>
      <p class="muted small chart-caption">
        <span>{first}</span>
        <span>Peak label {peak} players · newest sample {points[points.length - 1].totalPlayers} online</span>
        <span>{last}</span>
      </p>
    </div>
  );
}

export function AdminAnalyticsPage({ user, summary, settings, path, notice, error }: Props) {
  return (
    <Layout title="Analytics" user={user} settings={settings} path={path}>
      <PageHeader
        title="Analytics"
        subtitle="Panel totals, resource allocation, player history and recent logins."
        actions={[
          { label: 'Overview', href: '/admin' },
          { label: 'Security', href: '/admin/settings?tab=security' },
        ]}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      {!summary ? (
        <p class="flash flash-error">Could not load analytics from the API.</p>
      ) : (
        <>
          <section class="card-grid">
            <div class="card"><h2>{summary.totals.servers}</h2><p class="muted">Servers ({summary.totals.suspended} suspended)</p></div>
            <div class="card"><h2>{summary.totals.users}</h2><p class="muted">Users ({summary.totals.admins} admins)</p></div>
            <div class="card"><h2>{summary.totals.nodes}</h2><p class="muted">Nodes</p></div>
            <div class="card"><h2>{summary.players.latest ? summary.players.latest.totalPlayers : 0}</h2><p class="muted">Players online (last sample)</p></div>
          </section>

          <section class="card section-spacing">
            <div class="card-heading">
              <div>
                <h2>Allocated resources</h2>
                <p class="muted small">Sum of the server limits across all servers.</p>
              </div>
            </div>
            <dl class="stats-grid">
              <div><dt>Memory</dt><dd>{gigabytes(summary.allocated.memory)}</dd></div>
              <div><dt>CPU</dt><dd>{summary.allocated.cpu}%</dd></div>
              <div><dt>Storage</dt><dd>{summary.allocated.storage} GB</dd></div>
            </dl>
          </section>

          <section class="card section-spacing">
            <div class="card-heading">
              <div>
                <h2>Players over time</h2>
                <p class="muted small">Minecraft player counts sampled through the node daemons. Last 48 hours at 5-minute steps.</p>
              </div>
              <form method="post" action="/admin/analytics/collect" class="inline-form">
                <button type="submit" class="button button-small">Collect now</button>
              </form>
            </div>
            <PlayerChart points={summary.players.history} />
          </section>

          <div class="analytics-grid section-spacing">
            <section class="card">
              <div class="card-heading"><h2>Largest servers</h2></div>
              <div class="table-wrap">
                <table class="table admin-table">
                  <thead><tr><th>Server</th><th>Owner</th><th>Memory</th><th>CPU</th></tr></thead>
                  <tbody>
                    {summary.topServers.length === 0
                      ? <tr><td colspan={4} class="muted">No servers yet.</td></tr>
                      : summary.topServers.map((server) => (
                        <tr key={server.uuid}>
                          <td>
                            <a href={`/server/${encodeURIComponent(server.uuid)}/`}>{server.name}</a>
                            {server.suspended && <span class="badge badge-suspended">Suspended</span>}
                            <span class="cell-sub">{server.image}</span>
                          </td>
                          <td>{server.owner}</td>
                          <td class="mono">{server.memory} MB</td>
                          <td class="mono">{server.cpu}%</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section class="card">
              <div class="card-heading"><h2>Most used images</h2></div>
              {summary.topImages.length === 0 ? (
                <p class="muted">No images in use yet.</p>
              ) : (
                <ul class="bar-list">
                  {summary.topImages.map((image) => {
                    const top = summary.topImages[0].count || 1;
                    return (
                      <li key={image.name}>
                        <span class="bar-label"><span>{image.name}</span><span class="mono">{image.count}</span></span>
                        <span class="bar-track"><span class="bar-fill" style={`width:${Math.max(6, (image.count / top) * 100)}%`} /></span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          <section class="card section-spacing">
            <div class="card-heading">
              <div>
                <h2>Recent logins</h2>
                <p class="muted small">{summary.logins.total} logins recorded.</p>
              </div>
            </div>
            <div class="table-wrap">
              <table class="table admin-table">
                <thead><tr><th>User</th><th>IP address</th><th>Time</th></tr></thead>
                <tbody>
                  {summary.logins.recent.length === 0
                    ? <tr><td colspan={3} class="muted">No logins recorded yet.</td></tr>
                    : summary.logins.recent.map((entry, index) => (
                      <tr key={`${entry.timestamp}-${index}`}>
                        <td>{entry.username || '-'}</td>
                        <td class="mono">{entry.ipAddress || '-'}</td>
                        <td class="mono">{new Date(entry.timestamp).toISOString().slice(0, 16).replace('T', ' ')}</td>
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

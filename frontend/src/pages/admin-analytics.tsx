import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type {
  AnalyticsSummary,
  PanelSettings,
  PlayerStatsPoint,
  SessionUser,
  SmokeActiveState,
  SmokeLevelResult,
  SmokeScenarioResult,
  SmokeState,
  SmokeTestRecord,
} from '../lib/types';

type Props = {
  user: SessionUser;
  summary: AnalyticsSummary | null;
  smoke?: SmokeState | null;
  tab?: 'overview' | 'smoke';
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

const SMOKE_REFRESH_SCRIPT = `(function () { setTimeout(function () { window.location.reload(); }, 3000); })();`;

const SMOKE_SCENARIO_META: Array<{ id: string; name: string; description: string; endpoints: string[] }> = [
  {
    id: 'public-fast',
    name: 'Public · lightweight',
    description: 'Unauthenticated checks that should answer fastest.',
    endpoints: ['/api/health', '/api/v1/ping', '/api/auth/me', '/api/auth/registration-status'],
  },
  {
    id: 'public-settings',
    name: 'Public · settings & docs',
    description: 'Unauthenticated settings, setup state and OpenAPI document.',
    endpoints: ['/api/settings/public', '/api/settings/appearance', '/api/setup/status', '/api/openapi.json'],
  },
  {
    id: 'user',
    name: 'User · dashboard reads',
    description: 'Authenticated user endpoints used by the dashboard.',
    endpoints: ['/api/servers', '/api/servers/catalog', '/api/folders', '/api/websites'],
  },
  {
    id: 'admin',
    name: 'Admin · management reads',
    description: 'Admin-only list endpoints.',
    endpoints: ['/api/users', '/api/nodes', '/api/images', '/api/keys'],
  },
  {
    id: 'heavy',
    name: 'Heavy & slow',
    description: 'Heavier handlers: analytics aggregation, node health checks, GitHub update check and search.',
    endpoints: ['/api/admin/analytics/summary', '/api/system/status', '/api/system/update', '/api/search?q=smoke'],
  },
];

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

function dateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString();
}

function formatRps(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value);
  if (rounded >= 1_000_000) return `${(rounded / 1_000_000).toFixed(2)}M`;
  if (rounded >= 1000) return `${(rounded / 1000).toFixed(rounded >= 10000 ? 0 : 1)}k`;
  return String(rounded);
}

function formatMs(value: number): string {
  if (!Number.isFinite(value)) return '-';
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  return `${Math.round(value)} ms`;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const seconds = Math.round(ms / 1000);
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${seconds}s`;
}

function levelRatioClass(level: SmokeLevelResult): string {
  if (level.failed) return 'badge-suspended';
  return 'badge-ready';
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

function OverviewTab({ summary, latestSmoke }: { summary: AnalyticsSummary | null; latestSmoke: SmokeTestRecord | null }) {
  if (!summary) {
    return <p class="flash flash-error">Could not load analytics from the API.</p>;
  }
  return (
    <>
      {latestSmoke && (
        <section class="card section-spacing">
          <div class="card-heading">
            <div>
              <h2>Latest smoke test</h2>
              <p class="muted small">
                {dateTime(latestSmoke.startedAt)} · {latestSmoke.state} · max healthy{' '}
                {latestSmoke.maxHealthyTargetRps !== null
                  ? `target ${formatRps(latestSmoke.maxHealthyTargetRps)} req/s (achieved ${formatRps(latestSmoke.maxHealthyRps ?? 0)} req/s)`
                  : 'none'}
              </p>
            </div>
            <a class="button button-small" href="/admin/analytics?tab=smoke">Open smoke tests</a>
          </div>
          <ul class="smoke-insights">
            {latestSmoke.insights.slice(0, 3).map((insight) => (
              <li>{insight}</li>
            ))}
          </ul>
        </section>
      )}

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
  );
}

function ActiveSmokeCard({ active }: { active: SmokeActiveState }) {
  const current = active.current;
  return (
    <section class="card section-spacing update-card update-card-available">
      <div class="card-heading">
        <div>
          <h2>Smoke test running</h2>
          <p class="muted small">
            Run <span class="mono">{active.runId}</span> · started {dateTime(active.startedAt)} · elapsed{' '}
            {formatDuration(active.elapsedMs)}
          </p>
          {current ? (
            <p class="muted small">
              Scenario {current.scenarioIndex + 1}/{current.scenarioCount}: <strong>{current.scenarioName}</strong> · level{' '}
              {current.levelIndex + 1} targeting {formatRps(current.targetRps)} req/s
            </p>
          ) : (
            <p class="muted small">Preparing the next scenario...</p>
          )}
        </div>
        <form method="post" action="/admin/analytics/smoke/stop" class="inline-form">
          <button type="submit" class="button button-danger">Stop</button>
        </form>
      </div>
      {active.scenarios.length > 0 && (
        <div class="table-wrap">
          <table class="table admin-table">
            <thead><tr><th>Scenario</th><th>Levels done</th><th>Latest target</th><th>Latest achieved</th><th>Latest errors</th><th>Status</th></tr></thead>
            <tbody>
              {active.scenarios.map((scenario) => {
                const last = scenario.levels[scenario.levels.length - 1];
                return (
                  <tr key={scenario.id}>
                    <td><strong>{scenario.name}</strong></td>
                    <td>{scenario.levels.length}</td>
                    <td class="mono">{last ? `${formatRps(last.targetRps)} req/s` : '-'}</td>
                    <td class="mono">{last ? `${formatRps(last.achievedRps)} req/s` : '-'}</td>
                    <td class="mono">{last ? `${(last.errorRate * 100).toFixed(1)}%` : '-'}</td>
                    <td>
                      {scenario.failedAt !== null
                        ? `Failed at ${formatRps(scenario.failedAt)} req/s`
                        : last?.failed
                          ? 'Failed'
                          : last
                            ? 'Running / healthy so far'
                            : 'Queued'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ScenarioDetails({ scenario }: { scenario: SmokeScenarioResult }) {
  const last = scenario.levels[scenario.levels.length - 1];
  const endpointSource = last;
  return (
    <details class="smoke-scenario">
      <summary>
        <strong>{scenario.name}</strong> — {scenario.summary}
      </summary>
      {scenario.analysis.length > 0 && (
        <ul class="smoke-insights">
          {scenario.analysis.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      )}
      <p class="muted small">
        Endpoints: {scenario.endpoints.map((endpoint) => `GET ${endpoint}`).join(' · ')}
        {scenario.auth ? ' (sent with your admin session cookie)' : ' (no cookie)'}
      </p>
      <div class="table-wrap section-spacing">
        <table class="table admin-table">
          <thead>
            <tr>
              <th>Target</th>
              <th>Achieved</th>
              <th>Completed</th>
              <th>Errors</th>
              <th>Missed</th>
              <th>p50</th>
              <th>p95</th>
              <th>p99</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {scenario.levels.map((level, index) => (
              <tr key={index}>
                <td class="mono">{formatRps(level.targetRps)} req/s</td>
                <td class="mono">{formatRps(level.achievedRps)} req/s</td>
                <td class="mono">{level.completed.toLocaleString('en-US')}</td>
                <td class="mono">{(level.errorRate * 100).toFixed(1)}% ({level.errors})</td>
                <td class="mono">{level.missed.toLocaleString('en-US')}</td>
                <td class="mono">{formatMs(level.latency.p50)}</td>
                <td class="mono">{formatMs(level.latency.p95)}</td>
                <td class="mono">{formatMs(level.latency.p99)}</td>
                <td>
                  <span class={`badge ${levelRatioClass(level)}`}>{level.failed ? `Failed (${level.stopReason ?? 'errors'})` : 'Healthy'}</span>
                  {level.failureReasons.length > 0 && (
                    <span class="cell-sub">{level.failureReasons.join('; ')}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {endpointSource && (
        <div class="table-wrap">
          <table class="table admin-table">
            <thead>
              <tr>
                <th>Endpoint (last level)</th>
                <th>Completed</th>
                <th>Achieved</th>
                <th>Errors</th>
                <th>Status codes</th>
                <th>p50</th>
                <th>p99</th>
              </tr>
            </thead>
            <tbody>
              {endpointSource.endpoints.map((endpoint) => (
                <tr key={endpoint.path}>
                  <td class="mono small">GET {endpoint.path}</td>
                  <td class="mono">{endpoint.completed.toLocaleString('en-US')}</td>
                  <td class="mono">{formatRps(endpoint.achievedRps)} req/s</td>
                  <td class="mono">{endpoint.errors}</td>
                  <td class="mono small">
                    {Object.entries(endpoint.statusCounts)
                      .map(([code, count]) => `${code}×${count}`)
                      .join(', ') || '-'}
                  </td>
                  <td class="mono">{formatMs(endpoint.latency.p50)}</td>
                  <td class="mono">{formatMs(endpoint.latency.p99)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

function SmokeRecordCard({ record }: { record: SmokeTestRecord }) {
  return (
    <section class="card section-spacing">
      <div class="card-heading">
        <div>
          <h2>
            Smoke test · {dateTime(record.startedAt)}{' '}
            <span class={`badge ${record.state === 'done' ? 'badge-ready' : 'badge-suspended'}`}>{record.state}</span>
          </h2>
          <p class="muted small">
            Run <span class="mono">{record.id}</span> · took {formatDuration(record.durationMs)} · max healthy{' '}
            {record.maxHealthyTargetRps !== null
              ? `target ${formatRps(record.maxHealthyTargetRps)} req/s (achieved ${formatRps(record.maxHealthyRps ?? 0)} req/s)`
              : 'no healthy level'}
            {record.firstFailure
              ? ` · first failure: ${record.firstFailure.scenarioName} at ${formatRps(record.firstFailure.targetRps)} req/s`
              : ''}
          </p>
          {record.stateMessage && <p class="muted small">{record.stateMessage}</p>}
        </div>
      </div>

      <ul class="smoke-insights">
        {record.insights.map((insight, index) => (
          <li key={index}>{insight}</li>
        ))}
      </ul>

      <div class="table-wrap section-spacing">
        <table class="table admin-table">
          <thead>
            <tr>
              <th>Scenario</th>
              <th>Max healthy target</th>
              <th>Highest achieved</th>
              <th>Failed at</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {record.scenarios.map((scenario) => (
              <tr key={scenario.id}>
                <td><strong>{scenario.name}</strong></td>
                <td class="mono">{scenario.maxHealthyTargetRps !== null ? `${formatRps(scenario.maxHealthyTargetRps)} req/s` : '-'}</td>
                <td class="mono">{scenario.maxHealthyAchievedRps !== null ? `${formatRps(scenario.maxHealthyAchievedRps)} req/s` : '-'}</td>
                <td class="mono">{scenario.failedAt !== null ? `${formatRps(scenario.failedAt)} req/s` : '-'}</td>
                <td>{scenario.stopReason ?? '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {record.scenarios.map((scenario) => (
        <ScenarioDetails key={scenario.id} scenario={scenario} />
      ))}
    </section>
  );
}

function SmokeTab({ smoke }: { smoke: SmokeState | null }) {
  const active = smoke?.active ?? null;
  const history = smoke?.history ?? [];
  return (
    <>
      {!smoke && (
        <p class="flash flash-error">Could not load smoke test state from the API.</p>
      )}

      {active && <ActiveSmokeCard active={active} />}

      {!active && (
        <section class="card section-spacing">
          <div class="card-heading">
            <div>
              <h2>Start a smoke test</h2>
              <p class="muted small">
                The test sends real requests to 5 scenarios over 20 endpoints. Each scenario ramps target rates: 10, 100,
                500, 1k, 2k, 5k, 10k, 50k, 100k, 500k, 1M, 2M req/s and keeps doubling until a level fails. A level fails
                when the error rate reaches 5%, the achieved rate stays below 50% of the target, or p99 latency passes the
                request timeout. Smoke requests bypass the global per-IP rate limiter so the ramp measures handler
                capacity; route-level limiters and proxies still apply.
              </p>
            </div>
          </div>
          <form method="post" action="/admin/analytics/smoke">
            <div class="smoke-scenario-list">
              {SMOKE_SCENARIO_META.map((scenario) => (
                <label class="checkbox-row" key={scenario.id}>
                  <input type="checkbox" name="scenario" value={scenario.id} checked />
                  <span>
                    <strong>{scenario.name}</strong> — {scenario.description}
                    <span class="cell-sub">GET {scenario.endpoints.join(' · GET ')}</span>
                  </span>
                </label>
              ))}
            </div>
            <p class="muted small">
              Each level runs for a few seconds. The test stops a scenario at its first failing level and saves a new
              analytics record below with per-level, per-endpoint and API resource insights.
            </p>
            <button type="submit" class="button button-primary">Start smoke test</button>
          </form>
        </section>
      )}

      {history.length === 0 ? (
        <section class="card section-spacing">
          <h2>Smoke test records</h2>
          <p class="muted section-spacing">No smoke test has run yet. Start one above.</p>
        </section>
      ) : (
        history.map((record) => <SmokeRecordCard key={record.id} record={record} />)
      )}

      {active && <script dangerouslySetInnerHTML={{ __html: SMOKE_REFRESH_SCRIPT }} />}
    </>
  );
}

export function AdminAnalyticsPage({ user, summary, smoke, tab = 'overview', settings, path, notice, error }: Props) {
  const history = smoke?.history ?? [];
  const latest = history[0] ?? null;
  return (
    <Layout title="Analytics" user={user} settings={settings} path={path}>
      <PageHeader
        title="Analytics"
        subtitle="Panel totals, resource allocation, player history, recent logins and smoke tests."
        actions={[
          { label: 'Overview', href: '/admin' },
          { label: 'Security', href: '/admin/settings?tab=security' },
        ]}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      <nav class="admin-tabs settings-tabs" aria-label="Analytics sections">
        <a href="/admin/analytics" class={`admin-tab${tab !== 'smoke' ? ' active' : ''}`} aria-current={tab !== 'smoke' ? 'page' : undefined}>
          Overview
        </a>
        <a href="/admin/analytics?tab=smoke" class={`admin-tab${tab === 'smoke' ? ' active' : ''}`} aria-current={tab === 'smoke' ? 'page' : undefined}>
          Smoke test
        </a>
      </nav>

      {tab === 'smoke' ? <SmokeTab smoke={smoke ?? null} /> : <OverviewTab summary={summary} latestSmoke={latest} />}
    </Layout>
  );
}

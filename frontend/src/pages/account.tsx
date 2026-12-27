import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import { config } from '../config';
import type { PanelSettings, SessionUser } from '../lib/types';
import type { ApiKeySummary } from './admin-api-keys';

export type LoginHistoryEntry = {
  id: number;
  ipAddress: string | null;
  userAgent: string | null;
  timestamp: string | Date;
};

type Props = {
  user: SessionUser;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
  history?: LoginHistoryEntry[];
  keys?: ApiKeySummary[];
  createdKey?: string | null;
};

/** Permissions an own key can hold. These cover the owner's own servers and websites. */
const CLIENT_KEY_PERMISSIONS: Array<{ id: string; label: string }> = [
  { id: 'airlink.api.servers.read', label: 'Read my servers' },
  { id: 'airlink.api.servers.write', label: 'Control my servers (power, console, files)' },
  { id: 'airlink.api.websites.read', label: 'Read my websites' },
  { id: 'airlink.api.websites.write', label: 'Manage my websites (deploy, files, domains)' },
];

const COPY_KEY_SCRIPT = `(function () {
  var button = document.querySelector('[data-copy-key]');
  if (!button) return;
  button.addEventListener('click', function () {
    var code = document.querySelector('[data-new-key]');
    if (!code) return;
    var text = code.textContent || '';
    function done() { button.textContent = 'Copied!'; setTimeout(function () { button.textContent = 'Copy key'; }, 1600); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () {});
    }
  });
})();`;

function formatDate(value: string | Date): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toISOString().replace('T', ' ').slice(0, 16);
}

/** Standard profile screen reached from the sidebar account card and Account nav item. */
export function AccountPage({ user, settings, path, notice, error, history = [], keys = [], createdKey }: Props) {
  return (
    <Layout title="Account" user={user} settings={settings} path={path}>
      <PageHeader
        title="Account"
        subtitle="Your profile, password, login history and developer access."
        action={user.isAdmin ? { label: 'Admin area', href: '/admin' } : undefined}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      <div class="account-grid">
        <section class="card">
          <div class="card-heading"><h2>Profile</h2></div>
          <form method="post" action="/account/profile" class="stack section-spacing">
            <label>
              Username
              <input name="username" type="text" value={user.username} pattern="[a-zA-Z0-9]{3,20}" required />
            </label>
            <label>
              Email
              <input name="email" type="email" value={user.email} required />
            </label>
            <label>
              Description
              <input name="description" type="text" value={user.description} maxlength={200} />
            </label>
            <div class="form-actions">
              <button type="submit" class="button button-primary">Save profile</button>
            </div>
          </form>
        </section>

        <section class="card">
          <div class="card-heading"><h2>Password</h2></div>
          <form method="post" action="/account/password" class="stack section-spacing">
            <label>
              Current password
              <input name="currentPassword" type="password" autocomplete="current-password" required />
            </label>
            <label>
              New password
              <input name="newPassword" type="password" autocomplete="new-password" minlength={8} placeholder="8+ characters with a letter and a number" required />
            </label>
            <div class="form-actions">
              <button type="submit" class="button button-primary">Change password</button>
            </div>
          </form>
          <p class="muted small section-spacing">
            Signed in as #{String(user.id).padStart(4, '0')} · {user.isAdmin ? 'Administrator' : 'User'}
          </p>
          <form method="post" action="/logout" class="section-spacing">
            <button type="submit" class="button button-danger">Log out</button>
          </form>
        </section>

        <section class="card">
          <div class="card-heading"><h2>Developers</h2></div>
          <p class="muted small section-spacing">
            Build against the same API the panel uses. Every screen is backed by JSON endpoints.
          </p>
          <div class="form-actions section-spacing">
            <a class="button" href="/docs">API docs</a>
            <a class="button" href={`${config.apiBaseUrl}/api/openapi.json`}>OpenAPI JSON</a>
            {user.isAdmin && <a class="button" href="/admin/api-keys">API keys</a>}
          </div>
        </section>
      </div>

      <section class="card section-spacing" id="api-keys">
        <div class="card-heading">
          <div>
            <h2>API keys</h2>
            <p class="muted small">
              Keys for the Client API (<code>/api/client</code>) and the MCP server. A key acts as
              you and only reaches your own servers and websites. Send it as
              <code> Authorization: Bearer al_…</code>.
            </p>
          </div>
        </div>

        {createdKey && (
          <div class="section-spacing">
            <div class="card-heading">
              <p class="small"><strong>Copy this key now.</strong> It is shown only once.</p>
              <button type="button" class="button button-primary button-small" data-copy-key>Copy key</button>
            </div>
            <pre class="docs-code mono"><code data-new-key>{createdKey}</code></pre>
          </div>
        )}

        <form method="post" action="/account/keys" class="stack section-spacing">
          <div class="form-grid">
            <label>
              Key name <span class="required">*</span>
              <input name="name" type="text" maxlength={60} placeholder="e.g. My deploy script" required />
            </label>
            <label>
              Description <span class="muted">(optional)</span>
              <input name="description" type="text" maxlength={200} placeholder="What uses this key?" />
            </label>
          </div>
          <fieldset class="limit-fieldset">
            <legend>Permissions</legend>
            <div class="form-grid">
              {CLIENT_KEY_PERMISSIONS.map((permission) => (
                <label class="checkbox-row" key={permission.id}>
                  <input type="checkbox" name="permissions" value={permission.id} checked />
                  <span>{permission.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div class="form-actions">
            <button type="submit" class="button button-primary">Create API key</button>
          </div>
        </form>

        <div class="table-wrap section-spacing">
          <table class="table admin-table">
            <thead>
              <tr><th>Name</th><th>Permissions</th><th>Created</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {keys.length === 0 ? (
                <tr><td colspan={4} class="muted">No API keys yet.</td></tr>
              ) : keys.map((key) => (
                <tr key={key.id}>
                  <td>
                    <strong>{key.name}</strong>
                    {key.description && <span class="cell-sub">{key.description}</span>}
                  </td>
                  <td class="mono small">{key.permissions.join(', ') || 'none'}</td>
                  <td class="small">{formatDate(key.createdAt)}</td>
                  <td>
                    <form
                      method="post"
                      action={`/account/keys/${key.id}/delete`}
                      class="inline-form"
                      data-confirm="Delete this API key?"
                    >
                      <button type="submit" class="button button-small button-danger">Delete</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section class="card section-spacing">
        <div class="card-heading"><h2>Appearance</h2></div>
        <p class="muted small section-spacing">Switch between light and dark mode. The choice is saved in this browser.</p>
        <div class="theme-switch-row">
          <span class="muted small">Light</span>
          <button
            id="theme-toggle"
            type="button"
            class="w-14 h-8 shrink-0 flex items-center bg-neutral-300 dark:bg-neutral-700/70 rounded-full p-1 transition-colors duration-500"
            aria-label="Toggle light and dark mode"
          >
            <span class="dot bg-white w-6 h-6 rounded-full shadow-md transform transition-transform duration-500 border border-neutral-950/20" />
          </button>
          <span class="muted small">Dark</span>
        </div>
      </section>

      <section class="card table-card section-spacing">
        <div class="admin-table-head">
          <h2>Login history</h2>
          <span class="muted small">Last 20 sign-ins for this account.</span>
        </div>
        <div class="table-wrap">
          <table class="table admin-table">
            <thead>
              <tr><th>Time</th><th>IP address</th><th>Device</th></tr>
            </thead>
            <tbody>
              {history.length === 0 ? (
                <tr><td colspan={3} class="muted">No login history yet.</td></tr>
              ) : history.map((entry) => (
                <tr key={entry.id}>
                  <td class="mono">{formatDate(entry.timestamp)}</td>
                  <td class="mono">{entry.ipAddress || '-'}</td>
                  <td class="muted small">{entry.userAgent || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <script dangerouslySetInnerHTML={{ __html: COPY_KEY_SCRIPT }} />
    </Layout>
  );
}

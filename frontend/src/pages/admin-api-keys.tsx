import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { PanelSettings, SessionUser } from '../lib/types';

export type ApiKeySummary = {
  id: number;
  name: string;
  description: string | null;
  permissions: string[];
  active: boolean;
  userId: number | null;
  createdAt: string;
  keyPreview: string | null;
  /** Returned only once, in the POST /api/keys response. */
  key?: string;
};

type Props = {
  user: SessionUser;
  keys: ApiKeySummary[];
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
  createdKey?: string | null;
  createdName?: string | null;
  loadError?: boolean;
};

const PERMISSIONS: Array<{ id: string; label: string }> = [
  { id: 'airlink.api.servers.read', label: 'Read servers' },
  { id: 'airlink.api.servers.write', label: 'Control servers (power, console, files)' },
  { id: 'airlink.api.websites.read', label: 'Read websites' },
  { id: 'airlink.api.websites.write', label: 'Manage websites (deploy, files, domains)' },
  { id: 'airlink.api.nodes.read', label: 'Read nodes' },
  { id: 'airlink.api.nodes.write', label: 'Manage nodes' },
  { id: 'airlink.api.users.read', label: 'Read users' },
  { id: 'airlink.api.users.write', label: 'Manage users' },
  { id: 'airlink.api.images.read', label: 'Read images' },
  { id: 'airlink.api.images.write', label: 'Manage images' },
  { id: 'airlink.api.keys.read', label: 'Read API keys' },
  { id: 'airlink.api.keys.write', label: 'Manage API keys' },
  { id: 'airlink.api.settings.read', label: 'Read settings' },
  { id: 'airlink.api.settings.write', label: 'Change settings' },
  { id: 'airlink.api.*', label: 'Full access (all current and future API scopes)' },
];

const COPY_SCRIPT = `(function () {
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

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toISOString().slice(0, 10);
}

export function AdminApiKeysPage({
  user,
  keys,
  settings,
  path,
  notice,
  error,
  createdKey,
  createdName,
  loadError,
}: Props) {
  return (
    <Layout title="API keys" user={user} settings={settings} path={path}>
      <PageHeader
        title="API keys"
        subtitle="Keys for the v1 API, the MCP server at /api/mcp and your own scripts."
        action={{ label: 'API docs', href: '/docs' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      {createdKey && (
        <section class="card section-spacing">
          <div class="card-heading">
            <div>
              <h2>{createdName || 'New key'} created</h2>
              <p class="muted small">Copy this key now. It is shown only once.</p>
            </div>
            <button type="button" class="button button-primary button-small" data-copy-key>Copy key</button>
          </div>
          <pre class="docs-code mono"><code data-new-key>{createdKey}</code></pre>
        </section>
      )}

      <section class="card section-spacing">
        <div class="card-heading">
          <div>
            <h2>Create a key</h2>
            <p class="muted small">Each tool and MCP client should use its own key.</p>
          </div>
        </div>
        <form method="post" action="/admin/api-keys" class="stack section-spacing">
          <div class="form-grid">
            <label>
              Name <span class="required">*</span>
              <input name="name" type="text" maxlength={60} placeholder="CI deploy" required />
            </label>
            <label>
              Description <span class="muted">(optional)</span>
              <input name="description" type="text" maxlength={200} placeholder="What uses this key?" />
            </label>
          </div>
          <fieldset class="limit-fieldset">
            <legend>Permissions</legend>
            <div class="form-grid">
              {PERMISSIONS.map((permission, index) => (
                <label class="checkbox-row" key={permission.id}>
                  <input
                    type="checkbox"
                    name="permissions"
                    value={permission.id}
                    checked={index < 3}
                  />
                  <span>{permission.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div class="form-actions">
            <button type="submit" class="button button-primary">Create key</button>
          </div>
        </form>
      </section>

      <section class="card table-card section-spacing">
        <div class="admin-table-head">
          <h2>All keys</h2>
          <span class="muted small">Raw keys are never shown after creation.</span>
        </div>
        <div class="table-wrap">
          <table class="table admin-table">
            <thead>
              <tr><th>Name</th><th>Permissions</th><th>Status</th><th>Created</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {loadError ? (
                <tr><td colspan={5} class="muted">Could not load API keys from the API.</td></tr>
              ) : keys.length === 0 ? (
                <tr><td colspan={5} class="muted">No API keys yet.</td></tr>
              ) : keys.map((key) => (
                <tr key={key.id}>
                  <td>
                    <strong>{key.name}</strong>
                    <span class="cell-sub mono">{key.keyPreview || 'Stored as hash'}</span>
                    {key.description && <span class="cell-sub">{key.description}</span>}
                  </td>
                  <td>
                    <span class="cell-sub mono">{key.permissions.join(', ') || 'none'}</span>
                  </td>
                  <td>
                    <span class={`badge ${key.active ? 'badge-ready' : 'badge-suspended'}`}>
                      {key.active ? 'Active' : 'Disabled'}
                    </span>
                  </td>
                  <td class="mono">{formatDate(key.createdAt)}</td>
                  <td>
                    <div class="row-actions">
                      <form method="post" action={`/admin/api-keys/${key.id}/toggle`} class="inline-form">
                        <input type="hidden" name="active" value={key.active ? 'false' : 'true'} />
                        <button type="submit" class="button button-small">
                          {key.active ? 'Disable' : 'Enable'}
                        </button>
                      </form>
                      <form
                        method="post"
                        action={`/admin/api-keys/${key.id}/delete`}
                        class="inline-form"
                        data-confirm="Delete this API key? Any tool using it will stop working."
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
      {createdKey && <script dangerouslySetInnerHTML={{ __html: COPY_SCRIPT }} />}
    </Layout>
  );
}

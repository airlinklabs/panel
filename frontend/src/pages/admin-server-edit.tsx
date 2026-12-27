import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { PanelSettings, ServerSummary, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  server: ServerSummary;
  nodes?: Array<{ id: number; name: string; address: string }>;
  users?: Array<{ id: number; username: string | null; email: string }>;
  images?: Array<{ id: number; name: string }>;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

export function AdminServerEditPage({ user, server, nodes, users, images, settings, path, notice, error }: Props) {
  const nodeOptions = (nodes ?? []).map((n) => ({ value: String(n.id), label: `${n.name} (${n.address})` }));
  const userOptions = (users ?? []).map((u) => ({ value: String(u.id), label: u.username || u.email }));
  const imageOptions = (images ?? []).map((img) => ({ value: String(img.id), label: img.name }));

  return (
    <Layout title={`Edit Server: ${server.name}`} user={user} settings={settings} path={path}>
      <PageHeader
        title={`Edit Server: ${server.name}`}
        subtitle="Modify server settings and configuration."
        action={{ label: 'Back to servers', href: '/admin/servers' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      <form method="post" action={`/admin/servers/${server.UUID}/edit`} class="card form-card section-spacing">
        <div class="card-heading">
          <div>
            <h2>General</h2>
            <p class="muted small">Server name, description, owner and node.</p>
          </div>
        </div>

        <div class="form-grid">
          <label>
            Server name
            <input name="name" type="text" value={server.name} maxlength={64} required />
          </label>
          <label>
            Description
            <input name="description" type="text" value={server.description ?? ''} maxlength={128} />
          </label>
          <label>
            Owner
            <select name="ownerId" aria-label="Server owner">
              {userOptions.map((opt) => (
                <option value={opt.value} selected={opt.value === String(server.owner.id)}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Node
            <select name="nodeId" aria-label="Server node">
              {nodeOptions.map((opt) => (
                <option value={opt.value} selected={opt.value === String(server.node.id)}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Image
            <select name="imageId" aria-label="Server image">
              {imageOptions.map((opt) => (
                <option value={opt.value} selected={opt.value === String(server.imageId ?? '')}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div class="card-heading section-spacing">
          <div>
            <h2>Resource allocation</h2>
            <p class="muted small">Memory, CPU and storage limits.</p>
          </div>
        </div>

        <div class="form-grid">
          <label>
            Memory (MB)
            <input name="Memory" type="number" value={server.Memory} min={128} max={131072} required />
          </label>
          <label>
            CPU cores
            <input name="Cpu" type="number" value={server.Cpu} min={1} max={16} required />
          </label>
          <label>
            Storage (GB)
            <input name="Storage" type="number" value={server.Storage} min={1} max={500} required />
          </label>
        </div>

        <div class="card-heading section-spacing">
          <div>
            <h2>Startup configuration</h2>
            <p class="muted small">Startup command and permissions.</p>
          </div>
        </div>

        <label class="form-span">
          Startup command
          <textarea name="StartCommand" rows={3} placeholder="Leave empty to use the preset command" class="mono">
            {server.StartCommand ?? ''}
          </textarea>
          <span class="muted small">Optional. Node.js runs npm start and Python runs app.py by default.</span>
        </label>

        <label class="checkbox-row section-spacing">
          <input type="checkbox" name="allowStartupEdit" value="true" checked={server.allowStartupEdit} />
          <span>
            <strong>Allow startup edit</strong>
            <span class="cell-sub">When enabled, owners can modify the startup command.</span>
          </span>
        </label>

        <div class="card-heading section-spacing">
          <div>
            <h2>Server status</h2>
            <p class="muted small">Suspend or reactivate the server.</p>
          </div>
        </div>

        <label class="checkbox-row">
          <input type="checkbox" name="Suspended" value="true" checked={server.Suspended} />
          <span>
            <strong>Suspended</strong>
            <span class="cell-sub">When enabled, the server is suspended and cannot be started.</span>
          </span>
        </label>

        <div class="form-actions section-spacing">
          <button type="submit" class="button button-primary">Save changes</button>
          <a class="button" href="/admin/servers">Cancel</a>
        </div>
      </form>

      <section class="card section-spacing">
        <div class="card-heading">
          <div>
            <h2>Maintenance</h2>
            <p class="muted small">Reinstall the server from its image.</p>
          </div>
        </div>
        <div class="form-actions">
          <form method="post" action={`/admin/servers/${server.UUID}/reinstall`} class="inline-form" data-confirm="Reinstall this server? The container is removed and the install scripts run again.">
            <button type="submit" class="button button-small">Reinstall server</button>
          </form>
        </div>
      </section>

      <section class="card section-spacing danger-zone">
        <div class="card-heading">
          <div>
            <h2>Delete server</h2>
            <p class="muted small">Removes the server, its backups and SFTP access. This cannot be undone.</p>
          </div>
          <form method="post" action={`/admin/servers/${server.UUID}/delete`} class="inline-form" data-confirm="Delete this server? This cannot be undone.">
            <button type="submit" class="button button-danger">Delete server</button>
          </form>
        </div>
      </section>
    </Layout>
  );
}
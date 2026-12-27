import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { AdminUser, PanelSettings, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  target?: AdminUser;
  settings?: PanelSettings;
  path?: string;
  error?: string;
};

export function AdminUserFormPage({ user, target, settings, path, error }: Props) {
  const editing = Boolean(target);
  const action = target ? `/admin/users/${target.id}/edit` : '/admin/users/create';
  return (
    <Layout title={editing ? 'Edit user' : 'Create user'} user={user} settings={settings} path={path}>
      <PageHeader
        title={editing ? 'Edit user' : 'Create user'}
        subtitle={editing ? 'Update account details and per-user limits.' : 'Add a new account to this panel.'}
        action={{ label: 'Back to users', href: '/admin/users' }}
      />
      <Flash message={error} />

      <form method="post" action={action} class="card form-card section-spacing">
        <div class="form-grid">
          <label>
            Email
            <input name="email" type="email" autocomplete="email" value={target?.email ?? ''} required />
          </label>
          <label>
            Username
            <input
              name="username"
              type="text"
              autocomplete="username"
              pattern="[a-zA-Z0-9]{3,20}"
              value={target?.username ?? ''}
              required
            />
            <span class="muted small">3–20 characters. Letters and numbers only.</span>
          </label>
        </div>

        <label class="section-spacing">
          Description
          <textarea name="description" rows={3} placeholder="No About Me">{target?.description ?? ''}</textarea>
        </label>

        <label class="section-spacing">
          {editing ? 'New password (leave blank to keep current)' : 'Password'}
          <input
            name="password"
            type="password"
            autocomplete="new-password"
            minlength={8}
            required={!editing}
          />
          <span class="muted small">At least 8 characters, one letter and one number.</span>
        </label>

        <label class="checkbox-row section-spacing">
          <input type="checkbox" name="isAdmin" value="true" checked={target?.isAdmin ?? false} />
          <span>
            <strong>Admin access</strong>
            <span class="cell-sub">Full access to the admin panel. The last admin cannot be demoted.</span>
          </span>
        </label>

        {editing && (
          <fieldset class="limit-fieldset section-spacing">
            <legend>Server limits</legend>
            <p class="muted small">Leave empty to use the global defaults.</p>
            <div class="form-grid">
              <label>
                Server limit
                <input name="serverLimit" type="number" min="0" max="100" placeholder="Global default" value={target?.serverLimit ?? ''} />
                <span class="muted small">0 = cannot create servers.</span>
              </label>
              <label>
                Max memory (MB)
                <input name="maxMemory" type="number" min="128" max="65536" placeholder="Global default" value={target?.maxMemory ?? ''} />
              </label>
              <label>
                Max CPU (%)
                <input name="maxCpu" type="number" min="10" max="10000" placeholder="Global default" value={target?.maxCpu ?? ''} />
              </label>
              <label>
                Max storage (GB)
                <input name="maxStorage" type="number" min="1" max="10000" placeholder="Global default" value={target?.maxStorage ?? ''} />
              </label>
            </div>
          </fieldset>
        )}

        <div class="form-actions section-spacing">
          <button type="submit" class="button button-primary">{editing ? 'Save changes' : 'Create user'}</button>
          <a class="button" href="/admin/users">Cancel</a>
        </div>
      </form>
    </Layout>
  );
}

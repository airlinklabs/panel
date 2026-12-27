import { EmptyState } from '../components/EmptyState';
import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { AdminUser, PanelSettings, SessionUser } from '../lib/types';

type BaseProps = {
  user: SessionUser;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

type UsersProps = BaseProps & {
  users: AdminUser[];
  loadError?: boolean;
};

type UserDetailProps = BaseProps & {
  target: AdminUser;
};

function avatarUrl(user: AdminUser): string {
  if (user.avatar) return user.avatar;
  return `https://api.dicebear.com/9.x/thumbs/svg?seed=${encodeURIComponent(user.username || user.email)}`;
}

function roleBadge(isAdmin: boolean) {
  return <span class={`badge ${isAdmin ? 'badge-admin' : 'badge-user'}`}>{isAdmin ? 'Admin' : 'User'}</span>;
}

export function AdminUsersPage({ user, users, loadError, settings, path, notice, error }: UsersProps) {
  const admins = users.filter((entry) => entry.isAdmin).length;
  const instances = users.reduce((sum, entry) => sum + entry._count.servers, 0);
  return (
    <Layout title="Users" user={user} settings={settings} path={path}>
      <PageHeader
        title="Users"
        subtitle="Accounts, roles and per-user limits migrated from the legacy admin panel."
        action={{ label: 'Create user', href: '/admin/users/create' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      {loadError ? (
        <EmptyState
          title="Could not load users"
          description="The API did not answer. Check that the API process is running and API_BASE_URL is correct."
        />
      ) : (
        <>
          <section class="card-grid">
            <div class="card"><h2>{users.length}</h2><p class="muted">Total users</p></div>
            <div class="card"><h2>{admins}</h2><p class="muted">Administrators</p></div>
            <div class="card"><h2>{instances}</h2><p class="muted">Instances owned</p></div>
          </section>

          <section class="card table-card section-spacing">
            <div class="admin-table-head">
              <h2>All users</h2>
              <span class="muted small">Online presence is still provided by the legacy websocket.</span>
            </div>
            <div class="table-wrap">
              <table class="table admin-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Role</th>
                    <th>Instances</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.length === 0 ? (
                    <tr><td colspan={4} class="muted">No users found.</td></tr>
                  ) : users.map((entry) => (
                    <tr key={entry.id}>
                      <td>
                        <div class="user-cell">
                          <span class="avatar-wrap">
                            <img class="avatar" src={avatarUrl(entry)} alt="" />
                            <span class="presence-dot" title="Live presence is not tracked in v2 yet" />
                          </span>
                          <span>
                            <strong>{entry.username || entry.email}</strong>
                            <span class="cell-sub">{entry.email}</span>
                          </span>
                        </div>
                      </td>
                      <td>{roleBadge(entry.isAdmin)}</td>
                      <td>{entry._count.servers}</td>
                      <td>
                        <div class="row-actions">
                          <a class="button button-small" href={`/admin/users/${entry.id}`}>View</a>
                          <a class="button button-small" href={`/admin/users/${entry.id}/edit`}>Edit</a>
                          <form
                            method="post"
                            action={`/admin/users/${entry.id}/delete`}
                            class="inline-form"
                            data-confirm="Delete this user? This cannot be undone."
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

export function AdminUserDetailPage({ user, target, settings, path, notice, error }: UserDetailProps) {
  return (
    <Layout title={`User ${target.username || target.email}`} user={user} settings={settings} path={path}>
      <PageHeader
        title={target.username || target.email}
        subtitle="Account details from the admin user directory."
        action={{ label: 'Edit user', href: `/admin/users/${target.id}/edit` }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      <section class="card section-spacing">
        <div class="user-cell">
          <img class="avatar avatar-lg" src={avatarUrl(target)} alt="" />
          <div>
            <h2>{target.username || target.email}</h2>
            <p class="muted">{target.email}</p>
            <p>{roleBadge(target.isAdmin)}</p>
          </div>
        </div>
        <p class="section-spacing">{target.description || 'No description provided.'}</p>
      </section>

      <section class="card section-spacing">
        <h2>Usage and limits</h2>
        <dl class="stats-grid section-spacing">
          <div><dt>Instances</dt><dd>{target._count.servers}</dd></div>
          <div><dt>Server limit</dt><dd>{target.serverLimit ?? 'Global default'}</dd></div>
          <div><dt>Max memory</dt><dd>{target.maxMemory ? `${target.maxMemory} MB` : 'Global default'}</dd></div>
          <div><dt>Max CPU</dt><dd>{target.maxCpu ? `${target.maxCpu}%` : 'Global default'}</dd></div>
          <div><dt>Max storage</dt><dd>{target.maxStorage ? `${target.maxStorage} GB` : 'Global default'}</dd></div>
        </dl>
        <a class="button section-spacing" href="/admin/users">Back to users</a>
      </section>
    </Layout>
  );
}

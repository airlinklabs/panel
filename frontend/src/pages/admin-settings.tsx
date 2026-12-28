import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import { AdminDeveloperSection } from './admin-developer';
import { AdminSecuritySections } from './admin-security';
import { AdminThemesSections } from './admin-themes';
import type { CommunityResult, ThemeListItem } from '../themes/types';
import type {
  PanelSettings,
  SecuritySettings,
  ServerCreationSettings,
  SessionUser,
} from '../lib/types';

export type SettingsTab = 'general' | 'security' | 'appearance' | 'developer' | 'danger';

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'security', label: 'Security' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'developer', label: 'Developer' },
  { id: 'danger', label: 'Danger zone' },
];

type AdminSettingsProps = {
  user: SessionUser;
  settings?: PanelSettings;
  path?: string;
  tab: SettingsTab;
  notice?: string;
  error?: string;
  creationSettings?: ServerCreationSettings | null;
  developerMode?: boolean;
  security?: SecuritySettings | null;
  themes?: ThemeListItem[] | null;
  community?: CommunityResult | null;
};

/**
 * Admin panel settings. One page with a tab for each group of panel settings:
 * server creation, security, appearance (themes) and the factory reset.
 */
export function AdminSettingsPage({
  user,
  settings,
  path,
  tab,
  notice,
  error,
  creationSettings,
  developerMode,
  security,
  themes,
  community,
}: AdminSettingsProps) {
  const tabs = TABS.filter((item) => item.id !== 'developer' || developerMode);
  return (
    <Layout title="Settings" user={user} settings={settings} path={path}>
      <PageHeader
        title="Settings"
        subtitle="Settings for the panel: server creation, security, appearance and factory reset."
        action={{ label: 'Back to overview', href: '/admin' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      <nav class="admin-tabs settings-tabs" aria-label="Settings sections">
        {tabs.map((item) => (
          <a
            key={item.id}
            href={`/admin/settings?tab=${item.id}`}
            class={`admin-tab${item.id === tab ? ' active' : ''}`}
            aria-current={item.id === tab ? 'page' : undefined}
          >
            {item.label}
          </a>
        ))}
      </nav>

      {tab === 'general' && (
        <>
        <section class="card section-spacing">
          <h2>Server creation</h2>
          <p class="muted section-spacing">
            Control whether users may create their own servers, and set the default limits
            applied when a user has no personal override.
          </p>
          <form method="post" action="/admin/settings" class="section-spacing">
            <input type="hidden" name="action" value="server-creation" />
            <label class="checkbox-row">
              <input
                name="allowUserCreateServer"
                type="checkbox"
                value="true"
                checked={creationSettings?.allowUserCreateServer ?? false}
              />
              <span><strong>Allow users to create servers</strong> Show the New server action on user dashboards.</span>
            </label>
            <div class="form-grid section-spacing">
              <label>
                Default server limit
                <input
                  name="defaultServerLimit"
                  type="number"
                  min="0"
                  max="100"
                  value={creationSettings?.defaultServerLimit ?? 0}
                  required
                />
              </label>
              <label>
                Default memory (MB)
                <input
                  name="defaultMaxMemory"
                  type="number"
                  min="128"
                  max="65536"
                  value={creationSettings?.defaultMaxMemory ?? 512}
                  required
                />
              </label>
              <label>
                Default CPU (%)
                <input
                  name="defaultMaxCpu"
                  type="number"
                  min="50"
                  max="10000"
                  value={creationSettings?.defaultMaxCpu ?? 100}
                  required
                />
              </label>
              <label>
                Default storage (GB)
                <input
                  name="defaultMaxStorage"
                  type="number"
                  min="1"
                  max="10000"
                  value={creationSettings?.defaultMaxStorage ?? 5}
                  required
                />
              </label>
            </div>
            <div class="form-actions section-spacing">
              <button type="submit" class="button button-primary">Save server creation settings</button>
            </div>
          </form>
        </section>

        <section class="card section-spacing">
          <h2>Developer mode</h2>
          <p class="muted">
            Enables the Developer tab in these settings with experiments such as the thumbnail generator.
            This is for development only.
          </p>
          <form method="post" action="/admin/settings" class="section-spacing">
            <input type="hidden" name="action" value="developer-mode" />
            <label class="checkbox-row">
              <input
                name="developerMode"
                type="checkbox"
                value="true"
                checked={developerMode ?? false}
              />
              <span><strong>Enable developer mode</strong> Shows the Developer tab with extra tools.</span>
            </label>
            <div class="form-actions section-spacing">
              <button type="submit" class="button button-primary">Save developer mode</button>
            </div>
          </form>
        </section>

        <section class="card section-spacing">
          <h2>Restart panel services</h2>
          <p class="muted">
            Restart the API or the frontend process. The panel is unreachable for a few seconds and the page
            reloads when the service is back. This works when the panel installer or the panel update started the
            processes (pid files in <code>logs/</code>).
          </p>
          <div class="form-actions section-spacing row-actions">
            <form
              method="post"
              action="/admin/settings/restart"
              class="inline-form"
              data-confirm="Restart the API? Requests will fail for a few seconds."
            >
              <input type="hidden" name="service" value="api" />
              <button type="submit" class="button">Restart API</button>
            </form>
            <form
              method="post"
              action="/admin/settings/restart"
              class="inline-form"
              data-confirm="Restart the frontend? The page will be unavailable for a few seconds."
            >
              <input type="hidden" name="service" value="frontend" />
              <button type="submit" class="button">Restart frontend</button>
            </form>
          </div>
        </section>
        </>
      )}

      {tab === 'security' && (
        security
          ? <AdminSecuritySections security={security} />
          : <p class="flash flash-error">Could not load security settings from the API.</p>
      )}

      {tab === 'appearance' && (
        themes && community
          ? <AdminThemesSections settings={settings} themes={themes} community={community} />
          : <p class="flash flash-error">Could not load theme settings from the API.</p>
      )}

      {tab === 'developer' && developerMode && <AdminDeveloperSection />}

      {tab === 'danger' && (
        <section class="card section-spacing danger-zone">
          <h2>Danger zone - Factory reset</h2>
          <p class="muted">
            Deletes all panel data: users, servers, nodes, images, API keys, backups, settings and
            sessions. The panel starts again like a new install. This cannot be undone.
          </p>
          <p class="muted small section-spacing">
            Only an admin can do this. Type the <strong>factory reset code</strong> that is printed in
            the terminal (CLI) where the panel runs. The code changes on every restart and after each
            reset. Without the code, the reset fails.
          </p>
          <form
            method="post"
            action="/admin/factory-reset"
            class="factory-reset-form section-spacing"
            data-confirm="Factory reset deletes ALL panel data. Continue?"
          >
            <label>
              Factory reset code
              <input name="code" type="text" placeholder="XXXX-XXXX" autocomplete="off" spellcheck={false} required />
            </label>
            <button type="submit" class="button button-danger">Factory reset</button>
          </form>
        </section>
      )}
    </Layout>
  );
}

import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { config } from '../config';
import type { PanelSettings, SessionUser } from '../lib/types';

type SetupProps = {
  step?: 'welcome' | 'admin';
  error?: string | null;
  user?: SessionUser | null;
  settings?: PanelSettings;
  path?: string;
};

/**
 * Single-page first-run setup. Only four fields are required; panel name and
 * language live under "Advanced options" with sensible defaults.
 */
export function SetupPage({ error, user, settings, path }: SetupProps) {
  return (
    <Layout title="First-run setup" user={user} settings={settings} path={path}>
      <div class="setup-shell">
        <div class="setup-card">
          <h1>Welcome to {config.codename}</h1>
          <p class="muted">
            Create the first admin account to finish setup. You are signed in right after this.
            You can rename the panel and change the language later in the admin settings.
          </p>
          <h2 class="section-spacing" style="font-size:1rem;font-weight:600;">Create the admin account</h2>
          <Flash message={error} />
          <form method="post" action="/setup" class="stack section-spacing">
            <label>
              Email
              <input name="email" type="email" autocomplete="email" placeholder="you@example.com" required />
            </label>
            <label>
              Username
              <input name="username" type="text" autocomplete="username" pattern="[a-zA-Z0-9]{3,20}" placeholder="admin" required />
            </label>
            <label>
              Password
              <input name="password" type="password" autocomplete="new-password" minlength={8} placeholder="8+ characters with a letter and a number" required />
            </label>
            <label>
              Confirm password
              <input name="confirmPassword" type="password" autocomplete="new-password" minlength={8} required />
            </label>
            <details class="advanced-fields">
              <summary>Advanced options <small>(optional)</small></summary>
              <div class="advanced-fields-body">
                <label>
                  Panel name
                  <input name="panelName" type="text" value={config.codename} maxlength={60} />
                </label>
                <label>
                  Language
                  <select name="language">
                    <option value="en">English</option>
                    <option value="de">Deutsch</option>
                    <option value="es">Español</option>
                    <option value="fr">Français</option>
                  </select>
                </label>
              </div>
            </details>
            <button type="submit" class="button button-primary">Finish setup</button>
          </form>
          <p class="muted small section-spacing">Already configured? <a href="/login">Go to login</a>.</p>
        </div>
      </div>
    </Layout>
  );
}

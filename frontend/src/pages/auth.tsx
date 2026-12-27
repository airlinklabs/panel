import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import type { PanelSettings, SessionUser } from '../lib/types';

type AuthProps = {
  user?: SessionUser | null;
  error?: string | null;
  notice?: string | null;
  settings?: PanelSettings;
  path?: string;
};

export function LoginPage({ user, error, notice, settings, path }: AuthProps) {
  return (
    <Layout title="Log in" user={user} settings={settings} path={path}>
      <div class="auth-card">
        <h1>Welcome back</h1>
        <p class="muted">Log in with your email or username.</p>
        <Flash message={error} />
        <Flash message={notice} kind="success" />
        <form method="post" action="/login" class="stack">
          <label>
            Email or username
            <input name="identifier" type="text" autocomplete="username" required />
          </label>
          <label>
            Password
            <input name="password" type="password" autocomplete="current-password" required />
          </label>
          <button type="submit" class="button button-primary">Log in</button>
        </form>
        <p class="muted small">First time here? <a href="/register">Create the admin account</a>.</p>
      </div>
    </Layout>
  );
}

export function RegisterPage({ user, error, settings, path }: AuthProps) {
  return (
    <Layout title="Register" user={user} settings={settings} path={path}>
      <div class="auth-card">
        <h1>Create your account</h1>
        <p class="muted">The first account on a fresh panel becomes the admin.</p>
        <Flash message={error} />
        <form method="post" action="/register" class="stack">
          <label>
            Email
            <input name="email" type="email" autocomplete="email" required />
          </label>
          <label>
            Username
            <input name="username" type="text" autocomplete="username" pattern="[a-zA-Z0-9]{3,20}" required />
          </label>
          <label>
            Password
            <input name="password" type="password" autocomplete="new-password" minlength={8} required />
          </label>
          <p class="muted small">Use at least 8 characters and one number.</p>
          <button type="submit" class="button button-primary">Create account</button>
        </form>
        <p class="muted small">Already registered? <a href="/login">Log in</a>.</p>
      </div>
    </Layout>
  );
}

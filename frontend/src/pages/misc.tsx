import { Layout } from '../components/Layout';
import type { PanelSettings, SessionUser } from '../lib/types';

type MiscProps = {
  message?: string;
  user?: SessionUser | null;
  settings?: PanelSettings;
  path?: string;
};

export function NotFoundPage({ user, settings, path }: MiscProps) {
  return (
    <Layout title="Not found" user={user} settings={settings} path={path}>
      <div class="auth-card">
        <h1 class="text-xl font-semibold text-neutral-900 dark:text-white">404 - page not found</h1>
        <p class="muted">This screen has not been migrated (or never existed).</p>
        <a class="button" href="/dashboard">Go to dashboard</a>
      </div>
    </Layout>
  );
}

export function ForbiddenPage({ user, settings, path }: MiscProps) {
  return (
    <Layout title="Forbidden" user={user} settings={settings} path={path}>
      <div class="auth-card">
        <h1 class="text-xl font-semibold text-neutral-900 dark:text-white">403 - admin access required</h1>
        <p class="muted">Your account does not have permission to view this page.</p>
        <a class="button" href="/dashboard">Go to dashboard</a>
      </div>
    </Layout>
  );
}

export function ErrorPage({ message, user, settings, path }: MiscProps) {
  return (
    <Layout title="Error" user={user} settings={settings} path={path}>
      <div class="auth-card">
        <h1 class="text-xl font-semibold text-neutral-900 dark:text-white">Something went wrong</h1>
        <p class="muted">{message}</p>
        <a class="button" href="/">Try again</a>
      </div>
    </Layout>
  );
}

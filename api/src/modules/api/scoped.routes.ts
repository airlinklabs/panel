import { Hono } from 'hono';
import type { Handler } from 'hono';
import { requireScopedKey } from '../../middleware/api-key';
import type { AppEnv } from '../../types/app';
import { accountRoutes } from '../account/account.routes';
import { apiKeysRoutes } from '../api-keys/api-keys.routes';
import { imagesRoutes } from '../images/images.routes';
import { nodesRoutes } from '../nodes/nodes.routes';
import { serversExtrasRoutes } from '../servers/servers.extras.routes';
import { serversRoutes } from '../servers/servers.routes';
import { settingsRoutes } from '../settings/settings.routes';
import { usersRoutes } from '../users/users.routes';
import { websitesRoutes } from '../websites/websites.routes';

/**
 * Client API (/api/client) and Application API (/api/application).
 *
 * Both use API keys (`Authorization: Bearer <key>`) and reuse the existing
 * session routes: `requireScopedKey` puts the key owner on the context as the
 * session user, so the normal ownership and admin checks still apply.
 *
 * - Client API: any key owner. Sees and controls only their own servers,
 *   websites and account.
 * - Application API: keys owned by an admin. Full admin resources.
 */
export const clientApiRoutes = new Hono<AppEnv>();
export const applicationApiRoutes = new Hono<AppEnv>();

type SourceApp = Hono<AppEnv>;

/** Copy routes from an existing app under a new prefix, behind the key middleware. */
function mount(
  target: Hono<AppEnv>,
  source: SourceApp,
  scope: 'client' | 'application',
  include: (path: string) => boolean,
) {
  const to = `/api/${scope}`;
  const middleware = requireScopedKey(scope);
  for (const route of source.routes) {
    if (route.method === 'ALL') continue;
    if (!route.path.startsWith('/api/') || !include(route.path)) continue;
    const path = to + route.path.slice('/api'.length);
    target.on(route.method, path, middleware, route.handler as Handler<AppEnv>);
  }
}

const startsWith = (prefix: string) => (path: string) => path === prefix || path.startsWith(`${prefix}/`);

// ── Client API ───────────────────────────────────────────────────────────────
// Servers (own only), websites (own only) and account (profile, password, keys).
mount(clientApiRoutes, serversRoutes, 'client', startsWith('/api/servers'));
mount(clientApiRoutes, serversExtrasRoutes, 'client', startsWith('/api/servers'));
mount(clientApiRoutes, websitesRoutes, 'client', startsWith('/api/websites'));
mount(clientApiRoutes, accountRoutes, 'client', startsWith('/api/account'));
mount(clientApiRoutes, apiKeysRoutes, 'client', startsWith('/api/account/keys'));

clientApiRoutes.get('/api/client', requireScopedKey('client'), (c) => {
  const key = c.get('apiKey')!;
  const user = c.get('session')!.user!;
  return c.json({
    data: {
      name: 'Airlink Client API',
      scope: 'client',
      version: '1.0',
      user: { id: user.id, username: user.username, email: user.email },
      key: { id: key.id, name: key.name, permissions: JSON.parse(key.permissions || '[]') as string[] },
      endpoints: {
        account: '/api/client/account',
        servers: '/api/client/servers',
        websites: '/api/client/websites',
        websiteKinds: '/api/client/websites/kinds',
        keys: '/api/client/account/keys',
      },
      docs: '/docs',
    },
  });
});

// ── Application API ──────────────────────────────────────────────────────────
// Admin resources. requireScopedKey rejects keys that are not owned by an admin.
const applicationResources = [
  '/api/users',
  '/api/nodes',
  '/api/images',
  '/api/servers',
  '/api/websites',
  '/api/keys',
  '/api/settings',
];
const isApplicationPath = (path: string) => applicationResources.some((resource) => startsWith(resource)(path));
const applicationSources: SourceApp[] = [
  usersRoutes,
  nodesRoutes,
  imagesRoutes,
  serversRoutes,
  serversExtrasRoutes,
  websitesRoutes,
  apiKeysRoutes,
  settingsRoutes,
];
for (const source of applicationSources) {
  mount(applicationApiRoutes, source, 'application', isApplicationPath);
}

applicationApiRoutes.get('/api/application', requireScopedKey('application'), (c) => {
  const key = c.get('apiKey')!;
  const user = c.get('session')!.user!;
  return c.json({
    data: {
      name: 'Airlink Application API',
      scope: 'application',
      version: '1.0',
      user: { id: user.id, username: user.username, email: user.email },
      key: { id: key.id, name: key.name, permissions: JSON.parse(key.permissions || '[]') as string[] },
      endpoints: {
        users: '/api/application/users',
        nodes: '/api/application/nodes',
        images: '/api/application/images',
        servers: '/api/application/servers',
        websites: '/api/application/websites',
        keys: '/api/application/keys',
        settings: '/api/application/settings/server-creation',
      },
      docs: '/docs',
    },
  });
});

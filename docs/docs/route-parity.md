# Route parity (legacy → v2)

Status legend: ✅ migrated · 🚧 partial/stub · ⬜ not started.
Legacy paths come from `../panel/src/modules/**`. New API paths are prefixed with the API origin.

| Legacy source | Legacy route(s) | v2 route | Status |
| --- | --- | --- | --- |
| `core/index.ts` | `GET /api/health` | `GET /api/health` (now includes `mode` + `drivers`) | ✅ |
| `core/index.ts` | `GET /api/system/status` | `GET /api/system/status` | ✅ (auth required; includes signed node health) |
| `core/index.ts` | `POST /api/system/test-node-connection` | `POST /api/system/test-node-connection` | ✅ admin; `nodeId` or address/port/key |
| `core/index.ts` | `GET /api/search` | `GET /api/search`, frontend `/search` + top bar box | ✅ servers + admin records |
| `auth/auth.ts` | `GET /login`, `GET /register`, `POST /logout` | frontend `GET /login`, `GET /register`, `POST /logout` | ✅ |
| `auth/authService.ts` | `POST /login`, `POST /register`, `GET /logout` | `POST /api/auth/login`, `POST /api/auth/register` (blocked until setup), `POST /api/auth/logout` | ✅ (JSON instead of redirects) |
| - (new in v2) | first-user registration via `/register` | `GET /setup` + `POST /setup` (UI) → `GET /api/setup/status`, `POST /api/setup/admin` | ✅ onboarding replaces it |
| `api/v1/api.ts` | `GET /api/v1/ping` | `GET /api/v1/ping` | ✅ |
| `api/v1/api.ts` | `GET /api/v1/users[/:id]` | same | ✅ (API key) |
| `api/v1/api.ts` | `GET /api/v1/servers[/:id]` | same | ✅ (API key) |
| `api/v1/api.ts` | `GET /api/v1/nodes[/:id]` | same | ✅ (API key) |
| `api/v1/api.ts` | `GET /api` (EJS docs page) | frontend `GET /docs`, `GET /api/openapi.json` | ✅ OpenAPI 3.1 + MCP docs |
| - (new in v2) | MCP server for AI tools | `GET/POST /api/mcp` | ✅ API-key JSON-RPC, same permissions |
| `settingsLoader` / `admin/settings.ts` | panel title settings | `GET /api/settings/public` | ✅ read-only |
| `admin/settings.ts` | server creation settings | `GET/PUT /api/settings/server-creation`, frontend `GET /admin/settings?tab=general`, `POST /admin/settings` | ✅ admin-only |
| `admin/settings.ts` (themes), `themer.ts` | select light/dark theme | `GET/PUT /api/settings/appearance`, frontend `GET /admin/settings?tab=appearance`, `POST /admin/settings/themes` (`GET /admin/settings/themes` redirects) | ✅ |
| community theme store | - (no v1 equivalent) | `GET /admin/settings?tab=appearance` + `public/themes/community-index.json` | ✅ local index, remote index ready |
| `admin/users.ts` | user list/detail/create/edit/delete | `GET/POST /api/users`, `GET/PUT/DELETE /api/users/:id`, frontend `/admin/users[/:id[/edit]]` | ✅ CRUD (safe guards) |
| `admin/nodes.ts` | node list/create/edit/delete, legacy Configure command | `GET/POST /api/nodes`, `GET/PUT/DELETE /api/nodes/:id`, frontend `/admin/nodes[/:id/edit]`; `POST /api/nodes` returns the key once for the Auto setup dialog (Linux/Windows/Docker commands) | ✅ CRUD + one-time setup commands (no daemon status/configure/stats) |
| `admin/servers.ts` | server list/detail/creation | `GET /api/servers`, `GET /api/servers/:id`, `GET /api/servers/catalog`, `POST /api/servers`, frontend `/admin/servers`, `/admin/servers/create` | ✅ DB-only creation (no daemon install/lifecycle) |
| `user/dashboard.ts` | `GET /` server list | frontend `GET /dashboard`, `/servers` | ✅ classic table with search and create action |
| `admin/overview.ts` | admin overview stats | frontend `GET /admin` | 🚧 basic counts only |
| `user/account.ts` | profile, password, login history (2FA is not in the legacy module or schema) | `PUT /api/account/profile`, `PUT /api/account/password`, `GET /api/account/login-history`, frontend `/account` | ✅ profile, password and login history |
| `user/server.ts` | console, files, startup, settings, power, reinstall, EULA, backups, players, worlds (28 routes) | `GET /api/servers/:uuid[/status|/stats|/startup|/files|/worlds|/backups|/players|/sftp]`, `PUT /api/servers/:uuid[/startup]`, `DELETE /api/servers/:uuid`, `POST /api/servers/:uuid/{power/:action,console/command,eula,reinstall}`, file/backup/SFTP routes, frontend `/server/:uuid/:tab` (console, files, worlds, startup, backups, sftp, settings) | ✅ migrated (daemon-backed; offline paths tested) |
| `user/serverConsole.ts`, `wsUsers.ts` | websockets | API `/api/servers/:uuid/{console,status,events}` WS (proxied to daemon) | ✅ |
| `user/createServer.ts` | `GET/POST /create-server` | `GET /api/servers/catalog`, `POST /api/servers`, frontend `/servers/create` (alias `/create-server`) | ✅ creates the row and starts daemon-v2 install-script provisioning in the background |
| `user/sftp.ts` | SFTP credentials (3 routes) | `GET/POST/DELETE /api/servers/:uuid/sftp`, workspace SFTP tab | ✅ (daemon-backed; offline path tested only) |
| `folderSystem.ts` | folders (6 routes) | `GET/POST /api/folders`, `PATCH/DELETE /api/folders/:id`, `POST /api/folders/:id/servers`, `DELETE /api/folders/servers/:serverUUID`; dashboard folder sections + card menu | ✅ |
| `admin/images.ts` | image/egg list, create, edit, delete, upload, export | `GET/POST /api/images`, `GET/PUT/DELETE /api/images/:id`, `POST /api/images/import`, `GET /api/images/:id/export`, frontend `/admin/images[/:id/edit]`, `/admin/images/import`, `/admin/images/store` | ✅ CRUD + pinned community store (no git refresh or daemon install) |
| `admin/apiKeys.ts` | key management | `GET/POST /api/keys`, `PATCH/DELETE /api/keys/:id`, frontend `/admin/api-keys` | ✅ CRUD + enable/disable |
| `admin/security.ts` | security settings, ban/unban IP | `GET/PUT /api/settings/security`, `POST /api/settings/security/{ban-ip,unban-ip}`, frontend `/admin/settings?tab=security` (`GET /admin/security` redirects, POST routes unchanged) | ✅ (`IP_BANNED` guard when behind reverse proxy is on) |
| `admin/analytics.ts`, `playerStats.ts` | analytics summary, player stats collection | `GET /api/admin/analytics/summary`, `POST /api/admin/analytics/collect`, background 5-minute sampler (`jobs/player-stats.ts`), frontend `/admin/analytics` | ✅ |
| `admin/addons.ts`, `uiComponents.ts`, `radar.ts` | addons, UI component store, radar | - | ⬜ phase 8 (not in v2 yet; daemon-v2 has no radar routes) |
| - (new in v2, same as legacy 2026-12-27) | admin factory reset with CLI-only code | `POST /api/admin/factory-reset` (admin + code), frontend `POST /admin/factory-reset` + Danger zone card on `/admin`; code printed to CLI by `api/src/index.ts` | ✅ |
| `admin/overview.ts` | admin overview stats | frontend `GET /admin`: counts (users/servers/nodes/images), Getting started checklist, codename badge | ✅ |
| `handlers/utils/core/translation.ts` | i18n | - | ⬜ phase 8 |
| `handlers/utils/core/themer.ts` | theme loading | frontend theme service + CSS packages | ✅ classic CSS contract |
| `handlers/utils/core/daemonRequest.ts` | HMAC-signed daemon client | `api/src/lib/daemon/` | ✅ client, scheme cache, node check, backups, SFTP, players |

Keep this table updated when a route is migrated; it is the quickest way to see
what a human developer can safely switch over next.

# Architecture

## Request flow

```
Browser
  │  GET /, GET /setup, POST /setup, GET /login, GET /dashboard, ...
  ▼
Frontend (Bun + Hono + JSX)  :3000
  │  apiFetch(): forwards Cookie + Set-Cookie, calls API_BASE_URL
  ▼
API (Bun + Hono)             :3001
  │  middleware → module route → service → Prisma / SessionStore
  ▼
App database:      SQLite (dev)  |  Postgres / MariaDB (production-like)
Session storage:   SQLite (dev)  |  Redis (production-like)

API service ──HMAC-signed HTTP──▶ Airlink daemon on each node   (planned, phase 5)
```

In production the two processes can sit behind one reverse proxy:
`/api/*` → API, everything else → frontend. Because both are same-origin then,
the `connect.sid` cookie works without changes.

## Ownership and trust boundaries

| Concern | Owner | Notes |
| --- | --- | --- |
| Database / Prisma client | API only | `api/src/db.ts`. Frontend must never import it. |
| Schema per driver | API only | `api/scripts/prisma.ts` picks `schema.{prisma,postgres.prisma,mariadb.prisma}` from `DATABASE_DRIVER`. |
| Daemon requests + HMAC signing | API only | Planned in `api/src/modules/system/` / a `daemon/` lib. |
| Session cookie | API creates, frontend carries | Cookie name `connect.sid` kept from v1; where the session is *stored* is a driver choice. |
| API keys | API only | `airlink.api.*` permission strings unchanged from v1. |
| HTML / CSS | Frontend only | Hono JSX components, no EJS. |
| Theme packages | Frontend only | `public/themes/<id>/theme.json` + CSS; installed packages under `public/themes/installed/`. |
| Community index source | Frontend only | Local `public/themes/community-index.json`, `COMMUNITY_THEMES_INDEX`, or admin override in `data/theme-sources.json`. |
| Community image catalog | Frontend only | Pinned `public/images/community-images.json` + `src/images/community-images.ts`; served at `/images/*`. Install resolves the egg by name and calls `POST /api/images/import`; no network/git access at request time. |
| Active theme ids | API (DB) only | `settings.theme`, `lightTheme`, `darkTheme` via `/api/settings/appearance`. |
| Server-creation catalog, limits and settings | API (DB) only | `GET /api/servers/catalog`, `POST /api/servers`, `GET/PUT /api/settings/server-creation`; read routes never return node keys. Frontend owns the `/servers` and `/admin/servers` list pages. |
| Node daemon bootstrap key | API only | Generated on create and returned once from `POST /api/nodes`; the frontend renders one-time Auto setup commands and never stores it. |

## Dev mode and drivers

`api/src/config/env.ts` is the single place environment variables are read and
validated. `DEV_MODE=true` (the default) means local development: SQLite for app
data and SQLite for sessions, with no Redis or external database required.
`DEV_MODE=false` rejects SQLite outright and requires Postgres/MariaDB + Redis
plus a non-default `SESSION_SECRET`. Invalid values fail at startup rather than
silently falling back. `GET /api/health` reports `mode` and both drivers.

## Session auth (v2)

`api/src/middleware/session.ts` reads `connect.sid` and delegates storage to the
`SessionStore` interface in `api/src/sessions/`:

- `SqliteSessionStore` (dev) reuses the legacy `Session` table and checks `expires`.
- `RedisSessionStore` (production-like) stores `{ data, expiresAt }` under
  `airlink:v2:session:<sid>` with a Redis TTL, and never touches the app DB.

Sessions are created after login **or onboarding** via `saveSession(c, { user })`,
destroyed on logout via `destroySession(c)`, and the store is closed on
SIGINT/SIGTERM. Login failure counters/lockouts remain in
`api/src/modules/auth/auth.service.ts`; `requireAuth` / `requireAdmin` live in
`api/src/middleware/auth.ts`.

The frontend always forwards the incoming `Cookie` header when it calls the API
and copies `Set-Cookie` back to the browser (`frontend/src/lib/api.ts`). That is
the whole session bridge - no shared in-memory state.

## First-run onboarding

A fresh database has no users, so `/` and `/login` redirect to the SSR `/setup`
wizard (`frontend/src/pages/setup.tsx`). Its form posts to the frontend, which
calls `POST /api/setup/admin`:

1. Reject calls once any user exists (`SETUP_ALREADY_COMPLETE`).
2. Validate email/username/password and the confirmation field.
3. In one transaction create the first `Users` row (`isAdmin: true`) and the
   initial `settings` row (panel title/language, registration closed).
4. Save a session and return the admin user; the UI redirects to
   `/dashboard?welcome=1`.

`POST /api/auth/register` returns `409 SETUP_REQUIRED` until this is done, so the
admin cannot be bypassed. `GET /api/setup/status` exposes only `{ required, step }`.

## Themes

The SSR shell reads the three active theme ids from `/api/settings/public` and
maps them to static CSS links (`light-theme-css` / `dark-theme-css`) using
`frontend/src/themes/theme-service.ts`. The browser toggle keeps the same
`localStorage.theme` + `.dark` class contract as v1, so theme CSS packages
(built-ins or installed) restyle the classic Tailwind markup without JS
components knowing anything about themes.

The admin page `/admin/settings/themes` posts to the frontend, which downloads
and validates package files and writes them under `public/themes/installed/`.
Appearance changes go back over HTTP to the admin-only
`PUT /api/settings/appearance`; the frontend never opens Prisma. The community
store reads an index (local path or remote `themes.json`) whose entries point
at `theme.json`/`theme.css` files by local path or raw URL. Details and file
formats are in [`theming.md`](theming.md).

## Intentional differences from the legacy panel

- API responses are JSON with stable error codes, e.g. `{ "error": "...", "code": "INVALID_CREDENTIALS" }`.
  The legacy API redirected the browser for auth failures; the frontend now owns redirects.
- First admin comes from the onboarding wizard, not the public register form.
- `/api/system/status` and the read routes require a session or API key. The legacy
  core module exposed some of them publicly; v2 closes that by default.
- Health endpoint is `/api/health`; `/api/v1/ping` is kept for v1 tool compatibility.
- Theme CSS and the community store are frontend files, not DB rows; only the
  three selected ids live in the API database.
- Admin users/nodes CRUD lives in the API; node daemon keys are generated and
  returned only once from `POST /api/nodes` so the UI can show copyable setup
  commands. All GET routes hide them, and live daemon status/configure/stats
  still require the v2 daemon client.
- Admin images/eggs are editable JSON-string rows shared with v1. Import/export
  uses the Pterodactyl egg shape; the git-backed store and install-script
  execution are not part of v2 yet.
- Server creation is database-only: the API validates limits, allocates free
  ports and writes v1-compatible rows, but does not call the daemon. Admins can
  choose the owner and manual port; users are gated by
  `allowUserCreateServer` and their server limit.
- No addons, websockets, file manager, SFTP, translations, or EJS views yet.

# Migration progress log

This is the running journal for moving the legacy Express/EJS panel in `../panel/` into
two Bun apps (`api/` and `frontend/`). `panel-v2/` is a **separate project** next to
`panel/`, not a folder inside it. Update it at the end of every work session:
future developers should be able to read only this file and know what is safe to
change, what is intentionally different, and what to do next.

## 2026-11-22 - Phase 0: clean baseline

- Synced both git repos (`daemon`, `panel`) from their remotes; no local pushes.
- `panel` had diverged (400 local / 620 remote commits); it was hard-reset to
  `origin/main` at `39119aab` per explicit approval. The legacy panel source in
  `../src`, `../views`, `../prisma` is therefore the baseline referenced below.
- Created `panel-v2/` next to (not inside) the legacy source tree, so the
  production panel keeps running untouched during migration. It was later moved
  from `panel/panel-v2/` to `airlink/panel-v2/` and is treated as its own project
  (no git repo yet; nothing has been pushed).

## 2026-11-22 - Phase 1: foundations

**Done**

- Two independent Bun + Hono packages: `api/` (JSON, Prisma, daemon later) and
  `frontend/` (Hono JSX SSR, no DB access).
- Copied `prisma/schema.prisma` and the existing migration unchanged into
  `api/prisma/`. Both apps can point at the same SQLite file during cutover.
- API foundation:
  - `config/env.ts`, `db.ts`, `types/app.ts` - single places for env, Prisma and shared types.
  - `lib/` - error shape, logger, validation, small in-memory rate limiter.
  - `middleware/` - request id/timing, security headers, CORS, Prisma-backed
    session cookie (`connect.sid`, same name as v1), session/auth/admin guards,
    API-key guard, JSON error handler.
  - `app.ts` wires everything with one `app.route()` line per feature folder.
- Frontend foundation:
  - `config.ts`, `lib/api.ts` (forwards Cookie + Set-Cookie to the API),
    `lib/types.ts`, `lib/messages.ts`.
  - `components/` (Layout, PageHeader, Flash, ServerCard, EmptyState) and
    `pages/` - one file per screen, plain readable CSS in `public/styles.css`.
  - `/api/*` catch-all proxy so browser JS can call the API same-origin later.
- Docs: `README.md`, `docs/architecture.md`, `docs/route-parity.md`.

**Not done yet:** tests for middleware, structured logs, CSRF token handling,
real proxy headers (`behindReverseProxy` setting), rate-limit store for replicas.

## 2026-11-22 - Phase 2: core API routes

**Done** (all under `api/src/modules/`)

| Feature | Files | Routes |
| --- | --- | --- |
| Health | `health/health.routes.ts` | `GET /api/health`, `GET /api/v1/ping` |
| Settings | `settings/settings.routes.ts` | `GET /api/settings/public` (safe fields only) |
| System | `system/system.routes.ts` | `GET /api/system/status` (auth required, no node secrets) |
| Auth | `auth/auth.routes.ts`, `auth/auth.service.ts` | `GET /api/auth/registration-status` (now includes `setupRequired`), `POST /api/auth/login`, `POST /api/auth/register` (blocked until setup), `POST /api/auth/logout`, `GET /api/auth/me` |
| Users | `users/users.routes.ts`, `users.service.ts` | `GET /api/users`, `GET /api/users/:id` (admin) |
| Nodes | `nodes/nodes.routes.ts`, `nodes.service.ts` | `GET /api/nodes`, `GET /api/nodes/:id` (admin) |
| Servers | `servers/servers.routes.ts`, `servers.service.ts` | `GET /api/servers`, `GET /api/servers/:uuid` (owner/admin) |
| v1 keys | `api/v1/api-v1.routes.ts` | `GET /api/v1/{users,servers,nodes}[/:id]` with unchanged `airlink.api.*` permissions |

Auth details ported from v1: bcrypt hashes (Bun's bcrypt is wire-compatible with
the existing DB), first-user-becomes-admin, failed-attempt counter with lockout
from `settings`, generic `invalid_credentials` error, login history, and the
10/minute per-IP limiter. The fake bcrypt hash prevents user enumeration by timing.

**Deliberate API changes**

- Auth failures return JSON with a stable `code` instead of HTTP redirects;
  the frontend now owns redirects and human-readable messages.
- `/api/system/status` no longer returns daemon keys or unauthenticated data.
- Server/node/user reads return `{ data: ... }`, matching the v1 API envelope.

## 2026-11-22 - Phase 3: first SSR screens

**Done** (under `frontend/src/pages/`)

- `/` → redirects to `/dashboard` or `/login` using `/api/auth/me`.
- `/login`, `/register` - forms post to the frontend, which calls the API and
  maps error codes back to the legacy `?err=...` style messages.
- `/logout` - destroys the API session and redirects.
- `/dashboard` - lists the current user's servers (empty/error states included).
- `/admin` - basic counts, host info and node table from `/api/system/status`.
- `/server/:uuid/` - placeholder detail screen so dashboard links work;
  real tabs arrive in phase 6.
- 403/404/500 pages.

The first-run `/setup` wizard was added in Phase 4 (see below).

**Known gaps in phase 3:** no subuser-aware server list, no live status, no
create-server form, no admin CRUD screens. These are visible in the UI text so a
developer is not misled into thinking they are finished.

## 2026-11-22 - Phase 4: dev mode, swappable drivers, onboarding

**Done**

- **Project location:** `panel-v2/` now lives at `airlink/panel-v2/`, a sibling
  of `airlink/panel/`. Added `ioredis@5.11.1` to the API for Redis sessions.

- **Dev mode / env contract** (`api/.env.example`, `api/.env`, `api/src/config/env.ts`):
  - `DEV_MODE=true` (default) → SQLite app data + SQLite sessions; no Redis or
    external DB required. `DEV_MODE=false` → SQLite is rejected and startup
    fails fast unless Postgres/MariaDB + Redis (and a real `SESSION_SECRET`) are configured.
  - `DATABASE_DRIVER` = `sqlite | postgres | mariadb`, `SESSION_DRIVER` = `sqlite | redis`.
  - `SESSION_TTL_HOURS` (default 72), `REDIS_URL`, and a startup log line that
    prints `Mode / DB / Sessions` so the active configuration is never a guess.
  - `GET /api/health` now returns `mode` and `drivers.{database,sessions}`.
- **Session store abstraction** (`api/src/sessions/`): `SessionStore` interface,
  `SqliteSessionStore` (dev) and `RedisSessionStore` (prod). Middleware and
  login/setup routes use the interface, not Prisma directly. `closeSessionStore()`
  runs on SIGINT/SIGTERM so Redis is closed cleanly.
- **Prisma schemas per driver:** `schema.prisma` (SQLite, unchanged from v1),
  `schema.postgres.prisma`, `schema.mariadb.prisma`. `api/scripts/prisma.ts`
  wraps every `db:*` script and selects the schema from `DATABASE_DRIVER`.
- **First-run onboarding** (`api/src/modules/setup/`, `frontend/src/pages/setup.tsx`):
  - `GET /api/setup/status` → `{ required, step }`.
  - `POST /api/setup/admin` → creates the admin **and** the initial `settings`
    row in one transaction, then logs the admin in. Cannot be called twice.
  - Public `POST /api/auth/register` now returns `409 SETUP_REQUIRED` while no
    users exist; registration only opens later if an admin enables it.
  - UI: `/` and `/login` redirect to the 2-step `/setup` wizard on a fresh DB;
    finishing redirects to `/dashboard?welcome=1` with a success banner.
- **Smoke script** rewritten for this flow: sets dev-mode env vars, asserts
  health reports `dev + sqlite/sqlite`, verifies registration is blocked, runs
  the UI onboarding form, then checks API login/session, dashboard/admin/logout.

**Not done yet:** Redis has been installed and type-integrated but not run against
a live Redis server. Postgres/MariaDB schemas are templates only - no migrations
have been generated or applied for them. Those need a real service before phase 9.

## 2026-11-22 - Phase 4b: classic theme shell + community store

**Done**

- **Classic v1 design restored.** `frontend/public/styles.css` is the legacy
  compiled Tailwind build; `layout-animations.css`, `hide-scrollbars.css`,
  `favicon.ico` and logos were copied from `panel/public`. `v2.css` is a small
  compatibility layer for composed page classes and uses the same `--theme-*`
  variables as v1.
- `Layout.tsx` now renders the v1 document shell: `html.h-full.js-loading`,
  General Sans, `#pc-sidebar`/`#pc-sidebar2`, `nav-link` items, `#colcont`,
  `#page-content`, the fixed `#theme-toggle`, `localStorage.theme`, and
  `light-theme-css` / `dark-theme-css` link ids. Guests get v1's split-screen
  auth panel. Panel settings (title/logo/favicon/language/theme ids) are loaded
  from `/api/settings/public` in the frontend and passed to every screen.
- **Theme packages** (`frontend/public/themes/`): `default`,
  `solarized-light`, `solarized-dark` (ported from v1), plus a seed community
  package `community-packages/midnight`. Each has `theme.json` and optional
  `theme.css`.
- **API appearance endpoints**: `GET /api/settings/appearance` (public) and
  `PUT /api/settings/appearance` (admin, id validation, upsert) in
  `settings/settings.routes.ts`, backed by the existing `theme`, `lightTheme`
  and `darkTheme` columns.
- **Frontend theme service** (`frontend/src/themes/`): discovers packages,
  resolves active CSS links for SSR, loads the community index (local `/themes/...`
  path or remote http(s) `themes.json`), installs/uninstalls packages with
  id/path/CSS validation, and stores the admin's index source in
  `frontend/data/theme-sources.json`. Remote files are fetched on install, so
  a future GitHub theme repo needs no frontend rebuild.
- **Admin UI** at `/admin/settings/themes`: active base/light/dark selectors,
  installed-package cards with activate/uninstall actions, community store
  with install buttons, index-source form and raw `theme.json` URL installer.
  Admin overview links to it.
- Static file serving is now frontend-owned (`lib/static.ts`), covering CSS,
  assets, favicon and theme files with traversal checks.
- Docs: new [`docs/theming.md`](docs/theming.md); README, architecture and
  route-parity updated. Runtime theme state is gitignored.

**Not done yet:** `settings.theme` is kept as a base fallback; a future cleanup
may fold it into the light/dark pair.

## 2026-11-22 - Phase 4c: theme metadata and gallery store UI

**Done**

- Every shipped theme package now has `info.json` and an `images/` directory.
  `info.json` carries the store name, short/long descriptions, author, version,
  `updatedAt` and an ordered `images` array; the first image is the cover.
  Built-ins (`default`, `solarized-light`, `solarized-dark`), the local seed
  `community-packages/midnight`, and both GitHub packages
  (`pterolink-light`, `midnight`) were updated.
- The community index now lists `info.json` and every image in each entry's
  `files` map. Installing copies every listed file into
  `themes/installed/<id>/`, including binary images. The recommended store
  source is a commit-pinned jsDelivr URL so the index and its files cannot drift
  or be served from a stale branch cache.
- `frontend/src/themes/types.ts` and `theme-service.ts` expose `info`,
  `coverUrl` and `imageUrls`, parse/validate `info.json` and image paths, fetch
  info when loading the store, and resolve sibling assets for raw-URL installs.
- `/admin/settings/themes` now renders cover-image tiles. Clicking a tile opens
  a native `<dialog>` with a scrollable gallery and description. Active themes
  have a green border and a check-mark label. **View more** jumps to the
  community gallery, where each popup has **Install** and **GitHub** actions.
- `public/v2.css` gained tile, badge, dialog, backdrop and gallery styles using
  the existing `--theme-*` variables.
- Docs and the smoke script were extended for `info.json`, cover images and the
  new UI labels.

**Dashboard header overlap fix:** the copied v1 Tailwind build has no `.pt-24`
utility, so `#page-content` sat underneath the fixed 4rem top bar. `v2.css` now
sets an explicit `padding-top: calc(4rem + 1.5rem)` and matching
`scroll-margin-top` for anchored sections. Verified in Chromium: header bottom
64px, page heading top 88px, 24px gap; smoke still passes.

**Not done yet:** live Redis session storage is still untested; Postgres/MariaDB
schemas are templates only.

## 2026-11-22 - Phase 4d: simpler theme page

**Done**

- Removed the **Active themes**, **Store source** and **Install from a URL**
  sections from `/admin/settings/themes`. Only **Installed themes** and
  **Community themes** remain, as compact `.card` grids modeled on
  `ServerCard`.
- Added `frontend/src/components/ThemeCard.tsx`: cover, name, mode badge and a
  clamped description. The active slot gets a green border and `✓ Active`
  label; the old large tile/check-overlay styles are gone.
- Both popups are narrower: a cover hero with the theme name, mode badge and
  author, a short description, selectable preview thumbnails, and only relevant
  actions. Installed popups expose **Use for light** / **Use for dark**
  according to the supported mode, plus **Uninstall** for community packages.
  Community popups expose **Install** / **GitHub**.
- `public/v2.css` was trimmed to the new card/dialog styles; unused
  `.theme-form-row` / `.source-bar` and legacy tile classes were removed.
- Backend POST actions (`activate`, `install`, `uninstall`, `set-index`,
  `install-url`) were deliberately kept - only the UI entry points changed.
- Docs and the smoke script now match the simpler labels and assert that the
  removed sections are absent.

**Validation:** `bunx tsc --noEmit` in both apps and `scripts/smoke.ps1` passed.

## 2026-11-22 - Phase 4d follow-up: friendlier theme popup

**Done**

- The first popup pass was functional but too flat. The dialog now opens with a
  cover hero, gradient overlay, glass mode badge, theme name and author, plus a
  circular close button.
- Preview thumbnails are selectable: clicking one swaps the hero image and
  marks the thumbnail active with a green border. A `Preview` label makes the
  strip self-explanatory.
- The description sits directly under the hero and the action bar stays pinned
  to the bottom. Actions and their POST endpoints are unchanged.
- `v2.css` gained hero/glass-badge/thumbnail styles; smoke now checks for
  `theme-dialog-hero` and `data-hero-src`.

**Validation:** `bunx tsc --noEmit` in both apps and `scripts/smoke.ps1` passed.

## 2026-11-22 - Phase 4d follow-up: header spacing and CSS cache bust

**Done**

- `#page-content` top padding increased from `4rem + 1.5rem` to `4rem + 2rem`:
  a 64px top bar now leaves a 32px gutter before the page heading. Anchored
  `.theme-section` scroll margins were updated to match.
- `Layout.tsx` now appends an mtime-based `?v=` to `/v2.css`. The "still
  overlapping" report was caused by browsers keeping the pre-fix stylesheet;
  the versioned URL forces a fresh load after every CSS change.

**Validation:** `bunx tsc --noEmit` in both apps and `scripts/smoke.ps1` passed.

## 2026-11-22 - Phase 4d follow-up: gallery carousel and full-bleed cards

**Done**

- Theme cards are now full-bleed previews: the cover reaches the card border,
  name/mode/description sit in a bottom overlay, and the active check mark sits
  over the image in the top-right.
- Dialogs are explicitly centered with `inset: 0` + `margin: auto`.
- The hero preview gained previous/next arrows and dots; clicking an arrow,
  dot, or small thumbnail swaps the hero image and keeps all three indicators
  in sync. Thumbnails are smaller and sit directly under the hero, with the
  description as the last body block.
- Smoke checks now cover the carousel controls and the active card check.
- Card grid gap increased to 22px. The bottom copy area is now a distinct dark
  blurred panel with a sharp top edge, so the cover image no longer shows
  through the text.

**Validation:** `bunx tsc --noEmit` in both apps and `scripts/smoke.ps1` passed.

## 2026-11-22 - Phase 7a: admin users and nodes

**Done**

- **Users:** `GET /api/users[/:id]`, `POST /api/users`, `PUT /api/users/:id` and
  `DELETE /api/users/:id` are now full admin CRUD. Responses include avatar,
  per-user limits and server counts, but never the password hash. Create/update
  reuse the v1 validation rules (alphanumeric username, 3–20 chars, 8+ char
  password with a letter and a number, limit ranges). Deleting yourself, the
  last admin, or a user who still owns servers is rejected with an explicit code.
- **Nodes:** `GET /api/nodes[/:id]`, `POST /api/nodes`, `PUT /api/nodes/:id` and
  `DELETE /api/nodes/:id` are now full admin CRUD. The daemon key is generated
  server-side and hidden from every read; creation returns it once (see the
  Auto setup phase below). Allocated ports accept single ports and ranges
  in the UI and are rechecked server-side so ports still used by servers cannot
  be removed. Deleting a node with servers requires explicit cascade intent.
- SSR screens port the classic v1 shape: stat cards, 4-column admin tables,
  role/connection badges, avatar + presence cells, create/edit forms, and
  View/Edit/Delete row actions. The sidebar gained a **Nodes** link.
- Node status/version, Configure and Stats are intentionally not shown until the
  v2 daemon client exists; the list says "Not checked" instead of lying about
  daemon health. The edit form also hides the daemon key.
- Fixed the theme-card grid: cards are now 100% of their grid track (the old
  `aspect-ratio + min-height` forced 240px cards into 220px tracks), so the 24px
  gap is actually visible. Bottom copy panel keeps its sharp blurred edge.
- Smoke now creates/updates/deletes a scratch user and node, checks the
  self-delete guard, and renders `/admin/users`, `/admin/users/create`,
  `/admin/nodes` and `/admin/nodes/create`.

**Not done yet:** live node status/configure/stats (needs daemon client),
server reassignment when deleting users, API keys/security settings, account
profile/2FA/login history, and global search.

**Validation:** `bunx tsc --noEmit` in both apps and `scripts/smoke.ps1` passed.

## 2026-11-22 - Phase 7b: admin images / eggs

**Done**

- Added `api/src/modules/images/` with admin-only `GET/POST /api/images`,
  `GET/PUT/DELETE /api/images/:id`, `POST /api/images/import` and
  `GET /api/images/:id/export`. All complex database columns remain JSON strings
  so v1 and v2 can share the same rows.
- Create/edit accepts the classic flat fields (name, author, description,
  startup, stop, done signal) plus JSON textareas for Docker images, variables,
  scripts, meta, info and config files. Partial updates merge with the stored
  row; `authorName` is no longer overwritten by `author`.
- Import keeps the legacy essentials: Pterodactyl eggs are detected by
  `meta.version === 'PTDL_v2'`, `config.stop`/`config.startup.done`/`config.files`
  are mapped, `docker_images` accepts a label map, and bare image data requires
  name, startup and Docker images. Invalid JSON is rejected with a stable code.
- Export produces the Pterodactyl-shaped egg with `Content-Disposition`, and the
  frontend API bridge now forwards that header for same-origin downloads.
- Deleting an image used by any server is rejected with `IMAGE_HAS_SERVERS`
  before Prisma's restrictive foreign key is hit.
- SSR screens: classic installed table with author/created/instances/actions,
  filter input, stat cards, tabbed editor (General, Docker Images, Variables,
  Install Script, Advanced JSON) and a separate JSON import form. The sidebar
  now has an **Images** link.
- Deferred deliberately: git-backed image store/catalogue + refresh, Monaco raw
  editor, daemon install-script execution, and deep validation of egg variable
  or Docker subobjects.

**Not done yet (at this point):** server creation itself still lives in phase 6;
the images are editable templates but nothing in v2 creates a server from them
yet. Superseded by the phase 6a entry below.

**Validation:** `bunx tsc --noEmit` in both apps and `scripts/smoke.ps1` passed.

## 2026-11-22 - Phase 6a: server creation (database-only)

**Done**

- Added `GET /api/servers/catalog` and `POST /api/servers`. The catalog is a
  sanitized, ready-to-render payload: creation gating/reason, target-owner
  limits, nodes with allocated and free ports, images with Docker variants, and
  (for admins only) image variables and the user picker. `Node.key` never leaves
  the API.
- `POST /api/servers` validates the classic form fields, resolves per-user or
  settings defaults, gates non-admin creation on `allowUserCreateServer` and the
  owner's server count, and allocates the first free port on the selected node.
  Admins bypass the count gate, may choose the owner, and may pass an explicit
  `"25565"` / `"25565:25565"` port; everyone else gets an automatic port.
- Added admin-only `GET/PUT /api/settings/server-creation` for
  `allowUserCreateServer`, `defaultServerLimit` and the default memory/CPU/disk
  caps. The admin overview now saves these alongside its theme links.
- SSR screens: `/create-server` for users and `/admin/servers/create` for admins
  share one classic stepper/form with node→port and image→variant cascades.
  The user form has resource steppers; the admin form adds owner, manual port,
  variable overrides and the startup-edit checkbox. Dashboard and sidebar gained
  **New server** / **Create server** actions. Created servers redirect to the
  detail screen with a queued-provisioning notice.
- Storage remains v1-compatible: `Ports` is
  `[{"Port":"<port>:<port>","primary":true}]`, `dockerImage` is a one-key object
  string, and variable arrays are kept verbatim for users / merged by env key
  for admins. `Queued`/`Installing` stay at their schema defaults.
- Creation redirects now include the trailing slash required by the existing
  `/server/:uuid/` route; the old redirect landed on the frontend 404 page.

**Deferred:** daemon install-script calls, HMAC signing, SFTP accounts and
container lifecycle. The legacy queued worker was deliberately **not** ported
as-is: it swept every `Queued` row and made unsigned daemon calls. There is also
no server edit/delete route yet.

**Validation:** `bunx tsc --noEmit` in both apps and `scripts/smoke.ps1` pass.
Smoke covers settings defaults/toggle/reset, user and admin catalogs, both UI
forms, automatic and manual ports, limit/invalid-memory/port-conflict guards,
the non-admin 403 on the admin form, and the created-server detail page.

## 2026-11-22 - Phase 6b: classic server lists and community image store

**Done**

- Added the classic v1-style `GET /servers` and `GET /admin/servers` list pages
  (`frontend/src/pages/servers.tsx`): stats, client-side name/node/owner search,
  status badges, primary port and resource summary, owner column for admins,
  and a **Create new server** action. `PageHeader` now accepts several actions.
- `GET /servers/create` is the canonical user creation form; `GET/POST
  /create-server` remain as aliases for old links. Dashboard and sidebar links
  now point at the list and form routes instead of the old standalone link.
  Admin overview links to `/admin/servers`; the admin sidebar **Servers** entry
  replaces the old standalone create link.
- Added a pinned community image catalog (`frontend/public/images/community-images.json`,
  9 egg entries from the public Pterodactyl game/application/generic repos) and
  a loader (`frontend/src/images/community-images.ts`). It ships with the
  frontend: no git clone or network call happens at request time.
- Added `GET /admin/images/store` and `POST /admin/images/store/install`. The
  store has search, category filter, All/By app toggle, and detail dialogs with
  README, Docker images and variables. Install resolves the egg **by catalog
  name on the server side** and reuses `POST /api/images/import`; hidden form
  egg JSON is never trusted. The installed-image list links to the store.
- Frontend serves `/images/*` from `public/`, and `v2.css` gained list/store and
  dialog styles. Browser-check confirmed the new pages: 2 server rows, 9 store
  cards/dialogs, search `rust` → 1 card, category `Application` → 2 cards,
  By app → 8 headings, no console errors.
- `scripts/smoke.ps1` now covers `/servers`, `/servers/create`, the `/create-server`
  alias, `/admin/servers` (including the user 403), the catalog JSON, store page,
  and the full install → image list → cleanup flow.

**Deferred:** live node status and console actions still need the daemon client;
the community catalog is pinned rather than refreshed from git; there is still
no server edit/delete route.

**Validation:** typechecks in both apps and the extended smoke script pass
(`SMOKE PASS`).

## 2026-11-22 - Phase 7c: node Auto setup

**Done**

- `POST /api/nodes` now returns the generated 64-character daemon key exactly
  once, in the 201 JSON body. `GET /api/nodes`, `GET /api/nodes/:id`, the server
  creation catalog, the v1 node API and every SSR list/detail page still omit
  it. Smoke checks that the key never appears in a subsequent node read.
- Creating a node through `/admin/nodes/create` renders a no-store result page
  with an **Auto setup** dialog instead of redirecting away. It has Linux
  (systemd), Windows (PowerShell) and Docker tabs, each with a copyable command
  built from the new node's panel URL, address, port and one-time key. The key
  is written only into the command text, never into a query string or redirect.
- Commands target the daemon-v2 single binary: download the release archive,
  write `remote`/`key`/`port` into `.env`, then run `serve --data-dir`. The
  Docker command maps the node port to daemon port 3002. The image tag
  `ghcr.io/airlinklabs/airlinkd:latest` is a placeholder until a published
  image exists; Windows runs in the foreground and needs NSSM/Task Scheduler
  if a service is required.
- `scripts/smoke.ps1` exercises the UI POST, asserts the one-time key, all three
  platform tabs, Copy buttons and `Cache-Control: no-store`, checks the final
  URL for a leaked key, and deletes the scratch node through the API.

**Deliberately not included:** the legacy `npm run configure -- --panel ...
--key ...` command (daemon-v2 `configure` takes no arguments), live daemon
status/version, and automatic service monitoring.

**Validation:** `bunx tsc --noEmit` in both apps and `scripts/smoke.ps1` pass.

## 2026-12-27 - Phase 7d: API docs, MCP, standard layout, simpler forms

**Done**

- **OpenAPI + MCP (`api/src/modules/platform/`)**: `GET /api/openapi.json`
  returns a hand-written OpenAPI 3.1 document covering every current route.
  `POST /api/mcp` is a JSON-RPC 2.0 MCP server (Bearer API key) supporting
  `initialize`, `tools/list` and `tools/call`. Tools: `panel_status`,
  `list_servers`, `get_server`, `list_nodes`, `get_node`, `list_users`,
  `get_user`, `list_images`, `server_power`. Each tool checks the matching
  `airlink.api.*` permission on the key (wildcards supported).
- **Docs page**: frontend `GET /docs` renders the OpenAPI document grouped by
  tag, plus the auth overview and MCP endpoint/tool list. Public, linked from
  the sidebar.
- **Standard layout**: sidebar now has `Panel` and `Admin` section labels, an
  `Account` nav item, an `API docs` nav item and an account card at the bottom
  that opens `/account` (username, email, role, logout, developer links).
  Added nav icon blur/scale press animation, page/content fade-up animation,
  and a `prefers-reduced-motion` guard.
- **Server creation**: only Name, Node and Image are visible. Description,
  docker variant, resources, owner, port, variables and startup edit live in
  an `Advanced options` disclosure. Docker variant defaults to the image's
  first variant in the UI and in `POST /api/servers` (omitting `dockerImage`
  no longer fails). Admin port defaults to automatic allocation.
- **Onboarding**: `/setup` is a single page with four required fields; panel
  name and language moved into `Advanced options`. `/setup?step=admin` and
  the old `Welcome to` / `Create the admin account` text still render, so the
  smoke script checks continue to match.

**Validation:** `bun run check` passes in `api/` and `frontend/`. On a throwaway
SQLite DB: setup through the UI succeeded, `/dashboard`, `/account`, `/docs`,
`/admin/servers/create` and `/servers/create` returned 200, OpenAPI lists 46
paths, MCP `initialize`/`tools/list`/`tools/call` work with an API key and a
key without `airlink.api.users.read` is refused for `list_users`.

## 2026-12-27 - Phase 7e: account, API keys, browser client

**Done**

- **Account API** (`api/src/modules/account/`): `PUT /api/account/profile`
  (username, email, description; refreshes the session user),
  `PUT /api/account/password` (current-password check, 5/min limiter) and
  `GET /api/account/login-history` (last 20 rows). The `/account` page now has
  working profile and password forms plus the login-history table.
- **API keys** (`api/src/modules/api-keys/`): admin `GET/POST /api/keys` and
  `PATCH/DELETE /api/keys/:id`. Keys are generated server-side (`al_...`),
  returned once on create, stored as SHA-256 when `settings.hashApiKeys` is
  on, and never shown raw again. Permissions are validated against
  `airlink.api.<scope>` patterns. Frontend `/admin/api-keys` lists keys,
  creates them (one-time key card with copy), toggles active and deletes.
  Sidebar has an **API keys** admin item.
- **Browser client library** (`frontend/public/js/airlink.js`, served at
  `/js/airlink.js`): dependency-free `Airlink` class for API-key or cookie
  auth with helpers for servers, power, console, files, nodes, users, images
  and MCP. The `/docs` page shows a usage example.
- **Node form**: only Name, Address and Daemon port show at first. RAM, Disk,
  CPU and allocated ports are in `Advanced options`.
- OpenAPI document now includes Account and API-key paths.
- **daemon-v2 verified**: `cargo test --locked` on Windows - 22 passed, 0 failed.

**Validation:** `bun run check` passes in both apps. On a throwaway DB: profile
update, wrong-password 400, password change, login with the new password,
UI key creation (one-time key + `Cache-Control: no-store`), v1 API with the new
key (200 for allowed scope, 403 for missing scope), `/admin/api-keys` and
`/account` returned 200, and the node form shows the advanced disclosure.

## 2026-12-27 - Phase 7f: node status, backups, SFTP, folders, search, security, installers

**Done**

- **Daemon client** (`api/src/lib/daemon/`): added `info()`, `deleteContainer()`,
  backup create/restore/delete/download, SFTP create/revoke and Minecraft
  `players()`. `check.ts` wraps the root endpoint in a short-timeout health
  check (`checkNodeStatus`).
- **Node status + test** (`modules/system/system.routes.ts`):
  `GET /api/system/status` now runs the signed health check for every node and
  returns `status`, `versionRelease` and `latencyMs` (keys stay private).
  `POST /api/system/test-node-connection` (admin) accepts `nodeId` or
  `address`+`port`+`key`. `/admin/nodes` shows Online/Offline badges.
- **Server extras** (`modules/servers/servers.extras.routes.ts`):
  - Backups: `GET/POST /api/servers/:uuid/backups`,
    `POST .../backups/:id/restore`, `GET .../backups/:id/download`,
    `DELETE .../backups/:id` (daemon tar.gz + `Backup` table).
  - SFTP: `GET/POST/DELETE /api/servers/:uuid/sftp` (daemon credentials +
    `SftpCredential` table, no-store responses).
  - Players: `GET /api/servers/:uuid/players` (Minecraft ping through the daemon).
- **Server routes** (`servers.routes.ts`): `DELETE /api/servers/:uuid` (admin,
  or owner when `allowUserDeleteServer` is on; removes dependent rows and the
  daemon container best-effort) and `PUT /api/servers/:uuid/startup`
  (admin, or owner when `allowStartupEdit` is on; validates Docker image
  against the image variants).
- **Server workspace** (`frontend/src/pages/server-workspace.tsx`): new
  **Backups** and **SFTP** tabs, an editable **Startup** form, and a
  **Delete server** danger zone in Settings. Frontend POST routes call the API.
- **Folders** (`modules/folders/folders.routes.ts`): `GET/POST /api/folders`,
  `PATCH/DELETE /api/folders/:id`, `POST /api/folders/:id/servers`,
  `DELETE /api/folders/servers/:serverUUID`. Legacy access rules (owner only,
  moving a server replaces its previous folder). Dashboard folder UI is not
  migrated yet.
- **Search** (`modules/search/search.routes.ts`): `GET /api/search?q=` returns
  servers for everyone and users, nodes and images for admins. Top bar search
  box + frontend `/search` page.
- **Security settings** (`settings.routes.ts`): admin `GET/PUT
  /api/settings/security` (registration, rate limit on/rpm, banned IPs, login
  max attempts/lockout minutes, upload limit, hash API keys, daemon HTTPS,
  behind reverse proxy) plus `POST /api/settings/security/ban-ip` and
  `unban-ip`. New `/admin/security` page and sidebar item. `bannedIpGuard`
  refuses banned `X-Forwarded-For` addresses with `IP_BANNED` only when
  `behindReverseProxy` is on. `allowUserDeleteServer` is now in public settings.
- **Installers**: `scripts/install-panel.sh` and `scripts/install-panel.ps1`
  (install Bun if needed, clone or use the checkout, install deps, create
  `.env` with a random session secret, generate Prisma, `db:push`, start both
  apps and print the URL). `scripts/install-daemon.sh` and
  `scripts/install-daemon.ps1` download the daemon-v2 release, write `.env`
  and start it (systemd on Linux when run as root).
- **OpenAPI** updated with all new routes: the document now has 66 paths.
  The docs page reads it live at `/api/openapi.json`.

**Validation:** `bun run check` passes in both apps and `scripts/smoke.ps1`
prints `SMOKE PASS`. On a throwaway DB: node status Offline, test-node-connection
400 for an offline daemon and 400 `INVALID_NODE_CONNECTION` for a bad body,
folder create/list/add-server, search for a server, startup GET/PUT with an
invalid image rejected (`INVALID_DOCKER_IMAGE`), backups list + offline 502,
SFTP null + offline 502, players offline 502, server delete → 404 afterwards,
security PUT + ban → 403 `IP_BANNED` + unban, UI `/admin/security` form,
`/search`, and workspace backups/SFTP/startup/settings pages. Live backup,
SFTP and player calls against a running daemon were **not** exercised (no
daemon was running in this test).

**Not done yet:** dashboard folder UI; server worlds/EULA/reinstall tabs;
addons, analytics/radar and translations; live daemon backup/SFTP checks.
2FA is not in the legacy account module or Prisma schema, so it is not planned
as a port.

## 2026-12-27 - Phase 7g: provisioning, worlds/EULA, folders UI, analytics

**Done**

- **Provisioning** (`servers.daemon.ts`): `installScripts()` reads an image's
  `scripts.install` list and `provisionServer(uuid)` sends it to daemon-v2
  `POST /container/install` (image + env + scripts). On success the server is
  marked `Queued:false, Installing:false`; on failure `Queued:false` only, so it
  stays visible as not installed. `POST /api/servers` now starts provisioning in
  the background (never blocks or fails creation). New
  `POST /api/servers/:uuid/reinstall` removes the container, sets the flags and
  runs `provisionServer` (502 when the daemon is offline).
- **Worlds + EULA** (`servers.extras.routes.ts`): `GET /api/servers/:uuid/worlds`
  lists root folders that contain `level.dat` (new **Worlds** workspace tab).
  `POST /api/servers/:uuid/eula` writes `eula.txt` through the daemon; Settings
  has **Accept Minecraft EULA** and **Reinstall server** buttons.
- **Dashboard folders UI** (`pages/dashboard.tsx`, `components/ServerCard.tsx`):
  create, rename and delete folders; each server card has a folder menu that
  moves it in or out of a folder through `/api/folders`. Frontend POST routes
  live under `/dashboard/...`.
- **Analytics** (`modules/analytics/`):
  `GET /api/admin/analytics/summary` returns totals, allocated memory/CPU/disk,
  largest servers, most used images, node load, player history (288 points) and
  recent logins. `POST /api/admin/analytics/collect` takes one Minecraft player
  sample through the daemons and stores a `PlayerStats` row (old rows are
  pruned). `jobs/player-stats.ts` starts a 5-minute background sampler from
  `api/src/index.ts` (`PLAYER_STATS_INTERVAL_MS=0` disables it). New
  `/admin/analytics` page with an inline SVG line chart (no chart library) and
  **Collect now** button; sidebar has an **Analytics** item.
- **MCP**: new `list_backups` tool (`airlink.api.servers.read`).
- **Browser client** (`public/js/airlink.js`): helpers for backups, SFTP,
  worlds, EULA, reinstall, players, startup, folders, search and analytics.
- **OpenAPI** now has 71 paths (Analytics, Worlds, EULA, Reinstall included).

**Validation:** `bun run check` passes in both apps. On a throwaway DB: server
creation returns 201 and background provisioning leaves `Installing:true` when
no daemon is reachable; worlds/EULA/reinstall/players return 502 offline;
folder create/add/rename/unfolder through API and UI; dashboard shows the folder
and the move menu; analytics collect and summary return the expected counts;
`/admin/analytics` shows **Collect now** and **Largest servers**; workspace
`/worlds` and `/settings` show the offline message and the EULA/reinstall
buttons; MCP `tools/list` with a `servers.read` key includes `list_backups` and
`tools/call` returns `[]`; `/docs` shows the Analytics tag. Live provisioning,
reinstall, worlds, EULA and player counts against a running daemon-v2 were
**not** exercised.

**Not done yet:** addons loader/API, UI component store, translations, radar
proxy routes, live daemon verification of provisioning/backups/SFTP.

## Next phases (in order)

1. **Phase 5 - daemon boundary.** Done for the panel side: signed client,
   node health/test, lifecycle, console WS, files, startup, backups, SFTP,
   players. Remaining: exercise backups/SFTP/players against a live daemon-v2
   and add unit tests for `signDaemonRequest` and timeout mapping.
2. **Phase 6 - server workspace.** Console, files, worlds, startup, backups,
   SFTP, settings, EULA, reinstall and delete are migrated. Remaining: subuser
   permissions (no schema model) and an upload progress bar.
3. **Phase 7 - admin + account.** Users, nodes, images, servers, API keys and
   security are migrated; account has profile, password and login history.
   Remaining: admin overview could show more live stats; legacy `/api` docs
   page is replaced by `/docs`.
4. **Phase 8 - platform features.** Analytics/player stats are done. Remaining:
   addons loader + addon API, UI component store/sidebar registration,
   translations, radar (daemon-v2 already exposes `/radar/scan` and `/radar/zip`).
   Decide explicitly which v1 addons must remain Express-compatible.
5. **Phase 9 - cutover.** Run both stacks against a copy of the DB, compare
   route parity table, switch the reverse proxy, then freeze the legacy tree.
   Before this, verify Redis + Postgres/MariaDB with real services.

## Validation - 2026-11-22

- [x] `bun install` in `api/` and `frontend/` (lockfiles committed alongside sources).
- [x] `bunx prisma generate` against the copied schema (Prisma 6.19.3, same as v1).
- [x] `bun run check` - TypeScript passes for both packages (after Phase 4
      and the Phase 4b theme work).
- [x] `powershell -File scripts/smoke.ps1` - **SMOKE PASS** on a throwaway DB:
  - `/api/health` reports `mode: dev`, `database: sqlite`, `sessions: sqlite`;
  - `/api/setup/status` required → public register blocked (`SETUP_REQUIRED`);
  - UI `/` → `/setup` → admin form → `/dashboard?welcome=1` + welcome banner;
  - setup cannot run twice (`SETUP_ALREADY_COMPLETE`);
  - API login, `/auth/me`, `/servers`, `/system/status`, UI `/admin`, logout.
  - Admin: user/node CRUD + self-delete guard, `/admin/users`,
    `/admin/users/create`, `/admin/nodes`, `/admin/nodes/create`.
  - Images: create/update/delete, egg import + Pterodactyl export, `/admin/images`,
    `/admin/images/create`, `/admin/images/:id/edit`, `/admin/images/import`.
  - Server creation: settings defaults/toggle/reset, sanitized user/admin
    catalogs, `/servers`, `/servers/create`, the `/create-server` alias and
    `/admin/servers/create`, automatic and manual ports,
    limit/invalid-memory/port-conflict guards, created-server detail.
  - Image store: pinned catalog JSON, `/admin/images/store` filters/dialogs,
    install by catalog name through `POST /api/images/import`, cleanup.
  - Themes: static manifest/CSS, `GET/PUT /api/settings/appearance`, active
    theme CSS links, `/admin/settings/themes`, install/uninstall of the seed
    community package.
  - The script removes its scratch DB, installed smoke theme and stops both
    dev processes afterwards.
- [ ] Live Redis session store test (Redis installed + wired, no server tested).
- [ ] Postgres/MariaDB schema migration against a real service.

Run the smoke script after any middleware/session/route change. Tick new items
with the command output and date; do not assume a phase works just because the
files exist.

## 2026-12-27 - Phase 8b: one-command dev, factory reset, NEOCHRON codename

- **`bun dev` in `panel-v2/`**: new `package.json` + `scripts/dev.ts` (and `scripts/check.ts`).
  It creates missing `api/.env` / `frontend/.env` from the examples (random `SESSION_SECRET`),
  runs `bun install` when `node_modules` is missing, regenerates the Prisma client only when
  it is missing or older than the schema, applies the DB schema (`db push` for sqlite,
  `migrate deploy` otherwise), frees ports that are in use (the legacy panel owns 3000), starts
  API + frontend with `--watch`, prefixes output with `[api]` / `[web]`, prints the panel URL,
  and stops both on Ctrl+C.
- **Codename NEOCHRON**: `api/src/config/env.ts` (`codename`), `GET /api/settings/public`
  (`codename`), frontend `config.codename`, sidebar + guest brand badge (`Layout.tsx`),
  `/setup` says "Welcome to NEOCHRON" and defaults the panel name to NEOCHRON,
  setup default title in `setup.service.ts`, badge on `/admin`.
- **Factory reset (parity with legacy)**: `api/src/modules/factory-reset/`:
  `factory-reset.service.ts` keeps the code in process memory only, prints it to the CLI via
  `issueFactoryResetCode()` called in `api/src/index.ts`, 5 wrong codes lock for 60 s,
  `performFactoryReset()` deletes every table in FK order and resets SQLite auto-increment.
  `POST /api/admin/factory-reset` is admin-only. Frontend: `POST /admin/factory-reset` and a
  Danger zone card on `/admin`; success redirects to `/setup?reset=1`. The code is never stored
  in the DB and never sent to the browser.
- **Admin overview**: `/api/system/status` now returns `stats.images`; `/admin` shows an Images
  count, a Getting started checklist (node → image → server, "Done/To do" per step) and no
  longer says analytics is not migrated.
- **Verified 2026-12-27** (processes: `bun dev` from `panel-v2/`, ports 3002/3003 because 3000
  and 3001 were busy; throwaway state on `api/prisma/dev.db`, backup restored afterwards):
  - `bun run check` passes for api + frontend.
  - `bun dev` prepared the DB, started both apps, printed the banner and the API printed
    `FACTORY RESET CODE`.
  - On a wiped DB: `/` → `/setup` ("Welcome to NEOCHRON", panel name NEOCHRON) → admin created →
    `/dashboard?welcome=1`; `/admin` had codename, Getting started, reset form.
  - Reset: anonymous 401; no code 400; wrong code 403; UI wrong code → `/admin?error=...`
    (admin still logged in); correct code → `/setup?reset=1`; setup required again; old session
    redirected to `/login`. A new code was printed after the reset.
  - UI was not viewed in a browser.
- **Not migrated yet (phase 8 remainder)**: addons manager, UI component store, radar /
  VirusTotal scanning (daemon-v2 has no radar routes), file translations (`storage/lang`).

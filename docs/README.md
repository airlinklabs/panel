# Airlink Panel v2 - codename NEOCHRON (migration workspace)

This folder is an **in-progress rewrite** of the legacy Express + EJS panel in `../panel/`. The legacy panel is left untouched; v2 is a **separate project** built beside it so migration can happen one feature at a time.

The target is two small, independent Bun applications:

```
panel-v2/
├── api/                 # Hono JSON API, owns Prisma, DB and daemon access
│   ├── prisma/          # schema + migrations (SQLite base + postgres/mariadb templates)
│   ├── scripts/         # prisma wrapper that selects a schema per driver
│   └── src/
│       ├── config/      # environment parsing and validation in one place
│       ├── lib/         # small helpers (errors, validation, rate limit, logging)
│       ├── middleware/  # security, sessions, auth, API keys, error handling
│       ├── modules/     # feature folders: health, setup, auth, users, nodes, servers, ...
│       └── sessions/    # SessionStore interface + SQLite / Redis implementations
├── frontend/            # Hono + JSX server-rendered UI, owns no DB access
│   ├── public/          # classic v1 CSS, assets and installable theme packages
│   ├── data/            # runtime config (community index source)
│   └── src/
│       ├── components/  # reusable layout/navigation/cards
│       ├── lib/         # API client (forwards the session cookie)
│       ├── pages/       # one file per screen (login, setup, dashboard, ...)
│       └── themes/      # manifests, installer and community index loader
├── docs/                # architecture, route parity and theming references
├── MIGRATION.md         # progress log - start here to see what is done/next
└── scripts/             # smoke checks and migration utilities
```

## Design rules for contributors

1. **The API owns data.** The frontend never imports Prisma and never talks to the daemon directly. It calls `/api/...` over HTTP.
2. **One feature = one folder.** API modules live in `api/src/modules/<feature>/` and contain `*.routes.ts` (HTTP) plus, when needed, `*.service.ts` (DB/business logic). Frontend screens live in `frontend/src/pages/`.
3. **Keep names from the legacy panel** where possible (`Users`, `Server`, `Node`, `settings`, permission strings like `airlink.api.servers.read`) so old code and new code can be compared side by side.
4. **Explicit over clever.** Prefer a readable route file over a generic framework. New middleware gets a short comment explaining what it protects.
5. **Every migrated route is recorded** in [`docs/route-parity.md`](docs/route-parity.md), and every phase is logged in [`MIGRATION.md`](MIGRATION.md).

## Configuration: dev mode vs production-like mode

All API settings live in `api/.env` (copy `api/.env.example` to start). The key switch is `DEV_MODE`:

| | Dev mode (`DEV_MODE=true`, default) | Production-like (`DEV_MODE=false`) |
| --- | --- | --- |
| App database | SQLite (`DATABASE_DRIVER=sqlite`) | Postgres or MariaDB (`DATABASE_DRIVER=postgres` / `mariadb`) |
| Sessions | SQLite `Session` table (`SESSION_DRIVER=sqlite`) | Redis (`SESSION_DRIVER=redis`) |
| `SESSION_SECRET` | may stay `change_me` | must be changed (startup refuses the default) |
| Extra services | none | Redis + your chosen SQL server |

Startup **fails fast** if you set `DEV_MODE=false` with SQLite, omit `REDIS_URL` for Redis sessions, or use the default secret in production. `GET /api/health` returns the active `mode` and `drivers` so you can confirm what is running.

```env
# api/.env - local development (this is the checked-in .env.example default)
DEV_MODE=true
NODE_ENV="development"
PORT=3001
FRONTEND_URL="http://localhost:3000"

DATABASE_DRIVER=sqlite
DATABASE_URL="file:./dev.db"

SESSION_DRIVER=sqlite
REDIS_URL="redis://localhost:6379"   # ignored in dev, required in prod
SESSION_TTL_HOURS=72
SESSION_SECRET="change_me"
```

For a production-like run, set `DEV_MODE=false`, `NODE_ENV=production`, `DATABASE_DRIVER=postgres` (or `mariadb`), a real `DATABASE_URL`, `SESSION_DRIVER=redis`, a real `REDIS_URL`, and a real `SESSION_SECRET`.

Prisma commands go through a small wrapper so the schema always matches the driver:

```bash
cd api
bun run db:generate          # uses prisma/schema.prisma (sqlite) by default
bun run db:push              # scratch DB / dev
bun run db:migrate           # deploy migrations
DATABASE_DRIVER=postgres bun run db:migrate:dev   # first migration for prod schema
```

The production schemas (`prisma/schema.postgres.prisma`, `prisma/schema.mariadb.prisma`) are templates copied from the SQLite schema with the provider changed; generate their first migration against a real service before using them.

## Quick start - one command (requires Bun)

```bash
cd panel-v2
bun dev
```

`bun dev` runs `scripts/dev.ts`. On the first run it:

- creates `api/.env` and `frontend/.env` from the examples (with a random `SESSION_SECRET`);
- installs dependencies in `api/` and `frontend/`;
- generates the Prisma client and applies the SQLite schema (`prisma db push`);
- starts the API and the frontend with live reload - output is prefixed `[api]` / `[web]`;
- prints the panel URL. If a port is busy (for example the legacy panel uses 3000), it picks
  the next free port and prints it. Ctrl+C stops both processes.

Later runs skip the install steps and only regenerate Prisma when the schema changed.

At startup the API prints a **FACTORY RESET CODE** in the terminal. An admin types this code
at **Admin → Overview → Danger zone → Factory reset** to delete all panel data. The code lives
in memory only, is never sent to a browser, and changes on every restart and after each reset.

`bun run check` typechecks both apps.

## Running locally by hand (requires Bun)

```bash
# API - http://localhost:3001
cd api
bun install
cp .env.example .env
bun run db:push              # or bun run db:migrate for an existing DB
bun run dev

# Frontend - http://localhost:3000
cd ../frontend
bun install
cp .env.example .env
bun run dev
```

Open <http://localhost:3000>. On a fresh database you are taken straight to the **first-run setup wizard**: it creates the admin account and the initial panel settings (title/language), then logs you in and redirects to `/dashboard?welcome=1`. Public registration stays closed until an admin enables it later. This replaces the legacy "first registered user becomes admin" behaviour.

The API and frontend use **separate** `.env` files; `API_BASE_URL` in the frontend must point at the API origin. `COMMUNITY_THEMES_INDEX` is optional and defaults to `/themes/community-index.json`; an admin can change the store source later at `/admin/settings?tab=appearance` (the Appearance tab of the admin Settings page; `/admin/settings/themes` redirects there).

## One-command install

The scripts do the steps above for you: install Bun if needed, clone the panel (or use the current checkout), install dependencies, create the `.env` files with a random session secret, prepare the SQLite database, start both apps and print the URL.

```bash
# Linux / macOS
curl -fsSL https://raw.githubusercontent.com/airlinklabs/panel-v2/panel-v2/scripts/install-panel.sh | bash -s -- ~/airlink-panel
```

```powershell
# Windows PowerShell
iwr -useb https://raw.githubusercontent.com/airlinklabs/panel-v2/panel-v2/scripts/install-panel.ps1 | iex
```

Logs go to `logs/api.log` and `logs/frontend.log`; the scripts print the URL (default <http://localhost:3000>) and the stop command. Set `AIRLINK_NO_START=1` (bash) or pass `-NoStart` (PowerShell) to install without starting.

For a **node**, create it in Admin → Nodes and copy the **Auto setup** command. The same steps are available as standalone scripts: `scripts/install-daemon.sh` (Linux/macOS, systemd when run as root) and `scripts/install-daemon.ps1` (Windows). They need the node key from the panel:

```bash
AIRLINK_KEY=<node key> AIRLINK_REMOTE=<panel host> bash scripts/install-daemon.sh
```

```powershell
.\scripts\install-daemon.ps1 -Key <node key> -Remote <panel host>
```

## Classic design and themes

The UI intentionally keeps panel v1's look: the original compiled Tailwind
`styles.css`, General Sans, the fixed sidebar and the top-right light/dark
toggle. See [`docs/theming.md`](docs/theming.md) for the theme package format
and the community index format. Every package ships `info.json` plus an
`images/` gallery; the first image is the tile cover. Admins manage themes at
`/admin/settings?tab=appearance`: click a cover to open its detail popup, select it for
light/dark mode (active themes get a green border and check mark), use **View
more** to browse community galleries with **Install** / **GitHub** buttons, or
paste a raw `theme.json` URL. Theme CSS uses the same `--theme-*` variables as
v1, so existing solarized themes work without changes.

To verify the whole chain without touching the real database, run:

```powershell
powershell -File scripts/smoke.ps1
```

It creates a throwaway SQLite DB, starts both apps on ports 3101/3200 with dev-mode env vars, checks health → blocked registration → UI onboarding → API session → dashboard/admin → user/node CRUD and the one-time Auto setup dialog → image CRUD, egg import/export and the community image store install → server-creation settings, catalogs, `/servers`, both creation forms and `/admin/servers` → theme metadata/images and store UI → install → logout, then cleans up.

## Current status

Phase 1–7 are in place: API foundation, core auth/resources, dev-mode driver switching, first-run onboarding, admin-managed community themes, and the classic UI shell with a standard sidebar (`Panel` / `Admin` sections, account card, search box) and small motion effects.

Admin screens: **Users**, **Nodes** (with signed online/offline health checks and one-time Auto setup commands), **Images** (CRUD + Pterodactyl import/export + pinned community store), **Servers**, **Analytics** (totals, resources, player history chart, recent logins), **API keys** and **Security** (registration, login lockout, rate limit, banned IPs, daemon HTTPS). Account at `/account` covers profile, password and login history.

Servers: `/servers` list, `/servers/create` (simple form with `Advanced options`), and the workspace `/server/:uuid/` with **Console**, **Files**, **Worlds**, **Startup**, **Backups**, **SFTP** and **Settings** tabs. Power actions, files, worlds, EULA, reinstall, backups, SFTP and player lookups go through the HMAC-signed daemon-v2 client (`api/src/lib/daemon/`). Creating a server starts install-script provisioning in the background; when the daemon is offline the server stays marked as installing. The dashboard groups servers into folders that you can create, rename, delete and move servers between.

API-first tools: `/docs` renders the OpenAPI 3.1 document (`GET /api/openapi.json`), `POST /api/mcp` is a JSON-RPC MCP server using the same API-key permissions, and `/js/airlink.js` is a dependency-free browser client.

See [`docs/route-parity.md`](docs/route-parity.md) for the route table and [`MIGRATION.md`](MIGRATION.md) for the full log and what is still open (addons, UI component store, radar proxy and translations).

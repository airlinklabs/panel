#!/usr/bin/env bash
# One-command Airlink panel installer (Linux / macOS).
#
# In a checkout:   bash scripts/install-panel.sh
# From the web:    curl -fsSL https://raw.githubusercontent.com/airlinklabs/panel/main/scripts/install-panel.sh | bash -s -- ~/airlink-panel
#
# What it does:
#   1. Installs Bun if it is missing.
#   2. Uses the current checkout, or clones the panel repo into the target folder.
#   3. Installs API + frontend dependencies, creates .env files with a random
#      session secret, generates Prisma and prepares the SQLite database.
#   4. Starts the API and the frontend in the background and prints the URL.
set -euo pipefail

REPO="${AIRLINK_PANEL_REPO:-https://github.com/airlinklabs/panel.git}"
BRANCH="${AIRLINK_PANEL_BRANCH:-main}"
TARGET="${1:-$HOME/airlink-panel}"

say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

# ── 1. Bun ───────────────────────────────────────────────────────────────────
if ! command -v bun >/dev/null 2>&1; then
  if [ -x "$HOME/.bun/bin/bun" ]; then
    export PATH="$HOME/.bun/bin:$PATH"
  else
    say "Installing Bun..."
    command -v curl >/dev/null 2>&1 || fail "curl is required to install Bun."
    curl -fsSL https://bun.sh/install | bash
    export PATH="$HOME/.bun/bin:$PATH"
  fi
fi
command -v bun >/dev/null 2>&1 || fail "Bun is still not on PATH. Open a new terminal and run this script again."
say "Using Bun $(bun --version)"

# ── 2. Source ────────────────────────────────────────────────────────────────
SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
CHECKOUT=""
if [ -n "$SCRIPT_DIR" ]; then
  CHECKOUT="$(cd "$SCRIPT_DIR/.." && pwd)"
fi
if [ -n "$CHECKOUT" ] && [ -f "$CHECKOUT/api/package.json" ] && [ -f "$CHECKOUT/frontend/package.json" ]; then
  ROOT="$CHECKOUT"
  say "Installing from this checkout: $ROOT"
else
  command -v git >/dev/null 2>&1 || fail "git is required to download the panel. Install git, or run the script inside a checkout."
  if [ -d "$TARGET/.git" ]; then
    say "Updating existing install in $TARGET"
    git -C "$TARGET" pull --ff-only
  else
    say "Downloading the panel into $TARGET"
    mkdir -p "$(dirname "$TARGET")"
    git clone --depth 1 --branch "$BRANCH" "$REPO" "$TARGET"
  fi
  ROOT="$TARGET"
fi

# ── 3. Configure + install ───────────────────────────────────────────────────
cd "$ROOT/api"
if [ ! -f .env ]; then
  cp .env.example .env
  SECRET="$(bun -e 'console.log(crypto.randomUUID().replace(/-/g,"")+crypto.randomUUID().replace(/-/g,""))')"
  if sed --version >/dev/null 2>&1; then
    sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=\"$SECRET\"|" .env
  else
    sed -i '' "s|^SESSION_SECRET=.*|SESSION_SECRET=\"$SECRET\"|" .env
  fi
  say "Created api/.env with a random session secret (dev mode: SQLite)."
fi

say "Installing API dependencies..."
bun install --frozen-lockfile
say "Preparing the database..."
bun run db:generate
bun run db:push

cd "$ROOT/frontend"
if [ ! -f .env ]; then
  cp .env.example .env
fi
say "Installing frontend dependencies..."
bun install --frozen-lockfile

# ── 4. Start ─────────────────────────────────────────────────────────────────
if [ "${AIRLINK_NO_START:-0}" = "1" ]; then
  say "Setup complete. Start the panel with: cd $ROOT/api && bun run start  (and the same in frontend/)"
  exit 0
fi

mkdir -p "$ROOT/logs"
API_PORT="$(grep -E '^PORT=' "$ROOT/api/.env" | tail -1 | cut -d= -f2 | tr -d '"[:space:]')"
FRONT_PORT="$(grep -E '^PORT=' "$ROOT/frontend/.env" | tail -1 | cut -d= -f2 | tr -d '"[:space:]')"
API_PORT="${API_PORT:-3001}"
FRONT_PORT="${FRONT_PORT:-3000}"

say "Starting the API on port $API_PORT..."
(cd "$ROOT/api" && nohup bun run start >"$ROOT/logs/api.log" 2>&1 & echo $! >"$ROOT/logs/api.pid")
say "Starting the frontend on port $FRONT_PORT..."
(cd "$ROOT/frontend" && nohup bun run start >"$ROOT/logs/frontend.log" 2>&1 & echo $! >"$ROOT/logs/frontend.pid")

# Wait until the API answers (max ~20 seconds), then show the result.
for _ in $(seq 1 20); do
  if command -v curl >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:$API_PORT/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if command -v curl >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:$API_PORT/api/health" >/dev/null 2>&1; then
  say "Airlink is running."
else
  say "The API did not answer yet. Check $ROOT/logs/api.log and $ROOT/logs/frontend.log."
fi

cat <<EOF

  Open:   http://localhost:$FRONT_PORT
  First run: create the admin account on the setup page.
  Logs:   $ROOT/logs/api.log and $ROOT/logs/frontend.log
  Stop:   kill \$(cat $ROOT/logs/api.pid) \$(cat $ROOT/logs/frontend.pid)

EOF

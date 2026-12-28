#!/usr/bin/env bash
# One-command Airlinkd (daemon-v2) installer for Linux and macOS.
#
# The panel serves this script and the daemon binary, so the node only needs to
# reach the panel. Get a ready-to-run command from Admin -> Nodes in the panel
# (Create node or the Edit page of a node).
#
# Environment:
#   AIRLINK_PANEL       Panel URL the node can reach, e.g. http://192.168.1.10:3000. Required.
#   AIRLINK_KEY         Node daemon key from the node setup command. Required.
#   AIRLINK_REMOTE      Host name or IP the daemon reports to. Default 127.0.0.1.
#   AIRLINK_PORT        Daemon listen port. Default 3002.
#   AIRLINK_DIR         Install folder. Default /opt/airlinkd (root) or ~/.airlinkd.
#   AIRLINK_DATA_DIR    Data folder. Default /var/lib/airlinkd (root) or $AIRLINK_DIR/data.
#   AIRLINK_BINARY_URL  Direct download URL for the daemon binary.
#   AIRLINK_NO_SYSTEMD=1  Do not install a systemd unit; run in the foreground.
set -euo pipefail

say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

[ -n "${AIRLINK_KEY:-}" ] || fail "AIRLINK_KEY is missing. Copy the full setup command from Admin -> Nodes in the panel."
PANEL="${AIRLINK_PANEL:-}"
PANEL="${PANEL%/}"
if [ -z "$PANEL" ] && [ -z "${AIRLINK_BINARY_URL:-}" ]; then
  fail "AIRLINK_PANEL is missing. Copy the full setup command from Admin -> Nodes in the panel."
fi
REMOTE="${AIRLINK_REMOTE:-127.0.0.1}"
PORT="${AIRLINK_PORT:-3002}"

OS="$(uname -s)"
ARCH="$(uname -m)"
case "$OS:$ARCH" in
  Linux:x86_64)   ASSET="linux-x86_64" ;;
  Linux:aarch64|Linux:arm64) ASSET="linux-aarch64" ;;
  Darwin:x86_64)  ASSET="macos-x86_64" ;;
  Darwin:arm64)   ASSET="macos-aarch64" ;;
  *) fail "Unsupported platform $OS $ARCH. Only Linux and macOS on x86_64 or arm64 are supported." ;;
esac

if [ "$(id -u)" = "0" ]; then
  DIR="${AIRLINK_DIR:-/opt/airlinkd}"
  DATA_DIR="${AIRLINK_DATA_DIR:-/var/lib/airlinkd}"
else
  DIR="${AIRLINK_DIR:-$HOME/.airlinkd}"
  DATA_DIR="${AIRLINK_DATA_DIR:-$DIR/data}"
fi

URL="${AIRLINK_BINARY_URL:-$PANEL/install/daemon/$ASSET}"

command -v curl >/dev/null 2>&1 || fail "curl is required."
command -v docker >/dev/null 2>&1 || say "Warning: Docker was not found. Install Docker before you start game servers."

say "Downloading the Airlink daemon from $URL ..."
mkdir -p "$DIR" "$DATA_DIR"
TMP_BIN="$(mktemp)"
# The panel builds its daemon on start; retry while it reports a build in progress (HTTP 503).
ATTEMPT=0
while :; do
  ATTEMPT=$((ATTEMPT + 1))
  HTTP_CODE="$(curl -sSL -o "$TMP_BIN" -w '%{http_code}' "$URL" 2>/dev/null || true)"
  if [ "$HTTP_CODE" = "200" ]; then
    break
  fi
  if [ "$HTTP_CODE" = "503" ] && [ "$ATTEMPT" -lt 60 ]; then
    if [ "$ATTEMPT" = "1" ]; then
      say "The panel is building the daemon build. Waiting for it to finish..."
    fi
    sleep 10
    continue
  fi
  DETAIL=""
  if [ -s "$TMP_BIN" ]; then
    DETAIL="$(sed -E 's/.*"error":"([^"]*)".*/\1/' "$TMP_BIN" 2>/dev/null | head -c 400)"
  fi
  rm -f "$TMP_BIN"
  fail "Could not download the daemon from $URL (HTTP ${HTTP_CODE:-error}). ${DETAIL} Check that this machine can reach the panel, or open Admin -> Nodes in the panel to check the daemon build."
done
if [ ! -s "$TMP_BIN" ]; then
  rm -f "$TMP_BIN"
  fail "The downloaded daemon file is empty."
fi
if command -v install >/dev/null 2>&1; then
  install -m 0755 "$TMP_BIN" "$DIR/airlinkd"
else
  cp "$TMP_BIN" "$DIR/airlinkd"
  chmod 0755 "$DIR/airlinkd"
fi
rm -f "$TMP_BIN"

say "Writing $DIR/.env"
cat >"$DIR/.env" <<EOF
remote="$REMOTE"
key=$AIRLINK_KEY
port=$PORT
EOF

if [ "$(id -u)" = "0" ] && command -v systemctl >/dev/null 2>&1 && [ "${AIRLINK_NO_SYSTEMD:-0}" != "1" ]; then
  say "Installing the systemd unit airlinkd.service..."
  cat >/etc/systemd/system/airlinkd.service <<EOF
[Unit]
Description=Airlink Daemon
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$DIR
ExecStart=$DIR/airlinkd serve --data-dir $DATA_DIR
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable airlinkd
  # restart also starts a stopped service; on updates it applies the new binary.
  systemctl restart airlinkd
  say "Airlinkd is running on port $PORT."
  say "Check it with: journalctl -u airlinkd -f"
else
  say "Starting Airlinkd in the foreground on port $PORT. Press Ctrl+C to stop."
  cd "$DIR"
  exec "$DIR/airlinkd" serve --data-dir "$DATA_DIR"
fi

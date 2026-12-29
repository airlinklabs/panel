#!/bin/sh
set -eu
umask 077
# The key is created once, for a panel without a database. A lost key must not be replaced silently: nothing could be decrypted any more.
if [ ! -f "$AIRLINK_MASTER_KEY_FILE" ]; then
  if [ "$(psql "$DATABASE_URL" -qAtXc "select to_regclass('public.users') is not null")" = t ]; then
    echo "The database holds data of a panel, but its key $AIRLINK_MASTER_KEY_FILE is missing. Restore the key first." >&2
    exit 1
  fi
  printf 'k1:%s\n' "$(head -c 32 /dev/urandom | base64 -w0)" >"$AIRLINK_MASTER_KEY_FILE"
fi
airlink-panel migrate
exec /opt/airlink/node --disable-warning=ExperimentalWarning /opt/airlink/server/server.js

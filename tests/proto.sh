#!/usr/bin/env bash
# The messages between panel and daemon are in both repositories. This fails when they are not the same.
# The daemon is expected in $AIRLINK_DAEMON, by default the folder "daemon" next to this repository.
set -euo pipefail
cd "$(dirname "$0")/.."
daemon=${AIRLINK_DAEMON:-../daemon}
[[ -d $daemon/proto ]] || { echo "$daemon/proto does not exist. Set AIRLINK_DAEMON." >&2; exit 1; }
diff -ru proto/airlink "$daemon/proto/airlink" && diff -u proto/buf.yaml "$daemon/proto/buf.yaml" && echo "Panel and daemon have the same messages."

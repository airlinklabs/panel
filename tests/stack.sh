#!/usr/bin/env bash
# Starts a throwaway panel with two nodes, runs the browser tests against it and removes everything again:
#   tests/stack.sh [arguments for playwright, for example e2e/server.spec.ts]
# Needs Docker, `pnpm build`, a daemon binary (AIRLINKD, by default the debug build in the folder "daemon" next to this repository) and PostgreSQL. E2E_PG is the address of a role that may create databases.
# KEEP=1 leaves it running. WITH_SERVICES=1 also starts an S3 store and MariaDB for infra.spec.ts.
# E2E_DISKS=/mnt/a,/mnt/b with e2e/storage.spec.ts moves servers between mounted disks.
# LOAD=1 with e2e/load.spec.ts measures speed and idle use; build the daemon with --release for that.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
pg=${E2E_PG:-postgres://airlink:airlink@127.0.0.1:5432/postgres}
port=${E2E_PORT:-18090}
binary=${AIRLINKD:-${AIRLINK_DAEMON:-$root/../daemon}/target/debug/airlinkd}
name=airlink_e2e_$$
work=$(mktemp -d "${TMPDIR:-/tmp}/airlink-e2e-XXXXXX")
sudo=(); [[ $EUID == 0 ]] || sudo=(sudo)
[[ -f apps/api/dist/server.js && -f apps/web/dist/index.html ]] || { echo "Run pnpm build first." >&2; exit 1; }
[[ -x $binary ]] || { echo "$binary does not exist. Build the daemon or set AIRLINKD." >&2; exit 1; }
panel='' daemons=() services=()

stop() {
  local code=$?
  trap - EXIT
  if [[ -n ${KEEP:-} ]]; then echo "Still running: http://localhost:$port, files in $work, database $name"; exit "$code"; fi
  ((${#daemons[@]} == 0)) || "${sudo[@]}" kill "${daemons[@]}" 2>/dev/null || true
  [[ -z $panel ]] || kill "$panel" 2>/dev/null || true
  wait 2>/dev/null || true
  if [[ $code != 0 ]]; then tail -n 30 "$work"/*.log 2>/dev/null || true; fi
  local f node
  for f in "$work"/daemon*.toml; do
    [[ -f $f ]] || continue
    node=$(sed -n 's/^node_id *= *"\(.*\)"/\1/p' "$f")
    [[ -n $node ]] || continue
    docker ps -aq --filter "label=airlink.node=$node" | xargs -r docker rm -f >/dev/null
    docker network ls -q --filter "label=airlink.node=$node" | xargs -r docker network rm >/dev/null
  done
  ((${#services[@]} == 0)) || docker rm -fv "${services[@]}" >/dev/null
  psql "$pg" -qc "drop database if exists $name with (force)" || true
  "${sudo[@]}" rm -rf "${work:?}"
  exit "$code"
}
trap stop EXIT

psql "$pg" -qc "create database $name"
printf 'k1:%s\n' "$(openssl rand -base64 32)" >"$work/master.key"
export AIRLINK_METRICS_TOKEN=metrics-for-tests
export NODE_ENV=production DATABASE_URL="${pg%/*}/$name" AIRLINK_URL="http://localhost:$port" AIRLINK_PORT=$port AIRLINK_RATE_LIMIT=20000 \
  AIRLINK_DATA="$work/panel" AIRLINK_MASTER_KEY_FILE="$work/master.key" AIRLINK_WEB="$root/apps/web/dist"
mkdir -p "$work/panel"
cli() { node --disable-warning=ExperimentalWarning apps/api/dist/cli.js "$@"; }
cli migrate >"$work/migrate.log"
node --disable-warning=ExperimentalWarning apps/api/dist/server.js >"$work/panel.log" 2>&1 &
panel=$!
for _ in $(seq 100); do curl -fsS "http://localhost:$port/health/ready" >/dev/null 2>&1 && break; sleep 0.2; done
address=$(ip -j addr show docker0 | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8"))[0].addr_info[0].local')
mkdir -p "$work/shared"; echo share >"$work/shared/note"
# Two nodes, so moving a server from one to the other can be tested.
for n in 1 2; do
  mkdir -p "$work/node$n"
  token=$(cli node add "stack-$n" --address "$address" --ports "31${n}00-31${n}99" --json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).token')
  "${sudo[@]}" "$binary" enroll --panel "http://127.0.0.1:$port" --token "$token" --data "$work/node$n" --config "$work/daemon$n.toml" \
    --direct "127.0.0.1:$((port + 10 * n))" --sftp "0.0.0.0:$((port + 10 * n + 1))" >/dev/null
  "${sudo[@]}" chmod 644 "$work/daemon$n.toml"
  [[ $n == 1 ]] || "${sudo[@]}" sed -i 's/^subnet = .*/subnet = "10.254.0.0\/16"/' "$work/daemon$n.toml"
  "${sudo[@]}" sed -i "s|^allowed_mounts = .*|allowed_mounts = [\"$work/shared\"]|" "$work/daemon$n.toml"
  # The Git server of features.spec.ts. Up to Docker 28 it counts as a program on this machine.
  "${sudo[@]}" sed -i "s/^allow_host_ports = .*/allow_host_ports = [$((port + 50))]/" "$work/daemon$n.toml"
  [[ -z ${E2E_IMPORTS:-} ]] || "${sudo[@]}" sed -i "s|^allowed_imports = .*|allowed_imports = [\"$E2E_IMPORTS\"]|" "$work/daemon$n.toml"
  "${sudo[@]}" "$binary" run --config "$work/daemon$n.toml" >"$work/daemon$n.log" 2>&1 &
  daemons+=($!)
done
export E2E_SHARED=$work/shared E2E_GIT_PORT=$((port + 50))
for _ in $(seq 60); do [[ $(cli check) == *'"online":2'* ]] && break; sleep 0.5; done
[[ $(cli check) == *'"online":2'* ]] || { echo "The nodes did not connect." >&2; exit 1; }

if [[ -n ${WITH_SERVICES:-} ]]; then
  services=("$name-s3" "$name-db")
  docker run -d --name "$name-s3" -p "$address:$((port + 30)):7070" -e ROOT_ACCESS_KEY=AKTEST -e ROOT_SECRET_KEY=sktest12345 \
    versity/versitygw:latest --port :7070 posix /tmp >/dev/null
  docker run -d --name "$name-db" -p "$address:$((port + 40)):3306" -e MARIADB_ROOT_PASSWORD=rootpw mariadb:11 >/dev/null
  for _ in $(seq 60); do docker exec "$name-db" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1 && break; sleep 1; done
  docker exec "$name-s3" mkdir -p /tmp/airlink-bk
  export E2E_S3="http://$address:$((port + 30)),airlink-bk,AKTEST,sktest12345" E2E_DB="$address,$((port + 40)),root,rootpw"
fi
# The tests begin like people do: with the password from the installer. The special runs use the setup link instead.
if [[ -z ${LOAD:-}${NODES:-} ]]; then E2E_FIRST=$(cli first-admin --email admin@example.com --json | jq -r .password); export E2E_FIRST; else E2E_SETUP=$(cli setup-link); export E2E_SETUP; fi
daemon=${daemons[0]}; ((${#sudo[@]} == 0)) || daemon=$(pgrep -P "$daemon")
export E2E_PANEL_PID=$panel E2E_DAEMON_PID=$daemon E2E_DAEMON="$binary|$work/daemon1.toml"
export E2E_URL="http://localhost:$port" E2E_STATE="$work/state.json" E2E_OUTPUT="$root/.dev/stack"
cd tests
pnpm exec playwright test "$@"
# Nothing that the tests typed in or received as a secret may be in a log.
if grep -nE 'correct-horse|rootpw|sktest12345|airlink-session=[^[]|"(password|token|secret)":"[^[]' "$work"/*.log "$root/no-such-file" 2>/dev/null | cut -c1-300 | grep .; then
  echo "A log contains a secret." >&2; exit 1
fi

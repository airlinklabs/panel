#!/usr/bin/env bash
# The whole life of an installation on this machine, as root:
#   tests/install.sh RELEASES_URL OLD_VERSION NEW_VERSION
# Installs OLD, runs a server, updates to NEW while the server runs, removes Airlink, brings it back and purges it.
# INSTALL_ARGS adds options for the installer, CPU_LIMIT=0 is for machines without CPU control.
# WARNING: use it only on a throwaway machine. It ends with `airlink uninstall --purge`.
set -euo pipefail
(($# == 3)) || { sed -n 2,6p "$0"; exit 2; }
[[ $EUID == 0 ]] || { echo "Run as root." >&2; exit 2; }
[[ ! -e /etc/airlink ]] || { echo "Airlink is already installed here." >&2; exit 2; }
releases=$1 old=$2 new=$3
work=$(mktemp -d)
trap 'echo "FAILED in line $LINENO: $BASH_COMMAND" >&2; airlink logs panel -n 40 2>/dev/null || true; airlink logs daemon -n 40 2>/dev/null || true' ERR
step() { printf '\n== %s (%ss)\n' "$*" "$SECONDS"; }
json() { "/opt/airlink/panel/current/node" -e 'const v=JSON.parse(require("fs").readFileSync(0,"utf8"));const r=new Function("v","return "+process.argv[1])(v);console.log(typeof r==="object"?JSON.stringify(r):r)' "$1"; }
url=''
call() {
  local code
  code=$(curl -sS --noproxy '*' -k -o "$work/body" -w '%{http_code}' -X "$1" -H "origin: $url" -H 'content-type: application/json' \
    -b "$work/jar" -c "$work/jar" "$url/api/v1$2" ${3:+--data-raw "$3"})
  [[ $code == 2* ]] || { echo "$1 $2: $code $(cat "$work/body")" >&2; return 1; }
  cat "$work/body"
}
wait_for() { # SECONDS TEXT COMMAND…
  local end=$((SECONDS + $1)) text=$2; shift 2
  until "$@" 2>/dev/null; do ((SECONDS < end)) || { echo "Waited too long for: $text" >&2; return 1; }; sleep 1; done
}
state() { [[ $(call GET "/servers/$id" | json v.status) == "$1" ]]; }
online() { [[ $(call GET /admin/nodes | json 'v.filter(n=>n.status==="online").length') == 1 ]]; }
container() { docker inspect -f '{{.State.StartedAt}} {{.State.Running}}' "airlink-$id"; }

step "install $old"
curl -fsS "$releases/v$old/install.sh" -o "$work/install.sh"
# On a terminal it asks: what to install, the email address and whether to start.
printf '1\nowner@example.com\ny\n' | script -qec "bash '$work/install.sh' --self-signed ${INSTALL_ARGS:-} --version '$old'" /dev/null | sed -u 's/\r$//' | tee "$work/log"
grep -q "Airlink is ready" "$work/log"
url=$(sed -n 's/^AIRLINK_URL=//p' /etc/airlink/panel.env | tr -d "\"'")
[[ -n $url ]]

step "first sign-in, node and server"
password=$(sed -n 's/^  Password  //p' "$work/log" | sed 's/\x1b\[[0-9;]*m//g')
[[ -n $password ]]
call POST /auth/login "{\"login\":\"admin\",\"password\":\"$password\"}" >/dev/null
! call GET /admin/nodes 2>/dev/null || { echo "The password of the installer opens the panel." >&2; false; }
call POST /account/password "{\"currentPassword\":\"$password\",\"newPassword\":\"a-long-test-password\"}" >/dev/null
wait_for 60 "the node" online
image=$(call POST /admin/images '{"spec":{"name":"Test","startup":"sh run.sh","images":[{"name":"Alpine","ref":"alpine:3.21"}],"stop":{"type":"command","value":"quit"},"done":["Ready"],"variables":[],"install":{"image":"alpine:3.21","entrypoint":"sh","script":"cd /mnt/server\necho \"echo Ready; while read l; do [ \\$l = quit ] && exit 0; echo got \\$l; done\" > run.sh\n"}}}' | json v.id)
id=$(call POST /admin/servers "{\"name\":\"test\",\"imageId\":\"$image\",\"limits\":{\"memory\":134217728,\"disk\":1073741824,\"cpu\":${CPU_LIMIT:-100}},\"featureLimits\":{\"databases\":0,\"backups\":1,\"allocations\":1,\"subdomains\":0},\"start\":true}" | json v.id)
wait_for 120 "the server" state running
before=$(container)

[[ $(call GET /account | json v.email) == owner@example.com ]]

step "installing again changes nothing"
sum=$(sha256sum /etc/airlink/master.key /etc/airlink/daemon.toml)
bash "$work/install.sh" --yes --self-signed ${INSTALL_ARGS:-} --version "$old" >"$work/log2" || { cat "$work/log2"; false; }
[[ $(sha256sum /etc/airlink/master.key /etc/airlink/daemon.toml) == "$sum" ]]
wait_for 60 "the node" online
[[ $(container) == "$before" ]]
! grep -q '^  Password' "$work/log2" || { echo "A second installation made another account." >&2; false; }

step "update to $new"
airlink update --check
airlink update
[[ $(cat /opt/airlink/panel/current/version) == "$new" && $(cat /opt/airlink/daemon/current/version) == "$new" ]]
wait_for 60 "the node" online
wait_for 30 "the server" state running
[[ $(container) == "$before" ]] || { echo "The update restarted the server." >&2; false; }
airlink status

step "backup"
airlink backup "$work/panel.backup" >/dev/null
[[ -s $work/panel.backup ]]

step "uninstall keeps the data"
airlink uninstall --yes
[[ ! -e /opt/airlink && -s /etc/airlink/master.key && -f /var/lib/airlink/servers/$id/run.sh || -n $(find /var/lib/airlink -name run.sh -print -quit) ]]

step "install $new over the old data"
curl -fsS "$releases/v$new/install.sh" -o "$work/install.sh"
bash "$work/install.sh" --yes --self-signed ${INSTALL_ARGS:-} --version "$new" >"$work/log3" || { cat "$work/log3"; false; }
wait_for 60 "the node" online
state running || call POST /servers/power "{\"serverIds\":[\"$id\"],\"action\":\"start\"}" >/dev/null
wait_for 60 "the server" state running

step "purge"
airlink uninstall --purge --yes
[[ ! -e /etc/airlink && ! -e /var/lib/airlink && ! -e /var/lib/airlink-panel ]]
[[ -z $(docker ps -aq --filter label=airlink.node) ]]
step "all good"

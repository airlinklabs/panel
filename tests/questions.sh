#!/usr/bin/env bash
# The questions of the installer, on a terminal of their own and with made up DNS answers. Changes nothing on this machine.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cat >"$work/run.sh" <<'R'
set -Eeuo pipefail
AIRLINK_LIBRARY=1 . deploy/install.sh
ip() { echo "1.1.1.1 via 203.0.113.1 dev eth0 src $OWN uid 0"; }
hostname() { echo "$OWN 2001:db8::5 "; }
getent() { case $2 in panel.example.com) echo "203.0.113.5 STREAM" ;; proxy.example.com) echo "198.51.100.7 STREAM" ;; *) return 2 ;; esac; }
kept() { local v="KEPT_$1"; echo "${!v:-}"; }
ARGS=("$@") PARTS=${START:-both}
exec 3<>/dev/tty
questions "${GIVEN:-}"
printf 'RESULT %s:%s\n' "$PARTS" "${ARGS[*]}"
R
failed=0
check() { # check NAME ANSWERS RESULT [TEXT] [OPTION…]
  local name=$1 answers=$2 want=$3 text=$4 out got; shift 4
  out=$(printf '%b' "$answers" | timeout 20 script -qec "bash '$work/run.sh' $*" /dev/null | tr -d '\r') || true
  got=$(sed -n 's/^.*RESULT //p' <<<"$out")
  if [[ $got == "$want" && $out == *"$text"* ]]; then echo "ok   $name"; else echo "FAIL $name: got \"$got\", wanted \"$want\" and \"$text\""; echo "$out"; failed=1; fi
}
export OWN=203.0.113.5
check "everything with a domain" '1\npanel.example.com\nme@example.com\ny\n' 'both:--domain panel.example.com --email me@example.com' 'points to this machine'
check "Enter takes the defaults" '\n\n\n\n' 'both:' 'then uses the IP address'
check "only the panel" '2\nhttps://Panel.Example.com/login\n\n\n' 'panel:--domain panel.example.com' ''
check "only the daemon" '3\npanel.example.com/\nalt_123\n\n' 'daemon:--panel https://panel.example.com --token alt_123' 'Connect a node'
check "wrong answers are asked again" '9\n1\nnot a name\npanel.example.com\nnobody\nme@example.com\n\n' 'both:--domain panel.example.com --email me@example.com' 'Type 1, 2 or 3'
check "a domain without an address" '1\nnew.example.com\n\nc\n\n\n' 'both:--domain new.example.com' 'does not point to any address'
check "a domain of another machine" '1\nproxy.example.com\npanel.example.com\n\n\n' 'both:--domain panel.example.com' 'but this machine has 203.0.113.5'
check "no starts nothing" '1\n\n\nn\n' '' 'Nothing was installed'
check "options are not asked again" '\n\n' 'both:--domain a.example.com --email me@example.com' '' --domain a.example.com --email me@example.com
GIVEN=1 START=daemon check "the command of the panel asks nothing" '' 'daemon:--panel https://p.example --token t' '' --panel https://p.example --token t
KEPT_URL_SAVED=1 START=panel check "a second time only the first question" '\n\n' 'panel:' ''
OWN=10.0.0.4 check "behind a router" '1\nproxy.example.com\n\n\n' 'both:--domain proxy.example.com' 'its public address'
exit $failed

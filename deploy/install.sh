#!/usr/bin/env bash
# Installs Airlink on Ubuntu 24.04/26.04 and Debian 12/13.
#
#   curl -fsSL https://raw.githubusercontent.com/airlinklabs/panel/main/deploy/install.sh | sudo bash
#
# It checks the signature of a release, builds exactly that code on this machine and hands over to the `airlink` command inside, which also does updates.
# It asks what to install. Options answer the questions in advance, see --help. Running it again repairs an installation and never removes data.
set -Eeuo pipefail

RELEASE_KEY="${AIRLINK_RELEASE_KEY:-@RELEASE_KEY@}"
RELEASES="${AIRLINK_RELEASES:-@RELEASES@}"
# Filled in by panels with a self-signed certificate. The command they show pins the hash of this file.
PANEL_CA='@PANEL_CA@'
ROOT=/opt/airlink
# Read directly from the repository, the script has no release filled in. Then it uses the official one.
[[ $RELEASE_KEY != @* ]] || RELEASE_KEY=y4QzLGylBHmVCD2djHb7aOwlKkoxR74NmnTYCFlHsuM
[[ $RELEASES != @* ]] || RELEASES=https://github.com/airlinklabs/panel/releases/download
# The panel, the installer and the `airlink` command are in one repository, the daemon is in another.
REPOSITORY=${AIRLINK_REPOSITORY:-https://github.com/airlinklabs/panel.git}
DAEMON_REPOSITORY=${AIRLINK_DAEMON_REPOSITORY:-https://github.com/airlinklabs/daemon.git}

if [[ -t 1 ]]; then B=$'\e[1m' G=$'\e[32m' Y=$'\e[33m' R=$'\e[31m' N=$'\e[0m'; else B='' G='' Y='' R='' N=''; fi
step() { printf '%s\n' "${B}→${N} $*"; }
ok() { printf '%s\n' "${G}✓${N} $*"; }
warn() { printf '%s\n' "${Y}!${N} $*" >&2; }
die() { printf '%s\n' "${R}✗${N} $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

usage() {
  cat <<'H'
Airlink installer

  sudo bash install.sh [options]

What to install
  (nothing)               asks; without a terminal: panel and daemon on this machine
  --all                   panel and daemon on this machine
  --panel-only            only the panel
  --daemon-only           only the daemon; needs --panel and --token from the panel
  --panel URL             address of the panel this node belongs to
  --token TOKEN           one-time token from "Connect a node"

Address of the panel
  --domain NAME           domain with an automatic certificate
  --email ADDRESS         for the first account and the certificate authority (optional)
  --acme-ca URL           another certificate authority that speaks ACME, for example your own
  --address IP            address to use without a domain, if the automatic choice is wrong
  --self-signed           never ask a certificate authority
  --tls-cert F --tls-key F  use your own certificate
  --behind-proxy          plain HTTP on 127.0.0.1 for your own reverse proxy; needs --domain
  --port N                HTTPS port, default 443
  --http-port N           HTTP port, default 80
  --internal-port N       port between proxy and panel, default 8080

Other
  --yes                   never ask, use the defaults
  --database-url URL      use this PostgreSQL database instead of a local one
  --direct NAME           domain of this node, so browsers connect to it directly (with --daemon-only)
  --sftp-port N           SFTP port of this node, default 2022
  --data DIR              folder for servers, default /var/lib/airlink
  --channel stable|beta   default stable
  --channel source        follow the newest code on GitHub, without waiting for releases
  --version X             install exactly this version
  --releases URL          where releases are downloaded from
  --skip-checks           continue on an unsupported system
H
}

# ── Release files ───────────────────────────────────────────────────────────
arch() { case "$(uname -m)" in x86_64 | amd64) echo amd64 ;; aarch64 | arm64) echo arm64 ;; *) die "This processor ($(uname -m)) is not supported. Airlink runs on x86_64 and ARM64." ;; esac; }
get() { curl -fsSL --proto '=https,http' --retry 3 --retry-delay 2 --connect-timeout 15 "$1" -o "$2" || die "Download failed: $1"; }
# verify FILE SIGNATURE: the signature is base64 text made with the Ed25519 release key.
verify() {
  local d raw
  [[ -n $RELEASE_KEY && $RELEASE_KEY != @* ]] || die "This installer does not contain a release key, so downloads cannot be checked."
  d=$(mktemp -d)
  raw=$(tr '_-' '/+' <<<"$RELEASE_KEY" | tr -d '=\n')=
  { printf '302a300506032b6570032100' | sed 's/../\\x&/g' | xargs -0 printf '%b'; base64 -d <<<"$raw"; } >"$d/key.der"
  base64 -d <"$2" >"$d/sig" 2>/dev/null || true
  if ! openssl pkeyutl -verify -pubin -keyform DER -inkey "$d/key.der" -rawin -in "$1" -sigfile "$d/sig" >/dev/null 2>&1; then rm -rf "$d"; die "The signature of $(basename "$1") is wrong. Nothing was installed."; fi
  rm -rf "$d"
}
valid_version() { [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; }
# latest CHANNEL: prints the newest version of a channel.
latest() {
  local t v
  t=$(mktemp -d)
  get "$RELEASES/channels/$1.json" "$t/c.json"; get "$RELEASES/channels/$1.json.sig" "$t/c.sig"
  verify "$t/c.json" "$t/c.sig"
  v=$(jq -r .version "$t/c.json"); rm -rf "$t"
  valid_version "$v" || die "The release information is damaged."
  echo "$v"
}
# fetch COMPONENT VERSION: brings a checked version to /opt/airlink/COMPONENT/VERSION.
# The signed list of a release names one commit of each repository, and this machine builds them. Test releases hold finished files.
fetch() {
  local c=$1 v=$2 dir="$ROOT/$1/$2" t file commit daemon
  [[ -f $dir/.complete ]] && return 0
  if from_source "$v"; then build "$c" "$v"; return; fi
  mkdir -p "$ROOT/$c"
  t=$(mktemp -d "$ROOT/$c/.new-XXXXXX")
  file="airlink-$c-$v-linux-$(arch).tar.gz"
  get "$RELEASES/v$v/SHA256SUMS" "$t/SHA256SUMS"; get "$RELEASES/v$v/SHA256SUMS.sig" "$t/SHA256SUMS.sig"
  verify "$t/SHA256SUMS" "$t/SHA256SUMS.sig"
  # The list names its version, so an old list cannot be passed off as a new one.
  grep -qx "# airlink $v" "$t/SHA256SUMS" || die "The release files belong to another version."
  if ! grep -q "  $file\$" "$t/SHA256SUMS"; then
    commit=$(sed -n 's/^# commit \([0-9a-f]\{40\}\)$/\1/p' "$t/SHA256SUMS"); daemon=$(sed -n 's/^# daemon \([0-9a-f]\{40\}\)$/\1/p' "$t/SHA256SUMS"); rm -rf "$t"
    [[ -n $commit && -n $daemon ]] || die "Version $v has no $c for this processor."
    build "$c" "$v" "$commit" "$daemon"; return
  fi
  get "$RELEASES/v$v/$file" "$t/$file"
  (cd "$t" && grep "  $file\$" SHA256SUMS | sha256sum -c --quiet -) || { rm -rf "$t"; die "$file is damaged. Try again."; }
  mkdir "$t/x"
  tar -xzf "$t/$file" -C "$t/x" --no-same-owner
  touch "$t/x/.complete"
  chmod 755 "$t/x"
  rm -rf "$dir"
  mv "$t/x" "$dir"
  rm -rf "$t"
}

# ── Source code ─────────────────────────────────────────────────────────────
# Versions built here end with the commit, for example 3.0.0-beta.1.121.g0a1b2c3d4. They count up with every commit, so they sort like releases.
# Panel and daemon each count the commits of their own repository.
from_source() { [[ $1 =~ \.g[0-9a-f]{9}$ ]]; }
# The code and its tools belong to an account of their own, so build scripts of libraries never run as root.
builder() { (cd "$ROOT/source" && runuser -u airlink-build -- env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME="$ROOT/source" LANG=C.UTF-8 ${HTTPS_PROXY:+HTTPS_PROXY="$HTTPS_PROXY"} ${SSL_CERT_FILE:+SSL_CERT_FILE="$SSL_CERT_FILE"} ${NODE_EXTRA_CA_CERTS:+NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS"} AIRLINK_TOOLS="$ROOT/source/tools" "$@"); }
# code REPOSITORY ARGS: runs git in the code of the panel (code) or of the daemon (daemon).
code() { local r=$1; shift; builder git -C "$ROOT/source/$r" "$@"; }
checkout() { # checkout REPOSITORY ADDRESS: brings the newest code of one repository
  [[ -d $ROOT/source/$1/.git ]] || { rm -rf "$ROOT/source/${1:?}"; builder git clone -q --filter=blob:none --no-checkout "$2" "$ROOT/source/$1" || die "The code could not be downloaded."; }
  code "$1" remote set-url origin "$2"
  code "$1" fetch -q --tags --force origin "+refs/heads/main:refs/remotes/origin/main" || die "The code could not be downloaded."
  code "$1" checkout -q --force --detach origin/main
}
# get_code: brings the newest code and sets SOURCE_VERSION and SOURCE_DAEMON.
get_code() {
  need_packages git xz-utils libatomic1
  id airlink-build >/dev/null 2>&1 || useradd --system --user-group --home-dir "$ROOT/source" --no-create-home --shell /usr/sbin/nologin airlink-build
  install -d -m 755 "$ROOT"; install -d -m 755 -o airlink-build -g airlink-build "$ROOT/source"
  step "Getting the newest code"
  checkout code "$REPOSITORY"
  checkout daemon "$DAEMON_REPOSITORY"
  SOURCE_VERSION=$(source_version code HEAD) SOURCE_DAEMON=$(source_version daemon HEAD)
}
source_version() { # source_version REPOSITORY COMMIT
  local base; base=$(code "$1" show "$2:CHANGELOG.md" | sed -n 's/^## \[\([0-9][^]]*\)\].*/\1/p' | head -1)
  # After a finished release the count goes on towards the next one.
  [[ $base == *-* ]] || base="${base%.*}.$((${base##*.} + 1))-dev"
  valid_version "$base" || die "The code does not say which version it is."
  echo "$base.$(code "$1" rev-list --count "$2").g$(code "$1" rev-parse "$2" | cut -c1-9)"
}
build() { # build COMPONENT VERSION [PANEL-COMMIT DAEMON-COMMIT]: a release says which commits it is made of, other versions contain their own
  local c=$1 v=$2 out="$ROOT/source/out-$1" dir="$ROOT/$1/$2" commit=${3:-origin/main} from=${4:-origin/main} daemon=$2 repo=code r
  [[ -n ${SOURCE_VERSION:-} ]] || get_code
  if [[ -n ${3:-} ]]; then
    code code cat-file -e "$commit^{commit}" 2>/dev/null && code daemon cat-file -e "$from^{commit}" 2>/dev/null || die "The code of version $v could not be found."
  else
    [[ $c == panel ]] || repo=daemon
    r=${v##*.g}
    # Without a signature, only code that is part of the main branch is ever built.
    code "$repo" merge-base --is-ancestor "$r" origin/main 2>/dev/null && [[ $(source_version "$repo" "$r") == "$v" ]] || die "The code has no version $v."
    if [[ $c == panel ]]; then commit=$r; else from=$r; fi
    daemon=$SOURCE_DAEMON
  fi
  code code checkout -q --force --detach "$commit"
  code daemon checkout -q --force --detach "$from"
  [[ $c != daemon ]] || need_packages build-essential pkg-config
  step "Building $c $v on this machine"
  builder env AIRLINK_DAEMON="$ROOT/source/daemon" DAEMON_VERSION="$daemon" bash "$ROOT/source/code/deploy/build.sh" "$c" "$v" "$out" || die "The $c could not be built, so nothing was changed."
  code code checkout -q --force --detach origin/main
  code daemon checkout -q --force --detach origin/main
  rm -rf "$dir"; mkdir -p "$ROOT/$c"
  cp -r --no-preserve=ownership "$out" "$dir"
  rm -rf "$out"; touch "$dir/.complete"
}

# ── Questions ───────────────────────────────────────────────────────────────
valid_name() { [[ ${#1} -le 253 && $1 =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$ ]]; }
valid_email() { [[ ${#1} -le 254 && $1 =~ ^[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}$ ]]; }
is_private() { [[ $1 =~ ^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.|f[cd]|fe80|::1) ]]; }
kept() { sed -n "s/^$1=//p" /etc/airlink/install.env 2>/dev/null | tail -1 || true; }
tell() { printf '%s\n' "$*" >&3; }
# ask TEXT DEFAULT: the script itself may come from a pipe, so answers are read from the terminal.
ask() {
  printf '%s' "  ${B}$1${N}${2:+ [$2]}: " >&3
  IFS= read -r REPLY <&3 || die "There was no answer. Nothing was installed."
  REPLY=${REPLY//[[:space:]]/}; REPLY=${REPLY:-${2:-}}
}
# points_here NAME: does the domain lead to this machine? Says what is wrong if not.
points_here() {
  local to own a
  to=$(getent ahosts "$1" 2>/dev/null | awk '{print $1}' | sort -u | xargs) || true
  own=" $(hostname -I 2>/dev/null || true) "
  [[ -n $to ]] || { tell "  ${Y}!${N} $1 does not point to any address yet. Create an A record for it at your domain provider."; return 1; }
  for a in $to; do [[ $own != *" $a "* ]] || { tell "  ${G}✓${N} $1 points to this machine ($a)"; return 0; }; done
  a=$(awk '{print $1}' <<<"$own")
  if is_private "$a"; then tell "  $1 points to $to. This machine is behind a router or a cloud network, so make sure that this is its public address."; return 0; fi
  tell "  ${Y}!${N} $1 points to $to, but this machine has ${a:-no address}."; return 1
}
ask_domain() { # ask_domain REQUIRED: sets DOMAIN_ANSWER
  local name='' d
  tell ''; tell "  The panel needs an address. Use a domain that points to this machine${IP:+ ($IP)}, for example panel.example.com."
  [[ -n $1 ]] || tell "  Without a domain just press Enter. The panel then uses the IP address."
  while :; do
    if [[ -z $name ]]; then
      ask Domain
      [[ -n $REPLY || -n $1 ]] || { DOMAIN_ANSWER=''; return 0; }
      d=${REPLY,,}; d=${d#http*://}; name=${d%%/*}
    fi
    if ! valid_name "$name"; then tell "  ${Y}!${N} That is not a domain name."; name=''; continue; fi
    ! points_here "$name" || break
    ask "Enter checks again, c continues anyway, or type another domain"
    case $REPLY in '') ;; c | C) break ;; *) d=${REPLY,,}; d=${d#http*://}; name=${d%%/*} ;; esac
  done
  DOMAIN_ANSWER=$name
}
# questions PARTS-GIVEN: asks what the options did not say. Sets PARTS and adds options to ARGS.
questions() {
  local given=$1 opts=" ${ARGS[*]:-} " asked='' n
  local IP; IP=$(ip -o route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([^ ]*\).*/\1/p') || true
  tell ''; tell "${B}Airlink${N}"
  if [[ -z $given ]]; then
    asked=1
    tell ''; tell "  What do you want to install on this machine?"; tell ''
    tell "  1) Everything    panel and servers on this machine"
    tell "  2) Only panel    the website; servers run on other machines"
    tell "  3) Only daemon   runs servers for a panel that you already have"; tell ''
    case $PARTS in panel) n=2 ;; daemon) n=3 ;; *) n=1 ;; esac
    while :; do ask "Your choice" "$n"; case $REPLY in 1) PARTS=both ;; 2) PARTS=panel ;; 3) PARTS=daemon ;; *) tell "  Type 1, 2 or 3."; continue ;; esac; break; done
  fi
  if [[ $PARTS == daemon ]]; then
    if [[ ! -f /etc/airlink/daemon.toml && ( $opts != *" --panel "* || $opts != *" --token "* ) ]]; then
      asked=1
      tell ''; tell "  Open your panel and choose Nodes, then Connect a node. It shows a command that does all of this for you."
      tell "  You can also copy the address and the token from that command. A panel with a self-signed certificate needs the command."
      if [[ $opts != *" --panel "* ]]; then while :; do ask "Address of the panel"; REPLY=${REPLY%/}; [[ $REPLY == http*://* ]] || REPLY=https://$REPLY; [[ $REPLY =~ ^https?://[A-Za-z0-9.:[-]+\]?(:[0-9]+)?$ ]] && break; tell "  That is not an address. It looks like https://panel.example.com"; done; ARGS+=(--panel "$REPLY"); fi
      if [[ $opts != *" --token "* ]]; then while :; do ask "Token"; [[ -z $REPLY ]] || break; done; ARGS+=(--token "$REPLY"); fi
    fi
  elif [[ -z $(kept URL_SAVED) ]]; then
    if [[ $opts != *" --domain "* && $opts != *" --address "* && $opts != *" --self-signed "* ]]; then
      asked=1
      [[ $opts == *" --behind-proxy "* || $opts == *" --tls-cert "* ]] && n=1 || n=''
      ask_domain "$n"
      [[ -z $DOMAIN_ANSWER ]] || ARGS+=(--domain "$DOMAIN_ANSWER")
    fi
    if [[ $opts != *" --email "* ]]; then
      asked=1
      tell ''; tell "  Your email address is for your account and for messages about the certificate. Enter skips it."
      while :; do ask Email; [[ -n $REPLY ]] || break; valid_email "$REPLY" && { ARGS+=(--email "$REPLY"); break; }; tell "  ${Y}!${N} That is not an email address."; done
    fi
  fi
  tell ''
  [[ -n $asked ]] || return 0
  ask "Everything else is automatic. Start? (y/n)" y
  [[ $REPLY == [yY]* ]] || { tell "  Nothing was installed."; exit 0; }
  tell ''
}

# ── Start ───────────────────────────────────────────────────────────────────
need_packages() {
  local missing=() p
  for p in "$@"; do dpkg -s "$p" 2>/dev/null | grep -q '^Status: install ok installed' || missing+=("$p"); done
  ((${#missing[@]})) || return 0
  step "Installing ${missing[*]}"
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
  apt-get -o DPkg::Lock::Timeout=300 update -qq || die "The package lists could not be updated. Check the network and /etc/apt."
  apt-get -o DPkg::Lock::Timeout=300 install -y -qq --no-install-recommends "${missing[@]}" >/tmp/airlink-apt.log 2>&1 || { tail -20 /tmp/airlink-apt.log >&2; die "Packages could not be installed."; }
}
main() {
  local channel=stable version='' first=panel skip='' yes='' given='' virt a
  ARGS=(); PARTS=$(kept PARTS); PARTS=${PARTS:-both}
  while (($#)); do
    a=$1; shift
    case $a in
      --all) PARTS=both given=1; continue ;;
      --yes | -y) yes=1; continue ;;
      --daemon-only | --daemon) PARTS=daemon given=1; continue ;;
      --panel-only) PARTS=panel given=1; continue ;;
    esac
    ARGS+=("$a")
    case $a in
      --help | -h) usage; exit 0 ;;
      --skip-checks) skip=1 ;;
      --self-signed | --behind-proxy) ;;
      --channel | --version | --releases | --panel | --token | --domain | --email | --acme-ca | --address | --tls-cert | --tls-key | --port | --http-port | --internal-port | --database-url | --direct | --sftp-port | --data)
        [[ -n ${1:-} ]] || die "$a needs a value."
        case $a in --channel) channel=$1 ;; --version) version=$1 ;; --releases) RELEASES=$1 ;; --email) valid_email "$1" || die "$1 is not an email address." ;; esac
        ARGS+=("$1"); shift ;;
      *) die "Unknown option $a. Use --help to see all options." ;;
    esac
  done
  [[ $channel == stable || $channel == beta || $channel == source ]] || die "--channel is stable, beta or source."
  RELEASES=${RELEASES%/}
  [[ $RELEASES != @* ]] || die "Use --releases to say where Airlink is downloaded from."
  [[ $EUID == 0 ]] || die "Run this as root, for example with sudo."
  arch >/dev/null
  local id='' ver='' name=''
  # shellcheck disable=SC1091
  [[ -r /etc/os-release ]] && { id=$(. /etc/os-release && echo "$ID"); ver=$(. /etc/os-release && echo "${VERSION_ID:-}"); name=$(. /etc/os-release && echo "$PRETTY_NAME"); }
  case "$id $ver" in
    'ubuntu 24.04' | 'ubuntu 26.04' | 'debian 12' | 'debian 13') ;;
    *) [[ -n $skip ]] || die "${name:-This system} is not supported. Airlink runs on Ubuntu 24.04 and 26.04 and Debian 12 and 13. To try it anyway, add --skip-checks." ;;
  esac
  [[ -d /run/systemd/system ]] || die "systemd is not running on this machine. Use the Docker Compose files instead."
  # What is there already is updated, with a backup and a way back.
  if [[ $channel == source && ( -L $ROOT/panel/current || -L $ROOT/daemon/current ) ]]; then
    need_packages ca-certificates curl openssl jq tar
    get_code
    AIRLINK_RELEASES=$RELEASES AIRLINK_RELEASE_KEY=$RELEASE_KEY exec bash "$ROOT/source/code/deploy/airlink" update --channel source
  fi
  if [[ -z $yes ]] && { exec 3<>/dev/tty; } 2>/dev/null; then questions "$given"; exec 3>&-; fi
  [[ $PARTS != daemon ]] || first=daemon
  virt=$(systemd-detect-virt -c 2>/dev/null || true)
  [[ $PARTS == panel || -n $skip || -z $virt || $virt == none ]] || die "This machine is a $virt container. Servers need a real or virtual machine. Use --panel-only here, or --skip-checks to try it."
  local free; free=$(df -Pm /opt 2>/dev/null | awk 'NR==2{print $4}')
  ((${free:-99999} > 6144)) || die "Only $free MB are free in /opt. Building Airlink here needs 6 GB."
  need_packages ca-certificates curl openssl jq tar

  # Before the first stable release there are only beta versions.
  if [[ -z $version && " ${ARGS[*]:-} " != *" --channel "* && ! -L $ROOT/$first/current ]] && [[ $(curl -sL --retry 3 -o /dev/null -w '%{http_code}' "$RELEASES/channels/stable.json") == 404 ]]; then
    channel=beta; ARGS+=(--channel beta); warn "There is no stable version yet, so this installs the newest beta."
  fi
  if [[ -z $version ]]; then
    # Running the installer again keeps the version. Updates are a decision of their own.
    if [[ $channel == source ]]; then
      get_code; version=$SOURCE_VERSION; [[ $first == panel ]] || version=$SOURCE_DAEMON
    elif [[ -L $ROOT/$first/current ]]; then version=$(basename "$(readlink "$ROOT/$first/current")"); else version=$(latest "$channel"); fi
  fi
  valid_version "$version" || die "$version is not a version."
  from_source "$version" || step "Getting Airlink $version"
  fetch "$first" "$version"
  export RELEASE_KEY RELEASES
  [[ $PANEL_CA == @* ]] && PANEL_CA=''
  AIRLINK_PANEL_CA=$PANEL_CA AIRLINK_VERSION=$version AIRLINK_RELEASES=$RELEASES AIRLINK_RELEASE_KEY=$RELEASE_KEY exec bash "$ROOT/$first/$version/airlink" setup "--parts=$PARTS" "${ARGS[@]}"
}
# The `airlink` command reads this file for the functions above.
[[ -n ${AIRLINK_LIBRARY:-} ]] || main "$@"

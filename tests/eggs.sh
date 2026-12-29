#!/usr/bin/env bash
# Imports and exports real eggs from public collections, at fixed commits. They are only downloaded, never copied into this repository.
#   tests/eggs.sh [FOLDER]   keeps the downloads in FOLDER for the next run
set -euo pipefail
cd "$(dirname "$0")/.."
dir=${1:-$(mktemp -d)}
[[ -n ${1:-} ]] || trap 'rm -rf -- "$dir"' EXIT
pids=()
fetch() { # OWNER/REPOSITORY COMMIT
  local to=$dir/${1/\//_}
  [[ $(git -C "$to" rev-parse HEAD 2>/dev/null) != "$2" ]] || return 0
  mkdir -p "$to"
  git -C "$to" init -q
  git -C "$to" fetch -q --depth 1 "https://github.com/$1" "$2"
  git -C "$to" checkout -q FETCH_HEAD
}
fetch pelican-eggs/eggs fcfd5a3549769ade15127a7577d6d3c397e83b05 & pids+=($!)
fetch pelican-eggs/games-standalone a1f775ac331787b7ad981086e5aa6fdc3f820806 & pids+=($!)
fetch pelican-eggs/games-steamcmd 3cb272c0037b1f8b0ac38998998719a155e500fa & pids+=($!)
fetch pelican-eggs/generic eec3d4b153ccb8b901905b486f29d4d199154f5b & pids+=($!)
fetch pelican-eggs/minecraft 47a5176e3cd6c32655142135ed4e234d2a36a1fc & pids+=($!)
fetch pelican-eggs/software 9bbbe47b12b269ba8fa9af2a1ce37ea667818ebd & pids+=($!)
fetch pelican-eggs/voice b25c93abbacbfc8162a4035d2944995d47288444 & pids+=($!)
fetch pterodactyl/game-eggs cac6e2bcf7dc9da64a72ce9b767a07284f7002fa & pids+=($!)
for p in "${pids[@]}"; do wait "$p"; done
AIRLINK_EGG_CORPUS=$(realpath "$dir") pnpm --filter @airlink/api exec vitest run test/corpus.test.ts

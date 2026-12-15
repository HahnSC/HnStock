#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" == "Darwin" && -z "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  identity="$(security find-identity -v -p codesigning 2>/dev/null \
    | sed -nE 's/^[[:space:]]*[0-9]+\)[[:space:]]+([A-Fa-f0-9]{40})[[:space:]]+".*/\1/p' \
    | head -n 1 || true)"
  if [[ -n "$identity" ]]; then
    echo "Using macOS codesigning identity: $identity"
    export APPLE_SIGNING_IDENTITY="$identity"
  else
    echo "No macOS codesigning identity found; falling back to ad-hoc signing" >&2
  fi
fi

exec tauri build "$@"

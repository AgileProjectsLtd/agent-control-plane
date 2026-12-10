#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Installs Agent Control Plane into YOUR OWN AWS account from this checkout, or upgrades it.
#
#   ./install.sh --admin-email you@your-organisation.example      install (or update) it
#   ./install.sh upgrade                                          deploy a newer checkout, keeping your choices
#   ./install.sh uninstall                                        remove it (your data is kept unless you say otherwise)
#   ./install.sh status | admin --email <address> | help
#
# It needs Node.js 22.13 or newer and an AWS sign-in (AWS CloudShell has one already). It fetches this project's
# own dependencies from the npm registry, then runs "pnpm ac <command>" (see docs/install.md). Nothing is sent to
# the maintainers.
set -euo pipefail
cd "$(dirname "$0")"

have() { command -v "$1" >/dev/null 2>&1; }

if ! have node; then
  echo "Node.js 22.13 or newer is needed and was not found. Get it from https://nodejs.org/en/download and run this again." >&2
  exit 1
fi
if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)'; then
  echo "Node.js 22.13 or newer is needed (found $(node --version)). Get it from https://nodejs.org/en/download and run this again." >&2
  exit 1
fi

# The project uses the pnpm package manager, at the version package.json pins. If it is not installed, use the
# copy that comes with Node.js (corepack) or fetch it with npx, through a small wrapper in .acp/bin (not committed).
# corepack is tried before it is trusted: newer versions of Node.js no longer include it, and an upgrade can
# leave a "corepack" command behind that no longer runs.
if ! have pnpm; then
  version="$(node -p 'require("./package.json").packageManager.split("@")[1]')"
  mkdir -p .acp/bin
  if have corepack && COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm --version >/dev/null 2>&1; then
    printf '#!/bin/sh\nCOREPACK_ENABLE_DOWNLOAD_PROMPT=0 exec corepack pnpm "$@"\n' > .acp/bin/pnpm
  elif have npx; then
    printf '#!/bin/sh\nexec npx --yes pnpm@%s "$@"\n' "$version" > .acp/bin/pnpm
  else
    echo "The pnpm package manager is needed and could not be found or fetched. Install it with: npm install -g pnpm@$version" >&2
    exit 1
  fi
  chmod +x .acp/bin/pnpm
  PATH="$PWD/.acp/bin:$PATH"
  export PATH
fi

# The dependencies and the build need about 1 GB of disk. AWS CloudShell's home folder holds 1 GB in all.
free_kb="$(df -Pk . 2>/dev/null | awk 'NR==2 {print $4}')"
if [ ! -d node_modules ] && [ -n "$free_kb" ] && [ "$free_kb" -lt 1048576 ]; then
  echo "Warning: less than 1 GB of disk is free here ($((free_kb / 1024)) MB). Fetching the dependencies and building may not fit." >&2
fi

# A first argument that is not an option is the command; otherwise this installs.
command="install"
case "${1:-}" in
  install | upgrade | uninstall | admin | status | help) command="$1"; shift ;;
esac

if [ "$command" != "help" ]; then
  echo "Fetching this project's dependencies (the first time takes a few minutes)…"
  pnpm install --frozen-lockfile
fi
exec pnpm ac "$command" "$@"

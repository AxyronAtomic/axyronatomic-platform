#!/usr/bin/env sh
set -eu
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
INSTALL_DIR="${AXYRON_COMPUTE_INSTALL_DIR:-$HOME/.local/lib/axyron-compute-node-agent}"
command -v node >/dev/null 2>&1 || { echo 'Node.js 20+ required' >&2; exit 1; }
NODE_MAJOR=$(node -p 'Number(process.versions.node.split(".")[0])')
[ "$NODE_MAJOR" -ge 20 ] || { echo "Node.js 20+ required; found $(node --version)" >&2; exit 1; }
[ -f "$SCRIPT_DIR/package.json" ] && [ -d "$SCRIPT_DIR/src" ] || { echo 'Run from extracted agent directory' >&2; exit 1; }
mkdir -p "$INSTALL_DIR/src"
cp "$SCRIPT_DIR/package.json" "$INSTALL_DIR/package.json"
cp "$SCRIPT_DIR/src/"*.mjs "$INSTALL_DIR/src/"
chmod 700 "$INSTALL_DIR" "$INSTALL_DIR/src"
chmod 600 "$INSTALL_DIR/package.json" "$INSTALL_DIR/src/"*.mjs
printf '\nInstalled at: %s\n' "$INSTALL_DIR"
printf 'Profile: node "%s/src/cli.mjs" profile\n' "$INSTALL_DIR"
printf 'Status:  node "%s/src/cli.mjs" status\n' "$INSTALL_DIR"
printf 'No service or remote connection was enabled.\n'

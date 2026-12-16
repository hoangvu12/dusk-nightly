#!/bin/sh
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
[ -n "${E2B_API_KEY:-}" ] || { echo "E2B_API_KEY is not set" >&2; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp "$here/template.mjs" "$work/"
cd "$work"
npm init -y >/dev/null
npm install --silent --no-audit --no-fund e2b@^2.3.0
node template.mjs

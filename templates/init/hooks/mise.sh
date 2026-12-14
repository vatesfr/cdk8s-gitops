#!/usr/bin/env bash
# {{purpose}}. Enabled by `mise dependances`.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

if ! command -v mise >/dev/null 2>&1; then
  echo "{{name}}: mise not found, see README.md (Quickstart)" >&2
  exit 1
fi

exec mise run --quiet pre-commit

#!/usr/bin/env bash
# {{purpose}}. Enabled by `git config core.hooksPath .githooks`.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
cd {{projectDir}}
exec npx --no-install cdk8s-gitops secrets check --staged

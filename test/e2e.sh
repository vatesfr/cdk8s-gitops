#!/usr/bin/env bash
# The Getting started (docs/getting-started.md), end to end, with the package of this checkout
# as npm packs it: init a GitHub project, its checks; then an app from a Helm chart (podinfo,
# which has the Pods of `helm test`), a secret encrypted with sops, a commit through the
# pre-commit hook. It needs mise and the network (npm, the chart, the registries of
# check-images). The job e2e of the CI; locally: `mise run e2e` (the project is kept on failure).
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
step() { echo; echo "=== $*"; }
trap 'echo; echo "FAILED, the project is in $work/demo" >&2' ERR

step "npm pack"
(cd "$root" && npm pack --pack-destination "$work" --silent)
tarball=$(ls "$work"/vates-cdk8s-gitops-*.tgz)

step "A throwaway age key, the recipient of .sops.yaml"
(cd "$root" && mise exec -- age-keygen -pq -o "$work/age-key.txt" 2>/dev/null)
export SOPS_AGE_KEY_FILE="$work/age-key.txt"
recipient=$(grep -o 'age1pq1[0-9a-z]*' "$work/age-key.txt" | head -n 1)

step "init"
mkdir "$work/demo" && cd "$work/demo"
git init -q -b main
git remote add origin https://github.com/example/demo.git
git config user.name e2e && git config user.email e2e@example.com
node "$root/lib/cli.js" init --age-recipient "$recipient" \
  --bot demo-bot --bot-email demo-bot@users.noreply.github.com
# the package of this checkout, not the one of npmjs.com
node -e '
  const fs = require("fs");
  const file = "cdk8s/package.json";
  const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
  pkg.dependencies["@vates/cdk8s-gitops"] = `file:${process.argv[1]}`;
  fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
' "$tarball"

step "The steps init prints"
mise trust --quiet && mise install
mise dependances
mise run import
mise synth
git add -A
mise ci
# the mise.toml of init is what upgrade writes
mise run upgrade --check
git commit -qm "feat: the project"

step "An app from a Helm chart"
perl -0pi -e 's|^helmCharts: \[\]$|helmCharts:\n  - repo: oci://ghcr.io/stefanprodan/charts\n    name: podinfo\n    revision: 6.17.0|m' cdk8s/charts.yaml
mise regenerate
mise new podinfo
# the values a user writes: the security contexts of the Pod Security level restricted
cp "$root/test/fixtures/e2e/podinfo.ts" cdk8s/src/charts/podinfo.ts
mise synth
git add -A
mise ci
git commit -qm "feat(podinfo): the app"

step "Secrets, encrypted with sops"
# the copy of an example, and a new one in the namespace of an app (compiled by mise sops)
mise secret-new canary
mise secret-new docker-registry podinfo
mise sops
git add -A
mise ci
git commit -qm "feat(secrets): the canary and podinfo"

step "A second synth changes nothing"
mise synth
git status --porcelain | tee "$work/changes"
test ! -s "$work/changes"

trap - ERR
rm -rf "$work"
echo; echo "e2e OK"

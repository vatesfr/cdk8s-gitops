#!/usr/bin/env bash
# The training, played from start to end: the commands of the modules in their order, the
# outputs and errors they quote checked, and the cluster checked after each deployment (the
# Kustomizations Ready at the commit pushed, the pods, the pages served).
#
#   run.sh                the cluster of 00-prerequisites.md: cluster/up.sh first
#   run.sh --no-cluster   the workstation only: pushed to a bare repository, nothing deployed
#
# Needs the tools of 00-prerequisites.md (mise, node, kind, flux, kubectl, age). Works in
# $TRAINING_DIR (default ~/training, emptied first), with the age key of ~/.config/sops/age/
# (created if missing). The version of the package: $CDK8S_GITOPS_VERSION (default the one of
# module 2).
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
cluster=true
[[ ${1:-} == --no-cluster ]] && cluster=false
version=${CDK8S_GITOPS_VERSION:-$(grep -o '@vates/cdk8s-gitops@[0-9.]*' "$here/02-repository.md" | cut -d@ -f3)}
training=${TRAINING_DIR:-$HOME/training}
demo=$training/demo

# ---------------------------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------------------------
module() { printf '\n\033[1;34m##### %s\033[0m\n' "$*"; }
step() { printf '\033[1m=== %s\033[0m\n' "$*"; }
fail() {
  printf '\033[1;31mFAIL: %s\033[0m\n' "$*" >&2
  exit 1
}
# runs a command, its output in $out: must succeed (ok) or fail (ko)
ok() {
  step "$*"
  out=$("$@" 2>&1) || {
    printf '%s\n' "$out"
    fail "$* failed"
  }
}
ko() {
  step "$* (must fail)"
  if out=$("$@" 2>&1); then
    printf '%s\n' "$out"
    fail "$* passed, a failure was expected"
  fi
}
# the output of the last command contains each line, as the modules quote it
has() {
  local line
  for line in "$@"; do
    grep -qF -- "$line" <<<"$out" || {
      printf '%s\n' "$out"
      fail "not in the output: $line"
    }
  done
}
# the file contains (or not) each string
contains() {
  local file=$1 s
  shift
  for s in "$@"; do grep -qF -- "$s" "$file" || fail "$file does not contain: $s"; done
}
# replaces `old` by `new` in `file`, `old` found exactly once: an edit of the modules
replace() {
  python3 - "$@" <<'EOF'
import sys
file, old, new = sys.argv[1:4]
s = open(file).read()
n = s.count(old)
if n != 1:
    sys.exit(f"{file}: {old!r} found {n} times, 1 expected")
open(file, "w").write(s.replace(old, new))
EOF
}

# the cluster: every Kustomization given applied at the commit pushed, and Ready
deployed() {
  $cluster || return 0
  local sha k i
  sha=$(git rev-parse HEAD)
  ok flux reconcile source git fluxcd-config
  for k in "$@"; do
    step "Kustomization $k at $sha"
    for i in $(seq 120); do
      kubectl -n flux-system get kustomization "$k" >/dev/null 2>&1 && break
      sleep 5
    done
    kubectl -n flux-system wait kustomization "$k" --timeout=15m \
      --for=jsonpath='{.status.lastAppliedRevision}'="main@sha1:$sha" >/dev/null ||
      { flux get kustomizations; fail "$k not applied at $sha"; }
    kubectl -n flux-system wait kustomization "$k" --timeout=10m --for=condition=Ready >/dev/null ||
      { flux get kustomizations; fail "$k not Ready"; }
  done
}
# the page served by a Service, through a port-forward
served() {
  $cluster || return 0
  # a local port above 1024 (not privileged), one per Service port
  local ns=$1 svc=$2 port=$3 text=$4 local=$((20000 + $3)) log pid i
  log=$(mktemp)
  kubectl -n "$ns" rollout status deployment "$svc" --timeout=5m
  kubectl -n "$ns" port-forward "svc/$svc" "$local:$port" >"$log" 2>&1 &
  pid=$!
  for i in $(seq 30); do
    out=$(curl -s "localhost:$local" || true)
    grep -qF -- "$text" <<<"$out" && break
    sleep 2
  done
  kill $pid 2>/dev/null || true
  wait $pid 2>/dev/null || true
  grep -qF -- "$text" <<<"$out" || {
    printf '%s\n' "$out"
    cat "$log"
    fail "$ns/$svc does not serve: $text"
  }
}
commit_push() {
  ok git add -A
  ok git commit -m "$1"
  ok git push
}

# ---------------------------------------------------------------------------------------------
module "0. Prerequisites"
# ---------------------------------------------------------------------------------------------
for tool in mise node npx git age-keygen kubectl python3 curl; do
  command -v $tool >/dev/null || fail "$tool missing (00-prerequisites.md)"
done
if $cluster; then
  for tool in kind flux; do command -v $tool >/dev/null || fail "$tool missing"; done
  ok kubectl --context kind-training get nodes
  ok curl -s localhost:3000/api/healthz
  has pass
  ok flux --context kind-training check
  kubectl config use-context kind-training
fi
test -f ~/.config/sops/age/keys.txt || {
  mkdir -p ~/.config/sops/age
  age-keygen -pq -o ~/.config/sops/age/keys.txt
}
git config --global user.name >/dev/null || git config --global user.name "Training"
git config --global user.email >/dev/null || git config --global user.email "training@example.com"
echo "@vates/cdk8s-gitops $version, in $demo"

# ---------------------------------------------------------------------------------------------
module "2. The repository"
# ---------------------------------------------------------------------------------------------
rm -rf "$training"
mkdir -p "$demo"
cd "$demo"
git init -q -b main
if $cluster; then
  git remote add origin http://training:training@localhost:3000/training/demo.git
else
  git init -q --bare "$training/remote.git"
  git remote add origin "$training/remote.git"
fi

ok npx --yes "@vates/cdk8s-gitops@$version" init \
  --age-recipient "me=$(grep -o 'age1pq1[0-9a-z]*' ~/.config/sops/age/keys.txt | head -n 1)" \
  --k8s-version 1.37.0 \
  --git-url http://gitea-http.gitea.svc.cluster.local:3000/training/demo.git \
  --no-ci --no-renovate
has "Next steps:" "mise run import" "mise ci -- --skip check-images"

ok mise trust
ok mise install
ok mise dependances
ok mise run import
ok mise synth
has "../cdk8s-dist/prod/fluxcd-git/GitRepository.fluxcd-config.k8s.yaml" \
  "../cdk8s-dist/prod/fluxcd-git/Kustomization.fluxcd-config.k8s.yaml" \
  "../cdk8s-dist/prod/fluxcd-git/Kustomization.namespaces.k8s.yaml" \
  "../cdk8s-dist/prod/fluxcd-git/Kustomization.secrets.k8s.yaml" \
  "../cdk8s-dist/prod/namespaces/Namespace.flux-system.k8s.yaml"
contains cdk8s-dist/prod/fluxcd-git/GitRepository.fluxcd-config.k8s.yaml \
  "http://gitea-http.gitea.svc.cluster.local:3000/training/demo.git" git-credentials
contains cdk8s-dist/prod/fluxcd-git/Kustomization.secrets.k8s.yaml sops-age
contains cdk8s-dist/prod/namespaces/Namespace.flux-system.k8s.yaml \
  "pod-security.kubernetes.io/enforce: restricted"

ok git add -A
ok mise ci
has "Valid: 5, Invalid: 0, Errors: 0" "Secrets OK: nothing in clear" \
  "Namespaces OK: every namespaced object has one" "CI OK: 10 steps"
ok git commit -m "feat: the project"
ok git push -u origin main

# ---------------------------------------------------------------------------------------------
module "3. Flux"
# ---------------------------------------------------------------------------------------------
age-keygen -pq -o "$training/cluster.agekey" 2>/dev/null
cluster_key=$(grep -o 'age1pq1[0-9a-z]*' "$training/cluster.agekey" | head -n 1)
if $cluster; then
  ok kubectl -n flux-system create secret generic git-credentials \
    --from-literal=username=training --from-literal=password=training
  ok kubectl -n flux-system create secret generic sops-age \
    --from-file=age.agekey="$training/cluster.agekey"
fi
ok mise age-add --cluster prod "$cluster_key"
has "Added the key of the cluster prod in .sops.yaml (fluxcd_prod, the rule of cdk8s-secrets/prod/). Its private key: the Secret sops-age of flux-system (age.agekey), never committed"
contains .sops.yaml "  - &fluxcd_prod $cluster_key" "    age: [*me, *fluxcd_prod]" \
  "  - path_regex: cdk8s/secrets/.*\.sops\$
    age: [*me]"
ok mise secret-reencrypt
has "Every file is encrypted for the keys of .sops.yaml"
ok git commit -am "chore(sops): the key of the cluster"
ok git push

if $cluster; then
  ok kubectl apply -f cdk8s-dist/prod/fluxcd-git/
fi
deployed fluxcd-config namespaces secrets
if $cluster; then
  ok kubectl get namespace flux-system --show-labels
  has "pod-security.kubernetes.io/enforce=restricted"
fi

# ---------------------------------------------------------------------------------------------
module "4. An app in TypeScript"
# ---------------------------------------------------------------------------------------------
ok mise new hello
has 'No vendored chart "hello" (HELLO_CHART_DIR): plain Kubernetes resources' \
  "Created src/charts/hello.ts" "Added NAMESPACES.hello to src/config.ts" \
  "Added hello to APPS of src/main.ts"
contains cdk8s/src/main.ts '{ dir: "hello", name: "hello", build: (app, name) => new Hello(app, name) }'
ok mise synth
for f in hello/Deployment.hello hello/Service.hello namespaces/Namespace.hello \
  fluxcd-git/Kustomization.hello; do
  test -f "cdk8s-dist/prod/$f.k8s.yaml" || fail "cdk8s-dist/prod/$f.k8s.yaml not written"
done

hello=cdk8s/src/charts/hello.ts
ok git add -A
ok git commit -m "feat(hello): the app"
# each exercise starts from the commit
back() {
  ok git restore --staged --worktree .
  test -z "$(git status --porcelain)" || fail "not restored: $(git status --porcelain)"
}

step "a. A typo"
replace $hello "replicas: 1," "replica: 1,"
ko mise synth
has "error TS2561: Object literal may only specify known properties" \
  "'replica' does not exist in type 'DeploymentSpec'. Did you mean to write 'replicas'?"
back

step "b. A Pod Security violation"
replace $hello '                  capabilities: { drop: ["ALL"] }
' ""
replace $hello "allowPrivilegeEscalation: false," "allowPrivilegeEscalation: false"
ok mise synth
ok git add -A
ko mise ci
has 'hello/Deployment/hello (restricted): hello: capabilities drop != ALL' "ERROR: CI failed: test"
back

step "c. No synth"
replace $hello "replicas: 1," "replicas: 2,"
ok git add -A
ko mise ci
has "ERROR: ../cdk8s-dist is out of date: synth, then stage (git add) and commit the result."
back

step "d. A missing namespace"
replace $hello 'new k8s.KubeService(this, "service", {
      metadata: { name: id, namespace },' 'new k8s.KubeService(this, "service", {
      metadata: { name: id },'
ok mise synth
ok git add -A
ko mise ci
has "cdk8s-dist/prod/hello/Service.hello.k8s.yaml: Service hello has no metadata.namespace"
back

step "Deploy"
replace $hello "replicas: 1," "replicas: 2,"
ok mise synth
ok git add -A
ok mise ci
commit_push "feat(hello): two replicas"
deployed hello
served hello hello 80 "nginx"

# ---------------------------------------------------------------------------------------------
module "5. A Helm chart"
# ---------------------------------------------------------------------------------------------
replace cdk8s/charts.yaml "helmCharts: []" "helmCharts:
  - repo: oci://ghcr.io/stefanprodan/charts
    name: podinfo
    revision: 6.16.0"
ok mise regenerate
ok git status --short
has " M cdk8s/charts.yaml" " M cdk8s/src/config-vendor.ts" "?? cdk8s/src/imports/helm-values/" \
  "?? cdk8s/vendor/"
ok mise new podinfo
has "Created src/charts/podinfo.ts (Helm chart podinfo)"
ok mise synth
ok git add -A
ko mise ci
has 'podinfo/Deployment/podinfo (restricted): podinfo: allowPrivilegeEscalation != false' \
  'podinfo/Deployment/podinfo (restricted): podinfo: runAsNonRoot != true' \
  'podinfo/Deployment/podinfo (restricted): podinfo: seccompProfile not RuntimeDefault or Localhost' \
  'podinfo/Deployment/podinfo (restricted): podinfo: capabilities drop != ALL'

podinfo=cdk8s/src/charts/podinfo.ts
cat >$podinfo <<'EOF'
import { Construct } from "constructs";
import { Chart, DeepPartial, Helm } from "@vates/cdk8s-gitops";
import { NAMESPACES } from "../config";
import { PODINFO_CHART_DIR } from "../config-vendor";
import { PodinfoValues } from "../imports/helm-values/podinfo";
import { PodSecurityContext, SecurityContext } from "../imports/k8s";

// The security contexts of the chart, `{}` in its values.yaml (any key): replaced with the types
// of the Kubernetes API, that the chart copies into the pod
type Values = Omit<DeepPartial<PodinfoValues>, "podSecurityContext" | "securityContext"> & {
  podSecurityContext?: PodSecurityContext;
  securityContext?: SecurityContext;
};

export class Podinfo extends Chart {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    new Helm<Values>(this, "podinfo", {
      chart: PODINFO_CHART_DIR,
      releaseName: "podinfo",
      namespace: NAMESPACES.podinfo,
      values: {
        replicaCount: 2,
        ui: { message: "Hello from cdk8s-gitops", color: "#34577c" },
        // the Pod Security level restricted of its namespace
        podSecurityContext: {
          runAsNonRoot: true,
          // the image runs as a named user: a uid, for the kubelet to check it is not root
          runAsUser: 65534,
          seccompProfile: { type: "RuntimeDefault" }
        },
        securityContext: {
          allowPrivilegeEscalation: false,
          capabilities: { drop: ["ALL"] },
          readOnlyRootFilesystem: true
        }
      }
    });
  }
}
EOF
step "Try replicas instead of replicaCount"
replace $podinfo "replicaCount: 2," "replicas: 2,"
ko mise synth
has "error TS2353: Object literal may only specify known properties" \
  "'replicas' does not exist in type 'Values'."
replace $podinfo "replicas: 2," "replicaCount: 2,"

step "Try runAsNonRot instead of runAsNonRoot"
replace $podinfo "runAsNonRoot: true," "runAsNonRot: true,"
ko mise synth
has "podinfo.ts(28,11): error TS2561: Object literal may only specify known properties" \
  "'runAsNonRot' does not exist in type 'PodSecurityContext'. Did you mean to write 'runAsNonRoot'?"
replace $podinfo "runAsNonRot: true," "runAsNonRoot: true,"

ok mise synth
ok git add -A
ok mise ci
commit_push "feat(podinfo): the app"
deployed podinfo
served podinfo podinfo 9898 '"message": "Hello from cdk8s-gitops"'

# ---------------------------------------------------------------------------------------------
module "6. A secret"
# ---------------------------------------------------------------------------------------------
ok mise secret-new podinfo
has "Created src/secrets.example/podinfo.ts (commit it) and src/secrets/podinfo.ts: generic" \
  "Added SECRETS.podinfo to src/config.ts, for the charts"
contains cdk8s/src/config.ts 'export const SECRETS = {
  podinfo: "podinfo"
};'
replace cdk8s/src/secrets/podinfo.ts 'password: "change-me"' \
  'message: "This message comes from a Secret encrypted with sops"'
replace cdk8s/src/secrets.example/podinfo.ts 'password: "change-me"' 'message: "change-me"'

replace $podinfo 'import { NAMESPACES } from "../config";' 'import { NAMESPACES, SECRETS } from "../config";'
replace $podinfo 'import { PodSecurityContext, SecurityContext } from "../imports/k8s";' \
  'import { EnvVar, PodSecurityContext, SecurityContext } from "../imports/k8s";'
replace $podinfo 'type Values = Omit<DeepPartial<PodinfoValues>, "podSecurityContext" | "securityContext"> & {
  podSecurityContext?: PodSecurityContext;
  securityContext?: SecurityContext;
};' 'type Values = Omit<
  DeepPartial<PodinfoValues>,
  "podSecurityContext" | "securityContext" | "extraEnvs"
> & {
  podSecurityContext?: PodSecurityContext;
  securityContext?: SecurityContext;
  extraEnvs?: EnvVar[];
};'
replace $podinfo '        ui: { message: "Hello from cdk8s-gitops", color: "#34577c" },' \
  '        ui: { color: "#34577c" },
        // the message of the page, from the Secret podinfo (cdk8s/src/secrets/podinfo.ts)
        extraEnvs: [
          {
            name: "PODINFO_UI_MESSAGE",
            valueFrom: { secretKeyRef: { name: SECRETS.podinfo, key: "message" } }
          }
        ],'

step "The pre-commit hook first"
ok git add -f cdk8s/src/secrets/podinfo.ts
ko git commit -m "oops"
has "ERROR: cdk8s/src/secrets/podinfo.ts: plain secret code, must stay gitignored (encrypt it with 'cdk8s-gitops secrets encrypt')" \
  "Commit refused: encrypt with 'cdk8s-gitops secrets encrypt' and stage the encrypted files."
ok git reset

ok mise format
ok mise sops
has "Encrypted secrets/podinfo.ts.sops" \
  "Encrypted ../cdk8s-secrets/prod/podinfo/Secret.podinfo.k8s.yaml" \
  "Deleted the code in clear: src/secrets/podinfo.ts"
test -z "$(ls -A cdk8s/src/secrets)" || fail "code in clear left: $(ls -A cdk8s/src/secrets)"
secret=cdk8s-secrets/prod/podinfo/Secret.podinfo.k8s.yaml
contains $secret "name: podinfo" "namespace: podinfo" "message: ENC[AES256_GCM,data:"

ok mise synth
ok git add -A
ok mise ci
contains cdk8s-dist/prod/fluxcd-git/Kustomization.podinfo.k8s.yaml "    - name: namespaces
    - name: secrets"
commit_push "feat(podinfo): its message from a Secret"
deployed secrets podinfo
if $cluster; then
  ok kubectl -n podinfo get secret podinfo -o jsonpath='{.data.message}'
  [[ $(base64 -d <<<"$out") == "This message comes from a Secret encrypted with sops" ]] ||
    fail "the Secret podinfo: $(base64 -d <<<"$out")"
fi
served podinfo podinfo 9898 '"message": "This message comes from a Secret encrypted with sops"'

step "Try a typo in the name of the Secret"
replace $podinfo 'secretKeyRef: { name: SECRETS.podinfo, key: "message" }' \
  'secretKeyRef: { name: SECRETS.podnifo, key: "message" }'
ko mise synth
has "podinfo.ts(34,56): error TS2551: Property 'podnifo' does not exist on type" \
  "'{ podinfo: string; }'. Did you mean 'podinfo'?"
replace $podinfo 'secretKeyRef: { name: SECRETS.podnifo, key: "message" }' \
  'secretKeyRef: { name: "podnifo", key: "message" }'
ko mise synth
has "Error: Secrets used that nothing creates (neither ../cdk8s-secrets/prod, nor a Secret or a Certificate of ../cdk8s-dist/prod, nor externalSecrets):" \
  "  podinfo: Deployment podinfo/podinfo uses podinfo/podnifo"
replace $podinfo 'secretKeyRef: { name: "podnifo", key: "message" }' \
  'secretKeyRef: { name: SECRETS.podinfo, key: "message" }'

step "Change a value"
ok mise secret-ls
has "APP       IN CLEAR   SECRETS" "podinfo   no         prod: podinfo/podinfo (message)"
ok mise unsops podinfo
has "Decrypted src/secrets/podinfo.ts"
replace cdk8s/src/secrets/podinfo.ts "This message comes from a Secret encrypted with sops" \
  "A message changed, nothing left in clear"
ok mise secret-ls
has "podinfo   yes, differs from the encrypted code   prod: podinfo/podinfo (message)"
ok mise sops
has "Encrypted secrets/podinfo.ts.sops" \
  "Encrypted ../cdk8s-secrets/prod/podinfo/Secret.podinfo.k8s.yaml" \
  "Deleted the code in clear: src/secrets/podinfo.ts"
test -z "$(ls -A cdk8s/src/secrets)" || fail "code in clear left: $(ls -A cdk8s/src/secrets)"
ok git add -A
ok mise ci
commit_push "feat(podinfo): a new message"
deployed secrets podinfo
if $cluster; then
  ok kubectl -n podinfo rollout restart deployment podinfo
fi
served podinfo podinfo 9898 '"message": "A message changed, nothing left in clear"'

step "In a team"
age-keygen -pq -o "$training/teammate.agekey" 2>/dev/null
ok mise age-add teammate="$(grep -o 'age1pq1[0-9a-z]*' "$training/teammate.agekey" | head -n 1)"
ok mise age-ls
has "NAME          TYPE      KEY" "me (you)      person    age1pq1" \
  "fluxcd_prod   cluster   age1pq1" "teammate      person    age1pq1"
grep -qE '^teammate +person +age1pq1\S+ +prod, code +2 files$' <<<"$out" || {
  printf '%s\n' "$out"
  fail "teammate: not 2 files to encrypt"
}
secret=cdk8s-secrets/prod/podinfo/Secret.podinfo.k8s.yaml
value=$(grep 'message: ENC' $secret)
ok mise secret-reencrypt
has "Encrypted again cdk8s/secrets/podinfo.ts.sops (a key added)" \
  "Encrypted again cdk8s-secrets/prod/podinfo/Secret.podinfo.k8s.yaml (a key added)" \
  "2 files encrypted again: commit them with .sops.yaml"
[[ $(grep 'message: ENC' $secret) == "$value" ]] || fail "the value changed: a key added keeps it"
SOPS_AGE_KEY_FILE="$training/teammate.agekey" ok mise exec -- sops decrypt $secret
has "message: A message changed, nothing left in clear"
ok mise age-rm teammate
has "Removed teammate from .sops.yaml" \
  "What they could decrypt, which the git history keeps: change these values once encrypted again" \
  "  the code of the secrets: podinfo" "  the Secrets of prod: podinfo/podinfo"
ok git restore .sops.yaml cdk8s/secrets cdk8s-secrets
test -z "$(git status --porcelain)" || fail "not restored: $(git status --porcelain)"

# ---------------------------------------------------------------------------------------------
module "7. Custom resources"
# ---------------------------------------------------------------------------------------------
replace cdk8s/charts.yaml "    revision: 6.16.0" "    revision: 6.16.0
  - repo: oci://quay.io/jetstack/charts
    name: cert-manager
    revision: 1.21.3
    crdValues:
      crds:
        enabled: true"
ok mise regenerate
ok git status --short
has "?? cdk8s/src/imports/certificates-cert-manager.io.ts" \
  "?? cdk8s/src/imports/clusterissuers-cert-manager.io.ts"
ok mise new cert-manager
has "Added NAMESPACES.certManager"
ok mise synth
ok git status --short
has "?? cdk8s-dist/prod/cert-manager-crds/" "?? cdk8s-dist/prod/cert-manager/" \
  "?? cdk8s-dist/prod/fluxcd-git/Kustomization.cert-manager-crds.k8s.yaml" \
  "?? cdk8s-dist/prod/fluxcd-git/Kustomization.cert-manager.k8s.yaml" \
  "?? cdk8s/src/imports/certificates-cert-manager.io.ts" \
  "?? cdk8s/src/imports/clusterissuers-cert-manager.io.ts"

replace $podinfo 'import { PODINFO_CHART_DIR } from "../config-vendor";' \
  'import { PODINFO_CHART_DIR } from "../config-vendor";
import { Certificate } from "../imports/certificates-cert-manager.io";
import { ClusterIssuer } from "../imports/clusterissuers-cert-manager.io";'
replace $podinfo "    });
  }
}" "    });

    // a CA of its own, for the training: a self-signed ClusterIssuer
    new ClusterIssuer(this, \"selfsigned\", {
      metadata: { name: \"selfsigned\" },
      spec: { selfSigned: {} }
    });

    // the certificate of podinfo, in the Secret podinfo-tls
    new Certificate(this, \"certificate\", {
      metadata: { name: \"podinfo\", namespace: NAMESPACES.podinfo },
      spec: {
        secretName: \"podinfo-tls\",
        dnsNames: [\"podinfo.podinfo.svc.cluster.local\"],
        duration: \"2160h\",
        issuerRef: { kind: \"ClusterIssuer\", name: \"selfsigned\" }
      }
    });
  }
}"
step "Try secretname"
replace $podinfo 'secretName: "podinfo-tls",' 'secretname: "podinfo-tls",'
ko mise synth
has "error TS2561: Object literal may only specify known properties" \
  "'secretname' does not exist in type 'CertificateSpec'. Did you mean to write 'secretName'?"
replace $podinfo 'secretname: "podinfo-tls",' 'secretName: "podinfo-tls",'

ok mise format
ok mise synth
ok git diff -- cdk8s-dist/prod/fluxcd-git/Kustomization.podinfo.k8s.yaml
has "+    - name: cert-manager"
ok git add -A
ok mise ci
has "6 schemas from the CRDs of the project" "Invalid: 0, Errors: 0"
commit_push "feat(cert-manager): the app, a certificate for podinfo"
deployed cert-manager-crds cert-manager podinfo
if $cluster; then
  ok kubectl -n podinfo wait certificate podinfo --for=condition=Ready --timeout=5m
  ok kubectl -n podinfo get secret podinfo-tls
fi

# ---------------------------------------------------------------------------------------------
module "8. An upgrade"
# ---------------------------------------------------------------------------------------------
replace cdk8s/charts.yaml "revision: 6.16.0" "revision: 6.17.0"
ok git add -A
ko mise ci
has "ERROR: podinfo 6.17.0: not vendored (vendor/ghcr.io/stefanprodan/charts/podinfo@6.17.0)" \
  "ERROR: vendor/ghcr.io/stefanprodan/charts/podinfo@6.16.0 is not in charts.yaml (vendor deletes it)" \
  'ERROR: src/config-vendor.ts: PODINFO_CHART_DIR is not "vendor/ghcr.io/stefanprodan/charts/podinfo@6.17.0"'
ok mise regenerate
ok git add -A
ok git diff --cached -- cdk8s-dist cdk8s/src
has "+    helm.sh/chart: podinfo-6.17.0" "+          image: ghcr.io/stefanprodan/podinfo:6.17.0"
ok mise ci
commit_push "fix(deps): update podinfo to 6.17.0"
deployed podinfo
if $cluster; then
  ok kubectl -n podinfo rollout status deployment podinfo --timeout=5m
  ok kubectl -n podinfo get deployment podinfo -o jsonpath='{.spec.template.spec.containers[0].image}'
  has "ghcr.io/stefanprodan/podinfo:6.17.0"
fi

# ---------------------------------------------------------------------------------------------
module "9a. A pull Secret in two namespaces"
# ---------------------------------------------------------------------------------------------
ok mise secret-new docker-registry registry
has "Created src/secrets.example/registry.ts (commit it) and src/secrets/registry.ts: docker-registry" \
  "Added SECRETS.registry to src/config.ts, for the charts"
contains cdk8s/src/config.ts 'export const SECRETS = {
  registry: "registry",
  podinfo: "podinfo"
};'
registry=cdk8s/src/secrets/registry.ts
replace $registry 'import { SECRETS } from "../config";' 'import { NAMESPACES, SECRETS } from "../config";'
replace $registry '      name: SECRETS.registry,
      namespaces: ["default"],' '      name: SECRETS.registry,
      namespaces: [NAMESPACES.hello, NAMESPACES.podinfo],'
replace $registry 'username: "change-me", password: "change-me"' \
  'username: "training", password: "s3cr3t"'
replace $hello 'import { NAMESPACES } from "../config";' 'import { NAMESPACES, SECRETS } from "../config";'
replace $hello "            containers: [" "            imagePullSecrets: [{ name: SECRETS.registry }],
            containers: ["
replace $podinfo '        ui: { color: "#34577c" },' \
  '        serviceAccount: { enabled: true, imagePullSecrets: [{ name: SECRETS.registry }] },
        ui: { color: "#34577c" },'
ok mise format
ok mise sops
has "Decrypted for the synth, deleted after: src/secrets/podinfo.ts" \
  "Encrypted secrets/registry.ts.sops" \
  "Encrypted ../cdk8s-secrets/prod/registry/Secret.hello.registry.k8s.yaml" \
  "Encrypted ../cdk8s-secrets/prod/registry/Secret.podinfo.registry.k8s.yaml" \
  "Deleted the code in clear: src/secrets/registry.ts"
ok mise synth
ok git diff -- cdk8s-dist/prod/fluxcd-git/Kustomization.hello.k8s.yaml
has "+    - name: secrets"
ok git add -A
ok mise ci
commit_push "feat: a pull Secret for hello and podinfo"
deployed secrets hello podinfo
if $cluster; then
  ok kubectl -n podinfo get secret registry -o jsonpath='{.data.\.dockerconfigjson}'
  grep -qF '"username":"training"' <<<"$(base64 -d <<<"$out")" || fail "the Secret podinfo/registry"
  ok kubectl -n hello get secret registry
  ok kubectl -n podinfo get serviceaccount podinfo
fi
served podinfo podinfo 9898 '"message": "A message changed, nothing left in clear"'

# ---------------------------------------------------------------------------------------------
module "9b. Remove a secret"
# ---------------------------------------------------------------------------------------------
ok mise secret-rm registry
has "Deleted secrets/registry.ts.sops" "Deleted src/secrets.example/registry.ts" \
  "Deleted ../cdk8s-secrets/prod/registry" \
  "Commit the deletions; the others run 'cdk8s-gitops secrets decrypt'"
ok git add -A
ko mise ci
has "  podinfo: ServiceAccount podinfo/podinfo uses podinfo/registry" \
  "  hello: Deployment hello/hello uses hello/registry" \
  "ERROR: the synth failed: ../cdk8s-dist restored from git"
replace $hello "            imagePullSecrets: [{ name: SECRETS.registry }],
" ""
replace $podinfo "        serviceAccount: { enabled: true, imagePullSecrets: [{ name: SECRETS.registry }] }," \
  "        serviceAccount: { enabled: true },"
replace cdk8s/src/config.ts '  registry: "registry",
' ""
replace $hello 'import { NAMESPACES, SECRETS } from "../config";' 'import { NAMESPACES } from "../config";'
ok mise format
ok mise synth
ok git add -A
ok mise ci
ok git diff --cached -- cdk8s-dist/prod/fluxcd-git/Kustomization.hello.k8s.yaml
has "-    - name: secrets"
ok git commit -m "chore: the registry is no longer needed"
ok git push
deployed secrets hello podinfo
if $cluster; then
  ko kubectl -n podinfo get secret registry
  ko kubectl -n hello get secret registry
fi

# ---------------------------------------------------------------------------------------------
module "9c. Pin the images by digest"
# ---------------------------------------------------------------------------------------------
ok mise pin-images -- --init
ok git status --short
has " M cdk8s-dist/prod/hello/Deployment.hello.k8s.yaml" \
  " M cdk8s-dist/prod/podinfo/Deployment.podinfo.k8s.yaml" "?? cdk8s/images.lock.yaml"
contains cdk8s-dist/prod/podinfo/Deployment.podinfo.k8s.yaml "ghcr.io/stefanprodan/podinfo:6.17.0@sha256:"
ok git add -A
ok mise ci
commit_push "chore: the images pinned by digest"
deployed cert-manager hello podinfo
served podinfo podinfo 9898 '"message": "A message changed, nothing left in clear"'

printf '\n\033[1;32mThe training passed: every module, %s\033[0m\n' \
  "$($cluster && echo "deployed on the cluster" || echo "on the workstation only (--no-cluster)")"

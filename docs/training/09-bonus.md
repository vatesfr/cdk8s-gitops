# 9. Bonus (for the fast ones)

Independent exercises, once module 8 is done. a and b go together, as do d and e.

## a. A pull Secret in two namespaces

The images of a private registry need an image pull Secret, in **every** namespace that pulls
them. One piece of code, one Secret per namespace:

```bash
mise secret-new docker-registry registry
```

```
Created src/secrets.example/registry.ts (commit it) and src/secrets/registry.ts: docker-registry
```

In `cdk8s/src/secrets/registry.ts`, the namespaces and the credentials (any value: the images of
the training are public):

```ts
import { NAMESPACES, SECRETS } from "../config";
// ...
new RegistryPullSecret(this, "registry", {
  name: SECRETS.registry,
  namespaces: [NAMESPACES.hello, NAMESPACES.podinfo],
  credentials: [{ registry: "registry.example.com", username: "training", password: "s3cr3t" }]
});
```

`SECRETS`, in `cdk8s/src/config.ts`, holds the names of the Secrets, for the charts that use
them:

```ts
export const SECRETS = { registry: "registry" };
```

The pods use it, in `hello.ts` in the spec of the pod:

```ts
            imagePullSecrets: [{ name: SECRETS.registry }],
```

and in `podinfo.ts`, through the ServiceAccount of the chart:

```ts
        serviceAccount: { enabled: true, imagePullSecrets: [{ name: SECRETS.registry }] },
```

```bash
mise format && mise sops
```

```
Decrypted for the synth, deleted after: src/secrets/podinfo.ts
Encrypted secrets/registry.ts.sops
Encrypted ../cdk8s-secrets/prod/registry/Secret.hello.registry.k8s.yaml
Encrypted ../cdk8s-secrets/prod/registry/Secret.podinfo.registry.k8s.yaml
Deleted the code in clear: src/secrets/registry.ts
```

The Secret of podinfo, not in clear, is decrypted for the synth only.

One code, two Secrets of type `kubernetes.io/dockerconfigjson`: a password changed once is
changed in every namespace. Then `mise synth`:

```
Error: Secrets used that nothing creates (neither ../cdk8s-secrets/prod, nor a Secret or a Certificate of ../cdk8s-dist/prod, nor externalSecrets):
  podinfo: ServiceAccount default/podinfo uses default/registry
```

`default`? The ServiceAccount template of the chart has no `metadata.namespace` (`helm template`
leaves it to `helm install`): Flux would not create it in `podinfo`, and the pods of podinfo,
which use it, would not start. The Secret is there; the ServiceAccount is in the wrong place.
In `podinfo.ts`, keep the `Helm` and set the namespace of its objects (module 5):

```ts
import { applyChartNamespace, Chart, DeepPartial, Helm } from "@vates/cdk8s-gitops";
// ...
const helm = new Helm<Values>(this, "podinfo", {
  // ...
});
// its ServiceAccount has no metadata.namespace
applyChartNamespace(helm, NAMESPACES.podinfo);
```

`mise synth` again. hello uses a Secret of `cdk8s-secrets/` now: its Kustomization waits for
them, nothing to declare.

```diff
--- a/cdk8s-dist/prod/fluxcd-git/Kustomization.hello.k8s.yaml
+++ b/cdk8s-dist/prod/fluxcd-git/Kustomization.hello.k8s.yaml
   dependsOn:
     - name: namespaces
+    - name: secrets
```

Then `git add -A && mise ci`, commit, push:

```bash
kubectl -n podinfo get secret registry -o jsonpath='{.data.\.dockerconfigjson}' | base64 -d
```

`SharedSecret` does the same for any Secret: a database password read by the app and by its
backup job, in two namespaces.

## b. Remove a secret

The registry is no longer needed. The Secret goes, with its code, its example and its encrypted
files:

```bash
mise secret-rm registry
```

```
Deleted src/secrets/registry.ts
Deleted secrets/registry.ts.sops
Deleted src/secrets.example/registry.ts
Deleted ../cdk8s-secrets/prod/registry
Commit the deletions; the others run 'cdk8s-gitops secrets decrypt'
```

No key needed: it deletes files, it decrypts nothing (the CI or anyone can run it).

`hello` and `podinfo` still use the Secret `registry`:

```bash
git add -A && mise ci
```

```
=== check-synth: cdk8s-gitops check-synth
  podinfo: ServiceAccount podinfo/podinfo uses podinfo/registry
  hello: Deployment hello/hello uses hello/registry
ERROR: the synth failed: ../cdk8s-dist restored from git
...
ERROR: CI failed: check-synth (8 passed)
```

Pushed anyway, the pods would break in the cluster: a missing pull Secret is a warning only
while the images are public, a missing `secretKeyRef` stops the pod
(`CreateContainerConfigError`). Remove the two uses and `registry` from `SECRETS` (the compiler
then finds any use left), then `mise synth && git add -A && mise ci`, and **one commit** with
everything. The synth also removes the dependency of hello on `secrets`. Once pushed, the
Kustomization `secrets` prunes the two Secrets.

**On the other workstations**, `mise sops` deleted the code in clear: nothing to clean. A copy
kept with `mise sops --keep` is still there (`src/secrets/` is gitignored); their next
`mise unsops`, after the pull, deletes it:

```
Deleted src/secrets/registry.ts: its encrypted file was deleted in ca299ae
```

Without it, their next `mise sops` would encrypt it again. A copy changed since the deletion is
kept, with a warning.

The values stay in the git history, encrypted: whoever could decrypt them still can. A secret
removed because it leaked is also changed where it is used (here, the password of the
registry).

## c. Pin the images by digest

A tag can move; a digest cannot.

```bash
mise pin-images -- --init
git status --short
```

```
 M cdk8s-dist/prod/cert-manager/Deployment.cert-manager.k8s.yaml
 ...
 M cdk8s-dist/prod/hello/Deployment.hello.k8s.yaml
 M cdk8s-dist/prod/podinfo/Deployment.podinfo.k8s.yaml
?? cdk8s/images.lock.yaml
```

`images.lock.yaml` lists each image with its digest, and the synth writes
`ghcr.io/stefanprodan/podinfo:6.17.0@sha256:fa2f27c1...`. The tag stays readable in a review,
and the cluster runs exactly the image that was checked. From now on, `mise regenerate` pins the
new images, and `mise pin-images -- --refresh` resolves every tag again.

## d. Renovate, run by hand

In a real repository, `init` (without `--no-renovate`) writes `renovate.json` and a workflow
that runs Renovate every Monday. Gitea has no runner here: Renovate runs once, from the
workstation, with the token of a bot.

**The bot**, a Gitea user with write access to the repository:

```bash
kubectl -n gitea exec deploy/gitea -- gitea admin user create --username renovate-bot \
  --password renovate-bot --email renovate-bot@example.com --must-change-password=false
kubectl -n gitea exec deploy/gitea -- gitea admin user generate-access-token \
  --username renovate-bot --token-name renovate --scopes all --raw > ~/training/renovate.token
curl -X PUT -u training:training -H 'Content-Type: application/json' -d '{"permission":"write"}' \
  http://localhost:3000/api/v1/repos/training/demo/collaborators/renovate-bot
```

**Its configuration**, `renovate.json` at the root of the repository: the preset of the package,
at the installed version (`check-versions` checks it). The one of `init` also has a `schedule`.

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["config:recommended", "github>vatesfr/cdk8s-gitops:renovate-preset#v0.31.0"],
  "labels": ["dependencies"],
  "customManagers": [],
  "packageRules": []
}
```

**Something to update.** Renovate reads `charts.yaml`, `package.json`, `mise.toml`... but not a
version written in the code, such as the image of `hello`. It goes in `cdk8s/src/versions.ts`,
with a comment that tells Renovate where to look (an old tag, on purpose):

```ts
// renovate: datasource=docker depName=nginxinc/nginx-unprivileged versioning=docker
export const NGINX_VERSION = "1.29-alpine";
```

In `hello.ts`:

```ts
import { NGINX_VERSION } from "../versions";
// ...
                image: `nginxinc/nginx-unprivileged:${NGINX_VERSION}`,
```

A constant of `versions.ts` without this comment would never be updated: `check-versions`
fails on it. And a dev tool, also old on purpose:

```bash
cd cdk8s && npm install -D -E prettier@3.6.2 && cd ..
mise regenerate && git add -A && mise ci
git commit -m "chore: Renovate" && git push
```

**The run** (the first one downloads Renovate, a few minutes):

```bash
RENOVATE_PLATFORM=gitea RENOVATE_ENDPOINT=http://localhost:3000/api/v1 \
RENOVATE_TOKEN=$(cat ~/training/renovate.token) RENOVATE_REPOSITORIES=training/demo \
RENOVATE_GIT_AUTHOR="Renovate Bot <renovate-bot@example.com>" \
RENOVATE_ONBOARDING=false RENOVATE_REQUIRE_CONFIG=required \
RENOVATE_ALLOWED_COMMANDS='["^mise trust$", "^mise run install$", "^mise run regenerate$", "^mise run upgrade$"]' \
npx --yes renovate@45.30.2
```

`RENOVATE_ALLOWED_COMMANDS` are the commands the preset runs after a bump (`mise run regenerate`).
The warnings about a GitHub token are expected: the tools of `mise.toml` come from GitHub
releases, which need a token (`GITHUB_COM_TOKEN`) for Renovate to read them.

```
 INFO: Branch created (repository=training/demo, branch=renovate/nginxinc-nginx-unprivileged-1.x)
 INFO: PR created (repository=training/demo, branch=renovate/nginxinc-nginx-unprivileged-1.x)
 INFO: Branch created (repository=training/demo, branch=renovate/dev-tooling-(non-major))
 ...
```

Open <http://localhost:3000/training/demo/pulls>: a pull request per update (podinfo 7.0.0 too,
at the time of writing), and an issue, the Dependency Dashboard. The one of nginx:

```
 cdk8s-dist/prod/hello/Deployment.hello.k8s.yaml | 2 +-
 cdk8s/images.lock.yaml                          | 1 -
 cdk8s/src/versions.ts                           | 2 +-
```

```diff
-        - image: nginxinc/nginx-unprivileged:1.29-alpine@sha256:0c79d56a...
+        - image: nginxinc/nginx-unprivileged:1.31-alpine@sha256:b5047b9b...
```

Renovate changed the version only; `mise run regenerate`, run in the branch, wrote the rest: the
manifest and, with exercise c, the digest of the new image. It is module 8, done by a bot, and
the review is the same: the diff of `cdk8s-dist/`.

## e. The automerge

Most pull requests of Renovate deploy nothing: a dev tool, a tool of `mise.toml`. Reviewing them
all is tedious; merging them all is dangerous. `cdk8s-gitops-automerge` merges the ones that
deploy nothing, **after** the CI: Renovate itself cannot tell, it decides before
`mise run regenerate` writes the output.

In a real repository, a job of the CI runs it once the checks passed. Here, by hand, from
`cdk8s/` up to date with `main` (`git pull`). The commits the CI would have checked, the heads
of the branches:

```bash
git ls-remote origin 'refs/heads/renovate/*'
```

The number of each pull request is in Gitea. `--dry-run` says what it would do:

```bash
export AUTOMERGE_TOKEN=$(cat ~/training/renovate.token)
npx cdk8s-gitops-automerge --api-url http://localhost:3000/api/v1 --repository training/demo \
  --author-email renovate-bot@example.com --pr <number> --sha <its head> --dry-run
```

The pull request of nginx:

```
PR #1 not merged automatically:
  - it changes cdk8s-dist (1 file)
```

The one of prettier:

```
PR #4 would be merged (--dry-run)
```

Without `--dry-run`, it is merged:

```
PR #4 merged: it deploys nothing (protected: cdk8s-dist, cdk8s-secrets, cdk8s/secrets, renovate.json, .gitea, .github, .sops.yaml)
```

What it checks, beyond the files:

- **the commit the CI checked**: with the sha of another commit,
  `its head is 12a957f5..., not ab88bf04... that the CI checked`. A commit pushed after the CI is
  not merged;
- **the commits of the bot only**: push a commit of yours on the branch of nginx, then again:
  `it has commits of training@example.com`. A human change in a pull request of the bot needs a
  review;
- **the protected paths**: what Flux deploys, the encrypted code of the secrets, and the
  configuration of Renovate, of the CI and of sops.

One exception: a chart bump whose only change in `cdk8s-dist/` is its version in the
`helm.sh/chart` label of its objects is merged. Nothing that runs changes.

The other pull requests are now behind `main`. Run Renovate again: it rebases them and
regenerates their output (`Branch updated`), as another merge may have changed it. In a real
repository, the automerge job runs Renovate right away after a merge (`--dispatch`): the pull
requests that deploy nothing are merged one after the other, the others wait for a review.

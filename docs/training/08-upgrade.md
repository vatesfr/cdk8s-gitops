# 8. An upgrade (10 min)

By hand, what Renovate does: podinfo from 6.16.0 to 6.17.0.

## The version only

In `cdk8s/charts.yaml`, `revision: 6.17.0`, then:

```bash
git add -A && mise ci
```

```
ERROR: podinfo 6.17.0: not vendored (vendor/ghcr.io/stefanprodan/charts/podinfo@6.17.0)
ERROR: vendor/ghcr.io/stefanprodan/charts/podinfo@6.16.0 is not in charts.yaml (vendor deletes it)
ERROR: src/config-vendor.ts: PODINFO_CHART_DIR is not "vendor/ghcr.io/stefanprodan/charts/podinfo@6.17.0"
```

`check-vendor` refuses a declared version that is not vendored.

## Regenerate

```bash
mise regenerate        # vendor (the chart, its CRDs), import the CRDs, synth, pin the images
git add -A
git diff --cached -- cdk8s-dist cdk8s/src
```

```diff
--- a/cdk8s-dist/prod/podinfo/Deployment.podinfo.k8s.yaml
+++ b/cdk8s-dist/prod/podinfo/Deployment.podinfo.k8s.yaml
-    app.kubernetes.io/version: 6.16.0
-    helm.sh/chart: podinfo-6.16.0
+    app.kubernetes.io/version: 6.17.0
+    helm.sh/chart: podinfo-6.17.0
...
-          image: ghcr.io/stefanprodan/podinfo:6.16.0
+          image: ghcr.io/stefanprodan/podinfo:6.17.0
```

That is **the whole review**: what will change in the cluster. The diff of
`cdk8s/src/imports/helm-values/podinfo.ts` shows the new values of the chart; a value we use
removed, and the synth would not compile.

```bash
mise ci
git commit -m "fix(deps): update podinfo to 6.17.0" && git push
flux reconcile source git fluxcd-config
kubectl -n podinfo get pods -w        # the rolling update
```

## What Renovate does

In a real repository (without `--no-renovate`), `init` sets up a self-hosted Renovate with the
preset of the package. It reads `charts.yaml` and the constants of `src/versions.ts`, among
others. For each update, it opens a pull request that **already** contains:

- the re-vendored chart and the regenerated types (it runs `mise regenerate`);
- the new manifests of `cdk8s-dist/`.

The CI runs `mise ci` on it. Once it passes, an automerge job merges **the pull requests that
change nothing deployed**: no file of `cdk8s-dist/` or `cdk8s-secrets/`, such as a dev tool
update, or a chart whose `helm.sh/chart` label is the only change. The others are reviewed as we
just did.

Bonus d and e run both, against the Gitea of the training.

## Wrap-up

| What we saw | The command |
| --- | --- |
| a repository ready for Flux | `npx @vates/cdk8s-gitops init` |
| an app | `mise new <name>` |
| a Helm chart | `charts.yaml`, `mise regenerate`, `mise new <chart>` |
| custom resources | the classes of `src/imports/`, from the CRDs (`mise regenerate`) |
| the render, committed | `mise synth` |
| the checks | `mise ci` |
| a secret | `mise secret-new <app>`, `mise sops`, `mise secret-ls`, `mise unsops <app>` |

What to remember: **you review the YAML that will be applied, and the CI guarantees it is the
output of the code.**

Going further:

- [Project setup](../project.md): the layout, `charts.yaml`, vendored manifests and CRDs;
- [Commands and checks](../commands.md): every step of `mise ci`;
- [Flux](../flux.md): pruning, dependencies, recovery;
- [Renovate](../renovate.md): the preset, the release age, the automerge;
- `mise pin-images -- --init`: pin the images by digest (`images.lock.yaml`).

Done early? [9. Bonus](09-bonus.md).

## Cleanup

```bash
cd cdk8s-gitops/docs/training/cluster && ./down.sh     # the cluster, Gitea included
rm ~/training/cluster.agekey
```

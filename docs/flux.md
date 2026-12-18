# Flux

## The Kustomizations of an environment

`FluxKustomizations` is the [Flux](https://fluxcd.io) configuration of an environment. It is
synthesized with the apps, into the directory that its root `Kustomization` applies. It creates
one `Kustomization` per directory of the synthesized manifests:

```
<dir>-crds    the CRDs of an app (CustomApp moves them there)   no dependency, never pruned
namespaces    the app of the Namespaces                          (if there is one)
secrets       the sops-encrypted Secrets, decrypted              after namespaces
<dir>         an app                                             after namespaces, its CRDs, its dependsOn,
                                                                 the apps whose CRDs it uses,
                                                                 secrets if it uses one of them
```

Each Kustomization waits for its resources to be ready (`wait: true`), so an app starts once what
it depends on works: a webhook answers, a CRD exists. A missing sops Secret blocks `secrets` and
the apps that depend on it, not the whole cluster.

```ts
import { CustomApp, FluxKustomizations, fluxApps } from "@vates/cdk8s-gitops";

// after the synth of the apps (fluxApps looks for their <dir>-crds/, and the Secrets they use)
const app = new CustomApp({ outdir: "../cdk8s-dist/prod/fluxcd-git" });
new FluxKustomizations(app, "flux", {
  name: "fluxcd-config",
  url: "https://git.example.com/org/cluster.git",
  ref: { branch: "main" }, // or { semver: ">=1.0.0" }, { tag: "v1.2.3" }
  secretRef: "git-token", // the credentials of the repository, created by hand
  distPath: "cdk8s-dist/prod",
  secretsPath: "cdk8s-secrets/prod", // optional
  fluxDir: "fluxcd-git",
  apps: fluxApps(
    "../cdk8s-dist/prod",
    [
      { dir: "namespaces", prune: false },
      { dir: "cert-manager" },
      { dir: "grafana" },
      { dir: "cilium", prune: false, timeout: "15m0s" }
    ],
    // the local directory of secretsPath; the Secrets the apps use that nothing here creates
    { secretsDir: "../cdk8s-secrets/prod", externalSecrets: ["grafana/grafana-db-app"] }
  )
});
app.synth();
```

An app using a Secret of `secretsPath` depends on `secrets`, without declaring it: `fluxApps`
reads the Secrets of `secretsDir` (their names are not encrypted, no key needed) and the
objects of each app, and sets `usesSecrets`. A pod uses a Secret by its `imagePullSecrets`, a
`secretKeyRef` or an `envFrom` of its containers, a volume `secret` or `projected`; a
ServiceAccount by its `imagePullSecrets` and `secrets`. The pod templates of the custom resources
count too, and a Secret is looked for in the namespace of the object. The other apps do not wait
for `secrets`, so a Secret that cannot be decrypted blocks only the apps using these Secrets.

A Secret used that nothing creates fails the synth: a Secret removed (`secrets remove`) while an
app still uses it, a name misspelled, a Secret in the wrong namespace. Created means a Secret of
`secretsDir`, a Secret of any app of the environment (a chart), the `secretName` of a
`Certificate` of cert-manager, or one of `externalSecrets`: what an operator or a person creates
(`<namespace>/<name>`). A reference marked `optional: true` is not checked.

```
Secrets used that nothing creates (neither ../cdk8s-secrets/prod, nor a Secret or a Certificate of ../cdk8s-dist/prod, nor externalSecrets):
  hello: Deployment hello/hello uses hello/registry
```

An app with a custom resource whose CRD another app deploys (in its `<dir>-crds/`) depends on that
app, without declaring it: `fluxApps` sets `usesCrdsOf`. A `Certificate` of grafana waits for
cert-manager, its CRDs and its webhook, which validates the `Certificate`. The kind is looked for
in its group: a `Certificate` of another group is not one of cert-manager. A CRD installed by
another project is not known: declare the dependency on its app, if it is one of the list.

Kustomizations depending on each other, through a `dependsOn` or a custom resource, would never
be applied, without an error of Flux: the synth fails, naming them
(`a -> b -> a`). A `dependsOn` that is not in the list fails the synth too. The defaults: namespace `flux-system`,
`namespacesDir` `namespaces`, `sopsSecret` `sops-age` (the Secret holding the age private key of
the cluster), timeout `5m0s`.

To bootstrap a cluster: install Flux, create the Secrets of `secretRef` and `sopsSecret`, and
apply the directory of `fluxDir` once.

### Health checks

`wait: true` reads the status of the objects with kstatus: the Deployments, the Jobs... and, for
a custom resource, only its conditions `Reconciling` and `Stalled`. A custom resource without
them is ready once applied: the `Cluster` of Cluster API, a node dead or not. `healthCheckExprs`
tells Flux when the objects of a kind are ready, in CEL (the `healthCheckExprs` of a
Kustomization); `conditionHealthCheck` writes the usual one, a condition `True`:

```ts
import { conditionHealthCheck } from "@vates/cdk8s-gitops";

{
  dir: "cluster-monitoring",
  healthCheckExprs: [conditionHealthCheck("cluster.x-k8s.io/v1beta2", "Cluster", "Available")],
  // creating a machine takes minutes
  timeout: "30m0s"
}
```

The Kustomization is then not ready as long as one of these objects is not, and fails at its
timeout: the alert of a Kustomization not ready ([Alerting on Flux](#alerting-on-flux)) covers them. The apps
that depend on it wait as well.

### Pruning and protection

The root Kustomization is pruned: an app removed from the list is deleted, except what is never
pruned (the CRDs, and the apps with `prune: false`).

The root and its GitRepository are themselves never pruned
(`kustomize.toolkit.fluxcd.io/prune: disabled`): otherwise a commit removing them would make the
root delete itself and every app. If the root is deleted by hand (`kubectl delete`, a mistake),
it orphans its inventory (`deletionPolicy: Orphan`): the apps stay in place and keep reconciling,
and applying the directory of `fluxDir` again takes them back. This only protects the root:
deleting the Kustomization of an app still deletes its resources.

### A repository bootstrapped by `flux bootstrap`

Such a repository already has its GitRepository and its root Kustomization (`flux-system`, often
with path `./`). `existingSource` uses them, and no GitRepository or root is generated (`name`,
`url`, `ref`, `secretRef` and `fluxDir` are then not given):

```ts
new FluxKustomizations(app, "flux", {
  existingSource: "flux-system",
  distPath: "cdk8s-dist/prod",
  apps: fluxApps("../cdk8s-dist/prod", APPS)
});
```

That root is not generated, so it is not protected as above: give it `deletionPolicy: Orphan`
yourself, with a patch of `flux bootstrap`. The bootstrap Kustomization must apply the directory
of this chart. With path `./`, put a `kustomization.yaml` in the parent of the synthesized apps
that lists only the files of this chart: Flux applies the `kustomization.yaml` of a directory
instead of its files, so it will not apply the apps directly.

## Objects Flux never deletes

`prune: false` on an app keeps everything in its directory. `disablePrune` keeps the objects of
some kinds, in every app, whatever the `prune` of their Kustomization. Use it for what holds data
or whose deletion cascades: a database, a volume, a cluster. It sets
`kustomize.toolkit.fluxcd.io/prune: disabled` on them, so neither a mistake in the code nor the
deletion of their Kustomization deletes them. To delete one, remove it from the code, then delete
it by hand.

A kind is a group (`""` for the core group) and a kind, any version:

```ts
import { CustomApp, disablePrune, ObjectKind } from "@vates/cdk8s-gitops";

const KEPT: ObjectKind[] = [
  { group: "", kind: "PersistentVolumeClaim" },
  { group: "postgresql.cnpg.io", kind: "Cluster" },
  { group: "cluster.x-k8s.io", kind: "Cluster" }
];

const app = new CustomApp({ outdir: "../cdk8s-dist/prod/my-app" });
new MyApp(app, "my-app");
disablePrune(app, KEPT);
app.synth();
```

It does not stop a cascade from an object it does not cover, such as an operator deleting the
volumes of its database: keep the parent too.

## Jobs

A Job is immutable. When a new chart version changes one (its labels, its image), the dry-run of
its Kustomization fails, and every app that depends on it is blocked. `forceJobs(app)` sets
`kustomize.toolkit.fluxcd.io/force: enabled` (`FLUX_FORCE_ANNOTATION`) on every Job of the app,
so Flux deletes and recreates it:

```ts
disablePrune(app, KEPT);
forceJobs(app);
app.synth();
```

## Alerting on Flux

The Flux controllers no longer export a metric of the Ready condition; Flux documents
kube-state-metrics instead. `fluxStateMetricsValues(resources)` returns the values of the
kube-state-metrics chart (for example the `kube-state-metrics` key of
`victoria-metrics-k8s-stack`) that add
`gotk_resource_info{customresource_kind, namespace, name, ready, reason, suspended}`: one series
per resource of the given kinds, with the RBAC to list and watch them.

```ts
import { FLUX_RESOURCES, fluxStateMetricsValues } from "@vates/cdk8s-gitops";

const { Kustomization, GitRepository, HelmRelease } = FLUX_RESOURCES;
// in the values of victoria-metrics-k8s-stack
"kube-state-metrics": fluxStateMetricsValues([Kustomization, GitRepository, HelmRelease])
```

`FLUX_RESOURCES` has the kinds of Flux at the storage versions of their CRDs.
`fluxResourceProblems(resources, crds)` checks them against the CRDs of the project: put it in a
test, since a Flux upgrade moving to a new storage version would otherwise silently lose the
metrics.

Then alert on it, for example:

- `gotk_resource_info{ready!="True", reason!="DependencyNotReady", suspended!="true"}` for 20
  minutes: a deployment is failing;
- `gotk_resource_info{suspended="true"}` for a day: a `flux suspend` was left behind.

## Recovery

How to recover from a bad state (a deleted Kustomization, a commit deleting too much, Flux gone)
without replaying it. Flux applies a wrong desired state as faithfully as a right one, and a
Kustomization left with a `deletionTimestamp` resumes its deletion (of its inventory, as its
`deletionPolicy` says) as soon as kustomize-controller is back. In this order:

1. **Freeze**: `flux suspend kustomization --all -n <namespace>`. It only patches
   `spec.suspend`, so it works with the controllers down, before you bring them back.
2. **Look for deletion intents**:
   `kubectl get kustomizations,helmreleases -A -o custom-columns=NAME:.metadata.name,DELETING:.metadata.deletionTimestamp`.
   A Kustomization being deleted cannot be saved: read its inventory (`.status.inventory`) and
   annotate what must stay with `kustomize.toolkit.fluxcd.io/prune=disabled` before the
   controller comes back.
3. **Fix the desired state in git first**, and check that the synthesized directory holds
   everything that must exist.
4. **Bring Flux back** if needed, from that checkout: its CRDs and controllers
   (`kubectl apply --server-side`), the Secrets of `secretRef` and `sopsSecret` (they are not in
   git), then the directory of `fluxDir`. Suspend its Kustomizations again right after.
5. **Diff before applying**: `flux diff kustomization <dir> --path <distPath>/<dir>`.
6. **Resume** the root first, then the apps one by one, dependencies first, each one Ready before
   the next. An app whose inventory is doubtful gets `prune: false` until it is Ready.
7. **Recover the data** from the lowest layer that kept it: the objects of `disablePrune`, the
   volumes (a `Retain` StorageClass), then the backups.

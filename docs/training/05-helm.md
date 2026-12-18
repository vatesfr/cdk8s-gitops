# 5. A Helm chart (15 min)

[podinfo](https://github.com/stefanprodan/podinfo) from its Helm chart, version **6.16.0**
(module 8 upgrades it to 6.17.0).

## Declare and vendor

In `cdk8s/charts.yaml`, replace `helmCharts: []` with:

```yaml
helmCharts:
  - repo: oci://ghcr.io/stefanprodan/charts
    name: podinfo
    revision: 6.16.0
```

The editor completes and checks this file, with the schema of its first line.

```bash
mise regenerate
git status --short
```

```
 M cdk8s/charts.yaml
 M cdk8s/src/config-vendor.ts           PODINFO_CHART_DIR = "vendor/.../podinfo@6.16.0"
?? cdk8s/src/imports/helm-values/       PodinfoValues: the types of its values
?? cdk8s/vendor/                        the chart, downloaded once, committed
```

- **`vendor/`**: the chart is in git. The synth needs no network, and an upgrade is a diff.
- **`imports/helm-values/podinfo.ts`**: the types of the values, from the `values.schema.json`
  of the chart, else inferred from its `values.yaml` (as here).

## The app

```bash
mise new podinfo     # Created src/charts/podinfo.ts (Helm chart podinfo)
```

Open `cdk8s/src/charts/podinfo.ts`: `new Helm<DeepPartial<PodinfoValues>>(...)`, its `values`
empty. `mise synth && git add -A && mise ci`:

```
+   "podinfo/Deployment/podinfo (restricted): podinfo: allowPrivilegeEscalation != false",
+   "podinfo/Deployment/podinfo (restricted): podinfo: runAsNonRoot != true",
+   "podinfo/Deployment/podinfo (restricted): podinfo: seccompProfile not RuntimeDefault or Localhost",
+   "podinfo/Deployment/podinfo (restricted): podinfo: capabilities drop != ALL",
```

With its defaults, the chart breaks the level `restricted`: seen **before** deploying.

## Exercise: typed values

Fill in the values. Two of them need their own types first:

1. `PodinfoValues` comes from the `values.yaml` of the chart. A key with sub-keys accepts these
   only, but `podSecurityContext: {}` and `securityContext: {}` list none: they are typed
   `{ [k: string]: unknown }`, **any** key.
2. The chart copies them as they are into the pod: their real types are the ones of the
   Kubernetes API, `PodSecurityContext` and `SecurityContext` (`imports/k8s.ts`).
3. `Omit<..., "podSecurityContext" | "securityContext">` removes the two keys from the values of
   the chart, `& { ... }` adds them back with the types of the API.

Without `Omit`, the `{ [k: string]: unknown }` would stay in the type, and any key along with it.

```ts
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
```

In the editor, `Ctrl+Space` in `values: { ... }`: the keys of the chart (`replicaCount`, `ui`,
`podSecurityContext`...); in `podSecurityContext: { ... }`: the ones of the API, the type
given above.

Try `replicas: 2` instead of `replicaCount: 2`:

```
src/charts/podinfo.ts(24,9): error TS2353: Object literal may only specify known properties,
and 'replicas' does not exist in type 'Values'.
```

`helm install` would have ignored it. Then `runAsNonRot: true` instead of `runAsNonRoot: true`:

```
src/charts/podinfo.ts(28,11): error TS2561: Object literal may only specify known properties,
but 'runAsNonRot' does not exist in type 'PodSecurityContext'. Did you mean to write 'runAsNonRoot'?
```

Without the types, only the test of Pod Security would have failed, `runAsNonRoot != true`: the
compiler points at the typo itself.

```bash
mise synth && git add -A && mise ci      # CI OK; check-images checks that the image exists
```

Open `cdk8s-dist/prod/podinfo/Deployment.podinfo.k8s.yaml`: the output of `helm template`. No
Helm release, no `sh.helm.release` Secret in the cluster: Flux applies this YAML as is.

> Some charts leave `metadata.namespace` out of their templates (`helm install` sets it): `Helm`
> sets it too, `namespace` on each namespaced object without one. The ServiceAccount of podinfo
> (bonus a) is one of them.

## Deploy

```bash
git commit -m "feat(podinfo): the app" && git push
flux reconcile source git fluxcd-config
kubectl -n podinfo get pods
kubectl -n podinfo port-forward svc/podinfo 9898:9898     # http://localhost:9898
```

Next: [6. A secret](06-secrets.md).

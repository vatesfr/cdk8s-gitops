# 7. Custom resources (15 min)

podinfo gets a TLS certificate from [cert-manager](https://cert-manager.io). Its chart ships CRDs
(`Certificate`, `ClusterIssuer`...), which raise three questions:

- **the order**: a custom resource can only be applied once its CRD exists;
- **the types**: `k8s.ts` knows the Kubernetes API, not `Certificate`;
- **the checks**: kubeconform needs the schema of the CRD.

## The chart and its CRDs

In `cdk8s/charts.yaml`, add to `helmCharts`:

```yaml
  - repo: oci://quay.io/jetstack/charts
    name: cert-manager
    revision: 1.21.3
    crdValues:
      crds:
        enabled: true
```

The chart only renders its CRDs when asked: `crdValues` are the values that render them, after
`revision` (Renovate reads `repo`, `name` and `revision` on lines in a row).

```bash
mise regenerate            # vendor: the chart and its CRDs; import: their types
mise new cert-manager      # Added NAMESPACES.certManager, src/charts/cert-manager.ts
mise synth
git status --short | grep -v vendor/
```

```
?? cdk8s-dist/prod/cert-manager-crds/
?? cdk8s-dist/prod/cert-manager/
?? cdk8s-dist/prod/fluxcd-git/Kustomization.cert-manager-crds.k8s.yaml
?? cdk8s-dist/prod/fluxcd-git/Kustomization.cert-manager.k8s.yaml
?? cdk8s/src/imports/certificates-cert-manager.io.ts
?? cdk8s/src/imports/clusterissuers-cert-manager.io.ts
...
```

What happened:

1. **The CRDs became types, before any synth.** `vendor` renders the CRDs of the chart with
   `crdValues`, one file each, next to it: `vendor/.../cert-manager@1.21.3.crds/`.
   `update-imports` lists them in `cdk8s/cdk8s.yaml`, and `cdk8s import` generates a class per
   kind in `src/imports/`: `Certificate`, `ClusterIssuer`... All in `mise regenerate`.
2. **The CRDs have their own directory.** `Helm` merges `crdValues` into the values of the app:
   the CRDs deployed are the ones imported. `CustomApp` moves them to
   `cdk8s-dist/prod/cert-manager-crds/`, and Flux applies it with its own Kustomization,
   **before** the app (`dependsOn: cert-manager-crds`) and **never pruned**: deleting a CRD
   deletes every resource of its kind.

![The workflow of the custom resources: mise regenerate vendors the chart of charts.yaml and renders its CRDs with its crdValues (1), imports them as classes in src/imports/ (2), used by podinfo.ts; the synth moves the CRDs of cert-manager.ts to cdk8s-dist/prod/cert-manager-crds/ and writes the Certificate of podinfo (3); Flux applies the CRDs first and never prunes them, then cert-manager, then podinfo, which depends on it: inferred](../images/crds-workflow.svg)

## Typed custom resources

At the end of the constructor of `cdk8s/src/charts/podinfo.ts`:

```ts
import { Certificate } from "../imports/certificates-cert-manager.io";
import { ClusterIssuer } from "../imports/clusterissuers-cert-manager.io";
// ...
    // a CA of its own, for the training: a self-signed ClusterIssuer
    new ClusterIssuer(this, "selfsigned", {
      metadata: { name: "selfsigned" },
      spec: { selfSigned: {} }
    });

    // the certificate of podinfo, in the Secret podinfo-tls
    new Certificate(this, "certificate", {
      metadata: { name: "podinfo", namespace: NAMESPACES.podinfo },
      spec: {
        secretName: "podinfo-tls",
        dnsNames: ["podinfo.podinfo.svc.cluster.local"],
        duration: "2160h",
        issuerRef: { kind: "ClusterIssuer", name: "selfsigned" }
      }
    });
```

The spec is typed from the schema of the CRD, completion included. Try `secretname`:

```
src/charts/podinfo.ts(...): error TS2561: Object literal may only specify known properties,
but 'secretname' does not exist in type 'CertificateSpec'. Did you mean to write 'secretName'?
```

cert-manager must answer before its resources are applied: its webhook validates them. Nothing
to declare: podinfo uses the CRDs of cert-manager, so its Kustomization waits for it.

```bash
mise format && mise synth
git diff cdk8s-dist/prod/fluxcd-git/Kustomization.podinfo.k8s.yaml
```

```diff
   dependsOn:
     - name: namespaces
+    - name: cert-manager
     - name: secrets
```

The `ClusterIssuer` has no namespace: its CRD says it is cluster-scoped, and `check-namespaces`
reads it.

```bash
git add -A && mise ci
```

```
=== kubeconform: cdk8s-gitops kubeconform
6 schemas from the CRDs of the project
Summary: ... Invalid: 0, Errors: 0, ...
```

kubeconform checks the `Certificate` and the `ClusterIssuer` against the CRDs of the project, at
the version the cluster will run. cert-manager passes the Pod Security test with its defaults.

## Deploy

```bash
git commit -m "feat(cert-manager): the app, a certificate for podinfo" && git push
flux reconcile source git fluxcd-config
flux get kustomizations      # cert-manager-crds, cert-manager, then podinfo
kubectl -n podinfo get certificate podinfo     # READY True
kubectl -n podinfo get secret podinfo-tls
```

## The other sources of CRDs

| The CRDs | In `charts.yaml` | |
| --- | --- | --- |
| of a Helm chart | `helmCharts` | as above: rendered at the vendor (`crdValues` if needed), moved to `<app>-crds/`, imported |
| of a release, plain YAML (Gateway API...) | `manifests` | vendored, rendered next to it, deployed by an app, imported |
| created at runtime by an operator | `crdImports` | vendored and imported for the types only, never deployed |

The CRDs installed by another project are not in this one: `clusterScopedKinds`, in the
`cdk8s-gitops` field of `package.json`, lists their cluster-scoped kinds, for `Helm` and
`check-namespaces` (see [Configuration](../configuration.md)). More in
[Project setup](../project.md#the-crds-of-the-charts).

Next: [8. An upgrade](08-upgrade.md).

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
```

```bash
mise regenerate
mise new cert-manager      # Added NAMESPACES.certManager, src/charts/cert-manager.ts
```

The chart only renders its CRDs when asked. In `cdk8s/src/charts/cert-manager.ts`, replace the
comment of `values` with:

```ts
      values: {
        crds: { enabled: true }
      }
```

Then once more:

```bash
mise regenerate            # synth: the CRDs; import: their types; synth again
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

1. **The CRDs have their own directory.** `CustomApp` moves the CRDs of an app to
   `cdk8s-dist/prod/cert-manager-crds/`, and Flux applies it with its own Kustomization,
   **before** the app (`dependsOn: cert-manager-crds`) and **never pruned**: deleting a CRD
   deletes every resource of its kind.
2. **The CRDs became types.** `update-imports` (in `mise regenerate`) lists them in
   `cdk8s/cdk8s.yaml`, and `cdk8s import` generates a class per kind in `src/imports/`:
   `Certificate`, `ClusterIssuer`... This is why `regenerate` runs the synth twice: the first
   one writes the CRDs, the second one can use their types.

![The workflow of the custom resources: mise regenerate vendors the chart of charts.yaml (1), synthesizes it with its values, crds enabled, which moves the CRDs to cdk8s-dist/prod/cert-manager-crds/ (2), imports them as classes in src/imports/ (3), used by podinfo.ts, synthesized into the Certificate of podinfo (4); Flux applies the CRDs first and never prunes them, then cert-manager, then podinfo](../images/crds-workflow.svg)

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

cert-manager must answer before its resources are applied: its webhook validates them. In
`cdk8s/src/main.ts`, podinfo now waits for it (for `secrets`, the synth finds it alone):

```ts
    dependsOn: ["cert-manager"]
```

```bash
mise format && mise synth && git add -A && mise ci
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
| of a Helm chart | `helmCharts` | as above: rendered, moved to `<app>-crds/`, imported |
| of a release, plain YAML (Gateway API...) | `manifests` | vendored, deployed by an app, imported |
| created at runtime by an operator | `crdImports` | vendored and imported for the types only, never deployed |

A Helm chart creating a resource of a CRD installed by another app: `applyChartNamespace` must
know it is cluster-scoped (`applyChartNamespace(helm, "ns", { clusterScoped: ["ClusterIssuer"] })`).
See [Project setup](../project.md#chartsyaml).

Next: [8. An upgrade](08-upgrade.md).

# {{name}}

The manifests of {{clusters}}, written in TypeScript with
[cdk8s](https://cdk8s.io) and [@vates/cdk8s-gitops]({{packageUrl}}): the code
is in `{{projectDir}}/`, the manifests it synthesizes in `cdk8s-dist/<cluster>/` (committed: what the
Flux of the cluster deploys), one directory per app.

## Quickstart

From a workstation with nothing installed (mise, node, the age key): the Getting started of
[@vates/cdk8s-gitops]({{packageUrl}}/blob/main/docs/getting-started.md).

{{quickstart}}

## Adding an app

```bash
{{new}} <name>   # src/charts/<name>.ts, its namespace, its entry in APPS (src/main.ts)
```

A Helm chart: declare it in `{{projectDir}}/charts.yaml`, `{{regenerate}}`, then
`{{new}} <chart>`. Its `dependsOn` in `APPS`: what must be ready first.

An app goes on every cluster; on some only: its `clusters` in `APPS`, and the ones of its
namespace in `NAMESPACE_CLUSTERS` (`src/config.ts`). A test checks that each cluster has the
namespaces of its apps.

{{secrets}}
## Flux

A cluster deploys `cdk8s-dist/<cluster>/` with Flux: `cdk8s-dist/<cluster>/fluxcd-git/` holds the
GitRepository of this repository (`{{gitUrl}}`, branch `main`), the root Kustomization
applying that directory, and one Kustomization per app. Once, on each cluster:

1. Install Flux (`flux install`), or deploy its controllers as an app of this repository.
2. The credentials of this repository: the Secret `{{gitSecret}}` of `flux-system` (`username`,
   `password`: a token with the repository read scope).
{{fluxSopsKey}}
{{applyStep}}. `kubectl apply -f cdk8s-dist/<cluster>/fluxcd-git/`: Flux takes over from there.

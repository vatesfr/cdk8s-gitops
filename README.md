# cdk8s-gitops

[![CI](https://github.com/vatesfr/cdk8s-gitops/actions/workflows/ci.yaml/badge.svg)](https://github.com/vatesfr/cdk8s-gitops/actions/workflows/ci.yaml)
[![npm](https://img.shields.io/npm/v/@vates/cdk8s-gitops)](https://www.npmjs.com/package/@vates/cdk8s-gitops)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Write your Kubernetes manifests in TypeScript with [cdk8s](https://cdk8s.io), commit what they
render, and let Flux deploy it. **The diff of a pull request is exactly what changes in the
cluster.**

cdk8s-gitops is the tooling around that idea: Helm charts with typed values, vendored sources,
checks for the CI, encrypted secrets, and a Renovate setup where a chart upgrade arrives as a
pull request that already contains the new manifests.

## Why

With Helm or Kustomize applied by a GitOps engine, a pull request shows the intent (a version,
a value), not the result. What a chart upgrade really changes is only visible once deployed.
Helm values are untyped YAML: a misspelled key is silently ignored.

cdk8s-gitops turns this around:

- **You review the output.** The manifests are synthesized into `cdk8s-dist/` and committed.
  The CI fails if they differ from what the code generates.
- **Helm values are typed.** The types are generated from each chart's `values.schema.json` (or
  inferred from its `values.yaml`): a wrong key is a compile error, and your editor completes
  the right ones.
- **Every input is in git.** Charts, manifests, CRDs, dashboards and alerting rules are
  declared with their version in `charts.yaml` and vendored into the repository. The synth
  needs no network, and a version bump is a diff.
- **Upgrades come ready to review.** With the Renovate preset, a chart bump PR contains the
  re-vendored chart, the regenerated types and the new manifests. A PR that changes nothing
  deployed can be merged automatically.

## What it looks like

Declare a chart in `charts.yaml`:

```yaml
k8sApiVersion: 1.37.0
helmCharts:
  - repo: oci://quay.io/jetstack/charts
    name: cert-manager
    revision: 1.21.2
```

`npm run vendor` downloads it into `vendor/`, and generates a constant with its path and the
types of its values. Use them in a chart:

```ts
import { Construct } from "constructs";
import { applyChartNamespace, Chart, DeepPartial, Helm } from "@vates/cdk8s-gitops";
import { CERT_MANAGER_CHART_DIR } from "../config-vendor";
import { CertManagerValues } from "../imports/helm-values/cert-manager";

export class CertManager extends Chart {
  constructor(scope: Construct, id: string) {
    super(scope, id);
    const helm = new Helm<DeepPartial<CertManagerValues>>(this, "cert-manager", {
      chart: CERT_MANAGER_CHART_DIR,
      namespace: "cert-manager",
      values: { crds: { enabled: true }, replicaCount: 2 } // typed: a wrong key does not compile
    });
    // helm template leaves the namespace out of the objects: set it
    applyChartNamespace(helm, "cert-manager");
  }
}
```

`npm run synth` writes one file per object, with stable names, under
`cdk8s-dist/prod/cert-manager/`: `Deployment.cert-manager.k8s.yaml`,
`Service.cert-manager.k8s.yaml`… You commit them. When Renovate later bumps `revision` to
`1.21.3`, its pull request contains the new chart and the manifest diff, for example:

```diff
--- a/cdk8s-dist/prod/cert-manager/Deployment.cert-manager.k8s.yaml
+++ b/cdk8s-dist/prod/cert-manager/Deployment.cert-manager.k8s.yaml
-          image: quay.io/jetstack/cert-manager-controller:v1.21.2
+          image: quay.io/jetstack/cert-manager-controller:v1.21.3
```

You review that diff, merge, and Flux applies it.

## Getting started

**In an existing cdk8s project:**

```bash
npm install @vates/cdk8s-gitops
```

Then add a `charts.yaml` and the scripts of [Project setup](docs/project.md).

**A new repository, ready for Flux**, with mise, sops, the CI and Renovate:

```bash
npx --yes @vates/cdk8s-gitops init --age-recipient age1... --k8s-version 1.37.3
```

[Getting started](docs/getting-started.md) goes from a workstation with nothing installed to a
cluster deployed by Flux.

## Requirements

The library itself needs node (22 or later) and helm, with `cdk8s` and `constructs` as peer
dependencies. Some commands need more: `git` and `curl` (`vendor`), `kubeconform`
(`kubeconform`), `sops` (`secrets`).

Around it, `init` and the guides assume an opinionated stack. Each part is optional:

- [mise](https://mise.jdx.dev) for the tools and tasks;
- [Flux](https://fluxcd.io) as the GitOps engine (the manifests work with any engine that
  applies a directory, such as Argo CD);
- [sops](https://getsops.io) with [age](https://age-encryption.org) for the secrets;
- GitHub or [Gitea](https://about.gitea.com) Actions for the CI and a self-hosted
  [Renovate](https://docs.renovatebot.com).

## Documentation

| Guide | |
| --- | --- |
| [Getting started](docs/getting-started.md) | from nothing to a cluster deployed by Flux; `init` |
| [Training](docs/training/README.md) | a 2-hour hands-on training, from an empty repository to a kind cluster |
| [Project setup](docs/project.md) | the layout, `charts.yaml`, charts with typed Helm values, the scripts |
| [Commands and checks](docs/commands.md) | `vendor`, `synth`, the checks of the CI, `ci`, `new` |
| [Secrets](docs/secrets.md) | Secrets written as code, encrypted with sops and age |
| [Renovate](docs/renovate.md) | the preset, the release age, the automerge of what deploys nothing |
| [Flux](docs/flux.md) | the Kustomizations of an environment, pruning, recovery, alerting |
| [Pod Security](docs/pod-security.md) | the Pod Security levels of the namespaces, tested |
| [Cilium upgrades](docs/cilium.md) | the pre-flight check before merging a Cilium upgrade |
| [Configuration](docs/configuration.md) | the paths and settings of a project |
| [API reference](docs/README.md) | everything the package exports |

## Status

cdk8s-gitops runs the Kubernetes clusters of [Vates](https://vates.tech), where it was
extracted from. It is still in 0.x: the API may change between minor versions, and the
[changelog](CHANGELOG.md) says how to upgrade. Next on the roadmap: the promotion of a commit
from one environment to another.

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report a
vulnerability privately, as described in [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE)

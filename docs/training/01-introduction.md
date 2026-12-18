# 1. Introduction (10 min)

## The problem

In a classic GitOps repository, what is committed is **the intent**: a `HelmRelease` with a
version and values, a Kustomize overlay. For a review:

- **the diff of a pull request does not show what changes in the cluster.**
  `version: 1.21.2 → 1.21.3` may change an image, an RBAC rule or a CRD: you find out once it is
  deployed;
- **Helm values are untyped YAML**: a misspelled key is silently ignored;
- **the sources are elsewhere** (Helm repositories, URLs): a render depends on the network and
  on a state outside the repository.

## The idea of cdk8s-gitops

> **The diff of a pull request is exactly what changes in the cluster.**

1. The manifests are **written in TypeScript** with [cdk8s](https://cdk8s.io), the Helm charts
   included, with typed values.
2. `mise synth` **renders** them into `cdk8s-dist/`, one file per object, and **the render is
   committed**.
3. The CI fails if `cdk8s-dist/` is not what the code renders.
4. Flux applies `cdk8s-dist/` as is: no Helm, no Kustomize in the cluster.

You review the final YAML, not an intent.

## The layout of a repository

![The layout of a repository: you write cdk8s/charts.yaml, the apps in cdk8s/src/*.ts and the secrets in clear in cdk8s/src/secrets/*.ts (gitignored); mise regenerate vendors the charts and generates their types into vendor/ and src/imports/, mise synth renders the manifests into cdk8s-dist/<env>/<app>/, mise sops encrypts the Secrets into cdk8s-secrets/<env>/<app>/, all committed and reviewed; after the merge, Flux decrypts and applies them as is; mise ci checks that the generated files are exactly the output of the code](../images/repository-layout.svg)

- **`mise ci`** runs locally the checks of the CI: format, lint, tests, vendoring, synth up to
  date, kubeconform, images, secrets, namespaces.
- **Renovate** (not set up today) opens the upgrade pull requests, which already contain the
  re-vendored chart, the new types and the new manifests. Module 8 does it by hand.

## cdk8s in 1 minute

| cdk8s | Meaning |
| --- | --- |
| `App` | an output directory: here, an app of `cdk8s-dist/prod/` |
| `Chart` | a group of objects (not a Helm chart) |
| `new k8s.KubeDeployment(this, "id", {...})` | a Kubernetes object, typed from the 1.37 API |
| `new Helm(this, "id", { chart, values })` | `helm template` at synth time: the objects of the chart |
| construct | a class creating objects: reused, with parameters |

Next: [2. The repository](02-repository.md).

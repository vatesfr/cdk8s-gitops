# Changelog

## 0.2.0

- License: Apache-2.0
- `kubeconform`: the custom resources are validated against the schemas of the CRDs of the project (synthesized `<app>-crds/`, vendored `capi/` and `crds/`), before the CRDs-catalog: the versions the cluster runs, and the CRDs the catalog does not have
- `check-images`: private images, with the credentials of the Docker config (`dockerAuths`)
- `check-images`: a registry sending several `WWW-Authenticate` challenges (Gitea: Bearer and Basic) failed with "Invalid URL": only the Bearer one is read

## 0.1.0

First version, extracted from the tooling of the internal-it-kubernetes repositories:

- `Helm`, `Chart`, `CustomApp`, `applyChartNamespace`, `helmObject`, `splitCollidingFiles`, `moveCrds`, `loadHelmValues`, `toYamlString`
- `cdk8s-gitops vendor`, `update-imports`, `check-synth`, `kubeconform`, `check-images`
- the paths of a project in the `cdk8s-gitops` field of its package.json

Changes from the original tooling:

- Git sources: the `charts` paths are checked out too (only `paths` were)
- HTTP sources: `curl --fail` (an error page was saved as the file)

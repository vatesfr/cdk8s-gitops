# Changelog

## 0.1.0

First version, extracted from the tooling of the internal-it-kubernetes repositories:

- `Helm`, `Chart`, `CustomApp`, `applyChartNamespace`, `helmObject`, `splitCollidingFiles`, `moveCrds`, `loadHelmValues`, `toYamlString`
- `cdk8s-gitops vendor`, `update-imports`, `check-synth`, `kubeconform`, `check-images`
- the paths of a project in the `cdk8s-gitops` field of its package.json

Changes from the original tooling:

- Git sources: the `charts` paths are checked out too (only `paths` were)
- HTTP sources: `curl --fail` (an error page was saved as the file)

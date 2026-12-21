# Documentation

| Guide | |
| --- | --- |
| [Getting started](getting-started.md) | from nothing to a cluster deployed by Flux; `init` |
| [Training](training/README.md) | a 2-hour hands-on training, from an empty repository to a kind cluster |
| [Project setup](project.md) | the layout, `charts.yaml`, charts with typed Helm values, the scripts |
| [Commands and checks](commands.md) | `vendor`, `synth`, the checks of the CI, `ci`, `new` |
| [Secrets](secrets.md) | Secrets written as code, encrypted with sops and age |
| [Renovate](renovate.md) | the preset, the release age, the automerge of what deploys nothing |
| [Flux](flux.md) | the Kustomizations of an environment, pruning, recovery, alerting |
| [Pod Security](pod-security.md) | the Pod Security levels of the namespaces, tested |
| [Cilium upgrades](cilium.md) | the pre-flight check before merging a Cilium upgrade |
| [Configuration](configuration.md) | the paths and settings of a project |

## API reference

What the package exports, by topic: the whole public API. Anything else is internal and may
change in any version, and the modules of `lib/` cannot be imported. If you need something that
is not exported, open an issue.

Two entry points: `@vates/cdk8s-gitops`, what the code of a project imports (the constructs, the
helpers of its tests), and `@vates/cdk8s-gitops/tooling`, the commands as functions
([Tooling](#tooling)). The types are in `lib/index.d.ts` and `lib/tooling.d.ts`.

### Charts and apps

| Export | |
| --- | --- |
| `Helm<Values>`, `DeepPartial` | `cdk8s.Helm` with typed values, the `--kube-version` of `charts.yaml` and the `--api-versions` of `HELM_API_VERSIONS` ([Project setup](project.md#building-blocks)) |
| `Chart`, `CustomApp`, `CustomAppProps` | stable object names, one file per object, the CRDs of an app in `<app>-crds/`, the images pinned by the lock of the project ([`pin-images`](commands.md#pin-images)) |
| `PinnedImagesExporter`, `PINNED_IMAGES_EXPORTER_IMAGE` | the status of the images the cluster runs pinned by digest, as metrics ([`pin-images`](commands.md#watching-the-pinned-images)) |
| `ImageLock`, `readImageLock`, `ImagePinResolver`, `imageLockOf`, `pinImage`, `pinImagesInText`, `isPinned` | the images pinned by digest, for a construct writing images out of the objects (as `CapiComponents` does) |
| `applyChartNamespace`, `ChartNamespaceOptions`, `helmObject` | the namespace `helm template` leaves out; an object of a chart, to patch it |
| `SharedSecret`, `RegistryPullSecret` | the same Secret in several namespaces; an image pull Secret ([Secrets](secrets.md)) |

The constructs expose the objects they create as readonly properties, to patch them
(`addJsonPatch`): `SharedSecret.secrets`, `FluxKustomizations.gitRepository`, `.rootKustomization`
and `.kustomizations` (a map by name), `PinnedImagesExporter.deployment` (and its other objects),
`CapiComponents.configMap`, `XoTokensExporter.deployment` (its Roles by namespace in `.roles`).

### Flux

| Export | |
| --- | --- |
| `FluxKustomizations`, `fluxApps` | the GitRepository and the Kustomizations of an environment ([Flux](flux.md)) |
| `conditionHealthCheck`, `HealthCheckExpr` | when Flux finds a custom resource ready ([Flux](flux.md#health-checks)) |
| `disablePrune`, `ObjectKind`, `FLUX_PRUNE_ANNOTATION` (`PRUNE_ANNOTATION`: deprecated, its old name) | objects Flux never deletes |
| `forceJobs`, `FLUX_FORCE_ANNOTATION` | Jobs recreated when they change |
| `fluxStateMetricsValues`, `FluxStateMetricsValues`, `FLUX_RESOURCES`, `fluxResourceProblems` | the Ready condition of Flux as a metric |

### Tests and operations

| Export | |
| --- | --- |
| `Namespaces`, `PodSecurity`, `DEFAULT_POD_SECURITY` | the namespaces of the apps, with their Pod Security level and their clusters ([Pod Security](pod-security.md#the-namespaces-of-the-apps)) |
| `CapiComponents`, `CAPI_VERSION_LABEL`, `CAPI_COMPRESSED_ANNOTATION`, `CAPI_COMPRESS_ABOVE` | a Cluster API provider installed by cluster-api-operator from the vendored files ([Cluster API providers](project.md#cluster-api-providers-from-git)) |
| `podSecurityLabels`, `podSecurityProblems`, `readManifests` | the Pod Security levels of the namespaces ([Pod Security](pod-security.md)) |
| `KubeObject` | a Kubernetes object of the manifests (`apiVersion`, `kind`, `metadata`, the rest `unknown`), what `podSecurityProblems`, `fluxResourceProblems` and the Cilium pre-flight check take |
| `XoTokensExporter`, `XoTokenSecret`, `XoTokenSecretFormat` | whether Xen Orchestra accepts the tokens of the cluster, and when they expire, as metrics ([Xen Orchestra tokens](project.md#watching-the-xen-orchestra-tokens)) |
| `ciliumPreflightMain`, `CILIUM_PREFLIGHT_VALUES` | the pre-flight check of a Cilium upgrade ([Cilium upgrades](cilium.md)) |

### Tooling

From `@vates/cdk8s-gitops/tooling` (the main entry point does not export them).

```ts
import { checkVendor, loadConfig } from "@vates/cdk8s-gitops/tooling";
```

The commands are exported as functions, for a script of the project: `vendor`,
`updateImports`, `checkSynth`, `kubeconform`, `checkProjectImages`, `pinImages`,
`checkPinned`, `manifestDigest`, `checkVendor`, `checkVersions`,
`runCi`, `newApp`, `newSecret`, `init`, `encryptSecrets`, `decryptSecrets`, `removeSecrets`, `checkSecrets`, and `automerge`
with the APIs it uses (`forgeApi`, `GiteaApi`, `GitHubApi`, `isPlatform`, `isMergeStyle`). Also `generateHelmValuesTypes`
(the types of the values of Helm charts), `distImages` (the images of the manifests), and
`secretsLayout` with `checkFile` (the secrets check of one file). What they say as they go
goes to the `reporter` of their options: `CONSOLE` by default, `collectingReporter()` to keep it
(its `lines`). `checkImages` is deprecated:
`checkProjectImages` is what `check-images` runs (the vendored images of Cluster API too, and
the lock of the images).
`loadConfig(dir)` reads the [configuration](configuration.md) of the project in `dir`, its
`root`: the commands work on it from any working directory (`projectPath(config, file)`, a
path of the configuration from the working directory). `loadChartsYaml` reads its `charts.yaml`,
checked by `chartsConfigErrors` (from both entry points). Its JSON Schema, for the editors, is
`@vates/cdk8s-gitops/charts.schema.json` ([Project setup](project.md#chartsyaml)).

| Command | |
| --- | --- |
| `cdk8s-gitops` | the commands of [Commands and checks](commands.md), `init` and `secrets` |
| `cdk8s-gitops-automerge` | the [automerge](renovate.md#automerge-of-what-deploys-nothing) of a Renovate pull request that deploys nothing |

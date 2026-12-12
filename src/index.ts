// The public API of the package (docs/README.md, "API reference"): what is not exported here
// or by tooling.ts (@vates/cdk8s-gitops/tooling) is internal and may change in any version. The
// `exports` of package.json forbid importing a module of lib/ directly.
//
// This entry point is what the code of a project imports: the constructs, and the helpers of
// its tests. Its modules import none of the tooling (eslint.config.js), which is in tooling.ts:
// once the deprecated re-exports at the end are removed, the synth loads none of it.

// Charts and apps
export {
  applyChartNamespace,
  Chart,
  CustomApp,
  CustomAppProps,
  DeepPartial,
  Helm,
  HELM_API_VERSIONS,
  helmObject,
  toYamlString,
  TypedHelmProps
} from "./wrapper";
export {
  dockerConfigJson,
  RegistryCredentials,
  RegistryPullSecret,
  RegistryPullSecretProps,
  SharedSecret,
  SharedSecretProps
} from "./shared-secret";
export { DEFAULT_POD_SECURITY, Namespaces, NamespacesProps, PodSecurity } from "./namespaces";
export {
  CAPI_COMPRESS_ABOVE,
  CAPI_COMPRESSED_ANNOTATION,
  CAPI_VERSION_LABEL,
  CapiComponents,
  CapiComponentsProps
} from "./capi";
export {
  PINNED_IMAGES_EXPORTER_IMAGE,
  PinnedImagesExporter,
  PinnedImagesExporterProps
} from "./pinned-images-exporter";
export {
  ImageLock,
  imageLockOf,
  ImagePinResolver,
  isPinned,
  pinImage,
  pinImagesInText,
  readImageLock
} from "./image-lock";

// Flux
export {
  conditionHealthCheck,
  disablePrune,
  FLUX_FORCE_ANNOTATION,
  FluxApp,
  fluxApps,
  FluxKustomizations,
  FluxKustomizationsProps,
  FluxSource,
  forceJobs,
  GitRef,
  HealthCheckExpr,
  ObjectKind,
  PRUNE_ANNOTATION
} from "./flux";
export {
  FLUX_RESOURCES,
  FLUX_STATE_METRIC,
  FluxResource,
  fluxResourceProblems,
  fluxStateMetricsValues
} from "./flux-state-metrics";

// Tests and operations
export {
  PodSecurityLevel,
  PodSecurityMode,
  PodSecurityOptions,
  podSecurityLabels,
  podSecurityProblems,
  readManifests
} from "./pod-security";
export {
  CILIUM_PREFLIGHT_VALUES,
  ciliumPreflightMain,
  CiliumPreflightOptions,
  Kubectl,
  preflightObjects,
  runCiliumPreflight
} from "./cilium-preflight";

// Configuration
export { AppRegistration, CiStep, DEFAULT_CONFIG, loadConfig, ProjectConfig } from "./config";
export {
  ChartsConfig,
  chartsConfigErrors,
  GitRepository,
  HelmChart,
  loadChartsYaml,
  UrlSource
} from "./charts-yaml";

// Deprecated: the tooling, now in @vates/cdk8s-gitops/tooling (tooling.ts). Still exported
// here until a later minor version, so that a project importing them keeps building.
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  vendor
} from "./vendor";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  updateImports
} from "./imports";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  generateHelmValuesTypes
} from "./helm-values-types";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  checkSynth,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  kubeconform
} from "./checks";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  checkImages,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  distImages,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  manifestDigest,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  tagOnlyImages
} from "./check-images";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  checkPinned,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  checkProjectImages,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  pinImages,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  PinImagesOptions,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  PinImagesResult,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  ProjectImagesCheck
} from "./pin-images";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  checkVendor
} from "./check-vendor";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  checkVersions
} from "./check-versions";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  CI_COMMANDS,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  CiResult,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  ciSummary,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  runCi
} from "./ci";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  newApp,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  NewAppOptions
} from "./new-app";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  newSecret,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  SECRET_TYPES,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  SecretType
} from "./new-secret";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  init,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  InitOptions
} from "./init";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  checkSecrets,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  checkStagedSecrets,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  decryptSecrets,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  encryptSecrets,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  removeSecrets
} from "./secrets";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  automerge,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  AutomergeOptions,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  AutomergeResult,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  ChangedFile,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  ForgeApi,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  forgeApi,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  GiteaApi,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  GitHubApi,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  Platform,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  PLATFORMS,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  protectedPaths,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  PullRequest
} from "./automerge";
export {
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  checkFile,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  SecretsLayout,
  /** @deprecated import it from @vates/cdk8s-gitops/tooling */
  secretsLayout
} from "./secrets-check";

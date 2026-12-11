// The public API of the package (docs/README.md, "API reference"): what is not exported here
// is internal and may change in any version. The `exports` of package.json forbid importing a
// module of lib/ directly.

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
export { checkFile, SecretsLayout, secretsLayout } from "./secrets-check";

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

// Tooling: the commands, as functions
export { vendor } from "./vendor";
export { updateImports } from "./imports";
export { generateHelmValuesTypes } from "./helm-values-types";
export { checkSynth, kubeconform } from "./checks";
export { checkImages, distImages, manifestDigest, tagOnlyImages } from "./check-images";
export {
  checkPinned,
  checkProjectImages,
  pinImages,
  PinImagesOptions,
  PinImagesResult,
  ProjectImagesCheck
} from "./image-lock";
export { checkVendor } from "./check-vendor";
export { checkVersions } from "./check-versions";
export { CI_COMMANDS, CiResult, ciSummary, runCi } from "./ci";
export { newApp, NewAppOptions } from "./new-app";
export { newSecret, SECRET_TYPES, SecretType } from "./new-secret";
export { init, InitOptions } from "./init";
export {
  checkSecrets,
  checkStagedSecrets,
  decryptSecrets,
  encryptSecrets,
  removeSecrets
} from "./secrets";
export {
  automerge,
  AutomergeOptions,
  AutomergeResult,
  ChangedFile,
  ForgeApi,
  forgeApi,
  GiteaApi,
  GitHubApi,
  Platform,
  PLATFORMS,
  protectedPaths,
  PullRequest
} from "./automerge";

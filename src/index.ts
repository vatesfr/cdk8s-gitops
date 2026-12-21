// The public API of the package (docs/README.md, "API reference"): what is not exported here
// or by tooling.ts (@vates/cdk8s-gitops/tooling) is internal and may change in any version. The
// `exports` of package.json forbid importing a module of lib/ directly.
//
// This entry point is what the code of a project imports: the constructs, and the helpers of
// its tests. It imports none of the tooling (eslint.config.js), which is in tooling.ts: the synth
// loads none of it.

// Charts and apps
export { Chart, CustomApp, CustomAppProps, toYamlString } from "./app";
export { DeepPartial, Helm, HELM_API_VERSIONS, helmObject, TypedHelmProps } from "./helm";
export { applyChartNamespace, ChartNamespaceOptions } from "./chart-namespace";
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
// Xen Orchestra
export { XoTokenSecret } from "./xo/common";
export { XoTokenSecretFormat } from "./xo/credentials";
export { XoTokensExporter, XoTokensExporterProps } from "./xo/tokens-exporter";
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
  FLUX_PRUNE_ANNOTATION,
  FluxApp,
  fluxApps,
  FluxKustomizations,
  FluxKustomizationsProps,
  FluxSecrets,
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
  fluxStateMetricsValues,
  FluxStateMetricsValues
} from "./flux-state-metrics";

// Tests and operations
export { KubeObject } from "./files";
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
export {
  AppRegistration,
  CiStep,
  DEFAULT_CONFIG,
  loadConfig,
  ProjectConfig,
  projectPath
} from "./config";
export {
  ChartsConfig,
  chartsConfigErrors,
  GitRepository,
  HelmChart,
  loadChartsYaml,
  UrlSource
} from "./charts-yaml";

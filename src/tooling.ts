// The tooling of a project, @vates/cdk8s-gitops/tooling: the commands of the CLI as functions
// (vendor, the checks of the CI, pin-images, secrets, init, automerge...), for a script of a
// project. The constructs and the helpers of its tests are in the main entry point (index.ts),
// which never imports this one: the synth loads none of these modules.

// Configuration, the argument of most of them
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

// The commands
export { vendor, VendorOptions } from "./vendor";
export { updateImports } from "./imports";
export { generateHelmValuesTypes, HelmValuesTypesOptions } from "./helm-values-types";
export { checkSynth, kubeconform } from "./checks";
export { checkImages, distImages, tagOnlyImages } from "./check-images";
export { manifestDigest } from "./registry";
export {
  checkPinned,
  checkProjectImages,
  pinImages,
  PinImagesOptions,
  PinImagesResult,
  ProjectImagesCheck
} from "./pin-images";
export { checkNamespaces } from "./check-namespaces";
export { checkVendor } from "./check-vendor";
export { checkVersions } from "./check-versions";
export { CI_COMMANDS, CiOptions, CiResult, ciSummary, runCi } from "./ci";
export { collectingReporter, CONSOLE, Reporter } from "./report";
export { newApp, NewAppOptions } from "./new-app";
export { isSecretType, newSecret, NewSecretOptions, SECRET_TYPES, SecretType } from "./new-secret";
export { init } from "./init";
export { InitOptions } from "./init/options";
export {
  checkSecrets,
  checkStagedSecrets,
  DecryptOptions,
  decryptSecrets,
  EncryptOptions,
  encryptSecrets,
  listSecrets,
  ListSecretsOptions,
  ListedSecret,
  removeSecrets,
  SecretClearState,
  SecretsOptions,
  SecretsFile,
  secretsTable
} from "./secrets";
export { checkFile, SecretsLayout, secretsLayout } from "./secrets-check";
export {
  addAge,
  addAgeCluster,
  AgeList,
  AgeRecipient,
  ageTable,
  listAge,
  reencryptSecrets,
  removeAge,
  renameAge
} from "./secrets-age";
export { AgeKey, AgeRule, checkSopsConfig, SopsConfig, UnmanagedSopsConfig } from "./sops-config";
export { Sops, SopsEncryptOptions, SopsType } from "./sops";
export { automerge, AutomergeOptions, AutomergeResult, protectedPaths } from "./automerge";
export {
  ChangedFile,
  ForgeApi,
  forgeApi,
  GiteaApi,
  GitHubApi,
  isMergeStyle,
  isPlatform,
  MERGE_STYLES,
  MergeStyle,
  Platform,
  PLATFORMS,
  PullRequest
} from "./forge";

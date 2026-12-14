// The versions of the files of a new project that the package does not depend on itself;
// the rest are its own (package.json). Renovate bumps them all in the project afterwards, and
// here (renovate.json of this repository: the `// renovate:` comments).
// renovate: datasource=npm depName=cdk8s-cli
export const CDK8S_CLI_VERSION = "^2.207.93";
// renovate: datasource=npm depName=renovate
export const RENOVATE_VERSION = "45.30.2";
export const MISE_TOOLS: Readonly<Record<string, string>> = {
  // the major version: a new one is a choice (an LTS), not a bump
  node: "24",
  // renovate: datasource=github-releases depName=helm/helm versioning=loose extractVersion=^v(?<version>\d+\.\d+)
  helm: "4.3",
  // renovate: datasource=github-releases depName=yannh/kubeconform extractVersion=^v(?<version>.*)$
  kubeconform: "0.8.0"
};
export const SOPS_TOOLS: Readonly<Record<string, string>> = {
  // renovate: datasource=github-releases depName=getsops/sops extractVersion=^v(?<version>.*)$
  sops: "3.13.3",
  // renovate: datasource=github-releases depName=FiloSottile/age extractVersion=^v(?<version>.*)$
  age: "1.4.0"
};

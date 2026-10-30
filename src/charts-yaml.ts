import * as fs from "fs";
import * as path from "path";
import { parse, stringify } from "yaml";

// A Helm chart, from an HTTP repository or an OCI registry (oci://...)
export interface HelmChart {
  readonly repo: string;
  readonly name: string;
  readonly revision: string;
}

// Paths of a Git repository at a revision: plain files (`paths`) or Helm charts (`charts`:
// path in the repository -> name of the vendored chart)
export interface GitRepository {
  readonly url: string;
  readonly revision: string;
  readonly paths?: string[];
  readonly charts?: Record<string, string>;
}

// A file published at a URL, vendored under a stable name (<name>.<ext>, the URL recorded
// in <file>.source: a new URL re-downloads it without renaming the file)
export interface UrlSource {
  readonly name: string;
  readonly url: string;
}

// charts.yaml: what a project vendors, and the Kubernetes version it targets
export interface ChartsConfig {
  // The Kubernetes version of the cluster: types of `cdk8s import`, Helm --kube-version
  k8sApiVersion?: string;
  helmCharts?: HelmChart[];
  gitRepositories?: GitRepository[];
  httpURLs?: string[];
  // Cluster API provider component manifests: their CRDs, for `cdk8s import` only (the
  // cluster-api-operator installs them at runtime), in <vendor>/capi/
  capiComponents?: UrlSource[];
  // Plain YAML to deploy (e.g. the CRDs of a release), in <vendor>/manifests/
  manifests?: UrlSource[];
  // CRDs an operator creates at runtime, for `cdk8s import` only, in <vendor>/crds/
  crdImports?: UrlSource[];
  // Grafana dashboards (JSON), in <vendor>/dashboards/
  dashboards?: UrlSource[];
  // Alerting and recording rules (Prometheus rule file or PrometheusRule), in <vendor>/rules/
  rules?: UrlSource[];
}

export function loadChartsYaml(file = "charts.yaml"): ChartsConfig {
  const chartsFile = path.resolve(file);
  if (!fs.existsSync(chartsFile)) {
    throw new Error(`charts.yaml not found at ${chartsFile}`);
  }
  return (parse(fs.readFileSync(chartsFile, "utf8")) ?? {}) as ChartsConfig;
}

// Rewrites charts.yaml in the canonical YAML format (stable diffs)
export function formatChartsYaml(file = "charts.yaml"): void {
  fs.writeFileSync(path.resolve(file), stringify(loadChartsYaml(file)));
}

// "1.37.0" -> "1.37". `k8sApiVersion` in charts.yaml is the single source of the target
// Kubernetes version: k8s types import, Helm `--kube-version`.
export function kubeMinorVersion(version: string | undefined): string {
  const match = /^v?(\d+)\.(\d+)(\.\d+)?$/.exec(String(version ?? ""));
  if (!match) {
    throw new Error(`Invalid k8sApiVersion in charts.yaml: ${JSON.stringify(version)}`);
  }
  return `${match[1]}.${match[2]}`;
}

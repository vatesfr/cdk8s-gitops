import * as fs from "fs";
import * as path from "path";
import { isCollection, isScalar, parse, parseDocument, visit } from "yaml";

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

// The sections of files downloaded from a URL: the kinds of URL_SOURCE_KINDS
export type UrlSourceSection = {
  [K in keyof ChartsConfig]-?: NonNullable<ChartsConfig[K]> extends UrlSource[] ? K : never;
}[keyof ChartsConfig];

// The keys of an entry of each list of charts.yaml: required, then optional
const ENTRY_KEYS: Record<string, { required: string[]; optional?: string[] }> = {
  helmCharts: { required: ["repo", "name", "revision"] },
  gitRepositories: { required: ["url", "revision"], optional: ["paths", "charts"] },
  capiComponents: { required: ["name", "url"] },
  manifests: { required: ["name", "url"] },
  crdImports: { required: ["name", "url"] },
  dashboards: { required: ["name", "url"] },
  rules: { required: ["name", "url"] }
};
const CHARTS_KEYS = ["k8sApiVersion", "httpURLs", ...Object.keys(ENTRY_KEYS)];
// The sections whose entries are vendored as <dir>/<name>.<ext>: a name once per section
const URL_SOURCE_SECTIONS = ["capiComponents", "manifests", "crdImports", "dashboards", "rules"];

const K8S_VERSION = /^v?(\d+)\.(\d+)(\.\d+)?$/;
// A name is a file or directory name of the vendor directory (no "/", nor "..")
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The number of single-character edits between a and b, ignoring case
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1].toLowerCase() === b[j - 1].toLowerCase();
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (same ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

function unknownKey(key: string, known: readonly string[]): string {
  const close = known.find((k) => editDistance(key, k) <= 2);
  return `unknown key "${key}"${close ? ` (did you mean "${close}"?)` : ""}`;
}

// A YAML scalar that is not a string (1.30 is the number 1.3): quoted, it is kept as written
function notString(value: unknown): string {
  return typeof value === "number" || typeof value === "boolean"
    ? `must be a string, quote it: "${String(value)}"`
    : "must be a string";
}

function urlError(value: string, protocols: readonly string[]): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `not a URL: ${value}`;
  }
  return protocols.includes(url.protocol) && url.hostname !== ""
    ? undefined
    : `not a ${protocols.map((p) => `${p}//`).join(" or ")} URL: ${value}`;
}

// A path inside the repository: relative, without ".."
function isRepositoryPath(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value !== "" &&
    !path.isAbsolute(value) &&
    !value.split("/").includes("..")
  );
}

function entryErrors(section: string, entry: Record<string, unknown>): string[] {
  const { required, optional = [] } = ENTRY_KEYS[section];
  const errors: string[] = [];
  for (const key of Object.keys(entry)) {
    if (!required.includes(key) && !optional.includes(key)) {
      errors.push(unknownKey(key, [...required, ...optional]));
    }
  }
  for (const key of required) {
    const value = entry[key];
    if (value === undefined || value === null || value === "") {
      errors.push(`missing "${key}"`);
    } else if (typeof value !== "string") {
      errors.push(`"${key}" ${notString(value)}`);
    } else if (key === "name" && !NAME.test(value)) {
      errors.push(`"name" must be a file name (letters, digits, ".", "_", "-"): ${value}`);
    } else if (key === "repo" || key === "url") {
      // a Helm repository over HTTP or an OCI registry; the others, files over HTTP
      const protocols = key === "repo" ? ["https:", "http:", "oci:"] : ["https:", "http:"];
      const error = urlError(value, protocols);
      if (error) {
        errors.push(`"${key}": ${error}`);
      }
    }
  }
  if (section === "gitRepositories") {
    const { paths, charts } = entry;
    if (paths === undefined && charts === undefined) {
      errors.push(`"paths" or "charts": what to vendor from the repository`);
    }
    if (paths !== undefined && (!Array.isArray(paths) || !paths.every(isRepositoryPath))) {
      errors.push(`"paths" must be a list of paths in the repository`);
    }
    if (
      charts !== undefined &&
      (!isObject(charts) ||
        !Object.entries(charts).every(
          ([p, name]) => isRepositoryPath(p) && typeof name === "string" && NAME.test(name)
        ))
    ) {
      errors.push(`"charts" must map a path in the repository to a chart name`);
    }
  }
  return errors;
}

// What is wrong in charts.yaml (its parsed content): an unknown key (a typo, silently ignored
// otherwise), a missing or mistyped value, a name that is not a file name, a URL that is not
// one, a source named twice in its section (the second would overwrite the first)
export function chartsConfigErrors(raw: unknown): string[] {
  if (raw === null || raw === undefined) {
    return [];
  }
  if (!isObject(raw)) {
    return ["must be a mapping (k8sApiVersion, helmCharts, ...)"];
  }
  const errors: string[] = [];
  for (const key of Object.keys(raw)) {
    if (!CHARTS_KEYS.includes(key)) {
      errors.push(unknownKey(key, CHARTS_KEYS));
    }
  }
  const version = raw.k8sApiVersion;
  if (version !== undefined) {
    if (typeof version !== "string") {
      errors.push(`k8sApiVersion ${notString(version)}`);
    } else if (!K8S_VERSION.test(version)) {
      errors.push(`k8sApiVersion must be a Kubernetes version (1.37.0): ${version}`);
    }
  }
  const httpURLs = raw.httpURLs;
  if (httpURLs !== undefined && httpURLs !== null) {
    if (!Array.isArray(httpURLs)) {
      errors.push("httpURLs must be a list of URLs");
    } else {
      httpURLs.forEach((url, i) => {
        const error = typeof url === "string" ? urlError(url, ["https:", "http:"]) : notString(url);
        if (error) {
          errors.push(`httpURLs[${i}]: ${error}`);
        }
      });
    }
  }
  for (const section of Object.keys(ENTRY_KEYS)) {
    const entries = raw[section];
    // `manifests:` with nothing under it: an empty list
    if (entries === undefined || entries === null) {
      continue;
    }
    if (!Array.isArray(entries)) {
      errors.push(`${section} must be a list`);
      continue;
    }
    const names = new Set<string>();
    entries.forEach((entry, i) => {
      if (!isObject(entry)) {
        const keys = ENTRY_KEYS[section].required.join(", ");
        errors.push(`${section}[${i}] must be a mapping (${keys})`);
        return;
      }
      const where = `${section}[${i}]${typeof entry.name === "string" ? ` (${entry.name})` : ""}`;
      errors.push(...entryErrors(section, entry).map((e) => `${where}: ${e}`));
      if (URL_SOURCE_SECTIONS.includes(section) && typeof entry.name === "string") {
        if (names.has(entry.name)) {
          errors.push(`${where}: "name" used twice in ${section}, it names the vendored file`);
        }
        names.add(entry.name);
      }
    });
  }
  return errors;
}

// The content of charts.yaml, checked (chartsConfigErrors)
export function loadChartsYaml(file = "charts.yaml"): ChartsConfig {
  const chartsFile = path.resolve(file);
  if (!fs.existsSync(chartsFile)) {
    throw new Error(`charts.yaml not found at ${chartsFile}`);
  }
  const raw: unknown = parse(fs.readFileSync(chartsFile, "utf8"));
  const errors = chartsConfigErrors(raw);
  if (errors.length > 0) {
    throw new Error(`${file} is invalid:\n  ${errors.join("\n  ")}`);
  }
  return (raw ?? {}) as ChartsConfig;
}

// Rewrites charts.yaml in the form the regexes of the Renovate preset read, line by line: block
// style (`[]` for an empty section), plain scalars where YAML allows them (`revision: v1.2.3`, not "v1.2.3"), no blank line
// inside a section (it ends the section for them). The comments are kept, and the blank lines
// before a section.
export function formatChartsYaml(file = "charts.yaml"): void {
  loadChartsYaml(file); // checked first
  const doc = parseDocument(fs.readFileSync(path.resolve(file), "utf8"));
  visit(doc, {
    Node(key, node, ancestors) {
      if (isCollection(node)) {
        node.flow = node.items.length === 0; // `helmCharts: []`, as init writes it
      } else if (isScalar(node)) {
        node.type = undefined; // the style the stringifier chooses: plain, unless ambiguous
      }
      // the key of a section: [document, the map of charts.yaml, its pair]
      if (!(key === "key" && ancestors.length === 3)) {
        node.spaceBefore = false;
      }
    }
  });
  fs.writeFileSync(path.resolve(file), doc.toString());
}

// "1.37.0" -> "1.37". `k8sApiVersion` in charts.yaml is the single source of the target
// Kubernetes version: k8s types import, Helm `--kube-version`.
export function kubeMinorVersion(version: string | undefined): string {
  const match = K8S_VERSION.exec(String(version ?? ""));
  if (!match) {
    throw new Error(`Invalid k8sApiVersion in charts.yaml: ${JSON.stringify(version)}`);
  }
  return `${match[1]}.${match[2]}`;
}

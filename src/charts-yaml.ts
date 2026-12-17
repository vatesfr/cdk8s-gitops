import * as fs from "fs";
import * as path from "path";
import { isCollection, isScalar, parse, parseDocument, visit } from "yaml";
import { URL_SOURCE_KINDS } from "./vendor-layout";

// A Helm chart, from an HTTP repository or an OCI registry (oci://...)
export interface HelmChart {
  readonly repo: string;
  readonly name: string;
  readonly revision: string;
  // The values the chart needs to render its CRDs (cert-manager: `crds: { enabled: true }`):
  // their types imported from the vendored chart, and merged into the values of its Helm
  readonly crdValues?: Record<string, unknown>;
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

// A JSON Schema (draft-07)
export type JsonSchema = Record<string, unknown>;

// A value of charts.yaml, declared once for its errors (chartsConfigErrors) and its JSON Schema
// (charts.schema.json, with which an editor completes and checks charts.yaml). The schema is
// close to the errors, not all of them: a URL is a pattern there, a name used twice not seen.
interface Field<T> {
  readonly schema: JsonSchema;
  // What is wrong with `value`, named `label` in the messages (a missing value: the mapping's)
  readonly errors: (value: unknown, label: string) => string[];
  // Never set: the type of the value, which Fields checks against ChartsConfig
  readonly type?: T;
}
type Optional<T> = Field<T> & { readonly optional: true };

// The fields of a mapping of type T: one per key, of its type, optional when the key is. A
// field missing, unknown or of another type than in ChartsConfig does not compile.
type Fields<T> = {
  readonly [K in keyof T]-?: undefined extends T[K]
    ? Optional<NonNullable<T[K]>>
    : Field<T[K]> & { readonly optional?: never };
};

const K8S_VERSION = /^v?(\d+)\.(\d+)(\.\d+)?$/;
// A name is a file or directory name of the vendor directory (no "/", nor "..")
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// A path inside a repository: relative, without a ".." segment
const REPOSITORY_PATH = /^(?!\/)(?!(.*\/)?\.\.(\/|$)).+$/;
const HTTP = ["https:", "http:"];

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

// A string, and what `check` finds wrong with it
function string(
  schema: JsonSchema = {},
  check: (value: string, label: string) => string | undefined = () => undefined
): Field<string> {
  return {
    schema: { type: "string", minLength: 1, ...schema },
    errors: (value, label) => {
      const error =
        typeof value === "string" ? check(value, label) : `${label} ${notString(value)}`;
      return error === undefined ? [] : [error];
    }
  };
}

function matching(pattern: RegExp, what: string): Field<string> {
  return string({ pattern: pattern.source }, (value, label) =>
    pattern.test(value) ? undefined : `${label} must be ${what}: ${value}`
  );
}

function url(protocols: readonly string[]): Field<string> {
  const schemes = protocols.map((p) => p.slice(0, -1)).join("|");
  return string({ format: "uri", pattern: `^(${schemes})://[^/]` }, (value, label) => {
    const error = urlError(value, protocols);
    return error && `${label}: ${error}`;
  });
}

const text = string();
const fileName = matching(NAME, 'a file name (letters, digits, ".", "_", "-")');

const repositoryPaths: Field<string[]> = {
  schema: { type: "array", items: { type: "string", pattern: REPOSITORY_PATH.source } },
  errors: (value, label) =>
    Array.isArray(value) && value.every((p) => typeof p === "string" && REPOSITORY_PATH.test(p))
      ? []
      : [`${label} must be a list of paths in the repository`]
};

const chartNames: Field<Record<string, string>> = {
  schema: {
    type: "object",
    propertyNames: { pattern: REPOSITORY_PATH.source },
    additionalProperties: { type: "string", pattern: NAME.source }
  },
  errors: (value, label) =>
    isObject(value) &&
    Object.entries(value).every(
      ([p, name]) => REPOSITORY_PATH.test(p) && typeof name === "string" && NAME.test(name)
    )
      ? []
      : [`${label} must map a path in the repository to a chart name`]
};

const values: Field<Record<string, unknown>> = {
  schema: { type: "object" },
  errors: (value, label) => (isObject(value) ? [] : [`${label} must be a mapping of values`])
};

// A chart whose crdValues come before its revision: the Renovate preset reads repo, name and
// revision on lines in a row
function afterRevision(field: Field<HelmChart>): Field<HelmChart> {
  return {
    ...field,
    errors: (value, label) => {
      const errors = field.errors(value, label);
      if (isObject(value) && errors.length === 0) {
        const keys = Object.keys(value);
        if (
          keys.indexOf("crdValues") >= 0 &&
          keys.indexOf("crdValues") < keys.indexOf("revision")
        ) {
          errors.push(
            `${label}: "crdValues" must come after "revision" (Renovate reads repo, name and ` +
              "revision in a row)"
          );
        }
      }
      return errors;
    }
  };
}

function optional<T>(field: Field<T>): Optional<T> {
  return { ...field, optional: true };
}

function described<F extends Field<unknown>>(description: string, field: F): F {
  return { ...field, schema: { description, ...field.schema } };
}

// A section: a list (`manifests:` with nothing under it, an empty one), each entry named by its
// name in the messages. `uniqueNames`: a name once, it names the vendored file.
function list<T>(item: Field<T>, options: { of?: string; uniqueNames?: boolean } = {}): Field<T[]> {
  return {
    schema: { type: ["array", "null"], items: item.schema },
    errors: (value, label) => {
      if (value === null) {
        return [];
      }
      if (!Array.isArray(value)) {
        return [`${label} must be a list${options.of ? ` of ${options.of}` : ""}`];
      }
      const names = new Set<string>();
      return value.flatMap((entry, i) => {
        const name = isObject(entry) && typeof entry.name === "string" ? entry.name : undefined;
        const where = `${label}[${i}]${name === undefined ? "" : ` (${name})`}`;
        const errors = item.errors(entry, where);
        if (options.uniqueNames && name !== undefined) {
          if (names.has(name)) {
            errors.push(`${where}: "name" used twice in ${label}, it names the vendored file`);
          }
          names.add(name);
        }
        return errors;
      });
    }
  };
}

// A mapping of `fields`, an unknown key reported (a typo, silently ignored otherwise) with the
// key it is close to. `anyOf`: at least one of these keys, and why. Its keys are named as they
// are at the top of charts.yaml (no label), quoted after the label of an entry.
function mapping<T>(
  fields: Fields<T>,
  anyOf?: { keys: (keyof T & string)[]; why: string }
): Field<T> {
  const entries = Object.entries(fields) as [string, Field<unknown> & { optional?: true }][];
  const keys = entries.map(([key]) => key);
  const required = entries.filter(([, field]) => !field.optional).map(([key]) => key);
  return {
    schema: {
      type: "object",
      properties: Object.fromEntries(entries.map(([key, field]) => [key, field.schema])),
      ...(required.length > 0 && { required }),
      ...(anyOf && { anyOf: anyOf.keys.map((key) => ({ required: [key] })) }),
      additionalProperties: false
    },
    errors: (value, label) => {
      if (!isObject(value)) {
        return [`${label} must be a mapping (${required.join(", ")})`];
      }
      const named = (key: string) => (label ? `"${key}"` : key);
      const errors = Object.keys(value)
        .filter((key) => !keys.includes(key))
        .map((key) => unknownKey(key, keys));
      for (const [key, field] of entries) {
        const v = value[key];
        if (!field.optional && (v === undefined || v === null || v === "")) {
          errors.push(`missing ${named(key)}`);
        } else if (v !== undefined) {
          errors.push(...field.errors(v, named(key)));
        }
      }
      if (anyOf && anyOf.keys.every((key) => value[key] === undefined)) {
        errors.push(`${anyOf.keys.map(named).join(" or ")}: ${anyOf.why}`);
      }
      return label ? errors.map((e) => `${label}: ${e}`) : errors;
    }
  };
}

const URL_SOURCE = mapping<UrlSource>({ name: fileName, url: url(HTTP) });

// The URL sections, from the table of their kinds
const URL_SECTIONS = Object.fromEntries(
  Object.entries(URL_SOURCE_KINDS).map(([section, { description, dir, files }]) => [
    section,
    optional(
      described(
        `${description}: vendor/${dir}/<name>${files[0].ext}`,
        list(URL_SOURCE, { uniqueNames: true })
      )
    )
  ])
) as { [S in UrlSourceSection]: Optional<UrlSource[]> };

const CHARTS = mapping<ChartsConfig>({
  k8sApiVersion: optional(
    described(
      "The Kubernetes version of the clusters: the types of `cdk8s import`, the --kube-version " +
        "of Helm, the schemas of kubeconform",
      matching(K8S_VERSION, "a Kubernetes version (1.37.0)")
    )
  ),
  helmCharts: optional(
    described(
      "Helm charts: vendor/<host>/<path>/<name>@<revision>",
      list(
        afterRevision(
          mapping<HelmChart>({
            repo: described(
              "An HTTP repository or an OCI registry (oci://)",
              url([...HTTP, "oci:"])
            ),
            name: fileName,
            revision: text,
            crdValues: optional(
              described(
                "The values the chart needs to render its CRDs (cert-manager: crds: {enabled: " +
                  "true}): their types imported without a synth, and merged into the values of " +
                  "its Helm. After revision",
                values
              )
            )
          })
        )
      )
    )
  ),
  gitRepositories: optional(
    described(
      "Paths of Git repositories at a revision: vendor/<host>/<path>@<revision>/",
      list(
        mapping<GitRepository>(
          {
            url: url(HTTP),
            revision: text,
            paths: optional(described("Plain files, vendored by their base name", repositoryPaths)),
            charts: optional(
              described("Helm charts: path in the repository -> name of the chart", chartNames)
            )
          },
          { keys: ["paths", "charts"], why: "what to vendor from the repository" }
        )
      )
    )
  ),
  httpURLs: optional(
    described("URLs of plain files: vendor/<host>/<path>", list(url(HTTP), { of: "URLs" }))
  ),
  ...URL_SECTIONS
});

// What is wrong in charts.yaml (its parsed content): an unknown key, a missing or mistyped
// value, a name that is not a file name, a URL that is not one, a source named twice in its
// section (the second would overwrite the first)
export function chartsConfigErrors(raw: unknown): string[] {
  if (raw === null || raw === undefined) {
    return [];
  }
  if (!isObject(raw)) {
    return ["must be a mapping (k8sApiVersion, helmCharts, ...)"];
  }
  return CHARTS.errors(raw, "");
}

// The JSON Schema of charts.yaml, shipped as charts.schema.json (`mise run charts-schema`)
export const CHARTS_SCHEMA_FILE = path.join(__dirname, "..", "charts.schema.json");

export function chartsSchema(): JsonSchema {
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "charts.yaml of @vates/cdk8s-gitops",
    description:
      "What the apps deploy from outside, vendored into vendor/, and the Kubernetes version " +
      "of the clusters",
    ...CHARTS.schema
  };
}

export function writeChartsSchema(): void {
  fs.writeFileSync(CHARTS_SCHEMA_FILE, JSON.stringify(chartsSchema(), null, 2) + "\n");
}

// The content of charts.yaml, checked (chartsConfigErrors)
export function loadChartsYaml(file = "charts.yaml"): ChartsConfig {
  const chartsFile = path.resolve(file);
  if (!fs.existsSync(chartsFile)) {
    throw new Error(`${file} not found`);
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

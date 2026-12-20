import * as fs from "fs";
import * as path from "path";
import type {
  ChartsConfig,
  GitRepository,
  HelmChart,
  UrlSource,
  UrlSourceSection
} from "./charts-yaml";

// Where `vendor` puts each source of charts.yaml in the vendor directory, and the constant of
// its path in vendorConfigFile: pure, read by `vendor` (which downloads), `check-vendor`, and
// the validation of charts.yaml (the sections of URL_SOURCE_KINDS).

// The suffix of the constant of a kind of source, after the key of its name
export type ConstantSuffix =
  "_CHART_DIR" | "_COMPONENTS" | "_METADATA" | "_MANIFEST" | "_DASHBOARD" | "_RULES";

export interface VendoredSource {
  // Name of the constant: <KEY><suffix>
  key: string;
  suffix?: ConstantSuffix;
  // Path of the vendored file or directory, relative to the project
  path: string;
}

// A file vendored from each source of a URL section: <dir>/<name><ext>
interface UrlSourceFile {
  readonly ext: string;
  // its constant, none for a file the code never reads (crdImports: `cdk8s import` only)
  readonly suffix?: ConstantSuffix;
  // a file of the same release, derived from the declared URL: what it is in the messages
  readonly derived?: { readonly what: string; readonly url: (url: string) => string };
}

export interface UrlSourceKind {
  // What the section holds (charts.schema.json)
  readonly description: string;
  // The directory of the section in the vendor directory
  readonly dir: string;
  readonly files: readonly UrlSourceFile[];
}

// The metadata.yaml of a Cluster API provider: next to its components in the release (the
// contract of the providers), what cluster-api-operator reads with them (the version and the
// contract of each release series) when it installs them from a ConfigMap
export function capiMetadataUrl(componentsUrl: string): string {
  return componentsUrl.replace(/[^/]*$/, "metadata.yaml");
}

// The sections of charts.yaml whose entries (name, url) are files downloaded from a URL, in the
// order of their constants. A new section of UrlSource in ChartsConfig must be added here: its
// validation, its files, its constants, its download and its check all come from this table.
export const URL_SOURCE_KINDS: { readonly [S in UrlSourceSection]: UrlSourceKind } = {
  // the ConfigMap cluster-api-operator installs a provider from (capiComponentsConfigMap)
  capiComponents: {
    description:
      "Cluster API provider components (the components.yaml of a release): their CRDs for " +
      "`cdk8s import`, and for cluster-api-operator with the metadata.yaml of the release",
    dir: "capi",
    files: [
      { ext: ".yaml", suffix: "_COMPONENTS" },
      {
        ext: ".metadata.yaml",
        suffix: "_METADATA",
        derived: { what: "metadata", url: capiMetadataUrl }
      }
    ]
  },
  manifests: {
    description: "Plain YAML to deploy (e.g. the CRDs of a release)",
    dir: "manifests",
    files: [{ ext: ".yaml", suffix: "_MANIFEST" }]
  },
  crdImports: {
    description: "CRDs an operator creates at runtime, for `cdk8s import` only",
    dir: "crds",
    files: [{ ext: ".yaml" }]
  },
  dashboards: {
    description: "Grafana dashboards (JSON)",
    dir: "dashboards",
    files: [{ ext: ".json", suffix: "_DASHBOARD" }]
  },
  rules: {
    description: "Alerting and recording rules (a Prometheus rule file or a PrometheusRule)",
    dir: "rules",
    files: [{ ext: ".yaml", suffix: "_RULES" }]
  }
};

// A file vendored from a URL, the URL recorded in <path>.source: a new URL re-downloads it
// without renaming the file
export interface UrlFile {
  // In the messages: the section, and what a derived file is ("capiComponents metadata")
  readonly kind: string;
  readonly name: string;
  readonly url: string;
  readonly path: string;
  readonly suffix?: ConstantSuffix;
}

// "cert-manager" -> "CERT_MANAGER"
export function toKey(name: string): string {
  const key = name
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2");
  const upper = key.toUpperCase() || "ITEM";
  // the name of a constant: never a leading digit ("1password" -> _1PASSWORD)
  return /^[0-9]/.test(upper) ? `_${upper}` : upper;
}

// The directories of the vendor directory of the sources that are not files of a URL section
export function vendorPaths(vendorDir: string) {
  return {
    helmChart: (chart: HelmChart) => {
      const url = new URL(chart.repo);
      return path.join(
        vendorDir,
        `${url.hostname}${url.pathname}`,
        `${chart.name}@${chart.revision}`
      );
    },
    gitRepository: (repo: GitRepository) => {
      const url = new URL(repo.url);
      return path.join(vendorDir, `${url.hostname}${url.pathname}@${repo.revision}`);
    },
    httpUrl: (rawUrl: string) => {
      const url = new URL(rawUrl);
      return path.join(vendorDir, url.hostname, url.pathname.replace(/^\//, ""));
    }
  };
}

// The path of the (first) file of a source of a URL section
export function urlSourcePath(vendorDir: string, section: UrlSourceSection, source: UrlSource) {
  const { dir, files } = URL_SOURCE_KINDS[section];
  return path.join(vendorDir, dir, `${source.name}${files[0].ext}`);
}

// The files of the URL sections, in the order of URL_SOURCE_KINDS: each source, then the files
// derived from it
export function urlFiles(cfg: ChartsConfig, vendorDir: string): UrlFile[] {
  return Object.entries(URL_SOURCE_KINDS).flatMap(([section, { dir, files }]) =>
    (cfg[section as UrlSourceSection] ?? []).flatMap((source) =>
      files.map((file) => ({
        kind: file.derived ? `${section} ${file.derived.what}` : section,
        name: source.name,
        url: file.derived ? file.derived.url(source.url) : source.url,
        path: path.join(vendorDir, dir, `${source.name}${file.ext}`),
        suffix: file.suffix
      }))
    )
  );
}

// The file recording the URL a file was downloaded from
export function urlRecordFile(file: string): string {
  return `${file}.source`;
}

// The URL `file` was downloaded from, undefined when not recorded
export function readRecordedUrl(file: string): string | undefined {
  try {
    return fs.readFileSync(urlRecordFile(file), "utf8").trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw err;
  }
}

// What is vendored of a Git repository in `dir`: each path (by its base name), each chart
export function gitRepositoryEntries(repo: GitRepository, dir: string): string[] {
  return [
    ...(repo.paths ?? []).map((p) => path.join(dir, path.basename(p))),
    ...Object.values(repo.charts ?? {}).map((name) => path.join(dir, name))
  ];
}

// A vendored source of CRDs to deploy: a Helm chart (rendered with `values`) or a file of
// `manifests`. `vendor` writes its CRDs, one file each, to crdsDirOf(path), for `cdk8s import`:
// their types without a synth.
export interface CrdSource {
  // In the messages: "helmCharts cert-manager"
  readonly what: string;
  readonly kind: "chart" | "manifest";
  readonly path: string;
  // The values the chart renders its CRDs with (crdValues of charts.yaml)
  readonly values?: Record<string, unknown>;
}

// The directory of the CRDs of the source at `source`, next to it
export function crdsDirOf(source: string): string {
  return `${source}.crds`;
}

export function crdSources(cfg: ChartsConfig, vendorDir: string): CrdSource[] {
  const paths = vendorPaths(vendorDir);
  return [
    ...(cfg.helmCharts ?? []).map((chart) => ({
      what: `helmCharts ${chart.name}`,
      kind: "chart" as const,
      path: paths.helmChart(chart),
      ...(chart.crdValues && { values: chart.crdValues })
    })),
    ...(cfg.gitRepositories ?? []).flatMap((repo) =>
      Object.values(repo.charts ?? {}).map((name) => ({
        what: `gitRepositories ${name}`,
        kind: "chart" as const,
        path: path.join(paths.gitRepository(repo), name)
      }))
    ),
    ...(cfg.manifests ?? []).map((source) => ({
      what: `manifests ${source.name}`,
      kind: "manifest" as const,
      path: urlSourcePath(vendorDir, "manifests", source)
    }))
  ];
}

// The paths `vendor` writes for charts.yaml: each source, the URL recorded next to each file
// vendored from a URL, the CRDs of the sources that deploy some
export function declaredVendorPaths(cfg: ChartsConfig, vendorDir: string): Set<string> {
  const paths = vendorPaths(vendorDir);
  return new Set<string>([
    ...(cfg.helmCharts ?? []).map(paths.helmChart),
    ...(cfg.gitRepositories ?? []).flatMap((r) => gitRepositoryEntries(r, paths.gitRepository(r))),
    ...(cfg.httpURLs ?? []).map(paths.httpUrl),
    ...urlFiles(cfg, vendorDir).flatMap((f) => [f.path, urlRecordFile(f.path)]),
    ...crdSources(cfg, vendorDir).map((s) => crdsDirOf(s.path))
  ]);
}

// What the vendor directory has that no source of charts.yaml vendors, sorted: a source removed
// (a Helm chart, a Git repository, a URL, a whole section), the old revision of a chart, a file
// put there by hand. `vendor` deletes them, `check-vendor` reports them: else they stay in git
// forever, and a chart still importing one builds from a source no longer declared. The entries
// starting with "." (a .gitkeep) are left. `vendorDir`, and the paths returned, relative to
// `root` (the project), unless absolute.
export function undeclaredVendorPaths(
  cfg: ChartsConfig,
  vendorDir: string,
  root: string
): string[] {
  const at = (file: string) => (path.isAbsolute(file) ? file : path.join(root, file));
  const declared = declaredVendorPaths(cfg, vendorDir);
  // the directories on the way to a declared path: what they hold besides is undeclared
  const ancestors = new Set<string>();
  for (const file of declared) {
    for (let dir = path.dirname(file); !ancestors.has(dir) && dir !== path.dirname(dir);) {
      ancestors.add(dir);
      dir = path.dirname(dir);
    }
  }
  const undeclared: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of fs.readdirSync(at(dir), { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.name.startsWith(".") || declared.has(full)) {
        continue;
      }
      if (entry.isDirectory() && ancestors.has(full)) {
        visit(full);
      } else {
        undeclared.push(full);
      }
    }
  };
  if (fs.existsSync(at(vendorDir))) {
    visit(path.normalize(vendorDir));
  }
  return undeclared.sort();
}

// The constants of vendorConfigFile: one per vendored source a chart uses
export function vendoredSources(cfg: ChartsConfig, vendorDir: string): VendoredSource[] {
  const paths = vendorPaths(vendorDir);
  const sources: VendoredSource[] = [];

  for (const chart of cfg.helmCharts ?? []) {
    sources.push({ key: toKey(chart.name), suffix: "_CHART_DIR", path: paths.helmChart(chart) });
  }
  for (const repo of cfg.gitRepositories ?? []) {
    const base = paths.gitRepository(repo);
    for (const p of repo.paths ?? []) {
      sources.push({ key: toKey(p), path: path.join(base, path.basename(p)) });
    }
    for (const chartName of Object.values(repo.charts ?? {})) {
      sources.push({
        key: toKey(chartName),
        suffix: "_CHART_DIR",
        path: path.join(base, chartName)
      });
    }
  }
  for (const rawUrl of cfg.httpURLs ?? []) {
    // the extension of the file only, not a dot of a directory (v1.2/LICENSE)
    const pathname = new URL(rawUrl).pathname.replace(/^\//, "").replace(/\.[^./]+$/, "");
    sources.push({ key: toKey(pathname), path: paths.httpUrl(rawUrl) });
  }
  for (const file of urlFiles(cfg, vendorDir)) {
    if (file.suffix) {
      sources.push({ key: toKey(file.name), suffix: file.suffix, path: file.path });
    }
  }

  // the same name with another suffix is another constant (VMAGENT_DASHBOARD, VMAGENT_RULES)
  const used = new Map<string, number>();
  for (const s of sources) {
    const name = `${s.key}${s.suffix ?? ""}`;
    const n = used.get(name) ?? 0;
    used.set(name, n + 1);
    if (n > 0) {
      s.key = `${s.key}_${n + 1}`;
    }
  }
  return sources;
}

export function vendorConfigModule(sources: VendoredSource[]): string {
  const lines = [
    "// Generated by `cdk8s-gitops vendor` from charts.yaml. Do not edit.",
    ...sources.map((s) => `export const ${s.key}${s.suffix ?? ""} = ${JSON.stringify(s.path)};`)
  ];
  return lines.join("\n") + "\n";
}

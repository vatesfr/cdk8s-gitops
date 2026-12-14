import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import {
  ChartsConfig,
  formatChartsYaml,
  GitRepository,
  HelmChart,
  loadChartsYaml,
  UrlSource
} from "./charts-yaml";
import { ProjectConfig, projectPath } from "./config";
import { withTempDir } from "./files";
import { generateHelmValuesTypes } from "./helm-values-types";
import { errorMessage } from "./util";

// Downloads what charts.yaml declares into the vendor directory (committed: the synth needs
// no network, and a bump is a reviewable diff), and generates the module of their paths
// (vendorConfigFile: one constant per source, e.g. CERT_MANAGER_CHART_DIR) and the types of
// the values of the Helm charts. What is already vendored at the declared revision or URL is
// not downloaded again (--force does).

export interface VendoredSource {
  // Name of the constant: <KEY><suffix>
  key: string;
  suffix?: string;
  // Path of the vendored file or directory, relative to the project
  path: string;
}

// "cert-manager" -> "CERT_MANAGER"
export function toKey(name: string): string {
  const key = name
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2");
  return (key.startsWith("_") ? "" : key.toUpperCase()) || "ITEM";
}

// True when a file vendored from a URL must be (re)downloaded: when forced, when the file is
// missing, or when its recorded source URL differs from the one now declared in charts.yaml
// (a revision bump: the file name stays the same, the .source marker tells the change).
export function needsDownload(
  exists: boolean,
  recordedUrl: string | undefined,
  url: string,
  force = false
): boolean {
  return force || !exists || recordedUrl !== url;
}

// The directories of the vendor directory, by kind of source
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
    },
    capiComponent: (c: UrlSource) => path.join(vendorDir, "capi", `${c.name}.yaml`),
    capiMetadata: (c: UrlSource) => path.join(vendorDir, "capi", `${c.name}.metadata.yaml`),
    manifest: (m: UrlSource) => path.join(vendorDir, "manifests", `${m.name}.yaml`),
    crdImport: (c: UrlSource) => path.join(vendorDir, "crds", `${c.name}.yaml`),
    dashboard: (d: UrlSource) => path.join(vendorDir, "dashboards", `${d.name}.json`),
    rules: (r: UrlSource) => path.join(vendorDir, "rules", `${r.name}.yaml`)
  };
}

// The metadata.yaml of a Cluster API provider: next to its components in the release (the
// contract of the providers), what cluster-api-operator reads with them (the version and the
// contract of each release series) when it installs them from a ConfigMap
export function capiMetadataUrl(componentsUrl: string): string {
  return componentsUrl.replace(/[^/]*$/, "metadata.yaml");
}

// The sources vendored from a URL, each kind in a directory of the vendor directory (the
// metadata of the Cluster API providers next to their components)
export function urlSourceKinds(
  cfg: ChartsConfig,
  vendorDir: string
): [string, readonly UrlSource[] | undefined, (s: UrlSource) => string][] {
  const paths = vendorPaths(vendorDir);
  return [
    ["capiComponents", cfg.capiComponents, paths.capiComponent],
    [
      "capiComponents metadata",
      cfg.capiComponents?.map((c) => ({ name: c.name, url: capiMetadataUrl(c.url) })),
      paths.capiMetadata
    ],
    ["manifests", cfg.manifests, paths.manifest],
    ["crdImports", cfg.crdImports, paths.crdImport],
    ["dashboards", cfg.dashboards, paths.dashboard],
    ["rules", cfg.rules, paths.rules]
  ];
}

// What is vendored of a Git repository in `dir`: each path (by its base name), each chart
export function gitRepositoryEntries(repo: GitRepository, dir: string): string[] {
  return [
    ...(repo.paths ?? []).map((p) => path.join(dir, path.basename(p))),
    ...Object.values(repo.charts ?? {}).map((name) => path.join(dir, name))
  ];
}

// The paths `vendor` writes for charts.yaml: each source, and the URL recorded next to each file
// vendored from a URL
export function declaredVendorPaths(cfg: ChartsConfig, vendorDir: string): Set<string> {
  const paths = vendorPaths(vendorDir);
  const declared = new Set<string>([
    ...(cfg.helmCharts ?? []).map(paths.helmChart),
    ...(cfg.gitRepositories ?? []).flatMap((r) => gitRepositoryEntries(r, paths.gitRepository(r))),
    ...(cfg.httpURLs ?? []).map(paths.httpUrl)
  ]);
  for (const [, sources, file] of urlSourceKinds(cfg, vendorDir)) {
    for (const s of sources ?? []) {
      declared.add(file(s));
      declared.add(`${file(s)}.source`);
    }
  }
  return declared;
}

// What the vendor directory has that no source of charts.yaml vendors, sorted: a source removed
// (a Helm chart, a Git repository, a URL, a whole section), the old revision of a chart, a file
// put there by hand. `vendor` deletes them, `check-vendor` reports them: else they stay in git
// forever, and a chart still importing one builds from a source no longer declared. The entries
// starting with "." (a .gitkeep) are left. `vendorDir`, and the paths returned, relative to
// `root` (the project), unless absolute.
export function undeclaredVendorPaths(cfg: ChartsConfig, vendorDir: string, root = "."): string[] {
  const at = (file: string) => (path.isAbsolute(file) ? file : path.join(root, file));
  const declared = declaredVendorPaths(cfg, vendorDir);
  const undeclared: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of fs.readdirSync(at(dir), { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.name.startsWith(".") || declared.has(full)) {
        continue;
      }
      // a directory on the way to a declared path: what it holds besides is undeclared
      if (entry.isDirectory() && [...declared].some((d) => d.startsWith(full + path.sep))) {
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
    const pathname = new URL(rawUrl).pathname.replace(/^\//, "").replace(/\.[^.]+$/, "");
    sources.push({ key: toKey(pathname), path: paths.httpUrl(rawUrl) });
  }
  // the components of a Cluster API provider and their metadata: the ConfigMap
  // cluster-api-operator installs it from (capiComponentsConfigMap)
  for (const c of cfg.capiComponents ?? []) {
    sources.push({ key: toKey(c.name), suffix: "_COMPONENTS", path: paths.capiComponent(c) });
    sources.push({ key: toKey(c.name), suffix: "_METADATA", path: paths.capiMetadata(c) });
  }
  for (const m of cfg.manifests ?? []) {
    sources.push({ key: toKey(m.name), suffix: "_MANIFEST", path: paths.manifest(m) });
  }
  for (const d of cfg.dashboards ?? []) {
    sources.push({ key: toKey(d.name), suffix: "_DASHBOARD", path: paths.dashboard(d) });
  }
  for (const r of cfg.rules ?? []) {
    sources.push({ key: toKey(r.name), suffix: "_RULES", path: paths.rules(r) });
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

function execCmd(...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // the environment of `process` named: in Jest, the one of the test (a copy), which the
    // default (the environment of node) is not
    const proc = spawn(args[0], args.slice(1), {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env
    });
    const chunks: Buffer[] = [];
    proc.stdout?.on("data", (d) => chunks.push(d));
    proc.stderr?.on("data", (d) => chunks.push(d));
    proc.on("error", reject);
    proc.on("close", (code) => {
      const out = Buffer.concat(chunks).toString();
      if (code !== 0) {
        reject(new Error(out));
      } else {
        resolve(out);
      }
    });
  });
}

async function vendorHelm(chart: HelmChart, dest: string, force: boolean): Promise<void> {
  if (!force && fs.existsSync(dest)) {
    console.log(`Skipping Helm ${dest}`);
    return;
  }
  console.log(`Vendoring Helm ${dest}`);
  await withTempDir("vendor-", async (tmp) => {
    const cmd =
      new URL(chart.repo).protocol === "oci:"
        ? ["helm", "pull", `${chart.repo}/${chart.name}`]
        : ["helm", "pull", chart.name, "--repo", chart.repo];
    cmd.push("--version", chart.revision, "--untar", "--untardir", tmp);
    await execCmd(...cmd);

    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(path.join(tmp, chart.name), dest, { recursive: true });
    console.log(`Done Helm ${dest}`);
  });
}

async function vendorGit(repo: GitRepository, dest: string, force: boolean): Promise<void> {
  // a path added to the repository in charts.yaml, at the same revision: vendored again
  if (!force && gitRepositoryEntries(repo, dest).every((e) => fs.existsSync(e))) {
    console.log(`Skipping Git ${dest}`);
    return;
  }
  console.log(`Vendoring Git ${dest}`);
  await withTempDir("vendor-", async (tmp) => {
    const git = ["git", "--git-dir", path.join(tmp, ".git"), "--work-tree", tmp];
    await execCmd(
      "git",
      "clone",
      repo.url,
      "--branch",
      repo.revision,
      "--depth",
      "1",
      "--no-checkout",
      "--filter=tree:0",
      "--sparse",
      tmp
    );
    const sparse = [...(repo.paths ?? []), ...Object.keys(repo.charts ?? {})];
    await execCmd(...git, "sparse-checkout", "set", "--no-cone", ...sparse);
    await execCmd(...git, "checkout");

    // a path that is not in the repository at this revision (a typo, a file moved upstream):
    // nothing to vendor, which would otherwise be noticed only when a chart reads it
    const missing = sparse.filter((p) => !fs.existsSync(path.join(tmp, p)));
    if (missing.length > 0) {
      throw new Error(`${repo.url}@${repo.revision}: not in the repository: ${missing.join(", ")}`);
    }
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    for (const p of repo.paths ?? []) {
      fs.cpSync(path.join(tmp, p), path.join(dest, path.basename(p)), { recursive: true });
    }
    for (const [srcPath, chartName] of Object.entries(repo.charts ?? {})) {
      fs.cpSync(path.join(tmp, srcPath), path.join(dest, chartName), { recursive: true });
    }
    console.log(`Done Git ${dest}`);
  });
}

// A file downloaded from a URL to `dest`, the URL recorded in `dest`.source
async function vendorUrl(source: UrlSource, dest: string, force: boolean): Promise<void> {
  const sourceFile = `${dest}.source`;
  let recorded: string | undefined;
  try {
    recorded = fs.readFileSync(sourceFile, "utf8").trim();
  } catch {
    recorded = undefined;
  }
  if (!needsDownload(fs.existsSync(dest), recorded, source.url, force)) {
    console.log(`Skipping ${dest}`);
    return;
  }
  console.log(`Vendoring ${source.url} -> ${dest}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await execCmd("curl", "-L", "--fail", "--silent", "--show-error", source.url, "-o", dest);
  fs.writeFileSync(sourceFile, source.url + "\n");
}

async function vendorHttp(rawUrl: string, dest: string, force: boolean): Promise<void> {
  if (!force && fs.existsSync(dest)) {
    console.log(`Skipping HTTP ${rawUrl}`);
    return;
  }
  console.log(`Vendoring HTTP ${rawUrl}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await execCmd("curl", "-L", "--fail", "--silent", "--show-error", rawUrl, "-o", dest);
}

// Deletes `file`, then its parents left empty, up to the vendor directory
function removeVendored(vendorDir: string, file: string): void {
  fs.rmSync(file, { recursive: true, force: true });
  const root = path.resolve(vendorDir);
  for (let dir = path.dirname(path.resolve(file)); dir.startsWith(root + path.sep);) {
    if (fs.readdirSync(dir).length > 0) {
      return;
    }
    fs.rmdirSync(dir);
    dir = path.dirname(dir);
  }
}

export async function vendor(config: ProjectConfig, force = false): Promise<void> {
  // the paths of the messages and of the module relative to the project, the files at `at`
  const at = (file: string) => projectPath(config, file);
  // everything in it that charts.yaml does not declare is deleted: never the project itself
  const vendorDir = path.resolve(at(config.vendorDir));
  if (path.relative(vendorDir, path.resolve(config.root)).split(path.sep)[0] !== "..") {
    throw new Error(
      `vendorDir ${config.vendorDir}: the project is in it, it must be a directory of its own`
    );
  }
  formatChartsYaml(at(config.chartsFile));
  const cfg = loadChartsYaml(at(config.chartsFile));
  const paths = vendorPaths(at(config.vendorDir));

  // every download to its end, even after a failure: none left writing once this has thrown
  const downloads = await Promise.allSettled([
    ...(cfg.helmCharts ?? []).map((c) => vendorHelm(c, paths.helmChart(c), force)),
    ...(cfg.gitRepositories ?? []).map((r) => vendorGit(r, paths.gitRepository(r), force)),
    ...(cfg.httpURLs ?? []).map((u) => vendorHttp(u, paths.httpUrl(u), force)),
    ...(cfg.capiComponents ?? []).map((c) => vendorUrl(c, paths.capiComponent(c), force)),
    ...(cfg.capiComponents ?? []).map((c) =>
      vendorUrl({ name: c.name, url: capiMetadataUrl(c.url) }, paths.capiMetadata(c), force)
    ),
    ...(cfg.manifests ?? []).map((m) => vendorUrl(m, paths.manifest(m), force)),
    ...(cfg.crdImports ?? []).map((c) => vendorUrl(c, paths.crdImport(c), force)),
    ...(cfg.dashboards ?? []).map((d) => vendorUrl(d, paths.dashboard(d), force)),
    ...(cfg.rules ?? []).map((r) => vendorUrl(r, paths.rules(r), force))
  ]);
  const failures = downloads.flatMap((d) =>
    d.status === "rejected" ? [errorMessage(d.reason).trim()] : []
  );
  if (failures.length > 0) {
    // the module of the paths and the undeclared files left as they were: run it again
    throw new Error(`vendor failed:\n  ${failures.join("\n  ")}`);
  }

  const sources = vendoredSources(cfg, config.vendorDir);
  fs.mkdirSync(path.dirname(at(config.vendorConfigFile)), { recursive: true });
  fs.writeFileSync(at(config.vendorConfigFile), vendorConfigModule(sources));
  console.log(`${config.vendorConfigFile} updated (${sources.length} source(s))`);

  // an old revision, a source removed from charts.yaml, and the directories left empty
  for (const file of undeclaredVendorPaths(cfg, config.vendorDir, config.root)) {
    removeVendored(at(config.vendorDir), at(file));
    console.log(`Removed ${file} (not in ${config.chartsFile})`);
  }

  await generateHelmValuesTypes(
    sources.filter((s) => s.suffix === "_CHART_DIR").map((s) => s.path),
    config.helmValuesTypesDir,
    config.root
  );
}

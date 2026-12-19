import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { formatChartsYaml, GitRepository, HelmChart, loadChartsYaml } from "./charts-yaml";
import { ProjectConfig, projectPath } from "./config";
import { withTempDir } from "./files";
import { generateHelmValuesTypes } from "./helm-values-types";
import { errorMessage } from "./util";
import { writeCrds } from "./source-crds";
import {
  crdsDirOf,
  crdSources,
  gitRepositoryEntries,
  readRecordedUrl,
  undeclaredVendorPaths,
  urlFiles,
  urlRecordFile,
  vendorConfigModule,
  vendoredSources,
  vendorPaths
} from "./vendor-layout";

// Downloads what charts.yaml declares into the vendor directory (committed: the synth needs
// no network, and a bump is a reviewable diff), and generates the module of their paths
// (vendorConfigFile: one constant per source, e.g. CERT_MANAGER_CHART_DIR) and the types of
// the values of the Helm charts. What is already vendored at the declared revision or URL is
// not downloaded again (--force does). Where each source goes: vendor-layout.ts.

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

// A file downloaded from `url` to `dest`, the URL recorded next to it (urlRecordFile)
async function vendorUrl(url: string, dest: string, force: boolean): Promise<void> {
  if (!needsDownload(fs.existsSync(dest), readRecordedUrl(dest), url, force)) {
    console.log(`Skipping ${dest}`);
    return;
  }
  console.log(`Vendoring ${url} -> ${dest}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await execCmd("curl", "-L", "--fail", "--silent", "--show-error", url, "-o", dest);
  fs.writeFileSync(urlRecordFile(dest), url + "\n");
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

export interface VendorOptions {
  // Download every source again, even the ones already at their revision
  readonly force?: boolean;
}

export async function vendor(config: ProjectConfig, options: VendorOptions = {}): Promise<void> {
  const { force = false } = options;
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
    ...urlFiles(cfg, at(config.vendorDir)).map((f) => vendorUrl(f.url, f.path, force))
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

  // the CRDs of the charts and of the manifests, for update-imports: rendered again each time
  // (crdValues, the k8sApiVersion may have changed)
  for (const source of crdSources(cfg, config.vendorDir)) {
    const { files, error } = writeCrds(source, config.root, cfg.k8sApiVersion);
    if (error !== undefined) {
      console.warn(
        `WARN: ${source.what}: helm template fails with its default values and crdValues, ` +
          `its CRDs are imported after a synth (set the values it requires in crdValues):\n  ${error}`
      );
    } else if (files.size > 0) {
      console.log(`${crdsDirOf(source.path)}: ${files.size} CRD(s)`);
    }
  }

  await generateHelmValuesTypes(
    sources.filter((s) => s.suffix === "_CHART_DIR").map((s) => s.path),
    config.helmValuesTypesDir,
    config.root
  );
}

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
import { runProcessAsync } from "./process";
import { CONSOLE, Reporter } from "./report";

// Downloads what charts.yaml declares into the vendor directory (committed: the synth needs
// no network, and a bump is a reviewable diff), and generates the module of their paths
// (vendorConfigFile: one constant per source, e.g. CERT_MANAGER_CHART_DIR) and the types of
// the values of the Helm charts. What is already vendored at the declared revision or URL is
// not downloaded again (--force does). Where each source goes: vendor-layout.ts.

// a command, its output if it fails
const execCmd = (...args: string[]) => runProcessAsync(args[0], args.slice(1));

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

// Where a source is written before it replaces `dest`: an interrupted download leaves it, not a
// partial `dest` the next run would skip (and that vendor removes then, being undeclared)
const partial = (dest: string): string => `${dest}.partial`;

// `staged` (written whole) in place of `dest`
function replaceWith(staged: string, dest: string): void {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(staged, dest);
}

async function vendorHelm(chart: HelmChart, dest: string, { force, reporter }: Run): Promise<void> {
  if (!force && fs.existsSync(dest)) {
    reporter.info(`Skipping Helm ${dest}`);
    return;
  }
  reporter.info(`Vendoring Helm ${dest}`);
  await withTempDir("vendor-", async (tmp) => {
    const cmd =
      new URL(chart.repo).protocol === "oci:"
        ? ["helm", "pull", `${chart.repo}/${chart.name}`]
        : ["helm", "pull", chart.name, "--repo", chart.repo];
    cmd.push("--version", chart.revision, "--untar", "--untardir", tmp);
    await execCmd(...cmd);

    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.rmSync(partial(dest), { recursive: true, force: true });
    fs.cpSync(path.join(tmp, chart.name), partial(dest), { recursive: true });
    replaceWith(partial(dest), dest);
    reporter.info(`Done Helm ${dest}`);
  });
}

async function vendorGit(
  repo: GitRepository,
  dest: string,
  { force, reporter }: Run
): Promise<void> {
  // a path added to the repository in charts.yaml, at the same revision: vendored again
  if (!force && gitRepositoryEntries(repo, dest).every((e) => fs.existsSync(e))) {
    reporter.info(`Skipping Git ${dest}`);
    return;
  }
  reporter.info(`Vendoring Git ${dest}`);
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
    const staged = partial(dest);
    fs.rmSync(staged, { recursive: true, force: true });
    fs.mkdirSync(staged, { recursive: true });
    for (const p of repo.paths ?? []) {
      fs.cpSync(path.join(tmp, p), path.join(staged, path.basename(p)), { recursive: true });
    }
    for (const [srcPath, chartName] of Object.entries(repo.charts ?? {})) {
      fs.cpSync(path.join(tmp, srcPath), path.join(staged, chartName), { recursive: true });
    }
    replaceWith(staged, dest);
    reporter.info(`Done Git ${dest}`);
  });
}

// A file downloaded from `url` to `dest`, the URL recorded next to it (urlRecordFile)
async function vendorUrl(url: string, dest: string, { force, reporter }: Run): Promise<void> {
  if (!needsDownload(fs.existsSync(dest), readRecordedUrl(dest), url, force)) {
    reporter.info(`Skipping ${dest}`);
    return;
  }
  reporter.info(`Vendoring ${url} -> ${dest}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await execCmd("curl", "-L", "--fail", "--silent", "--show-error", url, "-o", partial(dest));
  replaceWith(partial(dest), dest);
  fs.writeFileSync(urlRecordFile(dest), url + "\n");
}

async function vendorHttp(rawUrl: string, dest: string, { force, reporter }: Run): Promise<void> {
  if (!force && fs.existsSync(dest)) {
    reporter.info(`Skipping HTTP ${rawUrl}`);
    return;
  }
  reporter.info(`Vendoring HTTP ${rawUrl}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await execCmd("curl", "-L", "--fail", "--silent", "--show-error", rawUrl, "-o", partial(dest));
  replaceWith(partial(dest), dest);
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
  // what it vendors, skips and removes (default: the console)
  readonly reporter?: Reporter;
}

// the options of a run, for each source
type Run = Required<VendorOptions>;

export async function vendor(config: ProjectConfig, options: VendorOptions = {}): Promise<void> {
  const run: Run = { force: options.force ?? false, reporter: options.reporter ?? CONSOLE };
  const { reporter } = run;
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

  // each source and where it goes: two going to the same place would download in parallel there,
  // each deleting what the other wrote
  const toVendor: { dest: string; download: () => Promise<void> }[] = [
    ...(cfg.helmCharts ?? []).map((c) => {
      const dest = paths.helmChart(c);
      return { dest, download: () => vendorHelm(c, dest, run) };
    }),
    ...(cfg.gitRepositories ?? []).map((r) => {
      const dest = paths.gitRepository(r);
      return { dest, download: () => vendorGit(r, dest, run) };
    }),
    ...(cfg.httpURLs ?? []).map((u) => {
      const dest = paths.httpUrl(u);
      return { dest, download: () => vendorHttp(u, dest, run) };
    }),
    ...urlFiles(cfg, at(config.vendorDir)).map((f) => ({
      dest: f.path,
      download: () => vendorUrl(f.url, f.path, run)
    }))
  ];
  const dests = toVendor.map((s) => s.dest);
  const twice = [...new Set(dests.filter((d, i) => dests.indexOf(d) !== i))];
  if (twice.length > 0) {
    throw new Error(
      `${config.chartsFile}: sources vendored to the same place (one entry each, a repository ` +
        `with all its paths): ${twice.join(", ")}`
    );
  }

  // every download to its end, even after a failure: none left writing once this has thrown
  const downloads = await Promise.allSettled(toVendor.map((s) => s.download()));
  // each failure named by its source: the output of curl or helm alone does not say which
  const failures = downloads.flatMap((d, i) =>
    d.status === "rejected" ? [`${toVendor[i].dest}: ${errorMessage(d.reason).trim()}`] : []
  );
  if (failures.length > 0) {
    // the module of the paths and the undeclared files left as they were: run it again
    throw new Error(`vendor failed:\n  ${failures.join("\n  ")}`);
  }

  const sources = vendoredSources(cfg, config.vendorDir);
  fs.mkdirSync(path.dirname(at(config.vendorConfigFile)), { recursive: true });
  fs.writeFileSync(at(config.vendorConfigFile), vendorConfigModule(sources));
  reporter.info(`${config.vendorConfigFile} updated (${sources.length} source(s))`);

  // an old revision, a source removed from charts.yaml, and the directories left empty
  for (const file of undeclaredVendorPaths(cfg, config.vendorDir, config.root)) {
    removeVendored(at(config.vendorDir), at(file));
    reporter.info(`Removed ${file} (not in ${config.chartsFile})`);
  }

  // the CRDs of the charts and of the manifests, for update-imports: rendered again each time
  // (crdValues, the k8sApiVersion may have changed)
  for (const source of crdSources(cfg, config.vendorDir)) {
    const { files, error } = writeCrds(source, config.root, cfg.k8sApiVersion);
    if (error !== undefined) {
      reporter.warn(
        `WARN: ${source.what}: helm template fails with its default values and crdValues, ` +
          `its CRDs are imported after a synth (set the values it requires in crdValues):\n  ${error}`
      );
    } else if (files.size > 0) {
      reporter.info(`${crdsDirOf(source.path)}: ${files.size} CRD(s)`);
    }
  }

  await generateHelmValuesTypes(
    sources.filter((s) => s.suffix === "_CHART_DIR").map((s) => s.path),
    config.helmValuesTypesDir,
    { root: config.root, reporter }
  );
}

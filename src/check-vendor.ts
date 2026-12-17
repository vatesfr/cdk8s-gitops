import * as fs from "fs";
import * as path from "path";
import { loadChartsYaml } from "./charts-yaml";
import { ProjectConfig, projectPath } from "./config";
import { readYaml } from "./files";
import { staleImportFiles } from "./imports";
import { staleCrds } from "./source-crds";
import {
  crdSources,
  gitRepositoryEntries,
  readRecordedUrl,
  undeclaredVendorPaths,
  urlFiles,
  vendoredSources,
  vendorPaths
} from "./vendor-layout";

// The constants of a vendorConfigFile (`export const NAME = "path";`, wrapped or not by the
// formatter of the project), by name
export function vendorConstants(content: string): Map<string, string> {
  const constants = new Map<string, string>();
  for (const [, name, value] of content.matchAll(
    /^export const (\w+)\s*=\s*("(?:[^"\\]|\\.)*");/gm
  )) {
    constants.set(name, JSON.parse(value) as string);
  }
  return constants;
}

// The errors of the vendored files against charts.yaml: what it declares now is what is
// vendored and what vendorConfigFile points to. A revision bumped without `vendor` (e.g. a
// Renovate PR whose post-upgrade tasks did not run) would otherwise pass the CI, the synth
// keeping the old vendored version.
export function checkVendor(config: ProjectConfig): string[] {
  // the paths of the messages relative to the project, the files read from `at` of them
  const at = (file: string) => projectPath(config, file);
  const cfg = loadChartsYaml(at(config.chartsFile));
  const paths = vendorPaths(config.vendorDir);
  const errors: string[] = [];

  for (const chart of cfg.helmCharts ?? []) {
    const dir = paths.helmChart(chart);
    const chartFile = path.join(dir, "Chart.yaml");
    if (!fs.existsSync(at(chartFile))) {
      errors.push(`${chart.name} ${chart.revision}: not vendored (${dir})`);
      continue;
    }
    // a leading v aside: the tag of a chart is not always its version
    const version = String(readYaml(at(chartFile)).version);
    if (version.replace(/^v/, "") !== chart.revision.replace(/^v/, "")) {
      errors.push(`${chart.name} ${chart.revision}: ${chartFile} is version ${version}`);
    }
  }

  for (const repo of cfg.gitRepositories ?? []) {
    const dir = paths.gitRepository(repo);
    if (!fs.existsSync(at(dir))) {
      errors.push(`${repo.url} ${repo.revision}: not vendored (${dir})`);
      continue;
    }
    // a path added to charts.yaml without `vendor`
    for (const missing of gitRepositoryEntries(repo, dir).filter((v) => !fs.existsSync(at(v)))) {
      errors.push(`${repo.url} ${repo.revision}: ${missing} not vendored`);
    }
  }

  for (const url of cfg.httpURLs ?? []) {
    if (!fs.existsSync(at(paths.httpUrl(url)))) {
      errors.push(`${url}: not vendored (${paths.httpUrl(url)})`);
    }
  }

  // the files vendored from a URL: the URL recorded next to each is the one declared now
  for (const { kind, name, url, path: file } of urlFiles(cfg, config.vendorDir)) {
    if (!fs.existsSync(at(file)) || readRecordedUrl(at(file)) !== url) {
      errors.push(`${kind} ${name}: ${url} not vendored (${file})`);
    } else if (file.endsWith(".json")) {
      try {
        JSON.parse(fs.readFileSync(at(file), "utf8"));
      } catch {
        errors.push(`${kind} ${name}: ${file} is not JSON`);
      }
    }
  }

  // the CRDs written next to the charts and the manifests: what they render now
  for (const source of crdSources(cfg, config.vendorDir)) {
    if (fs.existsSync(at(source.path))) {
      for (const stale of staleCrds(source, config.root, cfg.k8sApiVersion)) {
        errors.push(`${source.what}: ${stale} (vendor writes them again)`);
      }
    }
  }

  // nothing else: an old revision, a source removed from charts.yaml, a file put there by hand
  for (const file of undeclaredVendorPaths(cfg, config.vendorDir, config.root)) {
    errors.push(`${file} is not in ${config.chartsFile} (vendor deletes it)`);
  }

  // the types of an import removed from cdk8s.yaml (a CRD no longer rendered or vendored)
  for (const file of staleImportFiles(config)) {
    errors.push(
      `${file}: no import of ${config.cdk8sFile} generates it (update-imports removes it)`
    );
  }

  // vendorConfigFile: exactly the constants `vendor` generates from charts.yaml
  if (!fs.existsSync(at(config.vendorConfigFile))) {
    errors.push(`${config.vendorConfigFile} not found`);
  } else {
    const actual = vendorConstants(fs.readFileSync(at(config.vendorConfigFile), "utf8"));
    const expected = new Map(
      vendoredSources(cfg, config.vendorDir).map((s) => [`${s.key}${s.suffix ?? ""}`, s.path])
    );
    for (const [name, value] of expected) {
      if (actual.get(name) !== value) {
        errors.push(`${config.vendorConfigFile}: ${name} is not ${JSON.stringify(value)}`);
      }
    }
    for (const name of actual.keys()) {
      if (!expected.has(name)) {
        errors.push(`${config.vendorConfigFile}: ${name} is not in ${config.chartsFile}`);
      }
    }
  }
  return errors;
}

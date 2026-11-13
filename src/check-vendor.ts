import * as fs from "fs";
import * as path from "path";
import { parse } from "yaml";
import { loadChartsYaml, UrlSource } from "./charts-yaml";
import { ProjectConfig } from "./config";
import { vendoredSources, vendorPaths } from "./vendor";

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
  const cfg = loadChartsYaml(config.chartsFile);
  const paths = vendorPaths(config.vendorDir);
  const errors: string[] = [];

  for (const chart of cfg.helmCharts ?? []) {
    const dir = paths.helmChart(chart);
    const chartFile = path.join(dir, "Chart.yaml");
    if (!fs.existsSync(chartFile)) {
      errors.push(`${chart.name} ${chart.revision}: not vendored (${dir})`);
      continue;
    }
    // a leading v aside: the tag of a chart is not always its version
    const version = String(parse(fs.readFileSync(chartFile, "utf8")).version);
    if (version.replace(/^v/, "") !== chart.revision.replace(/^v/, "")) {
      errors.push(`${chart.name} ${chart.revision}: ${chartFile} is version ${version}`);
    }
    const others = fs
      .readdirSync(path.dirname(dir))
      .filter((d) => d.startsWith(`${chart.name}@`) && d !== path.basename(dir));
    for (const other of others) {
      errors.push(`${chart.name} ${chart.revision}: other revision left in the vendor: ${other}`);
    }
  }

  for (const repo of cfg.gitRepositories ?? []) {
    const dir = paths.gitRepository(repo);
    if (!fs.existsSync(dir)) {
      errors.push(`${repo.url} ${repo.revision}: not vendored (${dir})`);
      continue;
    }
    const name = path.basename(dir).replace(/@[^@]*$/, "");
    const others = fs
      .readdirSync(path.dirname(dir))
      .filter((d) => d.startsWith(`${name}@`) && d !== path.basename(dir));
    for (const other of others) {
      errors.push(`${repo.url} ${repo.revision}: other revision left in the vendor: ${other}`);
    }
  }

  for (const url of cfg.httpURLs ?? []) {
    if (!fs.existsSync(paths.httpUrl(url))) {
      errors.push(`${url}: not vendored (${paths.httpUrl(url)})`);
    }
  }

  // the files vendored from a URL: the URL recorded next to each is the one declared now, and
  // their directory holds nothing else (a source removed from charts.yaml)
  const urlSources: [string, UrlSource[] | undefined, (s: UrlSource) => string][] = [
    ["capiComponents", cfg.capiComponents, paths.capiComponent],
    ["manifests", cfg.manifests, paths.manifest],
    ["crdImports", cfg.crdImports, paths.crdImport],
    ["dashboards", cfg.dashboards, paths.dashboard],
    ["rules", cfg.rules, paths.rules]
  ];
  for (const [kind, sources, file] of urlSources) {
    const expected = new Set<string>();
    for (const source of sources ?? []) {
      const dest = file(source);
      expected.add(path.basename(dest));
      expected.add(`${path.basename(dest)}.source`);
      const recorded = fs.existsSync(`${dest}.source`)
        ? fs.readFileSync(`${dest}.source`, "utf8").trim()
        : undefined;
      if (!fs.existsSync(dest) || recorded !== source.url) {
        errors.push(`${kind} ${source.name}: ${source.url} not vendored (${dest})`);
      } else if (dest.endsWith(".json")) {
        try {
          JSON.parse(fs.readFileSync(dest, "utf8"));
        } catch {
          errors.push(`${kind} ${source.name}: ${dest} is not JSON`);
        }
      }
    }
    const dir = path.dirname(file({ name: "x", url: "" }));
    for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!expected.has(entry)) {
        errors.push(`${kind}: ${path.join(dir, entry)} is not in ${config.chartsFile}`);
      }
    }
  }

  // vendorConfigFile: exactly the constants `vendor` generates from charts.yaml
  if (!fs.existsSync(config.vendorConfigFile)) {
    errors.push(`${config.vendorConfigFile} not found`);
  } else {
    const actual = vendorConstants(fs.readFileSync(config.vendorConfigFile, "utf8"));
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

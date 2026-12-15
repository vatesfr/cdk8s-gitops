import * as fs from "fs";
import * as path from "path";
import { stringify } from "yaml";
import { formatChartsYaml, loadChartsYaml } from "./charts-yaml";
import { crdSourceDirs, ProjectConfig, projectPath } from "./config";
import { readYaml, walkFiles } from "./files";

// Writes the `imports` of cdk8s.yaml, for `cdk8s import` to generate the typed constructs:
//   - k8s at the k8sApiVersion of charts.yaml
//   - the CRDs synthesized into <crdSourceDir>/<app>-crds/ (CRDs of the vendored charts)
//   - the CRDs vendored for import only: Cluster API components (<vendor>/capi/) and the
//     crdImports of charts.yaml (<vendor>/crds/), created at runtime by an operator
// Each CRD is imported under the alias of its plural name (stable across versions: a bump
// changes the generated code, not cdk8s.yaml).

// What is read of cdk8s.yaml: its imports and where `cdk8s import` writes them (the rest kept
// as is when it is written again)
export interface Cdk8sYaml {
  readonly importDirectory?: string;
  readonly imports?: readonly string[];
  readonly [key: string]: unknown;
}

// The cdk8s.yaml of the project, undefined without it
export function readCdk8sYaml(config: ProjectConfig): Cdk8sYaml | undefined {
  const file = projectPath(config, config.cdk8sFile);
  if (!fs.existsSync(file)) {
    return undefined;
  }
  const cdk8s: unknown = readYaml(file) ?? {};
  if (typeof cdk8s !== "object" || cdk8s === null || Array.isArray(cdk8s)) {
    throw new Error(`${file}: not a map`);
  }
  const { importDirectory, imports } = cdk8s as Record<string, unknown>;
  if (importDirectory !== undefined && typeof importDirectory !== "string") {
    throw new Error(`${file}: importDirectory is not a string`);
  }
  if (
    imports !== undefined &&
    !(Array.isArray(imports) && imports.every((i) => typeof i === "string"))
  ) {
    throw new Error(`${file}: imports is not an array of strings`);
  }
  return cdk8s as Cdk8sYaml;
}

// The directory of the imports of `cdk8s import` (importDirectory of cdk8s.yaml), a path of the
// project
export function importDirectory(config: ProjectConfig, cdk8s = readCdk8sYaml(config)): string {
  return path.join(path.dirname(config.cdk8sFile), cdk8s?.importDirectory ?? "imports");
}

const CRD_FILE = /^.+-crds\/CustomResourceDefinition\.([^.]*)\..+\.k8s\.yaml$/;

// `<plural>:=<file>` for each CRD of the <app>-crds/ directories of `dists` (the environments),
// once each: the first one found. The paths of `dists` and of the files are relative to `root`
// (the project: cdk8s.yaml), unless absolute
export function collectLocalCrds(dists: string | readonly string[], root = "."): string[] {
  const imports: string[] = [];
  const seen = new Set<string>();
  const files = (typeof dists === "string" ? [dists] : dists).flatMap((dist) =>
    walkFiles(path.isAbsolute(dist) ? dist : path.join(root, dist))
      .map((f) => (path.isAbsolute(dist) ? f : path.relative(root, f)))
      .sort()
  );
  for (const file of files) {
    const match = CRD_FILE.exec(file);
    // A CRD can be rendered by more than one app: keep the first one
    if (!match || seen.has(match[1])) {
      continue;
    }
    seen.add(match[1]);
    imports.push(`${match[1]}:=${file}`);
  }
  return imports;
}

// `<name>:=<file>` for each <name>.yaml of a vendor directory (the .source markers and the
// metadata of the Cluster API providers, <name>.metadata.yaml, ignored). `dir` relative to
// `root`, unless absolute
export function collectVendoredCrds(dir: string, root = "."): string[] {
  const at = path.isAbsolute(dir) ? dir : path.join(root, dir);
  if (!fs.existsSync(at)) {
    return [];
  }
  return fs
    .readdirSync(at)
    .filter((f) => f.endsWith(".yaml") && !f.endsWith(".metadata.yaml"))
    .sort()
    .map((f) => `${f.replace(/\.yaml$/, "")}:=${path.join(dir, f)}`);
}

export function cdk8sImports(config: ProjectConfig): string[] {
  const charts = loadChartsYaml(projectPath(config, config.chartsFile));
  if (!charts.k8sApiVersion) {
    throw new Error(`k8sApiVersion missing in ${config.chartsFile}`);
  }
  return [
    `k8s@${charts.k8sApiVersion}`,
    ...collectLocalCrds(crdSourceDirs(config), config.root),
    ...collectVendoredCrds(path.join(config.vendorDir, "capi"), config.root),
    ...collectVendoredCrds(path.join(config.vendorDir, "crds"), config.root)
  ];
}

// The files `cdk8s import` generates in importDirectory for an import: <alias>.ts (k8s) or
// <alias>-<group>.ts, the alias being the name before `:=` (or `@`)
function generatedBy(file: string, imports: readonly string[]): boolean {
  return imports
    .map((i) => i.split(":=")[0].split("@")[0])
    .some((alias) => file === `${alias}.ts` || file.startsWith(`${alias}-`));
}

// The .ts files of the importDirectory of cdk8s.yaml that none of its imports generates any
// more: the types of a CRD no longer rendered or vendored, which `cdk8s import` never deletes.
// The subdirectories (helm-values/, ...) are not imports.
export function staleImportFiles(config: ProjectConfig): string[] {
  const at = (file: string) => projectPath(config, file);
  const cdk8s = readCdk8sYaml(config);
  if (cdk8s === undefined) {
    return [];
  }
  const dir = importDirectory(config, cdk8s);
  if (!fs.existsSync(at(dir))) {
    return [];
  }
  return fs
    .readdirSync(at(dir), { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .filter((e) => !generatedBy(e.name, cdk8s.imports ?? []))
    .map((e) => path.join(dir, e.name))
    .sort();
}

export function updateImports(config: ProjectConfig): void {
  formatChartsYaml(projectPath(config, config.chartsFile));
  const cdk8sFile = path.resolve(projectPath(config, config.cdk8sFile));
  const cdk8s = readCdk8sYaml(config);
  if (cdk8s === undefined) {
    throw new Error(`${cdk8sFile} not found. Run 'cdk8s init' first.`);
  }
  fs.writeFileSync(cdk8sFile, stringify({ ...cdk8s, imports: cdk8sImports(config) }));
  for (const file of staleImportFiles(config)) {
    fs.rmSync(projectPath(config, file));
    console.log(`Removed ${file} (no import of ${config.cdk8sFile} generates it)`);
  }
}

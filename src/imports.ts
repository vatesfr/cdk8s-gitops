import * as fs from "fs";
import * as path from "path";
import { stringify } from "yaml";
import { formatChartsYaml, loadChartsYaml } from "./charts-yaml";
import { crdSourceDirs, ProjectConfig, projectPath } from "./config";
import { readYaml, walkFiles } from "./files";
import { crdsDirOf, crdSources } from "./vendor-layout";
import { CONSOLE, Reporter } from "./report";

// Writes the `imports` of cdk8s.yaml, for `cdk8s import` to generate the typed constructs:
//   - k8s at the k8sApiVersion of charts.yaml
//   - the CRDs `vendor` renders from the vendored charts and manifests (<source>.crds/): no
//     synth needed
//   - the CRDs synthesized into <crdSourceDir>/<app>-crds/: the others (a chart that does not
//     render with its defaults, CRDs written in the code)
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

// The name of the CRD (<plural>.<group>) of a file of <app>-crds/, or of <source>.crds/
// (source-crds.ts)
const CRD_FILE = /^.+-crds\/CustomResourceDefinition\.([^/]+)\.k8s\.yaml$/;
const SOURCE_CRD_FILE = /\.crds\/([^/]+)\.yaml$/;

// The files of `dirs`, sorted per directory. Paths relative to `root`, unless absolute
function filesOf(dirs: readonly string[], root: string): string[] {
  return dirs.flatMap((dir) =>
    walkFiles(path.isAbsolute(dir) ? dir : path.join(root, dir))
      .map((f) => (path.isAbsolute(dir) ? f : path.relative(root, f)))
      .sort()
  );
}

// `<plural>:=<file>` for each CRD of the <source>.crds/ directories of `sourceDirs`, then of the
// <app>-crds/ directories of `dists` (the environments), once each (by its name: two groups have
// CRDs of the same plural, `clusters` of CloudNativePG and of Cluster API): the first one found. The
// paths of `dists`, `sourceDirs` and of the files are relative to `root` (the project:
// cdk8s.yaml), unless absolute
export function collectLocalCrds(
  dists: string | readonly string[],
  root: string,
  sourceDirs: readonly string[] = []
): string[] {
  const imports: string[] = [];
  const seen = new Set<string>();
  const files = [
    ...filesOf(sourceDirs, root),
    ...filesOf(typeof dists === "string" ? [dists] : dists, root)
  ];
  for (const file of files) {
    const name = (CRD_FILE.exec(file) ?? SOURCE_CRD_FILE.exec(file))?.[1];
    // A CRD can be rendered by more than one app: keep the first one
    if (name === undefined || seen.has(name)) {
      continue;
    }
    seen.add(name);
    // the alias: its plural (`cdk8s import` adds the group to the names of the files)
    imports.push(`${name.split(".")[0]}:=${file}`);
  }
  return imports;
}

// `<name>:=<file>` for each <name>.yaml of a vendor directory (the .source markers and the
// metadata of the Cluster API providers, <name>.metadata.yaml, ignored). `dir` relative to
// `root`, unless absolute
export function collectVendoredCrds(dir: string, root: string): string[] {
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
    ...collectLocalCrds(
      crdSourceDirs(config),
      config.root,
      crdSources(charts, config.vendorDir).map((s) => crdsDirOf(s.path))
    ),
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

export function updateImports(
  config: ProjectConfig,
  { reporter = CONSOLE }: { readonly reporter?: Reporter } = {}
): void {
  formatChartsYaml(projectPath(config, config.chartsFile));
  const cdk8sFile = path.resolve(projectPath(config, config.cdk8sFile));
  const cdk8s = readCdk8sYaml(config);
  if (cdk8s === undefined) {
    throw new Error(`${cdk8sFile} not found. Run 'cdk8s init' first.`);
  }
  fs.writeFileSync(cdk8sFile, stringify({ ...cdk8s, imports: cdk8sImports(config) }));
  for (const file of staleImportFiles(config)) {
    fs.rmSync(projectPath(config, file));
    reporter.info(`Removed ${file} (no import of ${config.cdk8sFile} generates it)`);
  }
}

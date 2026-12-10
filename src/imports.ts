import * as fs from "fs";
import * as path from "path";
import { parse, stringify } from "yaml";
import { formatChartsYaml, loadChartsYaml } from "./charts-yaml";
import { crdSourceDirs, ProjectConfig } from "./config";

// Writes the `imports` of cdk8s.yaml, for `cdk8s import` to generate the typed constructs:
//   - k8s at the k8sApiVersion of charts.yaml
//   - the CRDs synthesized into <crdSourceDir>/<app>-crds/ (CRDs of the vendored charts)
//   - the CRDs vendored for import only: Cluster API components (<vendor>/capi/) and the
//     crdImports of charts.yaml (<vendor>/crds/), created at runtime by an operator
// Each CRD is imported under the alias of its plural name (stable across versions: a bump
// changes the generated code, not cdk8s.yaml).

const CRD_FILE = /^.+-crds\/CustomResourceDefinition\.([^.]*)\..+\.k8s\.yaml$/;

function* walk(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
    } else {
      yield full;
    }
  }
}

// `<plural>:=<file>` for each CRD of the <app>-crds/ directories of `dists` (the environments),
// once each: the first one found
export function collectLocalCrds(dists: string | readonly string[]): string[] {
  const imports: string[] = [];
  const seen = new Set<string>();
  const files = (typeof dists === "string" ? [dists] : dists).flatMap((dist) =>
    fs.existsSync(dist) ? [...walk(dist)].sort() : []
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
// metadata of the Cluster API providers, <name>.metadata.yaml, ignored)
export function collectVendoredCrds(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".yaml") && !f.endsWith(".metadata.yaml"))
    .sort()
    .map((f) => `${f.replace(/\.yaml$/, "")}:=${path.join(dir, f)}`);
}

export function cdk8sImports(config: ProjectConfig): string[] {
  const charts = loadChartsYaml(config.chartsFile);
  if (!charts.k8sApiVersion) {
    throw new Error(`k8sApiVersion missing in ${config.chartsFile}`);
  }
  return [
    `k8s@${charts.k8sApiVersion}`,
    ...collectLocalCrds(crdSourceDirs(config)),
    ...collectVendoredCrds(path.join(config.vendorDir, "capi")),
    ...collectVendoredCrds(path.join(config.vendorDir, "crds"))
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
  if (!fs.existsSync(config.cdk8sFile)) {
    return [];
  }
  const cdk8s = parse(fs.readFileSync(config.cdk8sFile, "utf8")) ?? {};
  const dir = path.join(path.dirname(config.cdk8sFile), cdk8s.importDirectory ?? "imports");
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .filter((e) => !generatedBy(e.name, cdk8s.imports ?? []))
    .map((e) => path.join(dir, e.name))
    .sort();
}

export function updateImports(config: ProjectConfig): void {
  formatChartsYaml(config.chartsFile);
  const cdk8sFile = path.resolve(config.cdk8sFile);
  if (!fs.existsSync(cdk8sFile)) {
    throw new Error(`${cdk8sFile} not found. Run 'cdk8s init' first.`);
  }
  const cdk8s = parse(fs.readFileSync(cdk8sFile, "utf8")) ?? {};
  cdk8s.imports = cdk8sImports(config);
  fs.writeFileSync(cdk8sFile, stringify(cdk8s));
  for (const file of staleImportFiles(config)) {
    fs.rmSync(file);
    console.log(`Removed ${file} (no import of ${config.cdk8sFile} generates it)`);
  }
}

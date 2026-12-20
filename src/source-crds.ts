import * as fs from "fs";
import * as path from "path";
import { stringify } from "yaml";
import { kubeMinorVersion } from "./charts-yaml";
import { HELM_API_VERSIONS } from "./helm";
import { CrdSource, crdsDirOf } from "./vendor-layout";
import { runProcess } from "./process";
import { parseYamlDocuments } from "./files";

// The CRDs of the vendored sources that deploy some (crdSources: the Helm charts, the files of
// `manifests`), one file each in the directory next to the source (crdsDirOf), for
// `update-imports`: the types of a chart's CRDs come from the vendored chart, before any synth
// of the app. The CRDs deployed still come from the synth (<app>-crds/).

// What a source renders: <name of the CRD>.yaml -> its content, sorted by name. `error`: the
// chart does not render with its default values and crdValues (a required value): no CRD
export interface RenderedCrds {
  readonly files: Map<string, string>;
  readonly error?: string;
}

// `file` of the project at `root`, unless absolute
function at(root: string, file: string): string {
  return path.isAbsolute(file) ? file : path.join(root, file);
}

interface Crd {
  kind?: unknown;
  metadata?: { name?: unknown };
}

function crdFiles(content: string, what: string): Map<string, string> {
  const crds = (parseYamlDocuments(content, what) as (Crd | null)[])
    .filter((o): o is Crd => o?.kind === "CustomResourceDefinition")
    .filter((o) => typeof o.metadata?.name === "string");
  return new Map(
    crds
      .map((crd) => [`${String(crd.metadata?.name)}.yaml`, stringify(crd)] as const)
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

// `helm template` of a chart as the Helm of an app renders it (helm.ts: the same API versions
// and Kubernetes version), its CRDs included (crds/ too) and its crdValues
function renderChart(dir: string, values: Record<string, unknown>, k8sApiVersion?: string) {
  const args = ["template", path.basename(dir).replace(/@.*$/, ""), dir, "--include-crds"];
  for (const v of HELM_API_VERSIONS) {
    args.push("--api-versions", v);
  }
  if (k8sApiVersion) {
    args.push("--kube-version", kubeMinorVersion(k8sApiVersion));
  }
  args.push("--skip-tests", "--values", "-");
  // the values on stdin: JSON is YAML
  return runProcess("helm", args, { input: JSON.stringify(values), stderr: "pipe" });
}

export function renderCrds(source: CrdSource, root: string, k8sApiVersion?: string): RenderedCrds {
  const file = at(root, source.path);
  if (!fs.existsSync(file)) {
    return { files: new Map() };
  }
  if (source.kind === "manifest") {
    return { files: crdFiles(fs.readFileSync(file, "utf8"), file) };
  }
  const helm = renderChart(file, source.values ?? {}, k8sApiVersion);
  if (helm.error) {
    throw new Error(`${source.what}: helm template: ${helm.error.message}`);
  }
  if (helm.status !== 0) {
    return { files: new Map(), error: helm.stderr.toString().trim() };
  }
  return { files: crdFiles(helm.stdout.toString(), `${source.what}: helm template`) };
}

// The CRDs written next to a source, as renderCrds returns them
export function readCrds(source: CrdSource, root: string): Map<string, string> {
  const dir = at(root, crdsDirOf(source.path));
  if (!fs.existsSync(dir)) {
    return new Map();
  }
  return new Map(
    fs
      .readdirSync(dir)
      .sort()
      .map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")])
  );
}

// Writes the CRDs of `source` next to it (none: no directory), and returns what it rendered
export function writeCrds(source: CrdSource, root: string, k8sApiVersion?: string): RenderedCrds {
  const rendered = renderCrds(source, root, k8sApiVersion);
  const dir = at(root, crdsDirOf(source.path));
  fs.rmSync(dir, { recursive: true, force: true });
  if (rendered.files.size > 0) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [file, content] of rendered.files) {
      fs.writeFileSync(path.join(dir, file), content);
    }
  }
  return rendered;
}

// What differs between the CRDs written next to `source` and what it renders now
export function staleCrds(source: CrdSource, root: string, k8sApiVersion?: string): string[] {
  const actual = readCrds(source, root);
  const expected = renderCrds(source, root, k8sApiVersion).files;
  const dir = crdsDirOf(source.path);
  return [
    ...[...expected.keys()].filter((f) => !actual.has(f)).map((f) => `${dir}/${f} missing`),
    ...[...actual.keys()].filter((f) => !expected.has(f)).map((f) => `${dir}/${f} not rendered`),
    ...[...expected.keys()]
      .filter((f) => actual.has(f) && actual.get(f) !== expected.get(f))
      .map((f) => `${dir}/${f} differs`)
  ];
}

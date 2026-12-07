import { execFileSync, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { kubeMinorVersion, loadChartsYaml } from "./charts-yaml";
import { ProjectConfig } from "./config";
import { CRD_SCHEMA_LOCATION, writeCrdSchemas } from "./crd-schemas";

// `cdk8s-gitops synth`: `cdk8s synth`, which empties its output directory before running
// the app, and the app synthesizes its apps one by one: one that fails (a missing input, a
// version check) leaves the apps before it only. Committed as is (a post-upgrade task of
// Renovate goes on after a failure), that deletes the manifests of all the others. On a
// failure, distDir is restored from git (the index): the change of the code alone stays,
// and check-synth fails on it. The ignored files (an environment without a cluster yet)
// are left as they are. Returns the exit code of the synth.
export function safeSynth(
  config: ProjectConfig,
  command: string[] = ["npx", "cdk8s", "synth"],
  dir = "."
): number {
  const [file, ...args] = command;
  const synth = spawnSync(file, args, { cwd: dir, stdio: "inherit" });
  if (synth.status === 0) {
    return 0;
  }
  const restored = [
    ["checkout", "--", config.distDir],
    ["clean", "-fdq", "--", config.distDir]
  ].every((git) => spawnSync("git", git, { cwd: dir, stdio: "inherit" }).status === 0);
  console.error(
    restored
      ? `ERROR: the synth failed: ${config.distDir} restored from git`
      : `ERROR: the synth failed, ${config.distDir} not restored from git: check it`
  );
  return synth.status ?? 1;
}

// Fails (returns the changed files) when distDir is not exactly what the synth generates
// from the code: manifests edited by hand, code changed without a synth, or a stale file
// left behind (the synth starts from an empty distDir). Compared with the index: what is
// staged counts (a new repository before its first commit, or a change checked before it is
// committed); in a CI, the index is the commit.
export function checkSynth(config: ProjectConfig, cwd = "."): string[] {
  fs.rmSync(path.resolve(cwd, config.distDir), { recursive: true, force: true });
  const synth = spawnSync(config.synthCommand, { shell: true, stdio: "inherit", cwd });
  if (synth.status !== 0) {
    throw new Error(`${config.synthCommand} failed (exit ${synth.status})`);
  }
  const status = execFileSync("git", ["status", "--porcelain", "--", config.distDir], {
    cwd,
    encoding: "utf8"
  });
  // "XY <path>": Y, the working tree against the index (" ": staged as it is)
  return status.split("\n").filter((l) => l.trim() !== "" && l[1] !== " ");
}

// The arguments of kubeconform: every manifest of distDir against the schemas of the
// target Kubernetes version (k8sApiVersion) and, for custom resources, the schemas of the
// CRDs of the project (crdSchemaDir, see crd-schemas.ts), else the CRDs-catalog. CRD objects
// themselves have no schema: skipped.
export function kubeconformArgs(config: ProjectConfig, crdSchemaDir?: string): string[] {
  const version = loadChartsYaml(config.chartsFile).k8sApiVersion;
  kubeMinorVersion(version); // fails on an invalid version
  return [
    "-strict",
    "-summary",
    "-skip",
    "CustomResourceDefinition",
    "-kubernetes-version",
    String(version).replace(/^v/, ""),
    "-schema-location",
    "default",
    ...(crdSchemaDir ? ["-schema-location", path.join(crdSchemaDir, CRD_SCHEMA_LOCATION)] : []),
    "-schema-location",
    `https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/${CRD_SCHEMA_LOCATION}`,
    config.distDir
  ];
}

export function kubeconform(config: ProjectConfig): number {
  const crdSchemaDir = fs.mkdtempSync(path.join(os.tmpdir(), "crd-schemas-"));
  try {
    const count = writeCrdSchemas(config, crdSchemaDir);
    console.log(`${count} schemas from the CRDs of the project`);
    const run = spawnSync("kubeconform", kubeconformArgs(config, crdSchemaDir), {
      stdio: "inherit"
    });
    if (run.error) {
      throw run.error;
    }
    return run.status ?? 1;
  } finally {
    fs.rmSync(crdSchemaDir, { recursive: true, force: true });
  }
}

import { execFileSync, spawnSync } from "child_process";
import * as fs from "fs";
import { kubeMinorVersion, loadChartsYaml } from "./charts-yaml";
import { ProjectConfig } from "./config";

// Fails (returns the changed files) when distDir is not exactly what the synth generates
// from the code: manifests edited by hand, code changed without a synth, or a stale file
// left behind (the synth starts from an empty distDir).
export function checkSynth(config: ProjectConfig): string[] {
  fs.rmSync(config.distDir, { recursive: true, force: true });
  const synth = spawnSync(config.synthCommand, { shell: true, stdio: "inherit" });
  if (synth.status !== 0) {
    throw new Error(`${config.synthCommand} failed (exit ${synth.status})`);
  }
  const status = execFileSync("git", ["status", "--porcelain", "--", config.distDir], {
    encoding: "utf8"
  });
  return status.split("\n").filter((l) => l.trim() !== "");
}

// The arguments of kubeconform: every manifest of distDir against the schemas of the
// target Kubernetes version (k8sApiVersion) and, for custom resources, the CRDs-catalog.
// CRD objects themselves have no schema there: skipped.
export function kubeconformArgs(config: ProjectConfig): string[] {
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
    "-schema-location",
    "https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json",
    config.distDir
  ];
}

export function kubeconform(config: ProjectConfig): number {
  const run = spawnSync("kubeconform", kubeconformArgs(config), { stdio: "inherit" });
  if (run.error) {
    throw run.error;
  }
  return run.status ?? 1;
}

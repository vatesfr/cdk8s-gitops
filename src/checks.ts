import * as fs from "fs";
import * as path from "path";
import { kubeMinorVersion, loadChartsYaml } from "./charts-yaml";
import { ProjectConfig, projectPath } from "./config";
import { CRD_SCHEMA_LOCATION, writeCrdSchemas } from "./crd-schemas";
import { writeFluxSchemas } from "./flux-schemas";
import { withTempDir } from "./files";
import { git } from "./git";
import { runProcess, runShell } from "./process";
import { CONSOLE, Reporter } from "./report";

// the output of the commands shown as they run
const SHOWN = { stdin: "inherit", stdout: "inherit", stderr: "inherit" } as const;

export interface SafeSynthOptions {
  // the synth (default: npx cdk8s synth)
  readonly command?: readonly string[];
  // the project (default: its root)
  readonly dir?: string;
  // the failure and what was restored (default: the console)
  readonly reporter?: Reporter;
}

// `cdk8s-gitops synth`: `cdk8s synth`, which empties its output directory before running
// the app, and the app synthesizes its apps one by one: one that fails (a missing input, a
// version check) leaves the apps before it only. Committed as is (a post-upgrade task of
// Renovate goes on after a failure), that deletes the manifests of all the others. On a
// failure, distDir is restored from git (the index): the change of the code alone stays,
// and check-synth fails on it. The ignored files (an environment without a cluster yet)
// are left as they are. Returns the exit code of the synth.
export function safeSynth(config: ProjectConfig, options: SafeSynthOptions = {}): number {
  const { command = ["npx", "cdk8s", "synth"], dir = config.root, reporter = CONSOLE } = options;
  const [file, ...args] = command;
  const synth = runProcess(file, args, { cwd: dir, ...SHOWN });
  if (synth.status === 0) {
    return 0;
  }
  const restored = [
    ["checkout", "--", config.distDir],
    ["clean", "-fdq", "--", config.distDir]
  ].every((git) => runProcess("git", git, { cwd: dir, ...SHOWN }).status === 0);
  reporter.warn(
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
export function checkSynth(config: ProjectConfig, cwd = config.root): string[] {
  // emptied first: never the project itself, nor a directory holding it
  const distDir = path.resolve(cwd, config.distDir);
  if (path.relative(distDir, path.resolve(cwd)).split(path.sep)[0] !== "..") {
    throw new Error(
      `distDir ${config.distDir}: the project is in it, it must be a directory of its own`
    );
  }
  fs.rmSync(distDir, { recursive: true, force: true });
  const synth = runShell(config.synthCommand, { cwd, ...SHOWN });
  if (synth.status !== 0) {
    throw new Error(`${config.synthCommand} failed (exit ${synth.status})`);
  }
  const status = git(["status", "--porcelain", "--", config.distDir], { cwd }).toString();
  // "XY <path>": Y, the working tree against the index (" ": staged as it is)
  return status.split("\n").filter((l) => l.trim() !== "" && l[1] !== " ");
}

// The arguments of kubeconform: every manifest of distDir against the schemas of the
// target Kubernetes version (k8sApiVersion) and, for custom resources, the schemas of the
// CRDs of the project (crdSchemaDir, see crd-schemas.ts; the Flux kinds of the package too,
// see flux-schemas.ts), else the CRDs-catalog. CRD objects
// themselves have no schema: skipped.
export function kubeconformArgs(config: ProjectConfig, crdSchemaDir?: string): string[] {
  const version = loadChartsYaml(projectPath(config, config.chartsFile)).k8sApiVersion;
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

export function kubeconform(
  config: ProjectConfig,
  { reporter = CONSOLE }: { readonly reporter?: Reporter } = {}
): number {
  return withTempDir("crd-schemas-", (crdSchemaDir) => {
    const count = writeCrdSchemas(config, crdSchemaDir);
    reporter.info(`${count} schemas from the CRDs of the project`);
    const flux = writeFluxSchemas(crdSchemaDir);
    if (flux > 0) {
      reporter.info(`${flux} schemas of the Flux kinds of cdk8s-gitops`);
    }
    const run = runProcess("kubeconform", kubeconformArgs(config, crdSchemaDir), {
      cwd: config.root,
      ...SHOWN
    });
    if (run.error) {
      throw run.error;
    }
    return run.status ?? 1;
  });
}

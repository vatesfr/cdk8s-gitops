import * as path from "path";
import { CiStep, ProjectConfig } from "./config";
import { runProcess, runShell } from "./process";
import { CONSOLE, Reporter } from "./report";

// `cdk8s-gitops ci [--skip <step>,...]`: the checks of the project, the steps of ciSteps in
// order, as the CI runs them and `mise ci` locally (one list, not one per runner). Every step
// runs, even after a failure (all the problems at once), then a summary.

// The commands of cdk8s-gitops a step may name, and their arguments
export const CI_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  "check-vendor": ["check-vendor"],
  "check-versions": ["check-versions"],
  "check-synth": ["check-synth"],
  kubeconform: ["kubeconform"],
  "check-images": ["check-images"],
  "check-secrets": ["secrets", "check"],
  "check-namespaces": ["check-namespaces"]
};

// A step of ciSteps, checked: a command of cdk8s-gitops (its arguments), or a shell command
export type ResolvedCiStep =
  | { readonly name: string; readonly cdk8sGitops: readonly string[]; readonly run?: undefined }
  | { readonly name: string; readonly run: string; readonly cdk8sGitops?: undefined };

// The steps of ciSteps, checked: a known command, a name used once
export function resolveCiSteps(steps: readonly CiStep[]): ResolvedCiStep[] {
  const resolved = steps.map((step): ResolvedCiStep => {
    if (typeof step !== "string") {
      return { name: step.name, run: step.run };
    }
    const args = CI_COMMANDS[step];
    if (args === undefined) {
      throw new Error(
        `ciSteps: unknown command "${step}" (${Object.keys(CI_COMMANDS).join(", ")}, ` +
          "or { name, run } for a command of the project)"
      );
    }
    return { name: step, cdk8sGitops: args };
  });
  const names = resolved.map((s) => s.name);
  const twice = names.filter((n, i) => names.indexOf(n) !== i);
  if (twice.length > 0) {
    throw new Error(`ciSteps: step "${twice[0]}" twice`);
  }
  return resolved;
}

// Runs a step in `cwd` (the project), its output as is: its exit code
function runStep(step: ResolvedCiStep, cwd: string): number {
  const shown = { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" } as const;
  const result = step.cdk8sGitops
    ? runProcess(process.execPath, [path.join(__dirname, "cli.js"), ...step.cdk8sGitops], shown)
    : runShell(step.run, shown);
  return result.status ?? 1;
}

export interface CiResult {
  readonly passed: readonly string[];
  readonly failed: readonly string[];
  readonly skipped: readonly string[];
}

export interface CiOptions {
  // the names of the steps not to run
  readonly skip?: readonly string[];
  // runs a step: its exit code (default: in the project, its output shown)
  readonly run?: (step: ResolvedCiStep) => number;
  // the header of each step (default: the console)
  readonly reporter?: Reporter;
}

// Runs the steps of ciSteps but `skip`; in GitHub or Gitea Actions, each in a group of the log
export function runCi(config: ProjectConfig, options: CiOptions = {}): CiResult {
  const {
    skip = [],
    run = (step: ResolvedCiStep) => runStep(step, config.root),
    reporter = CONSOLE
  } = options;
  const steps = resolveCiSteps(config.ciSteps);
  const unknown = skip.filter((s) => !steps.some((step) => step.name === s));
  if (unknown.length > 0) {
    throw new Error(
      `--skip: no step ${unknown.join(", ")} (${steps.map((s) => s.name).join(", ")})`
    );
  }
  const actions = process.env.GITHUB_ACTIONS === "true";
  const passed: string[] = [];
  const failed: string[] = [];
  const skipped: string[] = [];
  for (const step of steps) {
    if (skip.includes(step.name)) {
      skipped.push(step.name);
      continue;
    }
    const command = step.cdk8sGitops ? `cdk8s-gitops ${step.cdk8sGitops.join(" ")}` : step.run;
    reporter.info(actions ? `::group::${step.name}` : `\n=== ${step.name}: ${command}`);
    const status = run(step);
    if (actions) {
      reporter.info("::endgroup::");
    }
    (status === 0 ? passed : failed).push(step.name);
  }
  return { passed, failed, skipped };
}

// The summary of a run, and whether it passed
export function ciSummary(result: CiResult): { ok: boolean; message: string } {
  const skipped = result.skipped.length > 0 ? `, skipped: ${result.skipped.join(", ")}` : "";
  if (result.failed.length > 0) {
    return {
      ok: false,
      message: `ERROR: CI failed: ${result.failed.join(", ")} (${result.passed.length} passed${skipped})`
    };
  }
  return { ok: true, message: `CI OK: ${result.passed.length} steps${skipped}` };
}

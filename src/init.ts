import * as fs from "fs";
import * as path from "path";
import { miseToml } from "./init/mise";
import { InitOptions, k8sApiVersion, PROJECT_DIR, validateInitOptions } from "./init/options";
import { projectFiles } from "./init/project";
import {
  HOOK_NAMES,
  HOOKS_DIR,
  hook,
  readme,
  renovateJson,
  SOPS_FILE,
  sopsYaml
} from "./init/repository";
import { vscodeFiles } from "./init/vscode";
import { ciWorkflow, ciWorkflowFile, renovateWorkflow, WORKFLOWS_DIR } from "./init/workflows";

// `cdk8s-gitops init`: the files of a new repository, run at its root. The cdk8s project in
// cdk8s/ (the default layout of ProjectConfig: a Namespaces app, the Flux Kustomizations
// applying cdk8s-dist/prod/, the tests of the Pod Security levels), and around it what each
// part brings, every one optional: mise (the tools and the tasks), the CI and Renovate of
// Gitea or GitHub Actions, the secrets (sops), the git hooks, the settings of VS Code. Every file
// is computed before any is written, and none is overwritten: an existing file fails, the
// repository left as it was.
// Nothing is downloaded: the next steps it prints install, import and synthesize.
//
// The options are in init/options.ts, each file in the module of its part (init/), the text of
// the files in templates/init/ of the package.

// The files of a new repository (path relative to its root -> content)
export function initFiles(options: InitOptions): Map<string, string> {
  validateInitOptions(options);
  const files = new Map<string, string>();

  files.set("README.md", readme(options));
  if (options.mise) {
    files.set("mise.toml", miseToml(options));
  }
  if (options.sops) {
    files.set(SOPS_FILE, sopsYaml(options));
    // the directory of the secrets Kustomization of each Flux, empty until the first secret
    for (const cluster of options.clusters) {
      files.set(`cdk8s-secrets/${cluster}/.gitkeep`, "");
    }
  }
  if (options.hooks) {
    for (const name of HOOK_NAMES) {
      files.set(`${HOOKS_DIR}/${name}`, hook(options, name));
    }
  }
  if (options.ci) {
    files.set(ciWorkflowFile(options.platform), ciWorkflow(options));
  }
  if (options.renovate) {
    files.set("renovate.json", renovateJson());
    if (options.ci) {
      files.set(`${WORKFLOWS_DIR[options.platform]}/renovate.yaml`, renovateWorkflow(options));
    }
  }
  if (options.vscode) {
    for (const [file, content] of vscodeFiles(options)) {
      files.set(file, content);
    }
  }
  for (const [file, content] of projectFiles(options)) {
    files.set(`${PROJECT_DIR}/${file}`, content);
  }
  return files;
}

// The files of `options` written in `root`, the hooks executable. Throws, before anything is
// written, if one of them exists. Returns what to print: the files, then the next steps.
export function init(root: string, options: InitOptions): string[] {
  const files = initFiles(options);
  const existing = [...files.keys()].filter((f) => fs.existsSync(path.join(root, f)));
  if (existing.length > 0) {
    throw new Error(`nothing written, these files exist:\n  ${existing.join("\n  ")}`);
  }
  for (const [file, content] of files) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { mode: file.startsWith(`${HOOKS_DIR}/`) ? 0o755 : 0o644 });
  }
  return [...[...files.keys()].map((f) => `Created ${f}`), "", ...nextSteps(options)];
}

export function nextSteps(options: InitOptions): string[] {
  const run = (task: string, npm: string) => (options.mise ? `mise ${task}` : npm);
  return [
    "Next steps:",
    ...(options.mise ? ["  mise trust && mise install"] : []),
    `  ${run("dependances", `cd ${PROJECT_DIR} && npm install`)}`,
    `  ${run("run import", "npm run vendor && npm run update-imports")}   # the types of Kubernetes ${k8sApiVersion(options)}`,
    `  ${run("synth", "npm run synth")}`,
    // check-synth compares with the index: staged first
    "  git add -A",
    `  ${run("ci -- --skip check-images", "npx cdk8s-gitops ci --skip check-images")}`,
    "  git commit",
    `Then the Flux of ${options.clusters.length > 1 ? "each cluster" : "the cluster"}: README.md`
  ];
}

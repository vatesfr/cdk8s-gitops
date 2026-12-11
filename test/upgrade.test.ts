import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { initFiles, InitOptions, miseTasks } from "../src/init";
import { upgrade, upgradeMiseToml, upgradeRenovatePreset } from "../src/upgrade";

const OPTIONS: InitOptions = {
  name: "kubernetes-mgmt",
  gitUrl: "https://git.example.com/org/kubernetes-mgmt.git",
  clusters: ["prod"],
  k8sVersion: "1.37.3",
  ageRecipients: ["age1pq1example"],
  mise: true,
  ci: true,
  platform: "gitea",
  renovate: true,
  sops: true,
  hooks: true,
  giteaUrl: "https://git.example.com",
  bot: "renovate-bot",
  botEmail: "renovate@git.example.com"
};
const TASKS = miseTasks(OPTIONS);
const MISE_TOML = initFiles(OPTIONS).get("mise.toml")!;

// a mise.toml of an older version, changed by the project: a tool bumped, a task of its own
// with its comment, a comment above a task of init, the task synth without its depends
const OLD = `# The tools and the tasks of the repository
[tools]
node = "24"
kubectl = "1.37.4"

[task_config]
dir = "{{config_root}}/cdk8s"

[tasks.install]
description = "Install the npm dependencies from the lock file (CI, Renovate)"
run = "npm ci --no-audit --no-fund"

# our own: the pre-flight check of Cilium
[tasks.cilium-preflight]
description = "Cilium upgrade pre-flight check"
run = "npm run build && node lib/tools/cilium-preflight.js"

# the manifests
[tasks.synth]
description = "Synthesize the manifests into ../cdk8s-dist"
run = "npm run synth"
`;

describe("upgradeMiseToml", () => {
  const { content, updated, added } = upgradeMiseToml(OLD, TASKS);

  test("the tasks of init rewritten as this version writes them, the missing ones added", () => {
    expect(updated).toEqual(["install", "synth"]);
    expect(added).toEqual(
      TASKS.map((t) => t.name).filter((n) => !["install", "synth"].includes(n))
    );
    for (const task of TASKS) {
      expect(content).toContain(task.text);
    }
  });

  test("the rest kept as written: the tools, the own tasks, the comments", () => {
    expect(content).toContain('kubectl = "1.37.4"');
    expect(content).toContain(
      '# our own: the pre-flight check of Cilium\n[tasks.cilium-preflight]\ndescription = "Cilium upgrade pre-flight check"\nrun = "npm run build && node lib/tools/cilium-preflight.js"\n'
    );
    expect(content).toContain("# the manifests\n[tasks.synth]");
    expect(content.startsWith(OLD.split("[tasks.install]")[0])).toBe(true);
  });

  test("once upgraded, nothing more to change", () => {
    expect(upgradeMiseToml(content, TASKS)).toEqual({ content, updated: [], added: [] });
  });

  test("the mise.toml of init is up to date", () => {
    expect(upgradeMiseToml(MISE_TOML, TASKS)).toEqual({
      content: MISE_TOML,
      updated: [],
      added: []
    });
  });
});

describe("upgrade", () => {
  const repo = (files: Record<string, string>) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "upgrade-"));
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
    return root;
  };

  test("--check fails and writes nothing, then upgrade writes mise.toml", () => {
    const root = repo({ "mise.toml": OLD, ".sops.yaml": "", ".githooks/pre-commit": "" });
    const check = upgrade(true, root);
    expect(check.ok).toBe(false);
    expect(check.lines).toContain("  mise.toml: task synth updated");
    expect(fs.readFileSync(path.join(root, "mise.toml"), "utf8")).toBe(OLD);

    expect(upgrade(false, root).ok).toBe(true);
    expect(upgrade(true, root)).toEqual({
      ok: true,
      lines: ["mise.toml and renovate.json are up to date"]
    });
  });

  // the options of init read from the repository: no task sops without .sops.yaml
  test("the tasks of the options of the project only", () => {
    const root = repo({ "mise.toml": OLD });
    upgrade(false, root);
    const content = fs.readFileSync(path.join(root, "mise.toml"), "utf8");
    expect(content).not.toContain("[tasks.sops]");
    expect(content).not.toContain("[tasks.pre-commit]");
    expect(content).toContain("[tasks.ci]");
  });

  test("no mise.toml: nothing to do", () => {
    expect(upgrade(true, repo({})).ok).toBe(true);
  });
});

// renovate.json as a project has it: its own settings around the preset
const RENOVATE = `{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": [
    "config:recommended",
    "github>vatesfr/cdk8s-gitops:renovate-preset#v0.23.0"
  ],
  "timezone": "Europe/Paris"
}
`;

describe("upgradeRenovatePreset", () => {
  test("the tag of the preset at the version, the rest of the text unchanged", () => {
    expect(upgradeRenovatePreset(RENOVATE, "0.24.1")).toBe(
      RENOVATE.replace("#v0.23.0", "#v0.24.1")
    );
  });

  test("a preset without a tag gets one", () => {
    const untagged = RENOVATE.replace("#v0.23.0", "");
    expect(upgradeRenovatePreset(untagged, "0.24.1")).toBe(
      RENOVATE.replace("#v0.23.0", "#v0.24.1")
    );
  });

  test("at the version already, or no preset: nothing to change", () => {
    expect(upgradeRenovatePreset(RENOVATE, "0.23.0")).toBeUndefined();
    expect(
      upgradeRenovatePreset('{ "extends": ["config:recommended"] }', "0.24.1")
    ).toBeUndefined();
  });

  test("upgrade: renovate.json written, --check fails first", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "upgrade-"));
    fs.writeFileSync(path.join(root, "renovate.json"), RENOVATE);
    expect(upgrade(true, root, "0.24.1")).toEqual({
      ok: false,
      lines: [
        "Not up to date (run `cdk8s-gitops upgrade`):",
        "  renovate.json: the preset at v0.24.1"
      ]
    });
    expect(upgrade(false, root, "0.24.1").ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "renovate.json"), "utf8")).toContain("#v0.24.1");
    expect(upgrade(true, root, "0.24.1").ok).toBe(true);
  });
});

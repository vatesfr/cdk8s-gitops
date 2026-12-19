import * as fs from "fs";
import * as path from "path";
import { initFiles } from "../src/init";
import { miseTasks } from "../src/init/mise";
import { InitOptions } from "../src/init/options";
import { upgradeVscodeFile } from "../src/init/vscode";
import {
  upgrade,
  upgradeAutomergeCheckout,
  upgradeMiseToml,
  upgradeRenovatePreset
} from "../src/upgrade";
import { tmpDir, writeFile, writeFiles } from "./helpers";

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
  vscode: true,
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
    const root = tmpDir("upgrade-");
    writeFiles(root, files);
    return root;
  };

  test("--check fails and writes nothing, then upgrade writes mise.toml", () => {
    const root = repo({ "mise.toml": OLD, ".sops.yaml": "", ".githooks/pre-commit": "" });
    const check = upgrade({ check: true, root });
    expect(check.ok).toBe(false);
    expect(check.lines).toContain("  mise.toml: task synth updated");
    expect(fs.readFileSync(path.join(root, "mise.toml"), "utf8")).toBe(OLD);

    expect(upgrade({ root }).ok).toBe(true);
    expect(upgrade({ check: true, root })).toEqual({
      ok: true,
      lines: ["mise.toml, renovate.json, the CI workflow and .vscode/ are up to date"]
    });
  });

  // the options of init read from the repository: no task sops without .sops.yaml
  test("the tasks of the options of the project only", () => {
    const root = repo({ "mise.toml": OLD });
    upgrade({ root });
    const content = fs.readFileSync(path.join(root, "mise.toml"), "utf8");
    expect(content).not.toContain("[tasks.sops]");
    expect(content).not.toContain("[tasks.pre-commit]");
    expect(content).toContain("[tasks.ci]");
  });

  test("no mise.toml: nothing to do", () => {
    expect(upgrade({ check: true, root: repo({}) }).ok).toBe(true);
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
    const root = tmpDir("upgrade-");
    fs.writeFileSync(path.join(root, "renovate.json"), RENOVATE);
    expect(upgrade({ check: true, root, version: "0.24.1" })).toEqual({
      ok: false,
      lines: [
        "Not up to date (run `cdk8s-gitops upgrade`):",
        "  renovate.json: the preset at v0.24.1"
      ]
    });
    expect(upgrade({ root, version: "0.24.1" }).ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "renovate.json"), "utf8")).toContain("#v0.24.1");
    expect(upgrade({ check: true, root, version: "0.24.1" }).ok).toBe(true);
  });
});

// the CI workflow of init, and as the init of a version before 0.26.0 wrote it: the automerge
// job checking out the pull request
const CI = initFiles(OPTIONS).get(".gitea/workflows/ci.yaml")!;
const OLD_CI = CI.replace("          ref: ${{ github.base_ref }}\n", "");

describe("upgradeAutomergeCheckout", () => {
  test("the workflows of init check out the base branch: nothing to change", () => {
    expect(OLD_CI).not.toBe(CI);
    expect(upgradeAutomergeCheckout(CI)).toBeUndefined();
    const github = initFiles({ ...OPTIONS, platform: "github" }).get(".github/workflows/ci.yaml")!;
    expect(upgradeAutomergeCheckout(github)).toBeUndefined();
  });

  test("the ref added under with: of the checkout of the automerge job only", () => {
    expect(upgradeAutomergeCheckout(OLD_CI)).toBe(CI);
  });

  test("a checkout without with:, a step with a name", () => {
    const job = (step: string) => `jobs:
  check:
    steps:
      - uses: actions/checkout@v7
  automerge:
    needs: check
    steps:
${step}
      - run: npm ci
      - run: npx --no-install cdk8s-gitops-automerge --pr 1
`;
    expect(upgradeAutomergeCheckout(job("      - uses: actions/checkout@v7"))).toBe(
      job("      - uses: actions/checkout@v7\n        with:\n          ref: ${{ github.base_ref }}")
    );
    expect(
      upgradeAutomergeCheckout(
        job(
          "      - name: checkout\n        uses: actions/checkout@v7\n        with:\n          fetch-depth: 1"
        )
      )
    ).toBe(
      job(
        "      - name: checkout\n        uses: actions/checkout@v7\n        with:\n          ref: ${{ github.base_ref }}\n          fetch-depth: 1"
      )
    );
  });

  test("a ref of another value: to fix by hand", () => {
    const head = OLD_CI.replace(
      "        with:\n",
      "        with:\n          ref: ${{ github.head_ref }}\n"
    );
    expect(() => upgradeAutomergeCheckout(head)).toThrow(
      "its automerge job checks out ref: ${{ github.head_ref }}"
    );
  });

  test("an empty with:, comments: the line inserted, the rest of the text as it was", () => {
    const workflow = (checkout: string) => `jobs:
  # merges the PRs of Renovate
  automerge:
    steps:
      - name: "checkout"   # the base branch
        uses: 'actions/checkout@v7'
${checkout}
      - run: |
          npx --no-install cdk8s-gitops-automerge --pr 1
`;
    expect(upgradeAutomergeCheckout(workflow("        with:"))).toBe(
      workflow("        with:\n          ref: ${{ github.base_ref }}")
    );
    expect(upgradeAutomergeCheckout(workflow("        with:\n            fetch-depth: 1"))).toBe(
      workflow("        with:\n            ref: ${{ github.base_ref }}\n            fetch-depth: 1")
    );
    expect(() => upgradeAutomergeCheckout(workflow("        with: { fetch-depth: 1 }"))).toThrow(
      "the with: of the checkout of its automerge job: ref: ${{ github.base_ref }} to add"
    );
  });

  test("no automerge job: nothing to change", () => {
    expect(
      upgradeAutomergeCheckout(
        initFiles({ ...OPTIONS, renovate: false }).get(".gitea/workflows/ci.yaml")!
      )
    ).toBeUndefined();
  });

  test("upgrade: the workflow written, --check fails first; a ref of another value fails", () => {
    const root = tmpDir("upgrade-");
    const file = path.join(root, ".gitea/workflows/ci.yaml");
    writeFile(file, OLD_CI);
    expect(upgrade({ check: true, root }).lines).toContain(
      "  .gitea/workflows/ci.yaml: the automerge job checks out the base branch"
    );
    expect(fs.readFileSync(file, "utf8")).toBe(OLD_CI);
    expect(upgrade({ root }).ok).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe(CI);

    fs.writeFileSync(file, CI.replace("github.base_ref", "github.head_ref"));
    const { ok, lines } = upgrade({ root });
    expect(ok).toBe(false);
    expect(lines[0]).toBe("To fix by hand:");
  });
});

describe("upgradeVscodeFile", () => {
  const files = initFiles(OPTIONS);
  const EXTENSIONS = files.get(".vscode/extensions.json")!;
  const SETTINGS = files.get(".vscode/settings.json")!;

  test("the files of init: nothing to change", () => {
    expect(upgradeVscodeFile(EXTENSIONS, EXTENSIONS)).toBeUndefined();
    expect(upgradeVscodeFile(SETTINGS, SETTINGS)).toBeUndefined();
  });

  test("what is missing added, at every level, the values of the project kept", () => {
    const own = {
      "editor.tabSize": 4,
      "[typescript]": { "editor.formatOnSave": false },
      "files.readonlyInclude": { "cdk8s-dist/**": true }
    };
    const merged = JSON.parse(upgradeVscodeFile(JSON.stringify(own), SETTINGS)!);
    expect(merged["editor.tabSize"]).toBe(4);
    expect(merged["[typescript]"]).toEqual({
      "editor.formatOnSave": false,
      "editor.defaultFormatter": "esbenp.prettier-vscode"
    });
    expect(Object.keys(merged["files.readonlyInclude"])).toEqual([
      "cdk8s-dist/**",
      "cdk8s/src/imports/**",
      "cdk8s/vendor/**",
      "cdk8s-secrets/**",
      "cdk8s/secrets/**"
    ]);
    expect(merged["eslint.workingDirectories"]).toEqual(["cdk8s"]);
  });

  test("the recommendations missing appended, not the unwanted ones", () => {
    const own = JSON.stringify({
      recommendations: ["ms-kubernetes-tools.vscode-kubernetes-tools", "esbenp.prettier-vscode"],
      unwantedRecommendations: ["redhat.vscode-yaml"]
    });
    expect(JSON.parse(upgradeVscodeFile(own, EXTENSIONS)!).recommendations).toEqual([
      "ms-kubernetes-tools.vscode-kubernetes-tools",
      "esbenp.prettier-vscode",
      "dbaeumer.vscode-eslint"
    ]);
  });

  test("not plain JSON: an error", () => {
    expect(() => upgradeVscodeFile('{\n  // mine\n  "a": 1\n}\n', SETTINGS)).toThrow();
  });

  test("upgrade: .vscode/ created with --vscode only, then completed; comments kept as is", () => {
    const root = tmpDir("upgrade-vscode-");
    writeFiles(root, { ".sops.yaml": "" });
    expect(upgrade({ check: true, root }).ok).toBe(true);
    expect(fs.existsSync(path.join(root, ".vscode"))).toBe(false);

    const check = upgrade({ check: true, root, vscode: true });
    expect(check.ok).toBe(false);
    expect(check.lines).toContain("  .vscode/settings.json: created");
    expect(upgrade({ root, vscode: true }).ok).toBe(true);
    expect(fs.readFileSync(path.join(root, ".vscode/settings.json"), "utf8")).toBe(SETTINGS);
    // up to date, also without --vscode
    expect(upgrade({ check: true, root }).ok).toBe(true);

    writeFile(path.join(root, ".vscode/extensions.json"), '{ "recommendations": [] }\n');
    writeFile(path.join(root, ".vscode/settings.json"), "{\n  // mine\n}\n");
    const upgraded = upgrade({ root });
    expect(upgraded.ok).toBe(true);
    expect(upgraded.lines).toEqual([
      "Upgraded:",
      "  .vscode/extensions.json: what it lacked added",
      "Kept:",
      "  .vscode/settings.json: not plain JSON (comments?), left as is: compare it with init's",
      "Check the diff, then commit it."
    ]);
    expect(fs.readFileSync(path.join(root, ".vscode/extensions.json"), "utf8")).toBe(EXTENSIONS);
    expect(fs.readFileSync(path.join(root, ".vscode/settings.json"), "utf8")).toBe(
      "{\n  // mine\n}\n"
    );
  });
});

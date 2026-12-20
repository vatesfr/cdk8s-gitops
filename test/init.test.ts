import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import { parse, parseDocument } from "yaml";
import { formatChartsYaml } from "../src/charts-yaml";
import { checkVersions } from "../src/check-versions";
import { DEFAULT_CONFIG } from "../src/config";
import { init, initFiles } from "../src/init";
import {
  giteaUrlOf,
  InitOptions,
  k8sApiVersion,
  parseInitArgs,
  platformOf
} from "../src/init/options";
import { newAppChanges } from "../src/new-app";
import { packageVersion, RENOVATE_PRESET } from "../src/renovate-preset";
import { SopsConfig } from "../src/sops-config";
import { tmpDir, writeFile } from "./helpers";

const RECIPIENT = "age1pq1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";

const OPTIONS: InitOptions = {
  name: "kubernetes-mgmt",
  gitUrl: "https://git.example.com/org/kubernetes-mgmt.git",
  clusters: ["prod"],
  k8sVersion: "1.37.3",
  ageRecipients: [RECIPIENT],
  allowClassic: false,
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

// On GitHub: a GitHub App as the bot
const GITHUB: InitOptions = {
  ...OPTIONS,
  gitUrl: "https://github.com/org/kubernetes-mgmt.git",
  platform: "github",
  giteaUrl: undefined,
  bot: "cluster-renovate[bot]",
  botEmail: "123+cluster-renovate[bot]@users.noreply.github.com"
};

const MINIMAL: InitOptions = {
  ...OPTIONS,
  ageRecipients: [],
  mise: false,
  ci: false,
  renovate: false,
  sops: false
};

describe("initFiles", () => {
  test("every part: mise, the CI and Renovate of Gitea, sops, the hooks", () => {
    const files = initFiles(OPTIONS);
    expect([...files.keys()]).toEqual(
      expect.arrayContaining([
        "mise.toml",
        ".sops.yaml",
        "cdk8s-secrets/prod/.gitkeep",
        ".githooks/pre-commit",
        ".githooks/pre-merge-commit",
        ".gitea/workflows/ci.yaml",
        ".gitea/workflows/renovate.yaml",
        "renovate.json",
        "cdk8s/src/versions.ts",
        "cdk8s/src/secrets.example/canary.ts",
        "cdk8s/src/main.ts",
        "cdk8s/test/clusters.test.ts"
      ])
    );
    expect(files.get(".githooks/pre-commit")).toContain("exec mise run --quiet pre-commit");
    expect(files.get("cdk8s/.gitignore")!.split("\n")).toEqual([
      "node_modules/",
      "/lib/",
      "src/secrets/",
      ""
    ]);
  });

  test("VS Code: its extensions, the settings of the project, the generated files read-only", () => {
    const files = initFiles(OPTIONS);
    expect(JSON.parse(files.get(".vscode/extensions.json")!).recommendations).toEqual([
      "esbenp.prettier-vscode",
      "dbaeumer.vscode-eslint",
      "redhat.vscode-yaml"
    ]);
    const settings = JSON.parse(files.get(".vscode/settings.json")!);
    expect(settings["typescript.tsdk"]).toBe("cdk8s/node_modules/typescript/lib");
    expect(settings["eslint.workingDirectories"]).toEqual(["cdk8s"]);
    expect(settings["files.readonlyInclude"]).toEqual({
      "cdk8s-dist/**": true,
      "cdk8s/src/imports/**": true,
      "cdk8s/vendor/**": true,
      "cdk8s-secrets/**": true,
      "cdk8s/secrets/**": true
    });
    // without sops, no secrets to protect
    expect(
      Object.keys(
        JSON.parse(initFiles(MINIMAL).get(".vscode/settings.json")!)["files.readonlyInclude"]
      )
    ).toEqual(["cdk8s-dist/**", "cdk8s/src/imports/**", "cdk8s/vendor/**"]);
    expect([...initFiles({ ...OPTIONS, vscode: false }).keys()]).not.toContain(
      ".vscode/settings.json"
    );
  });

  test("the CI merges the Renovate PRs that deploy nothing, without Renovate it does not", () => {
    const ci = parse(initFiles(OPTIONS).get(".gitea/workflows/ci.yaml")!);
    expect(Object.keys(ci.jobs)).toEqual(["check", "automerge"]);
    expect(ci.jobs.automerge.needs).toBe("check");
    const merge = ci.jobs.automerge.steps.at(-1);
    expect(merge.env.AUTOMERGE_TOKEN).toBe("${{ secrets.RENOVATE_TOKEN }}");
    expect(merge.run).toContain('--sha "${{ github.event.pull_request.head.sha }}"');
    // Renovate run again once merged: it rebases the other PRs, merged in turn
    expect(merge.run).toContain("--dispatch renovate.yaml");
    expect(merge.run).toContain(
      '--author "renovate-bot" --author-email "renovate@git.example.com" --dispatch'
    );
    // no action that would run with the token but the checkout
    expect(ci.jobs.automerge.steps.filter((s: any) => s.uses).map((s: any) => s.uses)).toEqual([
      "actions/checkout@v7"
    ]);
    // of the base branch: the token never runs the code of the PR (a bump of this package)
    expect(ci.jobs.automerge.steps[0].with).toEqual({
      ref: "${{ github.base_ref }}",
      "persist-credentials": false
    });
    const noRenovate = initFiles({ ...OPTIONS, renovate: false });
    expect(Object.keys(parse(noRenovate.get(".gitea/workflows/ci.yaml")!).jobs)).toEqual(["check"]);
  });

  test("Renovate talks to the Gitea instance of the options, as its bot", () => {
    const files = initFiles(OPTIONS);
    const renovate = parse(files.get(".gitea/workflows/renovate.yaml")!).jobs.renovate.steps;
    const env = renovate.at(-1).env;
    expect(env.RENOVATE_ENDPOINT).toBe("https://git.example.com/api/v1");
    expect(env.RENOVATE_GIT_AUTHOR).toBe("Renovate Bot <renovate@git.example.com>");
    expect(renovate.at(-2).run).toContain("http.https://git.example.com/.extraheader");
    expect(renovate.at(-2).run).toContain("printf 'renovate-bot:%s'");
    // the package is on npmjs: no registry, no token
    expect(files.has("cdk8s/.npmrc")).toBe(false);
    for (const [file, content] of files) {
      expect([file, /vates\.tech|NPM_TOKEN/.exec(content)?.[0]]).toEqual([file, undefined]);
    }
  });

  test("GitHub: its workflows, Renovate on the platform, the automerge through its API", () => {
    const files = initFiles(GITHUB);
    expect([...files.keys()].filter((f) => /^\.(gitea|github)\//.test(f)).sort()).toEqual([
      ".github/workflows/ci.yaml",
      ".github/workflows/renovate.yaml"
    ]);
    const ci = parse(files.get(".github/workflows/ci.yaml")!);
    expect(ci.permissions).toEqual({ contents: "read" });
    const merge = ci.jobs.automerge.steps.at(-1).run;
    // quoted: [bot] would be a glob for the shell
    expect(merge).toContain('--author "cluster-renovate[bot]"');
    expect(merge).toContain('--author-email "123+cluster-renovate[bot]@users.noreply.github.com"');
    expect(merge).toContain("--platform github");

    const renovate = parse(files.get(".github/workflows/renovate.yaml")!);
    expect(renovate.concurrency).toEqual({ group: "renovate" });
    expect(renovate.on.workflow_dispatch).toBeDefined();
    const steps = renovate.jobs.renovate.steps;
    // no git header: the token of the platform is enough
    expect(steps.map((s: any) => s.name ?? s.uses)).toEqual([
      "actions/checkout@v7",
      "jdx/mise-action@v5",
      "Renovate"
    ]);
    expect(steps.at(-1).env).toMatchObject({
      RENOVATE_PLATFORM: "github",
      RENOVATE_ENDPOINT: "${{ github.api_url }}",
      RENOVATE_TOKEN: "${{ secrets.RENOVATE_TOKEN }}",
      RENOVATE_GIT_AUTHOR: "Renovate Bot <123+cluster-renovate[bot]@users.noreply.github.com>"
    });
    expect(steps.at(-1).env.GITHUB_COM_TOKEN).toBeUndefined();
    // the Gitea CI has no permissions key (the job token of Gitea)
    expect(parse(initFiles(OPTIONS).get(".gitea/workflows/ci.yaml")!).permissions).toBeUndefined();
  });

  test("the minimal: the cdk8s project, its hooks without mise, no check-secrets", () => {
    const files = initFiles(MINIMAL);
    for (const file of ["mise.toml", ".sops.yaml", "renovate.json", "cdk8s/src/versions.ts"]) {
      expect(files.has(file)).toBe(false);
    }
    expect([...files.keys()].filter((f) => f.startsWith(".gitea/"))).toEqual([]);
    expect(files.get(".githooks/pre-commit")).toContain(
      "exec npx --no-install cdk8s-gitops secrets check --staged"
    );
    // without .sops.yaml, `secrets check` cannot run
    const ciSteps = JSON.parse(files.get("cdk8s/package.json")!)["cdk8s-gitops"].ciSteps;
    expect(ciSteps).not.toContain("check-secrets");
    expect(ciSteps).toContain("check-synth");
    expect(files.get("cdk8s/src/main.ts")).not.toContain("secretsPath");
    expect(files.get("cdk8s/src/main.ts")).toContain(
      "apps: fluxApps(`${DIST_DIR}/${env.name}`, apps)"
    );
    expect(initFiles({ ...MINIMAL, hooks: false }).has(".githooks/pre-commit")).toBe(false);
  });

  test("the versions: this package, its tooling, the minor of the cluster", () => {
    const files = initFiles(OPTIONS);
    const pkg = JSON.parse(files.get("cdk8s/package.json")!);
    expect(pkg.dependencies["@vates/cdk8s-gitops"]).toBe(`^${packageVersion()}`);
    expect(pkg.devDependencies.typescript).toMatch(/^\^\d/);
    expect(pkg["cdk8s-gitops"]).toBeUndefined();
    expect(JSON.parse(files.get("renovate.json")!).extends).toContain(
      `${RENOVATE_PRESET}#v${packageVersion()}`
    );
    // cdk8s import has the types of a minor (x.y.0), kubectl is the version of the cluster
    expect(parse(files.get("cdk8s/charts.yaml")!).k8sApiVersion).toBe("1.37.0");
    expect(parse(files.get("cdk8s/cdk8s.yaml")!).imports).toEqual(["k8s@1.37.0"]);
    expect(files.get("mise.toml")).toContain('kubectl = "1.37.3"');
    expect(k8sApiVersion({ ...OPTIONS, k8sVersion: "1.38" })).toBe("1.38.0");
  });

  // usage = '''...''' is KDL (https://usage.jdx.dev): a backslash in a string is an escape,
  // an invalid spec breaks the completion of every task; run reads the arguments ($usage_*)
  test("the tasks of the secrets: their arguments and flags, completed", () => {
    const toml = initFiles(OPTIONS).get("mise.toml")!;
    // the usage of a task: in its section, from its header to the next one
    const usage = (name: string) => {
      const section = toml.split(/^(?=\[)/m).find((t) => t.startsWith(`[tasks.${name}]\n`));
      return /usage = '''\n([\s\S]*?)'''/.exec(section ?? "")?.[1];
    };
    expect(usage("sops")).toBe(
      'flag "--keep" help="Keep the code in clear"\n' +
        'flag "--prune" help="Delete the encrypted Secrets the code no longer synthesizes"\n' +
        // the default since 0.31.0: accepted, not completed
        'flag "--clean" help="The default" hide=#true\n'
    );
    expect(toml).toContain(
      'run = "npx cdk8s-gitops secrets encrypt ${usage_keep:+--keep} ${usage_prune:+--prune}"'
    );
    const apps =
      'complete "name" run="cd {{config_root}}/cdk8s && ls secrets src/secrets 2>/dev/null | ' +
      "sed -n 's/[.]ts[.]sops$//p; s/[.]ts$//p' | sort -u\"";
    expect(usage("unsops")).toContain(`${apps}\n`);
    expect(usage("secret-rm")).toContain(`${apps}\n`);
    for (const name of ["sops", "unsops", "secret-rm"]) {
      expect(usage(name)).not.toContain("\\");
    }
    expect(toml).toContain(
      'run = "npx cdk8s-gitops secrets decrypt ${usage_name:+\\"$usage_name\\"} ${usage_force:+--force}"'
    );
    expect(toml).toContain("[tasks.secret-ls]\n");
    // the keys of .sops.yaml: the anchors of its keys
    expect(usage("age-rm")).toContain(
      `complete "name" run="grep -o '^ *- &[A-Za-z0-9_-]*' {{config_root}}/.sops.yaml ` +
        `2>/dev/null | sed 's/.*&//'"\n`
    );
    expect(usage("age-rm")).not.toContain("\\");
    for (const task of ["age-ls", "age-add", "secret-reencrypt"]) {
      expect(toml).toContain(`[tasks.${task}]\n`);
    }
  });

  // after a pull changing the lock file (a bump of this package), a task runs with the new
  // dependencies: npm ci first, skipped while node_modules is newer than the lock file
  test("the tasks install the npm dependencies first, when the lock file changed", () => {
    const toml = initFiles(OPTIONS).get("mise.toml")!;
    const tasks = new Map(
      toml
        .split(/^(?=\[tasks\.)/m)
        .filter((t) => t.startsWith("[tasks."))
        .map((t) => [/^\[tasks\.([\w-]+)\]/.exec(t)![1], t])
    );
    expect(tasks.get("install")).toContain('sources = ["package.json", "package-lock.json"]');
    expect(tasks.get("install")).toContain('outputs = ["node_modules/.package-lock.json"]');
    for (const [name, body] of tasks) {
      const depends = body.includes('depends = ["install"]');
      // dependances: npm install itself
      expect([name, depends]).toEqual([name, !["install", "dependances"].includes(name)]);
    }
    expect(tasks.has("synth")).toBe(true);
    expect(tasks.has("sops")).toBe(true);
  });

  test("the Flux of the cluster follows the repository, sops-decrypts its Secrets", () => {
    const main = initFiles(OPTIONS).get("cdk8s/src/main.ts")!;
    expect(main).toContain(`url: "${OPTIONS.gitUrl}"`);
    expect(main).toContain("secretsPath: `cdk8s-secrets/${env.name}`");
    // the apps using a Secret depend on the secrets Kustomization
    expect(main).toContain(
      "apps: fluxApps(`${DIST_DIR}/${env.name}`, apps, {\n" +
        "      secretsDir: `../cdk8s-secrets/${env.name}`,\n"
    );
    expect(main).toContain("      externalSecrets: []\n    })");
    const sops = parse(
      initFiles({ ...OPTIONS, ageRecipients: [RECIPIENT, RECIPIENT] }).get(".sops.yaml")!
    );
    expect(sops.creation_rules.map((r: { path_regex: string }) => r.path_regex)).toEqual([
      "cdk8s-secrets/prod/.*\\.yaml$",
      "cdk8s/secrets/.*\\.sops$"
    ]);
    expect(sops.creation_rules[0].age).toEqual([RECIPIENT, RECIPIENT]);
  });

  test("invalid options", () => {
    expect(() => initFiles({ ...OPTIONS, mise: false })).toThrow("add --no-ci --no-renovate");
    expect(() => initFiles({ ...OPTIONS, ageRecipients: [] })).toThrow("--age-recipient");
    expect(() => initFiles({ ...OPTIONS, ageRecipients: ["AGE-SECRET-KEY-1X"] })).toThrow(
      "--age-recipient: invalid age public key"
    );
    // a classic key, as secrets age add: with --allow-classic only
    const classic = "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";
    expect(() => initFiles({ ...OPTIONS, ageRecipients: [classic] })).toThrow("--allow-classic");
    expect(
      initFiles({ ...OPTIONS, ageRecipients: [classic], allowClassic: true }).get(".sops.yaml")
    ).toContain(classic);
    expect(() => initFiles({ ...OPTIONS, k8sVersion: "latest" })).toThrow("x.y or x.y.z");
    expect(() => initFiles({ ...OPTIONS, name: "My Cluster" })).toThrow("invalid name");
  });

  test("the age recipients: named <name>=<key>, else recipient_<n>, as secrets age manages them", () => {
    const text = initFiles({
      ...OPTIONS,
      clusters: ["kubernetes-1", "kubernetes-2"],
      ageRecipients: [`joseph=${RECIPIENT}`, "ssh-ed25519 AAAAC3Nza"],
      allowClassic: true
    }).get(".sops.yaml")!;
    expect(text).toContain(`  - &joseph ${RECIPIENT}\n  - &recipient_2 ssh-ed25519 AAAAC3Nza\n`);
    const config = SopsConfig.parse(text, {
      encryptedSources: "cdk8s/secrets/",
      encryptedManifests: "cdk8s-secrets/"
    });
    expect(config.rules).toEqual([
      {
        pathRegex: "cdk8s-secrets/kubernetes-1/.*\\.yaml$",
        env: "kubernetes-1",
        keys: ["joseph", "recipient_2"]
      },
      {
        pathRegex: "cdk8s-secrets/kubernetes-2/.*\\.yaml$",
        env: "kubernetes-2",
        keys: ["joseph", "recipient_2"]
      },
      { pathRegex: "cdk8s/secrets/.*\\.sops$", keys: ["joseph", "recipient_2"] }
    ]);
    expect(() => initFiles({ ...OPTIONS, ageRecipients: [`a.b=${RECIPIENT}`] })).toThrow(
      'invalid name "a.b"'
    );
    expect(() => initFiles({ ...OPTIONS, ageRecipients: [`fluxcd_prod=${RECIPIENT}`] })).toThrow(
      "the key of a cluster"
    );
    expect(() =>
      initFiles({ ...OPTIONS, ageRecipients: [`a=${RECIPIENT}`, `a=${RECIPIENT}`] })
    ).toThrow("the name a twice");
  });

  // the templates (templates/init/) are checked filled only: their {{keys}} are not code
  test("every file parses: TypeScript, JavaScript, JSON, YAML", () => {
    for (const options of [OPTIONS, GITHUB, MINIMAL]) {
      for (const [file, content] of initFiles(options)) {
        const problems = /\.[jt]s$/.test(file)
          ? (ts.transpileModule(content, { fileName: file, reportDiagnostics: true }).diagnostics ??
            [])
          : [];
        expect([file, problems.map((d) => d.messageText)]).toEqual([file, []]);
        if (/\.json$|\.prettierrc$/.test(file)) {
          expect(() => JSON.parse(content)).not.toThrow();
        }
        if (/\.ya?ml$/.test(file)) {
          expect([file, parseDocument(content).errors]).toEqual([file, []]);
        }
      }
    }
  });
});

test("several clusters: an environment, a sops rule, a secrets directory, CRDs each", () => {
  const clusters = ["kubernetes-1", "kubernetes-2"];
  const files = initFiles({ ...OPTIONS, clusters });
  expect(files.get("cdk8s/src/environments.ts")).toContain(
    'export type EnvironmentName = "kubernetes-1" | "kubernetes-2";'
  );
  expect(files.get("cdk8s/src/environments.ts")).toContain(
    '  "kubernetes-2": { name: "kubernetes-2", gitRef: { branch: "main" } }'
  );
  expect(files.has("cdk8s-secrets/kubernetes-2/.gitkeep")).toBe(true);
  expect(files.has("cdk8s-secrets/prod/.gitkeep")).toBe(false);
  const rules = parse(files.get(".sops.yaml")!).creation_rules;
  expect(rules.map((r: { path_regex: string }) => r.path_regex)).toEqual([
    "cdk8s-secrets/kubernetes-1/.*\\.yaml$",
    "cdk8s-secrets/kubernetes-2/.*\\.yaml$",
    "cdk8s/secrets/.*\\.sops$"
  ]);
  expect(JSON.parse(files.get("cdk8s/package.json")!)["cdk8s-gitops"]).toEqual({
    crdSourceDir: ["../cdk8s-dist/kubernetes-1", "../cdk8s-dist/kubernetes-2"]
  });
  expect(() => initFiles({ ...OPTIONS, clusters: ["a", "a"] })).toThrow("each once");
  expect(() => initFiles({ ...OPTIONS, clusters: ["Prod"] })).toThrow('invalid cluster "Prod"');
});

test.each([
  ["https://git.example.com/org/repo.git", "https://git.example.com"],
  ["https://user@git.example.com:3000/org/repo", "https://git.example.com:3000"],
  ["http://gitea.local/org/repo.git", "http://gitea.local"],
  ["ssh://git@git.example.com:2222/org/repo.git", "https://git.example.com"],
  ["git@git.example.com:org/repo.git", "https://git.example.com"]
])("giteaUrlOf %s", (gitUrl, url) => {
  expect(giteaUrlOf(gitUrl)).toBe(url);
});

test.each([
  ["https://github.com/org/repo.git", "github"],
  ["git@github.com:org/repo.git", "github"],
  ["ssh://git@GitHub.com/org/repo.git", "github"],
  ["https://git.example.com/org/repo.git", "gitea"],
  ["https://github.example.com/org/repo.git", "gitea"]
])("platformOf %s", (gitUrl, platform) => {
  expect(platformOf(gitUrl)).toBe(platform);
});

// vendor and update-imports format it first: the empty sections stay `[]`, which the Getting
// started tells to replace
test("the charts.yaml of init is in the form of formatChartsYaml", () => {
  const charts = initFiles(OPTIONS).get("cdk8s/charts.yaml")!;
  expect(charts).toContain("\nhelmCharts: []\n");
  const file = path.join(tmpDir("init-test-"), "charts.yaml");
  writeFile(file, charts);
  formatChartsYaml(file);
  expect(fs.readFileSync(file, "utf8")).toBe(charts);
});

describe("parseInitArgs", () => {
  let dir: string;
  beforeEach(() => {
    // a repository named as a cluster (mkdtemp adds uppercase letters)
    dir = path.join(tmpDir("init-args-"), "kubernetes-mgmt");
    fs.mkdirSync(dir);
    execFileSync("git", ["init", "-q"], { cwd: dir });
  });

  test("the name of the directory, the origin of its repository", () => {
    execFileSync("git", ["remote", "add", "origin", OPTIONS.gitUrl], { cwd: dir });
    const options = parseInitArgs(["--age-recipient", RECIPIENT, "--k8s-version", "v1.37.3"], dir);
    expect(options).toEqual(OPTIONS);
  });

  test("the flags", () => {
    expect(
      parseInitArgs(
        ["--name", "x", "--git-url", "u", "--no-mise", "--no-gitea", "--no-renovate", "--no-sops"],
        dir
      )
    ).toMatchObject({ name: "x", gitUrl: "u", mise: false, ci: false, sops: false, hooks: true });
    expect(
      parseInitArgs(["--git-url", OPTIONS.gitUrl, "--no-sops", "--no-vscode"], dir).vscode
    ).toBe(false);
    expect(
      parseInitArgs(
        ["--git-url", OPTIONS.gitUrl, "--no-sops", "--cluster", "a", "--cluster", "b"],
        dir
      ).clusters
    ).toEqual(["a", "b"]);
    expect(
      parseInitArgs(
        [
          ...["--git-url", "git@git.example.com:org/repo.git", "--no-sops"],
          ...["--gitea-url", "https://gitea.example.com", "--bot", "bot", "--bot-email", "b@x.y"]
        ],
        dir
      )
    ).toMatchObject({ giteaUrl: "https://gitea.example.com", bot: "bot", botEmail: "b@x.y" });
  });

  test("the Gitea instance of the git URL, needed by Renovate only", () => {
    expect(() => parseInitArgs(["--git-url", "u", "--no-sops"], dir)).toThrow("--gitea-url");
    expect(parseInitArgs(["--git-url", "u", "--no-sops", "--no-renovate"], dir)).toMatchObject({
      giteaUrl: undefined,
      botEmail: undefined
    });
    expect(() =>
      parseInitArgs(["--git-url", "u", "--no-sops", "--gitea-url", "git.example.com"], dir)
    ).toThrow('invalid Gitea URL "git.example.com"');
  });

  test("GitHub: from the git URL or --platform, the bot required", () => {
    const github = ["--git-url", GITHUB.gitUrl, "--no-sops"];
    expect(() => parseInitArgs(github, dir)).toThrow("GitHub: --bot <login> --bot-email <email>");
    expect(() => parseInitArgs([...github, "--bot", "b"], dir)).toThrow("--bot-email");
    expect(
      parseInitArgs([...github, "--bot", GITHUB.bot!, "--bot-email", GITHUB.botEmail!], dir)
    ).toMatchObject({
      platform: "github",
      giteaUrl: undefined,
      bot: GITHUB.bot,
      botEmail: GITHUB.botEmail
    });
    // no bot without Renovate, or without the workflows
    expect(parseInitArgs([...github, "--no-renovate"], dir).platform).toBe("github");
    expect(parseInitArgs([...github, "--no-ci"], dir).bot).toBeUndefined();
    // a GitHub Enterprise Server
    expect(
      parseInitArgs(
        [...["--git-url", OPTIONS.gitUrl, "--no-sops", "--platform", "github"]].concat([
          "--bot",
          "b",
          "--bot-email",
          "b@x.y"
        ]),
        dir
      )
    ).toMatchObject({ platform: "github", giteaUrl: undefined });
    expect(() => parseInitArgs([...github, "--platform", "gitlab"], dir)).toThrow(
      'invalid platform "gitlab"'
    );
  });

  test("no origin, an unknown argument, a missing value", () => {
    expect(() => parseInitArgs(["--no-sops"], dir)).toThrow("--git-url <url>");
    expect(() => parseInitArgs(["--git-url", "u", "--sops"], dir)).toThrow(
      'unknown argument "--sops"'
    );
    expect(() => parseInitArgs(["--git-url"], dir)).toThrow("--git-url: a value is needed");
  });
});

describe("init", () => {
  let dir: string;
  beforeEach(() => {
    dir = tmpDir("init-test-");
  });

  test("writes the files, the hooks executable, then the next steps", () => {
    const messages = init(dir, OPTIONS);
    expect(messages).toContain("Created cdk8s/src/main.ts");
    expect(messages).toContain("  mise run import   # the types of Kubernetes 1.37.0");
    expect(fs.statSync(path.join(dir, ".githooks/pre-commit")).mode & 0o111).not.toBe(0);
    expect(fs.statSync(path.join(dir, "cdk8s/src/main.ts")).mode & 0o111).toBe(0);
  });

  test("an existing file: nothing written", () => {
    fs.writeFileSync(path.join(dir, "README.md"), "mine");
    expect(() => init(dir, OPTIONS)).toThrow("nothing written, these files exist:\n  README.md");
    expect(fs.readdirSync(dir)).toEqual(["README.md"]);
    expect(fs.readFileSync(path.join(dir, "README.md"), "utf8")).toBe("mine");
  });

  // the project the other commands expect: `new` adds an app, check-versions passes
  test("new and check-versions work on the project", () => {
    init(dir, OPTIONS);
    const config = { ...DEFAULT_CONFIG, root: path.join(dir, "cdk8s") };
    const { files } = newAppChanges(config, { name: "cert-manager" });
    expect(files.get("src/main.ts")).toContain(
      '{ dir: "cert-manager", name: "cert-manager", build: (app, name) => new CertManager(app, name) },'
    );
    expect(files.get("src/config.ts")).toContain('certManager: "cert-manager",');
    expect(checkVersions(config)).toEqual([]);
  });
});

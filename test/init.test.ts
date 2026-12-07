import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { parse } from "yaml";
import { checkVersions } from "../src/check-versions";
import { DEFAULT_CONFIG } from "../src/config";
import {
  giteaUrlOf,
  init,
  initFiles,
  InitOptions,
  k8sApiVersion,
  parseInitArgs
} from "../src/init";
import { newAppChanges } from "../src/new-app";
import { packageVersion, RENOVATE_PRESET } from "../src/renovate-preset";

const RECIPIENT = "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";

const OPTIONS: InitOptions = {
  name: "kubernetes-mgmt",
  gitUrl: "https://git.example.com/org/kubernetes-mgmt.git",
  clusters: ["prod"],
  k8sVersion: "1.37.3",
  ageRecipients: [RECIPIENT],
  mise: true,
  gitea: true,
  renovate: true,
  sops: true,
  hooks: true,
  giteaUrl: "https://git.example.com",
  bot: "renovate-bot",
  botEmail: "renovate@git.example.com"
};

const MINIMAL: InitOptions = {
  ...OPTIONS,
  ageRecipients: [],
  mise: false,
  gitea: false,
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
    expect(files.get("cdk8s/.gitignore")).toContain("src/secrets/");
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
    expect(merge.run).toContain("--author renovate-bot --author-email renovate@git.example.com");
    // no action that would run with the token but the checkout
    expect(ci.jobs.automerge.steps.filter((s: any) => s.uses).map((s: any) => s.uses)).toEqual([
      "actions/checkout@v7"
    ]);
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

  test("the Flux of the cluster follows the repository, sops-decrypts its Secrets", () => {
    const main = initFiles(OPTIONS).get("cdk8s/src/main.ts")!;
    expect(main).toContain(`url: "${OPTIONS.gitUrl}"`);
    expect(main).toContain("secretsPath: `cdk8s-secrets/${env.name}`");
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
    expect(() => initFiles({ ...OPTIONS, mise: false })).toThrow("add --no-gitea --no-renovate");
    expect(() => initFiles({ ...OPTIONS, ageRecipients: [] })).toThrow("--age-recipient");
    expect(() => initFiles({ ...OPTIONS, ageRecipients: ["AGE-SECRET-KEY-1X"] })).toThrow(
      "invalid age recipient"
    );
    expect(() => initFiles({ ...OPTIONS, k8sVersion: "latest" })).toThrow("x.y or x.y.z");
    expect(() => initFiles({ ...OPTIONS, name: "My Cluster" })).toThrow("invalid name");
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

describe("parseInitArgs", () => {
  let dir: string;
  beforeEach(() => {
    // a repository named as a cluster (mkdtemp adds uppercase letters)
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "init-args-")), "kubernetes-mgmt");
    fs.mkdirSync(dir);
    execFileSync("git", ["init", "-q"], { cwd: dir });
  });
  afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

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
    ).toMatchObject({ name: "x", gitUrl: "u", mise: false, sops: false, hooks: true });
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
  let cwd: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "init-test-"));
    cwd = process.cwd();
  });
  afterEach(() => {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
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
    process.chdir(path.join(dir, "cdk8s"));
    const { files } = newAppChanges(DEFAULT_CONFIG, { name: "cert-manager" });
    expect(files.get("src/main.ts")).toContain(
      '{ dir: "cert-manager", name: "cert-manager", build: (app, name) => new CertManager(app, name) },'
    );
    expect(files.get("src/config.ts")).toContain('certManager: "cert-manager",');
    expect(checkVersions(DEFAULT_CONFIG)).toEqual([]);
  });
});

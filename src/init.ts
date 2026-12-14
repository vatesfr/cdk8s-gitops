import * as fs from "fs";
import * as path from "path";
import { ParseArgsOptionsConfig } from "util";
import { Platform, PLATFORMS } from "./automerge";
import { readJson } from "./files";
import { gitLine } from "./git";
import { PACKAGE_REPOSITORY_URL, packageVersion, RENOVATE_PRESET } from "./renovate-preset";
import { CommandArgs, parseCommandArgs } from "./util";

// `cdk8s-gitops init`: the files of a new repository, run at its root. The cdk8s project in
// cdk8s/ (the default layout of ProjectConfig: a Namespaces app, the Flux Kustomizations
// applying cdk8s-dist/prod/, the tests of the Pod Security levels), and around it what each
// part brings, every one optional: mise (the tools and the tasks), the CI and Renovate of
// Gitea or GitHub Actions, the secrets (sops), the git hooks. Every file is computed before any is
// written, and none is overwritten: an existing file fails, the repository left as it was.
// Nothing is downloaded: the next steps it prints install, import and synthesize.

export const PROJECT_DIR = "cdk8s";

// The Kubernetes version of a new project, unless --k8s-version
export const DEFAULT_K8S_VERSION = "1.37";

// The environment of a project with one cluster, unless --cluster
export const DEFAULT_CLUSTER = "prod";

// The versions of the files of a new project that the package does not depend on itself;
// the rest are its own (package.json). Renovate bumps them all in the project afterwards, and
// here (renovate.json of this repository: the `// renovate:` comments).
// renovate: datasource=npm depName=cdk8s-cli
const CDK8S_CLI_VERSION = "^2.207.93";
// renovate: datasource=npm depName=renovate
const RENOVATE_VERSION = "45.30.2";
const MISE_TOOLS: Readonly<Record<string, string>> = {
  // the major version: a new one is a choice (an LTS), not a bump
  node: "24",
  // renovate: datasource=github-releases depName=helm/helm versioning=loose extractVersion=^v(?<version>\d+\.\d+)
  helm: "4.3",
  // renovate: datasource=github-releases depName=yannh/kubeconform extractVersion=^v(?<version>.*)$
  kubeconform: "0.8.0"
};
const SOPS_TOOLS: Readonly<Record<string, string>> = {
  // renovate: datasource=github-releases depName=getsops/sops extractVersion=^v(?<version>.*)$
  sops: "3.13.3",
  // renovate: datasource=github-releases depName=FiloSottile/age extractVersion=^v(?<version>.*)$
  age: "1.4.0"
};

// The Secret of the credentials of the repository, and the one of the age private key of the
// cluster (namespace flux-system): created by hand, never committed
export const GIT_SECRET = "git-credentials";

export interface InitOptions {
  // The name of the project: its npm package, the README
  readonly name: string;
  // The repository the Flux of the clusters follows
  readonly gitUrl: string;
  // The clusters deployed from the repository, one environment each: cdk8s-dist/<cluster>/,
  // cdk8s-secrets/<cluster>/ and its Flux. An app goes on every one, or on the ones it lists
  readonly clusters: readonly string[];
  // The Kubernetes version of the cluster, x.y or x.y.z: the kubectl of mise.toml, and its
  // minor the k8sApiVersion of charts.yaml (x.y.0: `cdk8s import` has the types of a minor)
  readonly k8sVersion: string;
  // The recipients of .sops.yaml (age1... or ssh-ed25519 ...), with sops
  readonly ageRecipients: readonly string[];
  readonly mise: boolean;
  // The workflows of the CI (and of Renovate, with it), for the Actions of `platform`
  readonly ci: boolean;
  readonly platform: Platform;
  readonly renovate: boolean;
  readonly sops: boolean;
  readonly hooks: boolean;
  // With the CI and Renovate: on Gitea, the instance Renovate talks to (its API, git over
  // https); the account of the bot (its token: the Actions secret RENOVATE_TOKEN) and the git
  // email of its commits (the automerge merges a PR of these commits only)
  readonly giteaUrl?: string;
  readonly bot?: string;
  readonly botEmail?: string;
}

// The login of the Renovate bot on Gitea, unless --bot. None on GitHub, where renovate-bot is
// an account of its own: --bot and --bot-email are required there
export const DEFAULT_BOT = "renovate-bot";

// The arguments of `init` (parseArgs): --cluster and --age-recipient once per value, --no-gitea
// the name of --no-ci before GitHub
export const INIT_ARGS: ParseArgsOptionsConfig = {
  name: { type: "string" },
  "git-url": { type: "string" },
  cluster: { type: "string", multiple: true },
  "k8s-version": { type: "string" },
  "age-recipient": { type: "string", multiple: true },
  platform: { type: "string" },
  "gitea-url": { type: "string" },
  bot: { type: "string" },
  "bot-email": { type: "string" },
  "no-mise": { type: "boolean" },
  "no-ci": { type: "boolean" },
  "no-gitea": { type: "boolean" },
  "no-renovate": { type: "boolean" },
  "no-sops": { type: "boolean" },
  "no-hooks": { type: "boolean" }
};

// The options of `init <args>`, run in `root`: the name of the directory and the origin of
// its git repository by default
export function parseInitArgs(args: readonly string[], root: string): InitOptions {
  return initOptions(parseCommandArgs(args, INIT_ARGS).values, root);
}

// The options of the arguments of `init`, parsed (INIT_ARGS), run in `root`
export function initOptions(args: CommandArgs["values"], root: string): InitOptions {
  const values = args as Readonly<Record<string, string | undefined>>;
  const disabled = (option: string) => args[`no-${option}`] === true;
  const clusters = (args.cluster as string[] | undefined) ?? [];
  const gitUrl = values["git-url"] ?? originUrl(root);
  const ci = !disabled("ci") && !disabled("gitea");
  const renovate = !disabled("renovate");
  const platform = (values.platform ?? platformOf(gitUrl)) as Platform;
  // the Gitea instance, the bot: only for the workflow of Renovate and the automerge
  const bots = ci && renovate;
  const gitea = bots && platform === "gitea";
  const giteaUrl = gitea ? (values["gitea-url"] ?? giteaUrlOf(gitUrl)) : values["gitea-url"];
  const bot = values.bot ?? (gitea ? DEFAULT_BOT : undefined);
  const options: InitOptions = {
    name: values.name ?? path.basename(path.resolve(root)),
    gitUrl,
    clusters: clusters.length > 0 ? clusters : [DEFAULT_CLUSTER],
    k8sVersion: (values["k8s-version"] ?? DEFAULT_K8S_VERSION).replace(/^v/, ""),
    ageRecipients: (args["age-recipient"] as string[] | undefined) ?? [],
    mise: !disabled("mise"),
    ci,
    platform,
    renovate,
    sops: !disabled("sops"),
    hooks: !disabled("hooks"),
    giteaUrl,
    bot,
    // on Gitea, a default from the host of the instance, if it is a URL (else
    // validateInitOptions fails)
    botEmail:
      values["bot-email"] ?? (gitea ? hostname(giteaUrl, (h) => `renovate@${h}`) : undefined)
  };
  validateInitOptions(options);
  return options;
}

function originUrl(root: string): string {
  try {
    return gitLine(["remote", "get-url", "origin"], { cwd: root, quiet: true });
  } catch {
    throw new Error(
      "no origin remote: --git-url <url>, the repository the Flux of the cluster follows"
    );
  }
}

// f(the host name of an http(s) URL), undefined if there is none
function hostname(url: string | undefined, f: (host: string) => string): string | undefined {
  const host = /^https?:\/\/([^/:\s]+)/.exec(url ?? "")?.[1];
  return host === undefined ? undefined : f(host);
}

// The host of a git URL: of an https, ssh (ssh://git@host:2222/org/repo.git) or scp-like
// (git@host:org/repo.git) URL, with the port of an https one
function gitHost(gitUrl: string): string | undefined {
  return (
    /^https?:\/\/(?:[^@/]+@)?([^/]+)\//.exec(gitUrl)?.[1] ??
    /^ssh:\/\/(?:[^@/]+@)?([^/:]+)/.exec(gitUrl)?.[1] ??
    /^[^@/\s]+@([^:/\s]+):/.exec(gitUrl)?.[1]
  );
}

// The platform of a git URL: GitHub for github.com, else Gitea (a GitHub Enterprise Server:
// --platform github)
export function platformOf(gitUrl: string): Platform {
  return gitHost(gitUrl)?.toLowerCase() === "github.com" ? "github" : "gitea";
}

// The Gitea instance of a git URL of a repository on it: https://<host>
export function giteaUrlOf(gitUrl: string): string {
  const host = gitHost(gitUrl);
  if (host === undefined) {
    throw new Error(
      `no Gitea instance in the git URL "${gitUrl}": --gitea-url <https://...>, the Gitea ` +
        "Renovate talks to (or --no-renovate)"
    );
  }
  return `${/^http:\/\//.test(gitUrl) ? "http" : "https"}://${host}`;
}

// k8sApiVersion: the .0 of the minor of the cluster
export function k8sApiVersion(options: InitOptions): string {
  return `${/^\d+\.\d+/.exec(options.k8sVersion)?.[0]}.0`;
}

export function validateInitOptions(options: InitOptions): void {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(options.name)) {
    throw new Error(`invalid name "${options.name}": lowercase, e.g. kubernetes-mgmt (--name)`);
  }
  for (const cluster of options.clusters) {
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(cluster)) {
      throw new Error(`invalid cluster "${cluster}": kebab-case, e.g. kubernetes-1 (--cluster)`);
    }
  }
  if (options.clusters.length === 0 || new Set(options.clusters).size < options.clusters.length) {
    throw new Error(`clusters: one at least, each once (${options.clusters.join(", ")})`);
  }
  if (!/^\d+\.\d+(\.\d+)?$/.test(options.k8sVersion)) {
    throw new Error(
      `invalid Kubernetes version "${options.k8sVersion}": x.y or x.y.z (--k8s-version)`
    );
  }
  if (!options.mise && (options.ci || options.renovate)) {
    throw new Error(
      "--no-mise: the CI and Renovate run the tasks of mise, add --no-ci --no-renovate"
    );
  }
  if (!PLATFORMS.includes(options.platform)) {
    throw new Error(`invalid platform "${options.platform}": gitea or github (--platform)`);
  }
  if (options.sops && options.ageRecipients.length === 0) {
    throw new Error(
      "sops: --age-recipient <age1...|ssh-ed25519 ...> (once per person), or --no-sops"
    );
  }
  if (options.ci && options.renovate) {
    if (options.platform === "gitea" && !/^https?:\/\/[^/\s]+$/.test(options.giteaUrl ?? "")) {
      throw new Error(`invalid Gitea URL "${options.giteaUrl}": https://<host> (--gitea-url)`);
    }
    if (options.platform === "github" && (!options.bot || !options.botEmail)) {
      throw new Error(
        "GitHub: --bot <login> --bot-email <email>, the account whose token is the Actions " +
          "secret RENOVATE_TOKEN and the git email of its commits (a GitHub App: " +
          "<app>[bot] and <id>+<app>[bot]@users.noreply.github.com), or --no-renovate"
      );
    }
    // a GitHub App: <app>[bot]
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*(\[bot\])?$/.test(options.bot ?? "")) {
      throw new Error(`invalid bot login "${options.bot}" (--bot)`);
    }
    if (!/^[^@\s]+@[^@\s]+$/.test(options.botEmail ?? "")) {
      throw new Error(`invalid bot email "${options.botEmail}" (--bot-email)`);
    }
  }
  for (const recipient of options.ageRecipients) {
    if (!/^(age1[0-9a-z]+|ssh-(ed25519|rsa) \S+)$/.test(recipient)) {
      throw new Error(`invalid age recipient "${recipient}": age1... or ssh-ed25519 <key>`);
    }
  }
}

// The files of a new repository (path relative to its root -> content)
export function initFiles(options: InitOptions): Map<string, string> {
  validateInitOptions(options);
  const files = new Map<string, string>();
  const project = (file: string, content: string) => files.set(`${PROJECT_DIR}/${file}`, content);

  files.set("README.md", readme(options));
  if (options.mise) {
    files.set("mise.toml", miseToml(options));
  }
  if (options.sops) {
    files.set(".sops.yaml", sopsYaml(options));
    // the directory of the secrets Kustomization of each Flux, empty until the first secret
    for (const cluster of options.clusters) {
      files.set(`cdk8s-secrets/${cluster}/.gitkeep`, "");
    }
  }
  if (options.hooks) {
    files.set(".githooks/pre-commit", hook(options, "pre-commit"));
    files.set(".githooks/pre-merge-commit", hook(options, "pre-merge-commit"));
  }
  const workflows = options.platform === "github" ? ".github/workflows" : ".gitea/workflows";
  if (options.ci) {
    files.set(`${workflows}/ci.yaml`, ciWorkflow(options));
  }
  if (options.renovate) {
    files.set("renovate.json", renovateJson());
    if (options.ci) {
      files.set(
        `${workflows}/renovate.yaml`,
        options.platform === "github" ? githubRenovateWorkflow(options) : renovateWorkflow(options)
      );
    }
  }

  project("package.json", packageJson(options));
  project(
    ".gitignore",
    ["node_modules/", "lib/", ...(options.sops ? ["src/secrets/"] : [])].join("\n") + "\n"
  );
  project(".prettierrc", PRETTIERRC);
  project(".prettierignore", "src/imports/**\n");
  project("eslint.config.js", ESLINT_CONFIG);
  project("jest.config.js", JEST_CONFIG);
  project("tsconfig.json", TSCONFIG);
  project("tsconfig.test.json", TSCONFIG_TEST);
  project("cdk8s.yaml", cdk8sYaml(options));
  project("charts.yaml", chartsYaml(options));
  project("src/main.ts", mainSource(options));
  project("src/config.ts", configSource(options));
  project("src/environments.ts", environmentsSource(options));
  if (options.renovate) {
    project("src/versions.ts", VERSIONS_SOURCE);
  }
  if (options.sops) {
    project("src/secrets.example/canary.ts", CANARY_SOURCE);
  }
  project("test/clusters.test.ts", CLUSTERS_TEST);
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
    fs.writeFileSync(target, content, { mode: file.startsWith(".githooks/") ? 0o755 : 0o644 });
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

// ------------------------------------------------------------------------------------------
// The files of the repository
// ------------------------------------------------------------------------------------------

function readme(o: InitOptions): string {
  const run = (task: string, npm: string) => (o.mise ? `mise ${task}` : `npm run ${npm}`);
  const clusters = o.clusters.map((c) => `\`${c}\``).join(", ");
  return `# ${o.name}

The manifests of ${o.clusters.length > 1 ? `the clusters ${clusters}` : `the cluster ${clusters}`}, written in TypeScript with
[cdk8s](https://cdk8s.io) and [@vates/cdk8s-gitops](${PACKAGE_REPOSITORY_URL}): the code
is in \`${PROJECT_DIR}/\`, the manifests it synthesizes in \`cdk8s-dist/<cluster>/\` (committed: what the
Flux of the cluster deploys), one directory per app.

## Quickstart

From a workstation with nothing installed (mise, node, the age key): the Getting started of
[@vates/cdk8s-gitops](${PACKAGE_REPOSITORY_URL}/blob/main/docs/getting-started.md).

${
  o.mise
    ? `The tools are pinned in \`mise.toml\`:

\`\`\`bash
mise trust && mise install
mise dependances   # npm install${o.hooks ? ", and the git hooks" : ""}
mise synth         # cdk8s-dist/
mise ci            # the checks of the CI
\`\`\`
`
    : `\`\`\`bash
cd ${PROJECT_DIR} && npm install${o.hooks ? " && git config core.hooksPath .githooks" : ""}
npm run synth            # cdk8s-dist/
npx cdk8s-gitops ci      # the checks of the CI
\`\`\`
`
}
## Adding an app

\`\`\`bash
${o.mise ? "mise new <name>" : "npx cdk8s-gitops new <name>"}   # src/charts/<name>.ts, its namespace, its entry in APPS (src/main.ts)
\`\`\`

A Helm chart: declare it in \`${PROJECT_DIR}/charts.yaml\`, \`${run("regenerate", "vendor")}\`, then
\`${o.mise ? "mise new <chart>" : "npx cdk8s-gitops new <chart>"}\`. Its \`dependsOn\` in \`APPS\`: what must be ready first.

An app goes on every cluster; on some only: its \`clusters\` in \`APPS\`, and the ones of its
namespace in \`NAMESPACE_CLUSTERS\` (\`src/config.ts\`). A test checks that each cluster has the
namespaces of its apps.
${
  o.sops
    ? `
## Secrets

Written as cdk8s code in \`${PROJECT_DIR}/src/secrets/\` (gitignored, see \`src/secrets.example/\`;
${o.mise ? "`mise secret-new [generic|docker-registry|tls] <app>`" : "`npx cdk8s-gitops secrets new [generic|docker-registry|tls] <app>`"} starts one),
encrypted with sops for the recipients of \`.sops.yaml\`: \`mise sops\` (the code in
\`${PROJECT_DIR}/secrets/\`, the Secrets in \`cdk8s-secrets/<cluster>/\`), \`mise unsops\` to get the code back.
Each cluster decrypts its own Secrets only (its rule in \`.sops.yaml\`).
Never commit a secret in clear${o.hooks ? ": the pre-commit hook refuses it" : ""}.
Adding, changing, reading a secret: [Secrets](${PACKAGE_REPOSITORY_URL}/blob/main/docs/secrets.md).
`
    : ""
}
## Flux

A cluster deploys \`cdk8s-dist/<cluster>/\` with Flux: \`cdk8s-dist/<cluster>/fluxcd-git/\` holds the
GitRepository of this repository (\`${o.gitUrl}\`, branch \`main\`), the root Kustomization
applying that directory, and one Kustomization per app. Once, on each cluster:

1. Install Flux (\`flux install\`), or deploy its controllers as an app of this repository.
2. The credentials of this repository: the Secret \`${GIT_SECRET}\` of \`flux-system\` (\`username\`,
   \`password\`: a token with the repository read scope).${
     o.sops
       ? `
3. The age private key of the cluster (\`age-keygen -pq\`: post-quantum): the Secret \`sops-age\` of \`flux-system\` (\`age.agekey\`),
   its public key added to the \`cdk8s-secrets/<cluster>/\` rule of \`.sops.yaml\`, then \`mise unsops && mise sops\`
   (the Secrets encrypted again for it).`
       : ""
   }
${o.sops ? "4" : "3"}. \`kubectl apply -f cdk8s-dist/<cluster>/fluxcd-git/\`: Flux takes over from there.
`;
}

// A task of the mise.toml of init: its name and its section ([tasks.<name>] and its keys)
export interface MiseTask {
  readonly name: string;
  readonly text: string;
}

// The tasks of the mise.toml of init, for these options: also those `upgrade` brings up to date
// in an existing project
export function miseTasks(o: Pick<InitOptions, "sops" | "hooks">): MiseTask[] {
  // the tasks running the code of the project or its npm dependencies depend on install: after
  // a pull changing the lock file (a bump of this package), they run with the new dependencies,
  // not with those of node_modules
  const task = (name: string, description: string, run: string, deps = true): MiseTask => ({
    name,
    text: `[tasks.${name}]\ndescription = ${JSON.stringify(description)}\n${
      deps ? 'depends = ["install"]\n' : ""
    }run = ${JSON.stringify(run)}\n`
  });
  return [
    // skipped while node_modules is newer than the lock file: npm writes
    // node_modules/.package-lock.json at each install
    {
      name: "install",
      text: `[tasks.install]
description = "Install the npm dependencies from the lock file, if it changed since (CI, Renovate, the other tasks)"
run = "npm ci --no-audit --no-fund"
sources = ["package.json", "package-lock.json"]
outputs = ["node_modules/.package-lock.json"]
`
    },
    task(
      "dependances",
      `Install the npm dependencies${o.hooks ? " and the git hooks (pre-commit: no secret in clear)" : ""}`,
      `npm install${o.hooks ? " && git config core.hooksPath .githooks" : ""}`,
      false
    ),
    task(
      "new",
      "Scaffold a new app <name>: its chart (Helm if vendored, else plain Kubernetes resources), its namespace, its APPS entry",
      "npx cdk8s-gitops new"
    ),
    task(
      "import",
      "Vendor charts.yaml and import the types (k8s, the CRDs of cdk8s-dist/ and of the vendored sources)",
      "npm run vendor && npm run update-imports"
    ),
    task(
      "regenerate",
      "Regenerate everything from charts.yaml and src/: vendor, synth, import the CRDs, synth again, pin the new images (after a bump, e.g. by Renovate)",
      "npm run vendor && npm run synth && npm run update-imports && npm run synth && npx cdk8s-gitops pin-images"
    ),
    task("synth", "Synthesize the manifests into ../cdk8s-dist", "npm run synth"),
    task(
      "pin-images",
      "Pin the images by digest (images.lock.yaml): synth, the digests of the new images added, synth again. --init: start pinning; --refresh: resolve every tag again",
      "npm run synth && npx cdk8s-gitops pin-images"
    ),
    task("lint", "Run ESLint", "npm run lint"),
    task("format", "Format the code with Prettier", "npm run format"),
    task("test", "Run the Jest tests", "npm test"),
    task(
      "ci",
      "Run the checks of the CI (ciSteps): format, lint, test, vendor, versions, synth, kubeconform, images, secrets. --skip <step>[,<step>]",
      "npx cdk8s-gitops ci"
    ),
    task(
      "upgrade",
      "Bring the tasks of mise.toml and the Renovate preset of renovate.json up to date with the installed @vates/cdk8s-gitops (after a bump of it), the other tasks and the tools kept. --check: fail if one is not",
      "npx cdk8s-gitops upgrade"
    ),
    ...(o.sops
      ? [
          task(
            "sops",
            "Encrypt src/secrets/ into secrets/ and ../cdk8s-secrets/ (--prune deletes the encrypted files with no source)",
            "npm run build && npx cdk8s-gitops secrets encrypt"
          ),
          task(
            "secret-new",
            "The secrets of an app [generic|docker-registry|tls] <name> to fill in, in src/secrets/: a copy of src/secrets.example/<name>.ts, else a Secret of this type written to both",
            "npx cdk8s-gitops secrets new"
          ),
          task(
            "secret-rm",
            "Delete the secrets of an app <name>: its code in src/secrets/, secrets/ and src/secrets.example/, its Secrets in ../cdk8s-secrets/ (no key needed)",
            "npx cdk8s-gitops secrets remove"
          ),
          task(
            "unsops",
            "Decrypt secrets/ into src/secrets/, delete what a commit removed (--force overwrites local changes)",
            "npx cdk8s-gitops secrets decrypt"
          )
        ]
      : []),
    ...(o.hooks
      ? [
          task(
            "pre-commit",
            "The checks of the git pre-commit hook (.githooks/pre-commit), on the staged files",
            "npx cdk8s-gitops secrets check --staged"
          )
        ]
      : [])
  ];
}

function miseToml(o: InitOptions): string {
  const tools = {
    ...MISE_TOOLS,
    // the minor of k8sApiVersion (check-versions)
    kubectl: o.k8sVersion,
    ...(o.sops ? SOPS_TOOLS : {})
  };
  return [
    `# The tools and the tasks of the repository: \`mise <task>\` works from any directory of it.
[tools]
${Object.entries(tools)
  .map(([tool, version]) => `${tool} = "${version}"`)
  .join("\n")}

# Every task runs in ${PROJECT_DIR}/ (its paths are relative to it: ../cdk8s-dist, src/, ...)
[task_config]
dir = "{{config_root}}/${PROJECT_DIR}"
`,
    ...miseTasks(o).map((t) => t.text)
  ].join("\n");
}

function sopsYaml(o: InitOptions): string {
  const anchors = o.ageRecipients.map((_, i) => `recipient_${i + 1}`);
  const list = anchors.map((a) => `*${a}`).join(", ");
  return `# The age recipients of the secrets (\`mise sops\`, \`cdk8s-gitops secrets\`): one public key per
# person allowed to decrypt, and the key of the cluster for its Secrets (the private key is the
# flux-system/sops-age Secret, never committed). After a change: \`mise sops\`, commit everything.
# Post-quantum keys (age1pq1..., \`age-keygen -pq\`) only: a Secret is as weak as the weakest of
# its recipients, and a classic key (age1..., ssh-ed25519) could be broken by a quantum computer,
# what is encrypted for it today decrypted then.
# Anchor names: letters, digits, '_' and '-' only.
keys:
${o.ageRecipients.map((r, i) => `  - &${anchors[i]} ${r}`).join("\n")}
creation_rules:
  # the Secrets the Flux of each cluster applies, only their values encrypted: one rule per
  # cluster, its key added to it (- &fluxcd_<cluster> age1pq1...), else its Flux cannot decrypt
  # them; and no other cluster can
${o.clusters
  .map(
    (c) => `  - path_regex: cdk8s-secrets/${c}/.*\\.yaml$
    encrypted_regex: ^(data|stringData)$
    age: [${list}]
`
  )
  .join("")}  # the cdk8s code of the secrets, encrypted as a whole: humans only
  - path_regex: ${PROJECT_DIR}/secrets/.*\\.sops$
    age: [${list}]
`;
}

function hook(o: InitOptions, name: string): string {
  return `#!/usr/bin/env bash
# ${name === "pre-commit" ? "No secret in clear in a commit" : "Same as pre-commit, for merge commits (a merge does not run the pre-commit hook)"}. Enabled by ${o.mise ? "`mise dependances`" : "`git config core.hooksPath .githooks`"}.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
${
  o.mise
    ? `
if ! command -v mise >/dev/null 2>&1; then
  echo "${name}: mise not found, see README.md (Quickstart)" >&2
  exit 1
fi

exec mise run --quiet pre-commit
`
    : `cd ${PROJECT_DIR}
exec npx --no-install cdk8s-gitops secrets check --staged
`
}`;
}

function ciWorkflow(o: InitOptions): string {
  return `name: CI

on:
  push:
    branches: [main]
    paths-ignore: ["**.md", "docs/**"]
  pull_request:
    paths-ignore: ["**.md", "docs/**"]
${o.platform === "github" ? "\n# the job token reads only: the automerge merges with the token of the bot\npermissions:\n  contents: read\n" : ""}
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7

      # the tools at the versions pinned in mise.toml
      - uses: jdx/mise-action@v5

      - run: mise run install
      # every step of ciSteps, each in a group of the log, all run even after a failure
      - run: mise run ci
${o.renovate ? automergeJob(o) : ""}`;
}

// The job of ciWorkflow merging a Renovate PR that deploys nothing, once the checks passed
// (cdk8s-gitops-automerge)
function automergeJob(o: InitOptions): string {
  return `
  # A PR of Renovate that changes nothing deployed (cdk8s-dist/, cdk8s-secrets/) nor the CI,
  # Renovate or sops configuration, of its commits only: merged once the checks passed
  # (cdk8s-gitops-automerge), then Renovate run again: it rebases the other PRs, merged in
  # turn. The bot token can merge: no action but the checkout, no install script, and the
  # code of the base branch, not of the PR: a PR bumping @vates/cdk8s-gitops (or changing the
  # protected paths of package.json) does not run its own version with the token. The PR
  # itself is read through the API.
  automerge:
    needs: check
    if: github.event_name == 'pull_request' && startsWith(github.head_ref, 'renovate/')
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          ref: \${{ github.base_ref }}
          persist-credentials: false

      # the node of the runner image (no mise-action)
      - name: install @vates/cdk8s-gitops
        working-directory: ${PROJECT_DIR}
        run: npm ci --omit=dev --ignore-scripts --no-audit --no-fund

      - name: merge if it deploys nothing
        working-directory: ${PROJECT_DIR}
        env:
          AUTOMERGE_TOKEN: \${{ secrets.RENOVATE_TOKEN }}
        run: >-
          npx --no-install cdk8s-gitops-automerge
          --api-url "\${{ github.api_url }}"
          --repository "\${{ github.repository }}"
          --pr "\${{ github.event.pull_request.number }}"
          --sha "\${{ github.event.pull_request.head.sha }}"
          --author "${o.bot}"
          --author-email "${o.botEmail}"${o.platform === "github" ? "\n          --platform github" : ""}
          --dispatch renovate.yaml
`;
}

function renovateWorkflow(o: InitOptions): string {
  return `name: Renovate

# Self-hosted Renovate (renovate.json): a bump of ${PROJECT_DIR}/ regenerates the vendored sources and
# the manifests in its PR (mise run regenerate), which the hosted Renovate cannot do.
# Actions secrets: RENOVATE_TOKEN (a token of the bot account ${o.bot}), RENOVATE_GITHUB_COM_TOKEN
# (a github.com token without any permission: release lookups, changelogs, the preset).
on:
  schedule:
    - cron: "0 5 * * 1" # Monday morning (renovate.json: "before 9am on monday", UTC)
  workflow_dispatch:

jobs:
  renovate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          # the job token, left in .git/config, would be sent along with the bot token
          persist-credentials: false

      - uses: jdx/mise-action@v5

      # git authenticates with the bot token through this header: in this runner, the token
      # Renovate puts in the URL is dropped after a (wrongly detected) redirect
      - name: Git credentials for Renovate
        env:
          T: \${{ secrets.RENOVATE_TOKEN }}
        run: >-
          git config --global http.${o.giteaUrl}/.extraheader
          "AUTHORIZATION: basic $(printf '${o.bot}:%s' "$T" | base64 -w0)"

      - name: Renovate
        run: npx --yes renovate@${RENOVATE_VERSION}
        env:
          RENOVATE_PLATFORM: gitea
          RENOVATE_ENDPOINT: ${o.giteaUrl}/api/v1
          RENOVATE_GIT_URL: endpoint
          RENOVATE_REPOSITORIES: \${{ github.repository }}
          RENOVATE_TOKEN: \${{ secrets.RENOVATE_TOKEN }}
          GITHUB_COM_TOKEN: \${{ secrets.RENOVATE_GITHUB_COM_TOKEN }}
          RENOVATE_GIT_AUTHOR: "Renovate Bot <${o.botEmail}>"
          RENOVATE_ONBOARDING: "false"
          RENOVATE_REQUIRE_CONFIG: "required"
          # the only commands renovate.json may run (postUpgradeTasks of the preset)
          RENOVATE_ALLOWED_COMMANDS: '["^mise trust$", "^mise run install$", "^mise run regenerate$", "^mise run upgrade$"]'
          LOG_LEVEL: info
`;
}

// The workflow of Renovate on GitHub: no instance nor git header (the token of the platform
// also reads github.com), one run at a time
function githubRenovateWorkflow(o: InitOptions): string {
  return `name: Renovate

# Self-hosted Renovate (renovate.json): a bump of ${PROJECT_DIR}/ regenerates the vendored sources and
# the manifests in its PR (mise run regenerate), which the Renovate GitHub App cannot do.
# Actions secret RENOVATE_TOKEN: a token of ${o.bot}, e.g. a fine-grained personal access token
# with read and write on contents, pull requests, issues, workflows, actions (the automerge
# runs this workflow again) and commit statuses (renovate/stability-days: without it, Renovate
# aborts with "Repository has changed during renovation"), read on Dependabot alerts. Not the
# job token: the PRs it opens would not run the CI.
on:
  schedule:
    - cron: "0 5 * * 1" # Monday morning (renovate.json: "before 9am on monday", UTC)
  workflow_dispatch:

permissions:
  contents: read

# one run at a time: the automerge runs it again after each merge
concurrency:
  group: renovate

jobs:
  renovate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false

      # the tools of the post-upgrade tasks (helm...), at the versions pinned in mise.toml
      - uses: jdx/mise-action@v5

      - name: Renovate
        run: npx --yes renovate@${RENOVATE_VERSION}
        env:
          RENOVATE_PLATFORM: github
          RENOVATE_ENDPOINT: \${{ github.api_url }}
          RENOVATE_REPOSITORIES: \${{ github.repository }}
          RENOVATE_TOKEN: \${{ secrets.RENOVATE_TOKEN }}
          RENOVATE_GIT_AUTHOR: "Renovate Bot <${o.botEmail}>"
          RENOVATE_ONBOARDING: "false"
          RENOVATE_REQUIRE_CONFIG: "required"
          # the only commands renovate.json may run (postUpgradeTasks of the preset)
          RENOVATE_ALLOWED_COMMANDS: '["^mise trust$", "^mise run install$", "^mise run regenerate$", "^mise run upgrade$"]'
          LOG_LEVEL: info
`;
}

function renovateJson(): string {
  return (
    JSON.stringify(
      {
        $schema: "https://docs.renovatebot.com/renovate-schema.json",
        extends: ["config:recommended", `${RENOVATE_PRESET}#v${packageVersion()}`],
        schedule: ["before 9am on monday"],
        labels: ["dependencies"],
        customManagers: [],
        packageRules: []
      },
      null,
      2
    ) + "\n"
  );
}

// ------------------------------------------------------------------------------------------
// The files of the cdk8s project
// ------------------------------------------------------------------------------------------

// The versions of the tooling: the ones of this package (its own version, its peers)
function packageJson(o: InitOptions): string {
  const own = readJson(path.join(__dirname, "..", "package.json")) as {
    devDependencies: Record<string, string>;
  };
  const pick = (names: string[]) =>
    Object.fromEntries(names.map((n) => [n, own.devDependencies[n]]));
  const ciSteps = [
    { name: "check-format", run: 'npx --no-install prettier --check "src/**/*.ts" "test/**/*.ts"' },
    { name: "lint", run: "npm run lint" },
    { name: "test", run: "npm test" },
    "check-vendor",
    "check-versions",
    "check-synth",
    "kubeconform",
    "check-images"
  ];
  const config = {
    // the CRDs of every cluster (each its apps), unless the default (../cdk8s-dist/prod)
    ...(o.clusters.join() === DEFAULT_CLUSTER
      ? {}
      : { crdSourceDir: o.clusters.map((c) => `../cdk8s-dist/${c}`) }),
    // without sops no .sops.yaml: the default steps but check-secrets (the hook still checks
    // the staged files)
    ...(o.sops ? {} : { ciSteps })
  };
  return (
    JSON.stringify(
      {
        name: o.name,
        version: "0.1.0",
        private: true,
        scripts: {
          build: "tsc",
          synth: "npm run build && cdk8s-gitops synth",
          vendor: "cdk8s-gitops vendor && prettier --write --log-level warn src/config-vendor.ts",
          "update-imports": "cdk8s-gitops update-imports && cdk8s import --check-upgrade=false",
          new: "cdk8s-gitops new",
          lint: 'eslint "src/**/*.ts" "test/**/*.ts"',
          format: 'prettier --write "src/**/*.ts" "test/**/*.ts"',
          test: "jest"
        },
        dependencies: {
          "@vates/cdk8s-gitops": `^${packageVersion()}`,
          ...pick(["cdk8s", "constructs"])
        },
        devDependencies: {
          "cdk8s-cli": CDK8S_CLI_VERSION,
          ...pick([
            "@eslint/js",
            "@types/jest",
            "@types/node",
            "eslint",
            "jest",
            "prettier",
            "ts-jest",
            "typescript",
            "typescript-eslint"
          ])
        },
        ...(Object.keys(config).length > 0 ? { "cdk8s-gitops": config } : {})
      },
      null,
      2
    ) + "\n"
  );
}

const PRETTIERRC = `{
  "semi": true,
  "singleQuote": false,
  "printWidth": 100,
  "trailingComma": "none"
}
`;

const ESLINT_CONFIG = `const js = require("@eslint/js");
const tseslint = require("typescript-eslint");

module.exports = tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // alone in its object: ignored by every other one (the generated types of src/imports/)
  { ignores: ["lib/", "node_modules/", "src/imports/"] },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off"
    }
  }
);
`;

const JEST_CONFIG = `/** @type {import('jest').Config} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["<rootDir>/test/**/*.test.ts"],
  transform: {
    // tsconfig.json limits \`types\` to node (and rootDir to src/) for the build
    "^.+\\\\.ts$": ["ts-jest", { tsconfig: "tsconfig.test.json" }]
  }
};
`;

const TSCONFIG = `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "outDir": "lib",
    "types": ["node"],
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
`;

const TSCONFIG_TEST = `{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "rootDir": ".",
    "noEmit": true,
    "types": ["node", "jest"]
  },
  "include": ["src/**/*.ts", "test/**/*.ts"]
}
`;

// Rewritten by update-imports (the CRDs it finds): k8s only until then
function cdk8sYaml(o: InitOptions): string {
  return `language: typescript
app: node lib/main.js
output: ../cdk8s-dist
importDirectory: src/imports
imports:
  - k8s@${k8sApiVersion(o)}
`;
}

// The schema of the installed package (charts.schema.json): completion and errors in an editor
// with the YAML language server (the YAML extension of VS Code...)
function chartsYaml(o: InitOptions): string {
  return `# yaml-language-server: $schema=node_modules/@vates/cdk8s-gitops/charts.schema.json
# What the apps deploy from outside (docs/project.md of @vates/cdk8s-gitops), vendored into vendor/:
# \`mise regenerate\` after a change. k8sApiVersion: the Kubernetes version of the clusters (the
# types of src/imports/k8s, helm template, kubeconform).
k8sApiVersion: ${k8sApiVersion(o)}
helmCharts: []
manifests: []
`;
}

function mainSource(o: InitOptions): string {
  return `import {
  CustomApp,
  FluxKustomizations,
  Namespaces,
  ObjectKind,
  disablePrune,
  fluxApps,
  forceJobs
} from "@vates/cdk8s-gitops";
import { NAMESPACE_CLUSTERS, NAMESPACES, POD_SECURITY } from "./config";
import { DIST_DIR, distDir, Environment, EnvironmentName, ENVIRONMENTS } from "./environments";

interface AppDefinition {
  // Output directory, in cdk8s-dist/<environment>/
  dir: string;
  name: string;
  // \`env\` is only needed by the charts whose values differ between environments
  build: (app: CustomApp, name: string, env: Environment) => void;
  // Flux deploys each dir with its own Kustomization: the ones that must be ready first
  // (other app dirs${o.sops ? ', or "secrets"' : ""}). Namespaces and the app's own CRDs always come first.
  dependsOn?: string[];
  // Whether Flux deletes what is removed from the dir (default true)
  prune?: boolean;
  // How long Flux waits for the dir to be ready (default 5m0s)
  timeout?: string;
  // The clusters it goes on (default: every one). Its namespace: NAMESPACE_CLUSTERS (config.ts)
  clusters?: EnvironmentName[];
}

// The apps: \`mise new <name>\` adds one first
const APPS: AppDefinition[] = [
  {
    dir: "namespaces",
    name: "ns",
    build: (app, name, env) =>
      new Namespaces(app, name, {
        namespaces: NAMESPACES,
        podSecurity: POD_SECURITY,
        clusters: NAMESPACE_CLUSTERS,
        cluster: env.name
      }),
    // deleting a Namespace deletes everything in it (flux-system included): a namespace
    // removed from NAMESPACES is deleted by hand
    prune: false
  }
];

// The objects Flux never deletes, in every app, whatever the prune of its Kustomization: what
// holds data or whose deletion cascades. Deleting one is done by hand.
const KEPT_KINDS: ObjectKind[] = [{ group: "", kind: "PersistentVolumeClaim" }];

// The directory of the Flux Kustomizations in cdk8s-dist/<env>/, applied by the root
const FLUX_DIR = "fluxcd-git";

for (const env of Object.values(ENVIRONMENTS)) {
  const apps = APPS.filter((a) => a.clusters === undefined || a.clusters.includes(env.name));
  for (const { dir, name, build } of apps) {
    const app = new CustomApp({ outdir: distDir(env, dir) });
    build(app, name, env);
    disablePrune(app, KEPT_KINDS);
    // a Job is immutable: Flux recreates one a new version changes
    forceJobs(app);
    app.synth();
  }

  // Last: the Flux of the cluster, one Kustomization per dir above (fluxApps finds the
  // <dir>-crds directories their synth produced). Its credentials (${GIT_SECRET}) are created
  // by hand (README.md, Flux)
  const app = new CustomApp({ outdir: distDir(env, FLUX_DIR) });
  new FluxKustomizations(app, "flux", {
    name: "fluxcd-config",
    namespace: NAMESPACES.fluxcd,
    url: ${JSON.stringify(o.gitUrl)},
    ref: env.gitRef,
    secretRef: "${GIT_SECRET}",
    distPath: \`cdk8s-dist/\${env.name}\`,${o.sops ? "\n    secretsPath: `cdk8s-secrets/${env.name}`," : ""}
    fluxDir: FLUX_DIR,
    apps: fluxApps(\`\${DIST_DIR}/\${env.name}\`, apps)
  });
  app.synth();
}
`;
}

function configSource(o: InitOptions): string {
  return `import { PodSecurity } from "@vates/cdk8s-gitops";
import { EnvironmentName } from "./environments";

// The namespace of each app (\`mise new <name>\` adds its own), created by the namespaces app
export const NAMESPACES = {
  fluxcd: "flux-system"
};

// The clusters of a namespace, the ones of its apps (their \`clusters\` in APPS); a namespace not
// in it: on every cluster. test/clusters.test.ts checks that each cluster has the namespaces of
// its apps
export const NAMESPACE_CLUSTERS: Partial<Record<keyof typeof NAMESPACES, EnvironmentName[]>> = {};

// The Pod Security Standards level of a namespace, [enforce, target] (Namespaces of
// @vates/cdk8s-gitops): enforce rejects a pod breaking it; target (enforce if absent) is only
// reported (warn, audit), and test/clusters.test.ts checks the manifests with it. A namespace
// not in it: restricted. "privileged" only for node agents (CNI, log collectors...), alone in
// their namespace.
export const POD_SECURITY: Partial<Record<keyof typeof NAMESPACES, PodSecurity>> = {};
${
  o.sops
    ? `
// The names of the Secrets of src/secrets/ (gitignored, \`mise sops\`), for the charts
export const SECRETS = {};
`
    : ""
}`;
}

function environmentsSource(o: InitOptions): string {
  const key = (c: string) => (/^[a-z]\w*$/i.test(c) ? c : JSON.stringify(c));
  return `import { GitRef } from "@vates/cdk8s-gitops";

// The clusters deployed from this repository: each gets its manifests in cdk8s-dist/<name>/,
// its Secrets in cdk8s-secrets/<name>/, and its Flux follows \`gitRef\`
export type EnvironmentName = ${o.clusters.map((c) => JSON.stringify(c)).join(" | ")};

export interface Environment {
  readonly name: EnvironmentName;
  readonly gitRef: GitRef;
}

export const ENVIRONMENTS: Record<EnvironmentName, Environment> = {
${o.clusters.map((c) => `  ${key(c)}: { name: ${JSON.stringify(c)}, gitRef: { branch: "main" } }`).join(",\n")}
};

export const DIST_DIR = "../cdk8s-dist";

// Output directory of \`app\` in \`env\`, e.g. ../cdk8s-dist/${o.clusters[0]}/namespaces
export function distDir(env: Environment, app: string): string {
  return \`\${DIST_DIR}/\${env.name}/\${app}\`;
}
`;
}

const VERSIONS_SOURCE = `// The versions set in code, outside charts.yaml (an image of a custom resource...), updated by
// Renovate: the \`renovate:\` comment right above a constant tells where to look for new
// versions; a constant without it is never updated (\`cdk8s-gitops check-versions\` fails).
//
// // renovate: datasource=docker depName=victoriametrics/victoria-logs
// export const VICTORIA_LOGS_VERSION = "v1.54.0";
`;

const CANARY_SOURCE = `// Example: the smallest secret, to test the whole chain (mise sops -> Flux -> cluster). Copy it
// to src/secrets/ to use it. Each src/secrets/<app>.ts is an app of cdk8s-secrets/<env>/.
import { Construct } from "constructs";
import { Chart } from "@vates/cdk8s-gitops";
import * as k8s from "../imports/k8s";

export default class Canary extends Chart {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    new k8s.KubeSecret(this, "canary", {
      // \`default\` exists in every cluster: a Secret in a missing namespace would block the
      // reconciliation of the whole Kustomization
      metadata: { name: "example-canary", namespace: "default" },
      stringData: { message: "sops works" }
    });
  }
}
`;

// The checks of the synthesized manifests of each cluster
const CLUSTERS_TEST = `import { podSecurityProblems, readManifests } from "@vates/cdk8s-gitops";
import { DIST_DIR, ENVIRONMENTS } from "../src/environments";

// The namespaces every cluster has
const BUILTIN_NAMESPACES = ["default", "kube-system", "kube-public", "kube-node-lease"];

describe.each(Object.values(ENVIRONMENTS))("$name", (env) => {
  const objects = readManifests(\`\${DIST_DIR}/\${env.name}\`);

  // The level of a namespace without a label is the default of the cluster: baseline on Talos
  // (privileged in Kubernetes itself)
  test("every pod meets the Pod Security level of its namespace", () => {
    expect(
      podSecurityProblems(objects, { defaultLevel: "baseline", exemptNamespaces: ["kube-system"] })
    ).toEqual([]);
  });

  // an app on a cluster without its namespace (NAMESPACE_CLUSTERS of src/config.ts) would fail
  test("every object is in a namespace of the cluster", () => {
    const namespaces = new Set([
      ...BUILTIN_NAMESPACES,
      ...objects.filter((o) => o.kind === "Namespace").map((o) => o.metadata.name)
    ]);
    const outside = objects
      .filter((o) => o.metadata?.namespace && !namespaces.has(o.metadata.namespace))
      .map((o) => \`\${o.kind} \${o.metadata.namespace}/\${o.metadata.name}\`);
    expect(outside).toEqual([]);
  });
});
`;

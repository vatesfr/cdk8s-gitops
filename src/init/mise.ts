import { DEFAULT_CONFIG } from "../config";
import { InitOptions, PROJECT_DIR } from "./options";
import { HOOKS_DIR, SOPS_FILE } from "./repository";
import { MISE_TOOLS, SOPS_TOOLS } from "./versions";

// The mise.toml of init: the tools of the repository and its tasks, those `upgrade` brings up to
// date.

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
  // `usage`: the arguments of the task (a spec of usage, https://usage.jdx.dev), completed by
  // the shell completion of mise; `run` then reads them ($usage_<name>), mise no longer appends
  // them
  const task = (
    name: string,
    description: string,
    run: string,
    deps = true,
    usage?: readonly string[]
  ): MiseTask => ({
    name,
    text: `[tasks.${name}]\ndescription = ${JSON.stringify(description)}\n${
      deps ? 'depends = ["install"]\n' : ""
    }${usage ? `usage = '''\n${usage.join("\n")}\n'''\n` : ""}run = ${JSON.stringify(run)}\n`
  });
  // the apps with secrets, for the completion: their encrypted code, or in clear only (a new
  // one), at the top of their directories. ls, not node: instant, and without node_modules. A
  // string of KDL: no backslash (an escape), no double quote
  const completeApps =
    `complete "name" run="cd {{config_root}}/${PROJECT_DIR} && ls ${DEFAULT_CONFIG.encryptedSecretsDir} ` +
    `${DEFAULT_CONFIG.secretsDir} 2>/dev/null | sed -n 's/[.]ts[.]sops$//p; s/[.]ts$//p' | sort -u"`;
  // the keys of .sops.yaml, for the completion: the anchors of its keys (- &<name>)
  const completeKeys =
    `complete "name" run="grep -o '^ *- &[A-Za-z0-9_-]*' {{config_root}}/${SOPS_FILE} ` +
    `2>/dev/null | sed 's/.*&//'"`;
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
      `npm install${o.hooks ? ` && git config core.hooksPath ${HOOKS_DIR}` : ""}`,
      false
    ),
    task(
      "new",
      "Scaffold a new app <name>: its chart (Helm if vendored, else plain Kubernetes resources), its namespace, its APPS entry",
      "npx cdk8s-gitops new"
    ),
    task(
      "import",
      "Vendor charts.yaml and import the types (k8s, the CRDs of the vendored sources and of cdk8s-dist/)",
      "npm run vendor && npm run update-imports"
    ),
    task(
      "regenerate",
      "Regenerate everything from charts.yaml and src/: vendor, import the types, synth, pin the new images (after a bump, e.g. by Renovate)",
      "npm run vendor && npm run update-imports && npm run synth && npx cdk8s-gitops pin-images"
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
      "Run the checks of the CI (ciSteps): format, lint, test, vendor, versions, synth, kubeconform, images, secrets, namespaces. --skip <step>[,<step>]",
      "npx cdk8s-gitops ci"
    ),
    task(
      "upgrade",
      "Bring the tasks of mise.toml, the Renovate preset of renovate.json, the automerge job of the CI and .vscode/ up to date with the installed @vates/cdk8s-gitops (after a bump of it), the other tasks and the tools kept. --vscode: create .vscode/. --check: fail if one is not",
      "npx cdk8s-gitops upgrade"
    ),
    ...(o.sops
      ? [
          task(
            "sops",
            "Build, encrypt src/secrets/ into secrets/ and ../cdk8s-secrets/, the secrets not in clear decrypted for the synth, then delete the code in clear (--keep keeps it, --prune deletes the Secrets the code no longer synthesizes)",
            "npx cdk8s-gitops secrets encrypt ${usage_keep:+--keep} ${usage_prune:+--prune}",
            true,
            [
              'flag "--keep" help="Keep the code in clear"',
              'flag "--prune" help="Delete the encrypted Secrets the code no longer synthesizes"',
              // the default since 0.31.0: accepted, not completed
              'flag "--clean" help="The default" hide=#true'
            ]
          ),
          task(
            "secret-new",
            "The secrets of an app [generic|docker-registry|tls] <name> to fill in, in src/secrets/: a copy of src/secrets.example/<name>.ts, else a Secret of this type written to both",
            "npx cdk8s-gitops secrets new"
          ),
          task(
            "secret-rm",
            "Delete the secrets of an app <name>: its code in src/secrets/, secrets/ and src/secrets.example/, its Secrets in ../cdk8s-secrets/ (no key needed)",
            'npx cdk8s-gitops secrets remove "$usage_name"',
            true,
            ['arg "<name>" help="The app"', completeApps]
          ),
          task(
            "secret-ls",
            "The secrets: each app, whether its code is in clear (and the same as encrypted), its Secrets of every environment",
            "npx cdk8s-gitops secrets list"
          ),
          task(
            "unsops",
            "Decrypt secrets/ into src/secrets/, or [<name>] the secrets of an app only, delete what a commit removed (--force overwrites local changes)",
            'npx cdk8s-gitops secrets decrypt ${usage_name:+"$usage_name"} ${usage_force:+--force}',
            true,
            [
              'arg "[name]" help="An app: its secrets only (and the files they import)"',
              'flag "--force" help="Overwrite the local changes"',
              completeApps
            ]
          ),
          task(
            "secret-reencrypt",
            "Encrypt the secrets again for the age keys of .sops.yaml, after age-add or age-rm (a key of .sops.yaml needed, nothing in clear on the disk)",
            "npx cdk8s-gitops secrets reencrypt"
          ),
          task(
            "age-ls",
            "The age keys of .sops.yaml: the people and the clusters, what they decrypt, the files not encrypted for them yet",
            "npx cdk8s-gitops secrets age list"
          ),
          task(
            "age-add",
            "Add people to .sops.yaml (<name>=<age1pq1...>...), or the key of a cluster (--cluster <env> <age1pq1...>, --replace), then secret-reencrypt",
            "npx cdk8s-gitops secrets age add"
          ),
          task(
            "age-rm",
            "Remove a key from .sops.yaml <name> (a person, or fluxcd_<env>), print what it could decrypt, then secret-reencrypt",
            'npx cdk8s-gitops secrets age remove "$usage_name"',
            true,
            ['arg "<name>" help="The person, or fluxcd_<env>"', completeKeys]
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

export function miseToml(o: InitOptions): string {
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

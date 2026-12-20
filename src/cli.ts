#!/usr/bin/env node
import { ParseArgsOptionsConfig } from "util";
import { checkNamespaces } from "./check-namespaces";
import { checkVendor } from "./check-vendor";
import { checkVersions } from "./check-versions";
import { checkSynth, kubeconform, safeSynth } from "./checks";
import { ciSummary, runCi } from "./ci";
import { loadConfig } from "./config";
import { updateImports } from "./imports";
import { checkProjectImages, pinProjectImages } from "./pin-images";
import { init } from "./init";
import { INIT_ARGS, initOptions } from "./init/options";
import { newApp } from "./new-app";
import { newSecret, secretType } from "./new-secret";
import {
  checkSecrets,
  checkStagedSecrets,
  decryptSecrets,
  encryptSecrets,
  listSecrets,
  removeSecrets,
  secretsTable
} from "./secrets";
import {
  addAge,
  addAgeCluster,
  ageTable,
  listAge,
  reencryptSecrets,
  removeAge,
  renameAge
} from "./secrets-age";
import { parseNamedKey } from "./sops-config";
import { upgrade } from "./upgrade";
import { CommandArgs, errorMessage, parseCommandArgs, UsageError } from "./util";
import { vendor } from "./vendor";

// cdk8s-gitops <command>, run in the directory of the cdk8s project (its cdk8s.yaml). Exit
// codes: 0 ok, 1 a failed check or command, 2 a usage error (the arguments of COMMANDS)

export interface Command {
  // its words: `vendor`, `secrets new`
  readonly name: string;
  // its arguments, as the usage writes them
  readonly args?: string;
  readonly help: string;
  // its options (parseArgs, strict) and the number of its positional arguments: none by default
  readonly options?: ParseArgsOptionsConfig;
  readonly positionals?: readonly [min: number, max: number];
  // its arguments as they are, for the command it runs (`synth`)
  readonly passthrough?: boolean;
  readonly run: (args: CommandArgs) => number | Promise<number>;
}

const flag = { type: "boolean" } as const;
const withValue = { type: "string" } as const;

export const COMMANDS: readonly Command[] = [
  {
    name: "init",
    args:
      "[--name <name>] [--git-url <url>] [--k8s-version <x.y.z>] [--age-recipient <r>]... " +
      "[--cluster <name>]... [--platform gitea|github] [--gitea-url <url>] [--bot <login>] " +
      "[--bot-email <email>] [--no-mise] [--no-ci] [--no-renovate] [--no-sops] [--no-hooks] " +
      "[--no-vscode] [--allow-classic]",
    help:
      "at the root of a new repository: the files of a minimal project (cdk8s/, its Flux), with " +
      "mise, the CI and Renovate of Gitea or GitHub Actions (GitHub: --bot and --bot-email), " +
      "sops, the git hooks, the settings of VS Code (each optional); nothing overwritten. " +
      "--no-gitea: an alias of --no-ci",
    options: INIT_ARGS,
    // no loadConfig: there is no project yet
    run: ({ values }) => {
      init(".", initOptions(values, ".")).forEach((line) => console.log(line));
      return 0;
    }
  },
  {
    name: "vendor",
    args: "[--force]",
    help:
      "download what charts.yaml declares into the vendor directory, generate the module of " +
      "their paths and the types of the Helm values",
    options: { force: flag },
    run: async ({ values }) => {
      await vendor(loadConfig(), { force: values.force === true });
      return 0;
    }
  },
  {
    name: "update-imports",
    help:
      "write the imports of cdk8s.yaml (k8s, synthesized and vendored CRDs); then run " +
      "`cdk8s import`",
    run: () => {
      updateImports(loadConfig());
      return 0;
    }
  },
  {
    name: "synth",
    args: "[args]",
    help:
      "run `cdk8s synth [args]`; if it fails, restore the synthesized manifests from git (no " +
      "partial output left to commit)",
    passthrough: true,
    run: ({ positionals }) =>
      safeSynth(loadConfig(), { command: ["npx", "cdk8s", "synth", ...positionals] })
  },
  {
    name: "check-synth",
    help: "fail if the synthesized manifests differ from a synth from scratch",
    run: () => {
      const config = loadConfig();
      const changes = checkSynth(config);
      if (changes.length > 0) {
        console.error(changes.join("\n"));
      }
      return report(
        changes.length > 0
          ? [`${config.distDir} is out of date: synth, then stage (git add) and commit the result.`]
          : [],
        `${config.distDir} is up to date`
      );
    }
  },
  {
    name: "kubeconform",
    help: "validate the synthesized manifests offline (needs kubeconform)",
    run: () => kubeconform(loadConfig())
  },
  {
    name: "check-images",
    help:
      "fail if an image of the synthesized manifests is not in its registry; with the lock of " +
      "pin-images, also if one is not pinned by it, warn if a tag of the lock points now to " +
      "another image",
    run: async () => {
      const { images, errors, warnings } = await checkProjectImages(loadConfig());
      warnings.forEach((w) => console.warn(`WARNING: ${w}`));
      return report(
        errors,
        `Images OK: ${images.length} images exist in their registries`,
        "Check the image name and version."
      );
    }
  },
  {
    name: "check-namespaces",
    help:
      "fail if a namespaced object of the synthesized manifests has no metadata.namespace " +
      "(helm template leaves it out: applyChartNamespace)",
    run: () =>
      report(
        checkNamespaces(loadConfig()),
        "Namespaces OK: every namespaced object has one",
        "A chart: the namespace of its Helm. The code: its metadata.namespace. A " +
          'kind cluster-scoped whose CRD another project installs: "clusterScopedKinds" of ' +
          "the cdk8s-gitops field of package.json."
      )
  },
  {
    name: "pin-images",
    args: "[--init] [--refresh]",
    help:
      "pin the images by digest (after a synth): the digests of the new images of the " +
      "manifests and of the Cluster API components added to the lock (imagesLockFile), those " +
      "no longer used removed, then synth if it changed; --init: create the lock (nothing " +
      "pinned without it); --refresh: resolve every tag again",
    options: { init: flag, refresh: flag },
    run: async ({ values }) => {
      const options = { init: values.init === true, refresh: values.refresh === true };
      return (await pinProjectImages(loadConfig(), options)) ? 0 : 1;
    }
  },
  {
    name: "check-vendor",
    help:
      "fail if the vendor directory or its module is not what charts.yaml declares (run " +
      "`vendor`)",
    run: () => report(checkVendor(loadConfig()), "Vendor OK: what charts.yaml declares")
  },
  {
    name: "check-versions",
    help:
      "fail if a version of the versions file is not updated by Renovate, or if kubectl " +
      "(mise.toml) does not target the minor of k8sApiVersion",
    run: () => report(checkVersions(loadConfig()), "Versions OK")
  },
  {
    name: "ci",
    args: "[--skip <step>[,<step>]]",
    help:
      "run the steps of ciSteps (format, lint, test, the checks above, secrets), every one, " +
      "then fail if one failed",
    // --skip a,b or --skip a --skip b
    options: { skip: { ...withValue, multiple: true } },
    run: ({ values }) => {
      const skip = ((values.skip as string[] | undefined) ?? []).flatMap((s) => s.split(","));
      const { ok, message } = ciSummary(runCi(loadConfig(), { skip }));
      (ok ? console.log : console.error)(`\n${message}`);
      return ok ? 0 : 1;
    }
  },
  {
    name: "new",
    args: "<name> [--resource] [--chart <chart>]",
    help:
      "scaffold an app: its chart (the vendored Helm chart <name> or <chart>, else plain " +
      "resources), its namespace, its registrations",
    options: { resource: flag, chart: withValue },
    positionals: [1, 1],
    run: ({ values, positionals: [name] }) => {
      newApp(loadConfig(), {
        name,
        chart: values.chart as string | undefined,
        resource: values.resource === true
      });
      return 0;
    }
  },
  {
    name: "upgrade",
    args: "[--check] [--vscode]",
    help:
      "bring the tasks of mise.toml up to date with this version (the tasks init writes; the " +
      "other tasks, the tools and the comments kept), the tag of the Renovate preset of " +
      "renovate.json, the checkout of the automerge job of the CI workflow, and .vscode/ (what " +
      "it lacks added); --vscode: create .vscode/ if missing; --check: fail if they are not, " +
      "write nothing",
    options: { check: flag, vscode: flag },
    // mise.toml, at the root of the repository: no project needed
    run: ({ values }) => {
      const { ok, lines } = upgrade({
        check: values.check === true,
        vscode: values.vscode === true
      });
      lines.forEach((line) => (ok ? console.log : console.error)(line));
      return ok ? 0 : 1;
    }
  },
  {
    name: "secrets new",
    args: "[generic|docker-registry|tls] <name>",
    help:
      "the secrets of an app to fill in: a copy of its example (src/secrets.example/<name>.ts), " +
      "else a Secret of this type (generic by default) written to both",
    // [<type>] <name>, as `kubectl create secret <type> <name>`
    positionals: [1, 2],
    run: ({ positionals }) => {
      const [type, name] = positionals.length === 2 ? positionals : [undefined, positionals[0]];
      newSecret(loadConfig(), { name, type: type === undefined ? undefined : secretType(type) });
      return 0;
    }
  },
  {
    name: "secrets encrypt",
    args: "[--keep] [--prune]",
    help:
      "build the project, encrypt the code of the secrets and the Secrets it synthesizes, with " +
      "sops, the code not in clear decrypted for the synth, then delete the code in clear; " +
      "--keep keeps it (--clean, the default, is still accepted); --prune deletes the " +
      "encrypted Secrets the code no longer synthesizes",
    // --clean: the default since 0.31.0, still accepted
    options: { keep: flag, prune: flag, clean: flag },
    run: ({ values }) => {
      encryptSecrets(loadConfig(), { prune: values.prune === true, clean: values.keep !== true });
      return 0;
    }
  },
  {
    name: "secrets decrypt",
    args: "[<name>] [--force]",
    help:
      "decrypt the code of the secrets, or of the app <name> only (and the files it imports), " +
      "delete the plain files whose encrypted file a commit deleted; --force overwrites local " +
      "changes",
    positionals: [0, 1],
    options: { force: flag },
    run: ({ values, positionals: [name] }) => {
      decryptSecrets(loadConfig(), { force: values.force === true, app: name });
      return 0;
    }
  },
  {
    name: "secrets remove",
    args: "<name>",
    help:
      "delete the secrets of an app: its code (in clear, encrypted, its example) and its " +
      "Secrets of every environment; no key needed",
    positionals: [1, 1],
    run: ({ positionals: [name] }) => {
      removeSecrets(loadConfig(), name);
      console.log("Commit the deletions; the others run 'cdk8s-gitops secrets decrypt'");
      return 0;
    }
  },
  {
    name: "secrets list",
    args: "[--names]",
    help:
      "the code of the secrets: each app, whether it is in clear (compared with the encrypted " +
      "code if the key decrypts it), its Secrets of every environment and their keys; --names: " +
      "the names of the apps only (no key needed)",
    options: { names: flag },
    run: ({ values }) => {
      const config = loadConfig();
      if (values.names === true) {
        for (const f of listSecrets(config, { decrypt: false })) {
          if (f.app !== undefined) {
            console.log(f.app);
          }
        }
        return 0;
      }
      console.log(secretsTable(listSecrets(config)));
      return 0;
    }
  },
  {
    name: "secrets check",
    args: "[--staged]",
    help:
      "fail if a tracked file (--staged: a staged file) has a secret in clear; --staged: also " +
      "if an encrypted file is left out of a commit of others",
    options: { staged: flag },
    run: ({ values }) => {
      const config = loadConfig();
      if (values.staged === true) {
        return report(
          checkStagedSecrets(config),
          undefined,
          "Commit refused: encrypt with 'cdk8s-gitops secrets encrypt' and stage the encrypted files."
        );
      }
      const { errors, warnings, files } = checkSecrets(config);
      warnings.forEach((w) => console.warn(`WARNING: ${w}`));
      return report(errors, `Secrets OK: nothing in clear (${files} files)`);
    }
  },
  {
    name: "secrets reencrypt",
    help:
      "encrypt the encrypted files again for the age keys of .sops.yaml, after 'secrets age': " +
      "the same data key for a key added (only the recipients change), a new one for a key " +
      "removed; nothing in clear on the disk (a key of .sops.yaml needed)",
    run: () => {
      reencryptSecrets(loadConfig()).forEach((line) => console.log(line));
      return 0;
    }
  },
  {
    name: "secrets age list",
    help:
      "the age keys of .sops.yaml: the people and the clusters, what they decrypt, the files " +
      "not encrypted for them yet (no key needed)",
    run: () => {
      console.log(ageTable(listAge(loadConfig())));
      return 0;
    }
  },
  {
    name: "secrets age add",
    args: "<name>=<key>... | <name> <key> | --cluster <env> <key> [--replace] [--allow-classic]",
    help:
      "add people to .sops.yaml, each in every rule, or with --cluster the key of the cluster " +
      "of an environment, in its rule only (--replace: a new key); post-quantum keys only " +
      "(age-keygen -pq), unless --allow-classic. .sops.yaml only: then 'secrets reencrypt'",
    options: { cluster: withValue, replace: flag, "allow-classic": flag },
    positionals: [1, Infinity],
    run: ({ values, positionals }) => {
      const allowClassic = values["allow-classic"] === true;
      const lines =
        values.cluster === undefined
          ? addAge(loadConfig(), namedKeys(positionals, values.replace), { allowClassic })
          : addAgeCluster(loadConfig(), values.cluster as string, clusterKey(positionals), {
              replace: values.replace === true,
              allowClassic
            });
      lines.forEach((line) => console.log(line));
      return 0;
    }
  },
  {
    name: "secrets age remove",
    args: "<name>...",
    help:
      "remove keys from .sops.yaml (a person, or fluxcd_<env>), and print what they could " +
      "decrypt, the values to change; .sops.yaml only: then 'secrets reencrypt'",
    positionals: [1, Infinity],
    run: ({ positionals }) => {
      removeAge(loadConfig(), positionals).forEach((line) => console.log(line));
      return 0;
    }
  },
  {
    name: "secrets age rename",
    args: "<name> <new-name>",
    help:
      "rename a key of .sops.yaml (its anchor), e.g. recipient_1 of init; the key of a cluster " +
      "keeps the prefix fluxcd_",
    positionals: [2, 2],
    run: ({ positionals: [from, to] }) => {
      renameAge(loadConfig(), from, to).forEach((line) => console.log(line));
      return 0;
    }
  }
];

// The people of `secrets age add`: <name>=<key>..., or <name> <key> (an ssh key has a space)
function namedKeys(
  positionals: readonly string[],
  replace: unknown
): Array<{ name: string; key: string }> {
  if (replace !== undefined) {
    throw new UsageError("--replace: the key of a cluster only (--cluster <env>)");
  }
  const named = positionals.map(parseNamedKey);
  if (named.every((n) => n !== undefined)) {
    return named as Array<{ name: string; key: string }>;
  }
  if (positionals.length === 2) {
    return [{ name: positionals[0], key: positionals[1] }];
  }
  throw new UsageError("<name>=<key>... or <name> <key>");
}

// The key of `secrets age add --cluster <env> <key>`
function clusterKey(positionals: readonly string[]): string {
  if (positionals.length !== 1 || parseNamedKey(positionals[0]) !== undefined) {
    throw new UsageError("--cluster <env> <key>: its key only");
  }
  return positionals[0];
}

// The column of the help of a command in USAGE, and the width of its lines
const HELP_COLUMN = 20;
const WIDTH = 96;

// `text` in lines of WIDTH at most, the first one starting at the column `start`, the next
// ones indented by `indent`; never broken inside [...]
function wrap(text: string, start: number, indent: number): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text.match(/\[[^\]]*\]\S*|\S+/g) ?? []) {
    const column = lines.length === 0 ? start : indent;
    if (line !== "" && column + line.length + 1 + word.length > WIDTH) {
      lines.push(line);
      line = word;
    } else {
      line = line === "" ? word : `${line} ${word}`;
    }
  }
  return [...lines, line].join(`\n${" ".repeat(indent)}`);
}

// `<name> <args>` from the column `start`, the next lines aligned after the name
function usageOf(command: Command, start: number): string {
  const usage = command.args ? `${command.name} ${command.args}` : command.name;
  return wrap(usage, start, start + command.name.length + 1);
}

// A command and its help: on its line if the usage is short, else below it
function usageEntry(command: Command): string {
  const usage = usageOf(command, 2);
  const help = wrap(command.help, HELP_COLUMN, HELP_COLUMN);
  return !usage.includes("\n") && usage.length + 4 <= HELP_COLUMN
    ? `  ${usage.padEnd(HELP_COLUMN - 2)}${help}`
    : `  ${usage}\n${" ".repeat(HELP_COLUMN)}${help}`;
}

export const USAGE = `Usage: cdk8s-gitops <command>

${COMMANDS.map(usageEntry).join("\n")}

Paths: the "cdk8s-gitops" field of package.json (docs/configuration.md).
Exit codes: 0 ok, 1 a failed check or command, 2 a usage error.`;

// An error, as every command prints it
function printError(message: string): void {
  console.error(`ERROR: ${message}`);
}

// The errors of a check (exit 1) then `hint`, else `ok`
function report(errors: readonly string[], ok?: string, hint?: string): number {
  if (errors.length > 0) {
    errors.forEach(printError);
    if (hint !== undefined) {
      console.error(hint);
    }
    return 1;
  }
  if (ok !== undefined) {
    console.log(ok);
  }
  return 0;
}

// The command of `argv` (its words, the longest one) and its arguments, else a UsageError
function findCommand(argv: readonly string[]): { command: Command; args: string[] } {
  const words = (c: Command): string[] => c.name.split(" ");
  const startsWith = (c: Command, n: number): boolean =>
    n <= argv.length &&
    words(c)
      .slice(0, n)
      .every((w, i) => w === argv[i]);
  const command = COMMANDS.filter((c) => startsWith(c, words(c).length)).sort(
    (a, b) => words(b).length - words(a).length
  )[0];
  if (command !== undefined) {
    return { command, args: argv.slice(words(command).length) };
  }
  // `secrets <subcommand>`, `secrets age <subcommand>`: the longest group of commands of argv
  let n = 0;
  while (COMMANDS.some((c) => words(c).length > n + 1 && startsWith(c, n + 1))) {
    n++;
  }
  if (n === 0) {
    throw new UsageError(`unknown command "${argv[0]}"`);
  }
  const subcommands = [
    ...new Set(
      COMMANDS.filter((c) => words(c).length > n && startsWith(c, n)).map((c) => words(c)[n])
    )
  ];
  const group = argv.slice(0, n).join(" ");
  throw new UsageError(
    `${group}: ${argv[n] === undefined ? "missing command" : `unknown command "${argv[n]}"`} ` +
      `(${subcommands.join(", ")})`
  );
}

// Runs the command of `argv` (the arguments of the process): its exit code
export async function main(argv: readonly string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === "help" || argv[0] === "--help") {
    console.log(USAGE);
    return 0;
  }
  let command: Command | undefined;
  try {
    const found = findCommand(argv);
    command = found.command;
    return await command.run(
      command.passthrough
        ? { values: {}, positionals: found.args }
        : parseCommandArgs(found.args, command.options ?? {}, command.positionals)
    );
  } catch (err) {
    printError(errorMessage(err));
    if (err instanceof UsageError) {
      console.error(
        command ? `Usage: cdk8s-gitops ${usageOf(command, 20)}` : "The commands: cdk8s-gitops help"
      );
      return 2;
    }
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}

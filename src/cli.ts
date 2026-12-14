#!/usr/bin/env node
import { execSync } from "child_process";
import { checkVendor } from "./check-vendor";
import { checkVersions } from "./check-versions";
import { checkSynth, kubeconform, safeSynth } from "./checks";
import { ciSummary, runCi } from "./ci";
import { loadConfig, ProjectConfig } from "./config";
import { updateImports } from "./imports";
import { checkProjectImages, pinImages } from "./pin-images";
import { init, parseInitArgs } from "./init";
import { newApp } from "./new-app";
import { newSecret, SecretType } from "./new-secret";
import {
  checkSecrets,
  checkStagedSecrets,
  decryptSecrets,
  encryptSecrets,
  removeSecrets
} from "./secrets";
import { upgrade } from "./upgrade";
import { errorMessage } from "./util";
import { vendor } from "./vendor";

// cdk8s-gitops <command>, run in the directory of the cdk8s project (its cdk8s.yaml)
const USAGE = `Usage: cdk8s-gitops <command>

  init [--name <name>] [--git-url <url>] [--k8s-version <x.y.z>] [--age-recipient <r>]...
       [--cluster <name>]... [--platform gitea|github] [--gitea-url <url>]
       [--bot <login>] [--bot-email <email>]
       [--no-mise] [--no-ci] [--no-renovate] [--no-sops] [--no-hooks]
                    at the root of a new repository: the files of a minimal project (cdk8s/,
                    its Flux), with mise, the CI and Renovate of Gitea or GitHub Actions
                    (GitHub: --bot and --bot-email), sops, the git hooks (each optional);
                    nothing overwritten
  vendor [--force]  download what charts.yaml declares into the vendor directory, generate
                    the module of their paths and the types of the Helm values
  update-imports    write the imports of cdk8s.yaml (k8s, synthesized and vendored CRDs);
                    then run \`cdk8s import\`
  synth [args]      run \`cdk8s synth [args]\`; if it fails, restore the synthesized
                    manifests from git (no partial output left to commit)
  check-synth       fail if the synthesized manifests differ from a synth from scratch
  kubeconform       validate the synthesized manifests offline (needs kubeconform)
  check-images      fail if an image of the synthesized manifests is not in its registry;
                    with the lock of pin-images, also if one is not pinned by it, warn if a
                    tag of the lock points now to another image
  pin-images [--init] [--refresh]
                    pin the images by digest (after a synth): the digests of the new images
                    of the manifests and of the Cluster API components added to the lock
                    (imagesLockFile), those no longer used removed, then synth if it
                    changed; --init: create the lock (nothing pinned without it);
                    --refresh: resolve every tag again
  check-vendor      fail if the vendor directory or its module is not what charts.yaml
                    declares (run \`vendor\`)
  check-versions    fail if a version of the versions file is not updated by Renovate, or
                    if kubectl (mise.toml) does not target the minor of k8sApiVersion
  ci [--skip <step>[,<step>]]
                    run the steps of ciSteps (format, lint, test, the checks above,
                    secrets), every one, then fail if one failed
  new <name> [--resource] [--chart <chart>]
                    scaffold an app: its chart (the vendored Helm chart <name> or <chart>,
                    else plain resources), its namespace, its registrations
  upgrade [--check]  bring the tasks of mise.toml up to date with this version (the tasks
                    init writes; the other tasks, the tools and the comments kept), the tag
                    of the Renovate preset of renovate.json, and the checkout of the
                    automerge job of the CI workflow; --check: fail if they are not, write
                    nothing
  secrets new [generic|docker-registry|tls] <name>
                    the secrets of an app to fill in: a copy of its example
                    (src/secrets.example/<name>.ts), else a Secret of this type (generic by
                    default) written to both
  secrets encrypt [--prune]
                    encrypt the code of the secrets and the Secrets it synthesizes, with
                    sops (the project built first); --prune deletes the encrypted files
                    with no plain source
  secrets decrypt [--force]
                    decrypt the code of the secrets, delete the plain files whose encrypted
                    file a commit deleted; --force overwrites local changes
  secrets remove <name>
                    delete the secrets of an app: its code (in clear, encrypted, its
                    example) and its Secrets of every environment; no key needed
  secrets check [--staged]
                    fail if a tracked file (--staged: a staged file) has a secret in clear;
                    --staged: also if an encrypted file is left out of a commit of others

Paths: the "cdk8s-gitops" field of package.json (docs/configuration.md).`;

function secrets(config: ProjectConfig, args: string[]): number {
  const [subcommand, ...flags] = args;
  switch (subcommand) {
    case "new": {
      // [<type>] <name>, as `kubectl create secret <type> <name>`
      const [type, name] = flags.length === 2 ? flags : [undefined, ...flags];
      if (name === undefined || flags.length > 2 || flags.some((f) => f.startsWith("--"))) {
        console.error(USAGE);
        return 1;
      }
      newSecret(config, name, type as SecretType | undefined);
      return 0;
    }
    case "encrypt":
      encryptSecrets(config, flags.includes("--prune"));
      return 0;
    case "decrypt":
      decryptSecrets(config, flags.includes("--force"));
      return 0;
    case "remove":
      if (flags.length !== 1 || flags[0].startsWith("--")) {
        console.error(USAGE);
        return 1;
      }
      removeSecrets(config, flags[0]);
      console.log("Commit the deletions; the others run 'cdk8s-gitops secrets decrypt'");
      return 0;
    case "check": {
      if (flags.includes("--staged")) {
        const errors = checkStagedSecrets(config);
        if (errors.length > 0) {
          console.error(`Commit refused:\n  ${errors.join("\n  ")}`);
          console.error(
            "Encrypt with 'cdk8s-gitops secrets encrypt' and stage the encrypted files."
          );
          return 1;
        }
        return 0;
      }
      const { errors, files } = checkSecrets(config);
      if (errors.length > 0) {
        console.error(errors.join("\n"));
        return 1;
      }
      console.log(`Secrets OK: nothing in clear (${files} files)`);
      return 0;
    }
    default:
      console.error(USAGE);
      return 1;
  }
}

// The errors of a check (exit 1), else `ok`
function report(errors: string[], ok: string): number {
  if (errors.length > 0) {
    console.error(errors.map((e) => `ERROR: ${e}`).join("\n"));
    return 1;
  }
  console.log(ok);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  // before loadConfig: there is no project yet
  if (command === "init") {
    init(".", parseInitArgs(args, ".")).forEach((line) => console.log(line));
    return 0;
  }
  // mise.toml, at the root of the repository
  if (command === "upgrade") {
    if (args.some((a) => a !== "--check")) {
      console.error(USAGE);
      return 1;
    }
    const { ok, lines } = upgrade(args.includes("--check"));
    lines.forEach((line) => (ok ? console.log : console.error)(line));
    return ok ? 0 : 1;
  }
  const config = loadConfig();
  switch (command) {
    case "vendor":
      await vendor(config, args.includes("--force"));
      return 0;
    case "update-imports":
      updateImports(config);
      return 0;
    case "synth":
      return safeSynth(config, ["npx", "cdk8s", "synth", ...args]);
    case "check-synth": {
      const changes = checkSynth(config);
      if (changes.length > 0) {
        console.error(changes.join("\n"));
        console.error(
          `ERROR: ${config.distDir} is out of date: synth, then stage (git add) and commit the result.`
        );
        return 1;
      }
      console.log(`${config.distDir} is up to date`);
      return 0;
    }
    case "kubeconform":
      return kubeconform(config);
    case "check-images": {
      const { images, errors, warnings } = await checkProjectImages(config);
      warnings.forEach((w) => console.warn(`WARNING: ${w}`));
      if (errors.length > 0) {
        console.error(errors.map((e) => `ERROR: ${e}`).join("\n"));
        console.error("Check the image name and version.");
        return 1;
      }
      console.log(`Images OK: ${images.length} images exist in their registries`);
      return 0;
    }
    case "pin-images": {
      if (args.some((a) => a !== "--init" && a !== "--refresh")) {
        console.error(USAGE);
        return 1;
      }
      const { ok, changed, lines } = await pinImages(config, {
        init: args.includes("--init"),
        refresh: args.includes("--refresh")
      });
      lines.forEach((line) => (ok ? console.log : console.error)(line));
      if (!ok) {
        return 1;
      }
      if (changed) {
        // the manifests with the new digests
        execSync(config.synthCommand, { cwd: config.root, stdio: "inherit" });
      }
      return 0;
    }
    case "check-vendor":
      return report(checkVendor(config), "Vendor OK: what charts.yaml declares");
    case "check-versions":
      return report(checkVersions(config), "Versions OK");
    case "ci": {
      const skip = args.flatMap((a, i) => (args[i - 1] === "--skip" ? a.split(",") : []));
      if (args.some((a, i) => a !== "--skip" && args[i - 1] !== "--skip")) {
        console.error(USAGE);
        return 1;
      }
      const { ok, message } = ciSummary(runCi(config, skip));
      (ok ? console.log : console.error)(`\n${message}`);
      return ok ? 0 : 1;
    }
    case "new": {
      const chart = args.indexOf("--chart");
      // the argument that is neither a flag nor the value of --chart
      const name = args.find((a, i) => !a.startsWith("--") && (chart < 0 || i !== chart + 1));
      if (name === undefined || (chart >= 0 && args[chart + 1] === undefined)) {
        console.error(USAGE);
        return 1;
      }
      newApp(config, {
        name,
        chart: chart >= 0 ? args[chart + 1] : undefined,
        resource: args.includes("--resource")
      });
      return 0;
    }
    case "secrets":
      return secrets(config, args);
    default:
      console.error(USAGE);
      return command === undefined || command === "help" ? 0 : 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(errorMessage(err));
    process.exit(1);
  }
);

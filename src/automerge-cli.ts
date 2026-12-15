#!/usr/bin/env node
import { execFileSync } from "child_process";
import * as path from "path";
import { parseArgs } from "util";
import { automerge, protectedPaths } from "./automerge";
import { loadConfig } from "./config";
import { forgeApi, isMergeStyle, isPlatform, MERGE_STYLES, PLATFORMS } from "./forge";

// cdk8s-gitops-automerge: a command of its own, not of cdk8s-gitops, whose CLI loads every
// module and their packages (yaml, json-schema-to-typescript...). It runs with a token that
// can merge, in the job of a PR whose packages are not reviewed yet: only node and these
// modules see the token. Exit codes: as cdk8s-gitops, 2 a usage error.
export const USAGE = `Usage: cdk8s-gitops-automerge --api-url <url> --repository <owner/name> --pr <number>
         --sha <commit> --author-email <email> [--author renovate-bot]
         [--platform gitea|github] [--branch-prefix renovate/] [--style merge]
         [--dispatch <workflow>] [--dry-run]

  In the directory of the cdk8s project, in the CI of a PR, once its checks passed: merge it
  if it is a PR of the Renovate bot, of its commits only, at the commit the CI checked, and
  changes nothing of what Flux deploys (the synthesized manifests and Secrets: a manifest
  whose only change is the version of its chart in its helm.sh/chart label aside), nor the
  CI, Renovate or sops configuration. Else print why and exit 0.
  --dispatch: once merged, run this workflow (renovate.yaml) on the base branch: Renovate
  rebases the other PRs, merged in turn by their CI.
  The token (merge permission): environment variable AUTOMERGE_TOKEN.`;

// The options (parseArgs, strict), with their defaults
const OPTIONS = {
  "api-url": { type: "string" },
  repository: { type: "string" },
  pr: { type: "string" },
  sha: { type: "string" },
  "author-email": { type: "string" },
  author: { type: "string", default: "renovate-bot" },
  platform: { type: "string", default: "gitea" },
  "branch-prefix": { type: "string", default: "renovate/" },
  style: { type: "string", default: "merge" },
  dispatch: { type: "string" },
  "dry-run": { type: "boolean", default: false }
} as const;
const REQUIRED = ["api-url", "repository", "pr", "sha", "author-email"] as const;

export interface AutomergeArgs {
  readonly apiUrl: string;
  readonly repository: string;
  readonly platform: string;
  readonly pr: number;
  readonly sha: string;
  readonly author: string;
  readonly authorEmail: string;
  readonly branchPrefix: string;
  readonly style: string;
  readonly dispatch?: string;
  readonly dryRun: boolean;
}

// The arguments of the command, else why they are not (a usage error)
export function parseAutomergeArgs(argv: readonly string[]): AutomergeArgs | { usage: string } {
  let values;
  try {
    values = parseArgs({ args: [...argv], options: OPTIONS, strict: true }).values;
  } catch (err) {
    return { usage: errorMessage(err) };
  }
  const missing = REQUIRED.filter((o) => !values[o]);
  if (missing.length > 0) {
    return { usage: `missing ${missing.map((o) => `--${o}`).join(", ")}` };
  }
  const pr = Number(values.pr);
  if (!Number.isInteger(pr) || pr <= 0) {
    return { usage: `--pr ${values.pr}: the number of a pull request` };
  }
  return {
    apiUrl: values["api-url"]!,
    repository: values.repository!,
    platform: values.platform,
    pr,
    sha: values.sha!,
    author: values.author,
    authorEmail: values["author-email"]!,
    branchPrefix: values["branch-prefix"],
    style: values.style,
    dispatch: values.dispatch,
    dryRun: values["dry-run"]
  };
}

// The directory of the project (the working directory) relative to the root of its git
// repository, "." at the root
function projectDirInRepository(dir = "."): string {
  const prefix = execFileSync("git", ["rev-parse", "--show-prefix"], {
    cwd: dir,
    encoding: "utf8"
  });
  return prefix.trim().replace(/\/$/, "") || ".";
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// An error, as cdk8s-gitops prints it
function printError(message: string): void {
  console.error(`ERROR: ${message}`);
}

// Runs the command with `argv` (the arguments of the process): its exit code
export async function main(argv: readonly string[]): Promise<number> {
  if (argv[0] === "help" || argv.includes("--help")) {
    console.log(USAGE);
    return 0;
  }
  const args = parseAutomergeArgs(argv);
  if ("usage" in args) {
    printError(args.usage);
    console.error(USAGE);
    return 2;
  }
  try {
    return await run(args);
  } catch (err) {
    printError(errorMessage(err));
    return 1;
  }
}

async function run(args: AutomergeArgs): Promise<number> {
  const token = process.env.AUTOMERGE_TOKEN;
  if (!token) {
    printError("AUTOMERGE_TOKEN is not set");
    return 1;
  }
  const config = loadConfig();
  const projectDir = projectDirInRepository();
  const paths = protectedPaths(config, projectDir);
  const { platform, style, pr } = args;
  if (!isPlatform(platform)) {
    printError(`--platform ${platform}: ${PLATFORMS.join(" or ")}`);
    return 1;
  }
  if (!isMergeStyle(style)) {
    printError(`--style ${style}: ${MERGE_STYLES.join(", ")}`);
    return 1;
  }
  const api = forgeApi(platform, args.apiUrl, args.repository, token);
  const { merged, refusals, chartLabels, dispatched } = await automerge(api, paths, {
    pr,
    sha: args.sha,
    author: args.author,
    authorEmail: args.authorEmail,
    branchPrefix: args.branchPrefix,
    style,
    dryRun: args.dryRun,
    dispatch: args.dispatch,
    manifestDirs: [path.posix.normalize(path.posix.join(projectDir, config.distDir))]
  });
  const labels = chartLabels
    ? `\n${chartLabels.length} manifest(s) changed, only their helm.sh/chart label:\n  - ${chartLabels.join("\n  - ")}`
    : "";
  if (refusals.length > 0) {
    console.log(`PR #${pr} not merged automatically:\n  - ${refusals.join("\n  - ")}`);
  } else {
    console.log(
      merged
        ? `PR #${pr} merged: it deploys nothing (protected: ${paths.join(", ")})` +
            labels +
            (dispatched ? `\n${dispatched} run: Renovate rebases the other PRs` : "")
        : `PR #${pr} would be merged (--dry-run)${labels}`
    );
  }
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}

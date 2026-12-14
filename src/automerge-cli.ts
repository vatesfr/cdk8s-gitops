#!/usr/bin/env node
import * as path from "path";
import {
  automerge,
  forgeApi,
  Platform,
  PLATFORMS,
  projectDirInRepository,
  protectedPaths
} from "./automerge";
import { loadConfig } from "./config";

// cdk8s-gitops-automerge: a command of its own, not of cdk8s-gitops, whose CLI loads every
// module and their packages (yaml, json-schema-to-typescript...). It runs with a token that
// can merge, in the job of a PR whose packages are not reviewed yet: only node and these
// modules see the token.
const USAGE = `Usage: cdk8s-gitops-automerge --api-url <url> --repository <owner/name> --pr <number>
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

const DEFAULTS: Record<string, string> = {
  "--author": "renovate-bot",
  "--platform": "gitea",
  "--branch-prefix": "renovate/",
  "--style": "merge"
};
const REQUIRED = ["--api-url", "--repository", "--pr", "--sha", "--author-email"];
const OPTIONAL = ["--dispatch"];

// The value of each --flag, undefined if an argument is unknown or has no value
function parseArgs(
  argv: string[]
): { values: Record<string, string>; dryRun: boolean } | undefined {
  const values: Record<string, string> = { ...DEFAULTS };
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry-run") {
      dryRun = true;
    } else if (
      ([...REQUIRED, ...OPTIONAL].includes(argv[i]) || argv[i] in DEFAULTS) &&
      argv[i + 1] !== undefined
    ) {
      values[argv[i]] = argv[++i];
    } else {
      return undefined;
    }
  }
  return REQUIRED.every((f) => values[f]) ? { values, dryRun } : undefined;
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const pr = Number(args?.values["--pr"]);
  if (args === undefined || !Number.isInteger(pr) || pr <= 0) {
    console.error(USAGE);
    return 1;
  }
  const token = process.env.AUTOMERGE_TOKEN;
  if (!token) {
    console.error("ERROR: AUTOMERGE_TOKEN is not set");
    return 1;
  }
  const v = args.values;
  const config = loadConfig();
  const projectDir = projectDirInRepository();
  const paths = protectedPaths(config, projectDir);
  if (!(PLATFORMS as readonly string[]).includes(v["--platform"])) {
    console.error(`ERROR: --platform ${v["--platform"]}: ${PLATFORMS.join(" or ")}`);
    return 1;
  }
  const api = forgeApi(v["--platform"] as Platform, v["--api-url"], v["--repository"], token);
  const { merged, refusals, chartLabels, dispatched } = await automerge(api, paths, {
    pr,
    sha: v["--sha"],
    author: v["--author"],
    authorEmail: v["--author-email"],
    branchPrefix: v["--branch-prefix"],
    style: v["--style"],
    dryRun: args.dryRun,
    dispatch: v["--dispatch"],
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

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`ERROR: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
);

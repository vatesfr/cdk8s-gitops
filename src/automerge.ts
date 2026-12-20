import * as path from "path";
import { ProjectConfig } from "./config";
import { ChangedFile, ForgeApi, MergeStyle, PullRequest } from "./forge";

// The automerge of the Renovate PRs that deploy nothing: once the CI of the PR passed (its job
// runs after the checks), a PR of the bot whose commits are all the bot's and which changes
// no protected path is merged through the API of the forge (Gitea or GitHub). Nothing of the manifests or Secrets that
// Flux deploys changes, so nothing changes in the cluster: e.g. a source of alerting rules
// whose new tag has the same file, or the TypeScript tooling. The CI (check-vendor,
// check-synth) guarantees that the committed output is what the code generates. A manifest
// whose only change is the version of its chart in a label (CHART_LABELS) changes nothing that
// runs either: a bump of a Helm chart rendering the same objects.
//
// It runs with a token that can merge: it imports nothing but node, ./config (fs, path) and
// ./forge (the API), no package (see automerge-cli.ts).

// The paths of the repository a PR merged automatically never changes, besides the deployed
// output of the project (protectedPaths): the CI and its workflows (the PR runs its own
// version of them), the recipients of sops
export const REPOSITORY_PROTECTED_PATHS = [".gitea", ".github", ".sops.yaml"];

// The paths, relative to the root of the repository, that a PR merged automatically never
// changes: what Flux deploys (distDir, secretsDistDir), the encrypted code of the secrets and
// the Renovate configuration, of the project in `projectDir` (relative to the root), and
// REPOSITORY_PROTECTED_PATHS
export function protectedPaths(config: ProjectConfig, projectDir: string): string[] {
  const fromProject = [
    config.distDir,
    config.secretsDistDir,
    config.encryptedSecretsDir,
    config.renovateFile
    // without a trailing slash: "dist/" would protect nothing (isUnder tests "dist//")
  ].map((p) => path.posix.normalize(path.posix.join(projectDir, p)).replace(/(.)\/+$/, "$1"));
  return [...fromProject, ...REPOSITORY_PROTECTED_PATHS];
}

// Whether `file` is `protectedPath` or under it
export function isUnder(file: string, protectedPath: string): boolean {
  return file === protectedPath || file.startsWith(`${protectedPath}/`);
}

export interface AutomergeRules {
  // the login of the Renovate bot, author of the PR
  readonly author: string;
  // its git email (RENOVATE_GIT_AUTHOR): every commit of the PR, a commit pushed by someone
  // else on the branch is reviewed
  readonly authorEmail: string;
  // the head commit the CI checked: a commit pushed since is not merged
  readonly sha: string;
  readonly branchPrefix: string;
  readonly protectedPaths: readonly string[];
}

// Why the PR itself is not merged automatically, whatever its files change: its state, its
// author, its branch, its head, its commits
export function pullRequestRefusals(
  pr: PullRequest,
  commitEmails: readonly string[],
  files: readonly ChangedFile[],
  rules: Omit<AutomergeRules, "protectedPaths">
): string[] {
  const refusals: string[] = [];
  if (pr.state !== "open" || pr.merged) {
    refusals.push(`the PR is not open (${pr.merged ? "merged" : pr.state})`);
  }
  if (pr.draft) {
    refusals.push("the PR is a draft");
  }
  if (pr.user.login !== rules.author) {
    refusals.push(`the PR is by ${pr.user.login}, not ${rules.author}`);
  }
  if (!pr.head.ref.startsWith(rules.branchPrefix)) {
    refusals.push(`its branch ${pr.head.ref} is not a ${rules.branchPrefix}* branch`);
  }
  if (pr.head.sha !== rules.sha) {
    refusals.push(`its head is ${pr.head.sha}, not ${rules.sha} that the CI checked`);
  }
  const others = [...new Set(commitEmails.filter((e) => e !== rules.authorEmail))];
  if (others.length > 0) {
    refusals.push(`it has commits of ${others.join(", ")}`);
  }
  if (files.length === 0) {
    refusals.push("it changes no file");
  }
  return refusals;
}

// The protected paths `files` change, one refusal each. `deployNothing`: files of a protected
// path whose change deploys nothing (chartLabelsOnly), unless renamed
export function protectedPathRefusals(
  files: readonly ChangedFile[],
  protectedPathList: readonly string[],
  deployNothing: ReadonlySet<string> = new Set()
): string[] {
  const paths = files
    .filter((f) => !deployNothing.has(f.filename) || f.previous_filename)
    .flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]);
  return protectedPathList.flatMap((p) => {
    const changed = paths.filter((f) => isUnder(f, p));
    return changed.length > 0
      ? [`it changes ${p} (${changed.length} file${changed.length > 1 ? "s" : ""})`]
      : [];
  });
}

// Why the PR is not merged automatically, none if it is: pullRequestRefusals, then
// protectedPathRefusals
export function automergeRefusals(
  pr: PullRequest,
  commitEmails: readonly string[],
  files: readonly ChangedFile[],
  rules: AutomergeRules,
  deployNothing: ReadonlySet<string> = new Set()
): string[] {
  return [
    ...pullRequestRefusals(pr, commitEmails, files, rules),
    ...protectedPathRefusals(files, rules.protectedPaths, deployNothing)
  ];
}

// The labels of an object whose value is the version of its chart (helm.sh/chart:
// grafana-15.0.0): Kubernetes and Flux only set them, nothing that runs changes
export const CHART_LABELS = ["helm.sh/chart"];

// A line of CHART_LABELS in the labels of an object, as the synth writes it (cdk8s: block
// style, indented by 2): its value a valid label value
const CHART_LABEL_LINE = new RegExp(
  `^    (${CHART_LABELS.map((l) => l.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|")}): ` +
    "[A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?$"
);

// Whether line `i` of `lines` is in the labels of an object (metadata.labels at the top of a
// document): the line above it indented by less than 4 is `  labels:`, and the one above that
// indented by less than 2 is `metadata:`
function inObjectLabels(lines: readonly string[], i: number): boolean {
  const above = (from: number, indent: number) => {
    let j = from - 1;
    while (
      j >= 0 &&
      (lines[j].trim() === "" || lines[j].length - lines[j].trimStart().length >= indent)
    ) {
      j--;
    }
    return j;
  };
  const labels = above(i, 4);
  return labels >= 0 && lines[labels] === "  labels:" && lines[above(labels, 2)] === "metadata:";
}

// Whether the manifest `after` is `before` but for the values of CHART_LABELS in the labels of
// its objects: those of an object itself (metadata.labels), not those of a template of pods,
// whose change restarts them, nor a selector. On the text, without a YAML parser (no package:
// see above): the same lines but those, as the synth writes them, else false. A line indented
// by 4 under `  labels:` under `metadata:` is a key of the labels: a block scalar holds lines
// more indented than its key, and `metadata:`, `  labels:` hold none.
export function chartLabelsOnly(before: string, after: string): boolean {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length !== b.length) {
    return false;
  }
  let changed = false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) {
      continue;
    }
    const label = CHART_LABEL_LINE.exec(a[i]);
    if (
      !label ||
      CHART_LABEL_LINE.exec(b[i])?.[1] !== label[1] ||
      !inObjectLabels(a, i) ||
      !inObjectLabels(b, i)
    ) {
      return false;
    }
    changed = true;
  }
  return changed;
}

export interface AutomergeOptions extends Omit<AutomergeRules, "protectedPaths"> {
  readonly pr: number;
  // the merge style (GitHub: merge, squash or rebase)
  readonly style: MergeStyle;
  readonly dryRun: boolean;
  // the workflow of Renovate (its file, e.g. renovate.yaml) run on the base branch once the PR
  // merged: see automerge
  readonly dispatch?: string;
  // the directories of the manifests Flux deploys (distDir, relative to the root of the
  // repository), protected: a change of a manifest there is merged if it is of CHART_LABELS only
  readonly manifestDirs?: readonly string[];
}

// Above this number of manifests changed, the PR is not merged: they are not read
export const MAX_MANIFESTS_READ = 100;

export interface AutomergeResult {
  readonly merged: boolean;
  readonly refusals: readonly string[];
  // the manifests changed, of CHART_LABELS only
  readonly chartLabels?: readonly string[];
  // the workflow run once the PR merged
  readonly dispatched?: string;
}

// Merges the PR if automergeRefusals finds nothing, at the head commit the CI checked (the
// forge refuses if the branch moved since).
//
// The other PRs of the same Renovate run are now behind the base branch: Renovate rebases them
// (rebaseWhen of the preset) and regenerates their output, which a rebase by the forge would not
// do (and the lock file conflicts). `dispatch` runs Renovate right away instead of next week:
// it rebases them, their CI runs again, and the next one that deploys nothing is merged, then
// runs Renovate again, until none is left.
export async function automerge(
  api: ForgeApi,
  protectedPathList: readonly string[],
  options: AutomergeOptions
): Promise<AutomergeResult> {
  const pr = await api.pullRequest(options.pr);
  const emails = await api.commitEmails(options.pr);
  const files = await api.files(options.pr);
  const prRefusals = pullRequestRefusals(pr, emails, files, options);
  let pathRefusals = protectedPathRefusals(files, protectedPathList);
  // the manifests changed (not renamed), read only when they are all that is refused
  const manifests = files
    .filter((f) => !f.previous_filename)
    .map((f) => f.filename)
    .filter((f) => (options.manifestDirs ?? []).some((d) => isUnder(f, d)));
  let chartLabels: string[] = [];
  if (
    prRefusals.length === 0 &&
    pathRefusals.length > 0 &&
    manifests.length > 0 &&
    manifests.length <= MAX_MANIFESTS_READ &&
    protectedPathRefusals(files, protectedPathList, new Set(manifests)).length === 0
  ) {
    chartLabels = await chartLabelsOnlyFiles(api, manifests, await api.mergeBase(pr), options.sha);
    pathRefusals = protectedPathRefusals(files, protectedPathList, new Set(chartLabels));
    if (pathRefusals.length > 0) {
      chartLabels = [];
    }
  }
  const refusals = [...prRefusals, ...pathRefusals];
  const labels = chartLabels.length > 0 ? { chartLabels } : {};
  if (refusals.length > 0 || options.dryRun) {
    return { merged: false, refusals, ...labels };
  }
  await api.merge(pr, options.sha, options.style);
  if (options.dispatch === undefined) {
    return { merged: true, refusals, ...labels };
  }
  try {
    await api.dispatch(options.dispatch, pr.base.ref);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `PR #${options.pr} merged, but running ${options.dispatch} failed: ${message}`,
      {
        cause: err
      }
    );
  }
  return { merged: true, refusals, ...labels, dispatched: options.dispatch };
}

// The manifests of `files` whose change from `base` to `sha` is of CHART_LABELS only
async function chartLabelsOnlyFiles(
  api: ForgeApi,
  files: readonly string[],
  base: string,
  sha: string
): Promise<string[]> {
  const only: string[] = [];
  for (const file of files) {
    const before = await api.fileAt(file, base);
    const after = await api.fileAt(file, sha);
    if (before !== undefined && after !== undefined && chartLabelsOnly(before, after)) {
      only.push(file);
    }
  }
  return only;
}

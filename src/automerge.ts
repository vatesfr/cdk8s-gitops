import { execFileSync } from "child_process";
import * as path from "path";
import { ProjectConfig } from "./config";

// The automerge of the Renovate PRs that deploy nothing: once the CI of the PR passed (its job
// runs after the checks), a PR of the bot whose commits are all the bot's and which changes
// no protected path is merged through the Gitea API. Nothing of the manifests or Secrets that
// Flux deploys changes, so nothing changes in the cluster: e.g. a source of alerting rules
// whose new tag has the same file, or the TypeScript tooling. The CI (check-vendor,
// check-synth) guarantees that the committed output is what the code generates.
//
// It runs with a token that can merge: it imports nothing but node and ./config (fs, path),
// no package of the PR (see automerge-cli.ts).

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
  ].map((p) => path.posix.normalize(path.posix.join(projectDir, p)));
  return [...fromProject, ...REPOSITORY_PROTECTED_PATHS];
}

// Whether `file` is `protectedPath` or under it
export function isUnder(file: string, protectedPath: string): boolean {
  return file === protectedPath || file.startsWith(`${protectedPath}/`);
}

// What automerge reads of a PR (Gitea API, PullRequest)
export interface PullRequest {
  readonly number: number;
  readonly state: string;
  readonly draft?: boolean;
  readonly merged?: boolean;
  readonly user: { readonly login: string };
  readonly head: { readonly ref: string; readonly sha: string };
  readonly base: { readonly ref: string };
}

// A file of the PR (Gitea API, ChangedFile): a renamed file has its old path too
export interface ChangedFile {
  readonly filename: string;
  readonly previous_filename?: string;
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

// Why the PR is not merged automatically, none if it is
export function automergeRefusals(
  pr: PullRequest,
  commitEmails: readonly string[],
  files: readonly ChangedFile[],
  rules: AutomergeRules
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
  const paths = files.flatMap((f) => [
    f.filename,
    ...(f.previous_filename ? [f.previous_filename] : [])
  ]);
  for (const p of rules.protectedPaths) {
    const changed = paths.filter((f) => isUnder(f, p));
    if (changed.length > 0) {
      refusals.push(`it changes ${p} (${changed.length} file${changed.length > 1 ? "s" : ""})`);
    }
  }
  return refusals;
}

// The Gitea API of a repository: `apiUrl` (e.g. https://git.example.com/api/v1, github.api_url
// in Gitea Actions), `repository` (owner/name)
export class GiteaApi {
  constructor(
    private readonly apiUrl: string,
    private readonly repository: string,
    private readonly token: string,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  private async request(method: string, route: string, body?: unknown): Promise<Response> {
    const url = `${this.apiUrl.replace(/\/+$/, "")}/repos/${this.repository}${route}`;
    const res = await this.fetchFn(url, {
      method,
      headers: {
        Authorization: `token ${this.token}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!res.ok) {
      const text = (await res.text()).trim().slice(0, 500);
      throw new Error(`${method} ${route}: HTTP ${res.status}${text ? `: ${text}` : ""}`);
    }
    return res;
  }

  async get<T>(route: string): Promise<T> {
    return (await (await this.request("GET", route)).json()) as T;
  }

  // Every item of a paginated list, page after page until an empty one (the server may cap
  // `limit` below the one asked: a short page is not the last one)
  async getAll<T>(route: string): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page++) {
      const sep = route.includes("?") ? "&" : "?";
      const batch = await this.get<T[]>(`${route}${sep}page=${page}&limit=50`);
      if (batch.length === 0) {
        return items;
      }
      items.push(...batch);
    }
  }

  async post(route: string, body: unknown): Promise<void> {
    await this.request("POST", route, body);
  }
}

export interface AutomergeOptions extends Omit<AutomergeRules, "protectedPaths"> {
  readonly pr: number;
  // the merge style of Gitea (merge, rebase, squash...)
  readonly style: string;
  readonly dryRun: boolean;
  // the workflow of Renovate (its file, e.g. renovate.yaml) run on the base branch once the PR
  // merged: see automerge
  readonly dispatch?: string;
}

export interface AutomergeResult {
  readonly merged: boolean;
  readonly refusals: readonly string[];
  // the workflow run once the PR merged
  readonly dispatched?: string;
}

// Merges the PR if automergeRefusals finds nothing, at the head commit the CI checked
// (head_commit_id: Gitea refuses if the branch moved since).
//
// The other PRs of the same Renovate run are now behind the base branch: Renovate rebases them
// (rebaseWhen of the preset) and regenerates their output, which a rebase by Gitea would not
// do (and the lock file conflicts). `dispatch` runs Renovate right away instead of next week:
// it rebases them, their CI runs again, and the next one that deploys nothing is merged, then
// runs Renovate again, until none is left.
export async function automerge(
  api: GiteaApi,
  protectedPathList: readonly string[],
  options: AutomergeOptions
): Promise<AutomergeResult> {
  const pr = await api.get<PullRequest>(`/pulls/${options.pr}`);
  const commits = await api.getAll<{ commit: { author: { email: string } } }>(
    `/pulls/${options.pr}/commits?stat=false&files=false&verification=false`
  );
  const files = await api.getAll<ChangedFile>(`/pulls/${options.pr}/files`);
  const refusals = automergeRefusals(
    pr,
    commits.map((c) => c.commit.author.email),
    files,
    { ...options, protectedPaths: protectedPathList }
  );
  if (refusals.length > 0 || options.dryRun) {
    return { merged: false, refusals };
  }
  await api.post(`/pulls/${options.pr}/merge`, {
    Do: options.style,
    head_commit_id: options.sha,
    delete_branch_after_merge: true
  });
  if (options.dispatch === undefined) {
    return { merged: true, refusals };
  }
  try {
    await api.post(`/actions/workflows/${encodeURIComponent(options.dispatch)}/dispatches`, {
      ref: pr.base.ref
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `PR #${options.pr} merged, but running ${options.dispatch} failed: ${message}`,
      {
        cause: err
      }
    );
  }
  return { merged: true, refusals, dispatched: options.dispatch };
}

// The directory of the project (the working directory) relative to the root of its git
// repository, "." at the root
export function projectDirInRepository(dir = "."): string {
  const prefix = execFileSync("git", ["rev-parse", "--show-prefix"], {
    cwd: dir,
    encoding: "utf8"
  });
  return prefix.trim().replace(/\/$/, "") || ".";
}

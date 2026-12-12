import { execFileSync } from "child_process";
import * as path from "path";
import { ProjectConfig } from "./config";

// The automerge of the Renovate PRs that deploy nothing: once the CI of the PR passed (its job
// runs after the checks), a PR of the bot whose commits are all the bot's and which changes
// no protected path is merged through the API of the forge (Gitea or GitHub). Nothing of the manifests or Secrets that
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

// The forges whose API automerge talks to
export const PLATFORMS = ["gitea", "github"] as const;
export type Platform = (typeof PLATFORMS)[number];

// What automerge does through the API of the forge of a repository
export interface ForgeApi {
  pullRequest(pr: number): Promise<PullRequest>;
  // the git email of the author of each commit of the PR
  commitEmails(pr: number): Promise<string[]>;
  files(pr: number): Promise<ChangedFile[]>;
  // merges the PR at `sha` (refused if its head moved since), `style` a merge style of the
  // forge (merge, squash, rebase...), and deletes its branch
  merge(pr: PullRequest, sha: string, style: string): Promise<void>;
  // runs the workflow `workflow` (its file name) on the branch `ref`
  dispatch(workflow: string, ref: string): Promise<void>;
}

// The time a request to the API of the forge (its answer and its body) may take: a forge that
// does not answer fails the job instead of hanging it until the timeout of the runner
export const API_TIMEOUT_MS = 30_000;

// An HTTP error of the API: its status, and the start of the body in the message
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

// The REST API of a repository (`apiUrl` + /repos/<owner>/<name>), as both forges have it; a
// list is read page after page until an empty one (a server may cap the page size below the
// one asked: a short page is not the last one)
abstract class RepositoryApi implements ForgeApi {
  constructor(
    private readonly apiUrl: string,
    private readonly repository: string,
    private readonly fetchFn: typeof fetch
  ) {}

  protected abstract headers(): Record<string, string>;
  // the query of a page of a list
  protected abstract page(page: number): string;
  abstract pullRequest(pr: number): Promise<PullRequest>;
  abstract commitEmails(pr: number): Promise<string[]>;
  abstract files(pr: number): Promise<ChangedFile[]>;
  abstract merge(pr: PullRequest, sha: string, style: string): Promise<void>;

  protected async request(method: string, route: string, body?: unknown): Promise<Response> {
    const url = `${this.apiUrl.replace(/\/+$/, "")}/repos/${this.repository}${route}`;
    const res = await this.fetchFn(url, {
      method,
      headers: {
        ...this.headers(),
        ...(body === undefined ? {} : { "Content-Type": "application/json" })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(API_TIMEOUT_MS)
    });
    if (!res.ok) {
      const text = (await res.text()).trim().slice(0, 500);
      throw new ApiError(
        `${method} ${route}: HTTP ${res.status}${text ? `: ${text}` : ""}`,
        res.status
      );
    }
    return res;
  }

  protected async get<T>(route: string): Promise<T> {
    return (await (await this.request("GET", route)).json()) as T;
  }

  protected async getAll<T>(route: string): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page++) {
      const sep = route.includes("?") ? "&" : "?";
      const batch = await this.get<T[]>(`${route}${sep}${this.page(page)}`);
      if (batch.length === 0) {
        return items;
      }
      items.push(...batch);
    }
  }

  async dispatch(workflow: string, ref: string): Promise<void> {
    await this.request("POST", `/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, {
      ref
    });
  }
}

type Commit = { commit: { author: { email: string } } };

// The Gitea API of a repository: `apiUrl` (e.g. https://git.example.com/api/v1, github.api_url
// in Gitea Actions), `repository` (owner/name)
export class GiteaApi extends RepositoryApi {
  constructor(
    apiUrl: string,
    repository: string,
    private readonly token: string,
    fetchFn: typeof fetch = fetch
  ) {
    super(apiUrl, repository, fetchFn);
  }

  protected headers(): Record<string, string> {
    return { Authorization: `token ${this.token}`, Accept: "application/json" };
  }

  protected page(page: number): string {
    return `page=${page}&limit=50`;
  }

  pullRequest(pr: number): Promise<PullRequest> {
    return this.get<PullRequest>(`/pulls/${pr}`);
  }

  async commitEmails(pr: number): Promise<string[]> {
    const commits = await this.getAll<Commit>(
      `/pulls/${pr}/commits?stat=false&files=false&verification=false`
    );
    return commits.map((c) => c.commit.author.email);
  }

  files(pr: number): Promise<ChangedFile[]> {
    return this.getAll<ChangedFile>(`/pulls/${pr}/files`);
  }

  async merge(pr: PullRequest, sha: string, style: string): Promise<void> {
    await this.request("POST", `/pulls/${pr.number}/merge`, {
      Do: style,
      head_commit_id: sha,
      delete_branch_after_merge: true
    });
  }
}

// The GitHub API of a repository: `apiUrl` (https://api.github.com, or the one of a GitHub
// Enterprise Server: github.api_url in GitHub Actions), `repository` (owner/name)
export class GitHubApi extends RepositoryApi {
  constructor(
    apiUrl: string,
    repository: string,
    private readonly token: string,
    fetchFn: typeof fetch = fetch
  ) {
    super(apiUrl, repository, fetchFn);
  }

  protected headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      // required by the GitHub API
      "User-Agent": "cdk8s-gitops-automerge"
    };
  }

  protected page(page: number): string {
    return `page=${page}&per_page=100`;
  }

  pullRequest(pr: number): Promise<PullRequest> {
    return this.get<PullRequest>(`/pulls/${pr}`);
  }

  async commitEmails(pr: number): Promise<string[]> {
    const commits = await this.getAll<Commit>(`/pulls/${pr}/commits`);
    return commits.map((c) => c.commit.author.email);
  }

  files(pr: number): Promise<ChangedFile[]> {
    return this.getAll<ChangedFile>(`/pulls/${pr}/files`);
  }

  // `sha`: GitHub refuses the merge (409) if the head moved since. The branch is deleted apart
  // (no option of the merge): already gone (the "automatically delete head branches" setting of
  // the repository), fine
  async merge(pr: PullRequest, sha: string, style: string): Promise<void> {
    await this.request("PUT", `/pulls/${pr.number}/merge`, { sha, merge_method: style });
    try {
      await this.request("DELETE", `/git/refs/heads/${encodeURIComponent(pr.head.ref)}`);
    } catch (err) {
      if (!(err instanceof ApiError && (err.status === 404 || err.status === 422))) {
        throw err;
      }
    }
  }
}

// The API of `platform`
export function forgeApi(
  platform: Platform,
  apiUrl: string,
  repository: string,
  token: string,
  fetchFn: typeof fetch = fetch
): ForgeApi {
  return platform === "github"
    ? new GitHubApi(apiUrl, repository, token, fetchFn)
    : new GiteaApi(apiUrl, repository, token, fetchFn);
}

export interface AutomergeOptions extends Omit<AutomergeRules, "protectedPaths"> {
  readonly pr: number;
  // the merge style of the forge (Gitea: merge, rebase, squash...; GitHub: merge, squash,
  // rebase)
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
  const refusals = automergeRefusals(
    pr,
    await api.commitEmails(options.pr),
    await api.files(options.pr),
    { ...options, protectedPaths: protectedPathList }
  );
  if (refusals.length > 0 || options.dryRun) {
    return { merged: false, refusals };
  }
  await api.merge(pr, options.sha, options.style);
  if (options.dispatch === undefined) {
    return { merged: true, refusals };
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

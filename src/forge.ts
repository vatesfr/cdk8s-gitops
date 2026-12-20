// The REST API of the forge of a repository (Gitea or GitHub), what automerge reads and does
// through it. It runs with a token that can merge: node only, no package (automerge.ts).

// The forges whose API automerge talks to
export const PLATFORMS = ["gitea", "github"] as const;
export type Platform = (typeof PLATFORMS)[number];

export function isPlatform(value: string): value is Platform {
  return (PLATFORMS as readonly string[]).includes(value);
}

// The merge styles of the forges: merge, squash and rebase on both, rebase-merge (a rebase
// then a merge commit) and fast-forward-only on Gitea only (GitHub refuses them)
export const MERGE_STYLES = [
  "merge",
  "squash",
  "rebase",
  "rebase-merge",
  "fast-forward-only"
] as const;
export type MergeStyle = (typeof MERGE_STYLES)[number];

export function isMergeStyle(value: string): value is MergeStyle {
  return (MERGE_STYLES as readonly string[]).includes(value);
}

// A PR, whatever the forge: the fields automerge reads (as both APIs name them)
export interface PullRequest {
  readonly number: number;
  readonly state: "open" | "closed";
  readonly draft?: boolean;
  readonly merged?: boolean;
  readonly user: { readonly login: string };
  readonly head: { readonly ref: string; readonly sha: string };
  readonly base: { readonly ref: string };
}

// A file of the PR: a renamed file has its old path too
export interface ChangedFile {
  readonly filename: string;
  readonly previous_filename?: string;
}

// What automerge does through the API of the forge of a repository
export interface ForgeApi {
  pullRequest(pr: number): Promise<PullRequest>;
  // the git email of the author of each commit of the PR
  commitEmails(pr: number): Promise<string[]>;
  files(pr: number): Promise<ChangedFile[]>;
  // merges the PR at `sha` (refused if its head moved since), and deletes its branch
  merge(pr: PullRequest, sha: string, style: MergeStyle): Promise<void>;
  // runs the workflow `workflow` (its file name) on the branch `ref`
  dispatch(workflow: string, ref: string): Promise<void>;
  // the commit of the base branch the PR starts from: its files are its changes since
  mergeBase(pr: PullRequest): Promise<string>;
  // the content of `file` (a path of the repository) at the commit `sha`, undefined if none
  fileAt(file: string, sha: string): Promise<string | undefined>;
}

// The time a request to the API of the forge (its answer and its body) may take: a forge that
// does not answer fails the job instead of hanging it until the timeout of the runner
export const API_TIMEOUT_MS = 30_000;

// The pages of a list read at most: 100 of 50 to 100 items, beyond what a PR of Renovate has
const MAX_PAGES = 100;

// An HTTP error of the API: its status, and the start of the body in the message
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

// A PR and a commit as both APIs answer them, the fields read: PullRequest has their names, the
// rest of the answer (the merge_base of Gitea...) left out
type RawPullRequest = PullRequest;
type RawCommit = { commit: { author: { email: string } } };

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
  // the query of the commits of a PR, without what is not read
  protected abstract readonly commitsQuery: string;
  // the most files and commits of a PR the API lists (GitHub: 3000 and 250, then empty pages):
  // a list that long may miss some, a protected file or a commit of another author among them
  protected readonly maxFiles?: number;
  protected readonly maxCommits?: number;
  abstract merge(pr: PullRequest, sha: string, style: MergeStyle): Promise<void>;
  abstract mergeBase(pr: PullRequest): Promise<string>;
  abstract fileAt(file: string, sha: string): Promise<string | undefined>;

  async pullRequest(pr: number): Promise<PullRequest> {
    const raw = await this.get<RawPullRequest>(`/pulls/${pr}`);
    return {
      number: raw.number,
      state: raw.state,
      draft: raw.draft,
      merged: raw.merged,
      user: { login: raw.user.login },
      head: { ref: raw.head.ref, sha: raw.head.sha },
      base: { ref: raw.base.ref }
    };
  }

  async commitEmails(pr: number): Promise<string[]> {
    const commits = await this.getAll<RawCommit>(`/pulls/${pr}/commits${this.commitsQuery}`);
    capped(pr, "commits", commits.length, this.maxCommits);
    return commits.map((c) => c.commit.author.email);
  }

  async files(pr: number): Promise<ChangedFile[]> {
    const files = await this.getAll<ChangedFile>(`/pulls/${pr}/files`);
    capped(pr, "files", files.length, this.maxFiles);
    return files.map(({ filename, previous_filename }) =>
      previous_filename ? { filename, previous_filename } : { filename }
    );
  }

  async dispatch(workflow: string, ref: string): Promise<void> {
    await this.request("POST", `/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, {
      ref
    });
  }

  protected async request(
    method: string,
    route: string,
    body?: unknown,
    headers: Record<string, string> = {}
  ): Promise<Response> {
    const url = `${this.apiUrl.replace(/\/+$/, "")}/repos/${this.repository}${route}`;
    const res = await this.fetchFn(url, {
      method,
      headers: {
        ...this.headers(),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers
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
      // a server ignoring the page answers the first one again and again: not until the timeout
      if (page > MAX_PAGES) {
        throw new Error(`${route}: more than ${MAX_PAGES} pages, the server ignores the page`);
      }
      const sep = route.includes("?") ? "&" : "?";
      const batch = await this.get<T[]>(`${route}${sep}${this.page(page)}`);
      if (batch.length === 0) {
        return items;
      }
      items.push(...batch);
    }
  }

  // the text of the file at `route`, undefined on a 404 (no such file at this commit)
  protected async text(route: string, headers: Record<string, string> = {}) {
    try {
      return await (await this.request("GET", route, undefined, headers)).text();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        return undefined;
      }
      throw err;
    }
  }
}

// Fails when a list of the PR reached the most the API gives: the rest of it unknown, the PR is
// not judged on part of it
function capped(pr: number, what: string, count: number, max: number | undefined): void {
  if (max !== undefined && count >= max) {
    throw new Error(
      `PR #${pr}: ${count} ${what}, the most the API lists: the others are unknown, it is not ` +
        "merged automatically"
    );
  }
}

// A path of the repository in a route, each of its segments encoded
const encodePath = (file: string) => file.split("/").map(encodeURIComponent).join("/");

// The Gitea API of a repository: `apiUrl` (e.g. https://git.example.com/api/v1, github.api_url
// in Gitea Actions), `repository` (owner/name)
export class GiteaApi extends RepositoryApi {
  protected readonly commitsQuery = "?stat=false&files=false&verification=false";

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

  async merge(pr: PullRequest, sha: string, style: MergeStyle): Promise<void> {
    await this.request("POST", `/pulls/${pr.number}/merge`, {
      Do: style,
      head_commit_id: sha,
      delete_branch_after_merge: true
    });
  }

  // the merge_base of the PR, a field of Gitea only
  async mergeBase(pr: PullRequest): Promise<string> {
    const { merge_base } = await this.get<{ merge_base?: string }>(`/pulls/${pr.number}`);
    if (!merge_base) {
      throw new Error(`PR #${pr.number}: Gitea gave no merge_base`);
    }
    return merge_base;
  }

  fileAt(file: string, sha: string): Promise<string | undefined> {
    return this.text(`/raw/${encodePath(file)}?ref=${sha}`);
  }
}

// The GitHub API of a repository: `apiUrl` (https://api.github.com, or the one of a GitHub
// Enterprise Server: github.api_url in GitHub Actions), `repository` (owner/name)
export class GitHubApi extends RepositoryApi {
  protected readonly commitsQuery = "";
  // https://docs.github.com/en/rest/pulls/pulls: "a maximum of 3000 files", "250 commits"
  protected readonly maxFiles = 3000;
  protected readonly maxCommits = 250;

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

  // `sha`: GitHub refuses the merge (409) if the head moved since. The branch is deleted apart
  // (no option of the merge): already gone (the "automatically delete head branches" setting of
  // the repository), fine
  async merge(pr: PullRequest, sha: string, style: MergeStyle): Promise<void> {
    await this.request("PUT", `/pulls/${pr.number}/merge`, { sha, merge_method: style });
    try {
      await this.request("DELETE", `/git/refs/heads/${encodeURIComponent(pr.head.ref)}`);
    } catch (err) {
      if (!(err instanceof ApiError && (err.status === 404 || err.status === 422))) {
        throw err;
      }
    }
  }

  async mergeBase(pr: PullRequest): Promise<string> {
    const compare = await this.get<{ merge_base_commit: { sha: string } }>(
      `/compare/${encodeURIComponent(pr.base.ref)}...${pr.head.sha}?per_page=1`
    );
    return compare.merge_base_commit.sha;
  }

  fileAt(file: string, sha: string): Promise<string | undefined> {
    return this.text(`/contents/${encodePath(file)}?ref=${sha}`, {
      Accept: "application/vnd.github.raw+json"
    });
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

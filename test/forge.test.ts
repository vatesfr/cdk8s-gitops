import { forgeApi, GiteaApi, GitHubApi, isMergeStyle, isPlatform } from "../src/forge";

const GITEA = "https://git.example.com/api/v1";
const GITHUB = "https://api.github.com";

// A fetch answering `routes` of the repository o/r of `apiUrl` (route -> JSON), else a 404
function fetchOf(apiUrl: string, routes: Record<string, unknown>): typeof fetch {
  return (async (url: string) => {
    const answer = routes[url.replace(`${apiUrl}/repos/o/r`, "")];
    return answer === undefined
      ? new Response("not found", { status: 404 })
      : new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
}

// A PR as both APIs answer it: the fields read, and others
const RAW = {
  number: 7,
  state: "open",
  draft: false,
  merged: false,
  title: "chore(deps): update grafana",
  user: { login: "renovate-bot", id: 3 },
  head: { ref: "renovate/grafana", sha: "a".repeat(40), label: "renovate/grafana" },
  base: { ref: "main", sha: "c".repeat(40) },
  merge_base: "b".repeat(40)
};

test("pullRequest: the fields of PullRequest only, whatever the forge", async () => {
  const pr = {
    number: 7,
    state: "open",
    draft: false,
    merged: false,
    user: { login: "renovate-bot" },
    head: { ref: "renovate/grafana", sha: "a".repeat(40) },
    base: { ref: "main" }
  };
  const routes = { "/pulls/7": RAW };
  const gitea = new GiteaApi(GITEA, "o/r", "t", fetchOf(GITEA, routes));
  expect(await gitea.pullRequest(7)).toEqual(pr);
  const github = new GitHubApi(GITHUB, "o/r", "t", fetchOf(GITHUB, routes));
  expect(await github.pullRequest(7)).toEqual(pr);
});

test("Gitea: the merge base, a field of its PR", async () => {
  const api = new GiteaApi(
    GITEA,
    "o/r",
    "t",
    fetchOf(GITEA, { "/pulls/7": RAW, "/pulls/8": { ...RAW, number: 8, merge_base: undefined } })
  );
  const pr = await api.pullRequest(7);
  expect(await api.mergeBase(pr)).toBe("b".repeat(40));
  await expect(api.mergeBase({ ...pr, number: 8 })).rejects.toThrow(
    "PR #8: Gitea gave no merge_base"
  );
});

test("isPlatform, isMergeStyle: the values the forges take", () => {
  expect(["gitea", "github", "gitlab"].map(isPlatform)).toEqual([true, true, false]);
  expect(["squash", "rebase-merge", "octopus"].map(isMergeStyle)).toEqual([true, true, false]);
});

test("forgeApi: the API of the platform", () => {
  expect(forgeApi("github", "u", "o/r", "t")).toBeInstanceOf(GitHubApi);
  expect(forgeApi("gitea", "u", "o/r", "t")).toBeInstanceOf(GiteaApi);
});

// A fetch answering every page of a list with `perPage` items until `total`, then empty pages;
// with `total` Infinity, a server ignoring the page
function pagesOf(total: number, perPage: number, item: (i: number) => unknown): typeof fetch {
  return (async (url: string) => {
    const page = Number(new URL(url).searchParams.get("page"));
    const start = (page - 1) * perPage;
    const count = Math.max(0, Math.min(perPage, total - start));
    return new Response(JSON.stringify(Array.from({ length: count }, (_, i) => item(start + i))), {
      status: 200
    });
  }) as unknown as typeof fetch;
}

test("GitHub: a list at the most it gives fails, the rest of the PR unknown", async () => {
  const file = (i: number) => ({ filename: `f${i}` });
  const commit = () => ({ commit: { author: { email: "bot@example.com" } } });
  expect(await new GitHubApi(GITHUB, "o/r", "t", pagesOf(2999, 100, file)).files(7)).toHaveLength(
    2999
  );
  await expect(
    new GitHubApi(GITHUB, "o/r", "t", pagesOf(3000, 100, file)).files(7)
  ).rejects.toThrow("PR #7: 3000 files, the most the API lists: the others are unknown");
  await expect(
    new GitHubApi(GITHUB, "o/r", "t", pagesOf(250, 100, commit)).commitEmails(7)
  ).rejects.toThrow("PR #7: 250 commits, the most the API lists");
  // Gitea lists them all
  expect(await new GiteaApi(GITEA, "o/r", "t", pagesOf(3000, 50, file)).files(7)).toHaveLength(
    3000
  );
});

test("a server ignoring the page: a bounded number of requests, then an error", async () => {
  let requests = 0;
  const ignoring = (async () => {
    requests++;
    return new Response(JSON.stringify([{ filename: "a" }]), { status: 200 });
  }) as unknown as typeof fetch;
  await expect(new GiteaApi(GITEA, "o/r", "t", ignoring).files(7)).rejects.toThrow(
    "more than 100 pages, the server ignores the page"
  );
  expect(requests).toBe(100);
});

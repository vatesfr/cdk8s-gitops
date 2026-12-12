import * as fs from "fs";
import * as path from "path";
import {
  automerge,
  AutomergeRules,
  automergeRefusals,
  forgeApi,
  GiteaApi,
  GitHubApi,
  isUnder,
  PullRequest,
  protectedPaths
} from "../src/automerge";
import { DEFAULT_CONFIG } from "../src/config";

const SHA = "a".repeat(40);
const PATHS = protectedPaths(DEFAULT_CONFIG, "cdk8s");
const RULES: AutomergeRules = {
  author: "renovate-bot",
  authorEmail: "renovate@example.com",
  sha: SHA,
  branchPrefix: "renovate/",
  protectedPaths: PATHS
};
const PR: PullRequest = {
  number: 7,
  state: "open",
  draft: false,
  merged: false,
  user: { login: "renovate-bot" },
  head: { ref: "renovate/victoriametrics-operator-0.x", sha: SHA },
  base: { ref: "main" }
};
const RULES_BUMP = [
  { filename: "cdk8s/charts.yaml" },
  { filename: "cdk8s/vendor/rules/vmoperator.yaml.source" }
];

describe("protectedPaths", () => {
  test("the deployed output, the secrets, Renovate, the CI, sops: relative to the root", () => {
    expect(PATHS).toEqual([
      "cdk8s-dist",
      "cdk8s-secrets",
      "cdk8s/secrets",
      "renovate.json",
      ".gitea",
      ".github",
      ".sops.yaml"
    ]);
  });

  test("a project at the root of its repository", () => {
    expect(protectedPaths({ ...DEFAULT_CONFIG, distDir: "dist" }, ".")[0]).toBe("dist");
  });
});

test("isUnder: the path itself or a file under it, not a sibling with the same prefix", () => {
  expect(isUnder("cdk8s-dist/prod/a.yaml", "cdk8s-dist")).toBe(true);
  expect(isUnder("renovate.json", "renovate.json")).toBe(true);
  expect(isUnder("cdk8s-dist-old/a.yaml", "cdk8s-dist")).toBe(false);
  expect(isUnder("cdk8s/src/secrets/a.ts", "cdk8s/secrets")).toBe(false);
});

describe("automergeRefusals", () => {
  test("a PR of the bot that deploys nothing: merged", () => {
    expect(automergeRefusals(PR, ["renovate@example.com"], RULES_BUMP, RULES)).toEqual([]);
  });

  test("a change of the manifests or Secrets deployed, of the CI or of Renovate", () => {
    for (const [file, refusal] of [
      ["cdk8s-dist/prod/grafana/Deployment.grafana.k8s.yaml", "it changes cdk8s-dist (1 file)"],
      ["cdk8s-secrets/prod/app/Secret.app.yaml", "it changes cdk8s-secrets (1 file)"],
      [".gitea/workflows/ci.yaml", "it changes .gitea (1 file)"],
      ["renovate.json", "it changes renovate.json (1 file)"]
    ]) {
      expect(
        automergeRefusals(PR, ["renovate@example.com"], [...RULES_BUMP, { filename: file }], RULES)
      ).toEqual([refusal]);
    }
  });

  test("a file renamed out of a protected path", () => {
    const files = [{ filename: "old/a.yaml", previous_filename: "cdk8s-dist/prod/a.yaml" }];
    expect(automergeRefusals(PR, ["renovate@example.com"], files, RULES)).toEqual([
      "it changes cdk8s-dist (1 file)"
    ]);
  });

  test("not the bot, a commit of someone else, another branch, a new commit, a draft, closed", () => {
    const refusals = automergeRefusals(
      {
        ...PR,
        state: "closed",
        draft: true,
        user: { login: "alice" },
        head: { ref: "feature", sha: "b".repeat(40) }
      },
      ["renovate@example.com", "alice@example.com", "alice@example.com"],
      RULES_BUMP,
      RULES
    );
    expect(refusals).toEqual([
      "the PR is not open (closed)",
      "the PR is a draft",
      "the PR is by alice, not renovate-bot",
      "its branch feature is not a renovate/* branch",
      `its head is ${"b".repeat(40)}, not ${SHA} that the CI checked`,
      "it has commits of alice@example.com"
    ]);
  });

  test("no file", () => {
    expect(automergeRefusals(PR, ["renovate@example.com"], [], RULES)).toEqual([
      "it changes no file"
    ]);
  });
});

// A fake Gitea API: the routes it answers, the requests it got
function fakeGitea(routes: Record<string, unknown>) {
  const requests: {
    method: string;
    url: string;
    body?: unknown;
    auth?: string;
    signal?: AbortSignal | null;
  }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    requests.push({
      method: init.method ?? "GET",
      url,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: headers.Authorization,
      signal: init.signal
    });
    const route = url.replace("https://git.example.com/api/v1/repos/o/r", "");
    const key = `${init.method} ${route}`;
    if (!(key in routes)) {
      return new Response("not found", { status: 404 });
    }
    return new Response(JSON.stringify(routes[key] ?? null), { status: 200 });
  }) as unknown as typeof fetch;
  return { api: new GiteaApi("https://git.example.com/api/v1/", "o/r", "t0k", fetchFn), requests };
}

const COMMITS = "/pulls/7/commits?stat=false&files=false&verification=false";
const OPTIONS = { ...RULES, pr: 7, style: "merge", dryRun: false };

function routes(files: unknown[]): Record<string, unknown> {
  return {
    "GET /pulls/7": PR,
    [`GET ${COMMITS}&page=1&limit=50`]: [{ commit: { author: { email: "renovate@example.com" } } }],
    [`GET ${COMMITS}&page=2&limit=50`]: [],
    "GET /pulls/7/files?page=1&limit=50": files.slice(0, 1),
    "GET /pulls/7/files?page=2&limit=50": files.slice(1),
    "GET /pulls/7/files?page=3&limit=50": [],
    "POST /pulls/7/merge": null,
    "POST /actions/workflows/renovate.yaml/dispatches": null
  };
}

describe("automerge", () => {
  test("merges at the commit the CI checked, every page of files read", async () => {
    const { api, requests } = fakeGitea(routes(RULES_BUMP));
    expect(await automerge(api, PATHS, OPTIONS)).toEqual({ merged: true, refusals: [] });
    const merge = requests.find((r) => r.method === "POST")!;
    expect(merge.url).toBe("https://git.example.com/api/v1/repos/o/r/pulls/7/merge");
    expect(merge.body).toEqual({
      Do: "merge",
      head_commit_id: SHA,
      delete_branch_after_merge: true
    });
    expect(requests.every((r) => r.auth === "token t0k")).toBe(true);
    // a forge that does not answer fails the job, instead of hanging it
    expect(requests.every((r) => r.signal instanceof AbortSignal)).toBe(true);
  });

  test("a protected file on a later page: not merged", async () => {
    const files = [...RULES_BUMP, { filename: "cdk8s-dist/prod/a.yaml" }];
    const { api, requests } = fakeGitea({
      ...routes(files),
      "GET /pulls/7/files?page=2&limit=50": files.slice(1, 2),
      "GET /pulls/7/files?page=3&limit=50": files.slice(2),
      "GET /pulls/7/files?page=4&limit=50": []
    });
    expect(await automerge(api, PATHS, OPTIONS)).toEqual({
      merged: false,
      refusals: ["it changes cdk8s-dist (1 file)"]
    });
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });

  test("--dispatch: Renovate run on the base branch once merged, to rebase the other PRs", async () => {
    const { api, requests } = fakeGitea(routes(RULES_BUMP));
    expect(await automerge(api, PATHS, { ...OPTIONS, dispatch: "renovate.yaml" })).toEqual({
      merged: true,
      refusals: [],
      dispatched: "renovate.yaml"
    });
    const posts = requests.filter((r) => r.method === "POST");
    expect(posts.map((r) => r.url.replace(/.*\/repos\/o\/r/, ""))).toEqual([
      "/pulls/7/merge",
      "/actions/workflows/renovate.yaml/dispatches"
    ]);
    expect(posts[1].body).toEqual({ ref: "main" });
  });

  test("--dispatch: not merged, Renovate not run", async () => {
    const { api, requests } = fakeGitea(routes([{ filename: "cdk8s-dist/prod/a.yaml" }]));
    const result = await automerge(api, PATHS, { ...OPTIONS, dispatch: "renovate.yaml" });
    expect(result.merged).toBe(false);
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });

  test("--dispatch failing: the error says the PR is merged", async () => {
    const answered = routes(RULES_BUMP);
    delete answered["POST /actions/workflows/renovate.yaml/dispatches"];
    const { api } = fakeGitea(answered);
    await expect(automerge(api, PATHS, { ...OPTIONS, dispatch: "renovate.yaml" })).rejects.toThrow(
      "PR #7 merged, but running renovate.yaml failed: POST /actions/workflows/renovate.yaml/dispatches: HTTP 404"
    );
  });

  test("--dry-run: nothing merged", async () => {
    const { api, requests } = fakeGitea(routes(RULES_BUMP));
    expect(await automerge(api, PATHS, { ...OPTIONS, dryRun: true })).toEqual({
      merged: false,
      refusals: []
    });
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });

  test("a merge refused by Gitea fails with its message", async () => {
    const answered = routes(RULES_BUMP);
    delete answered["POST /pulls/7/merge"];
    const { api } = fakeGitea(answered);
    await expect(automerge(api, PATHS, OPTIONS)).rejects.toThrow(
      "POST /pulls/7/merge: HTTP 404: not found"
    );
  });
});

// A fake GitHub API: the routes it answers (a number: that HTTP status), the requests it got
function fakeGitHub(routes: Record<string, unknown>) {
  const requests: {
    method: string;
    route: string;
    body?: unknown;
    headers: Record<string, string>;
  }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const route = url.replace("https://api.github.com/repos/o/r", "");
    requests.push({
      method: init.method ?? "GET",
      route,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      headers: init.headers as Record<string, string>
    });
    const answer = routes[`${init.method} ${route}`];
    if (answer === undefined) {
      return new Response("Not Found", { status: 404 });
    }
    if (typeof answer === "number") {
      return new Response("error", { status: answer });
    }
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
  return { api: new GitHubApi("https://api.github.com", "o/r", "t0k", fetchFn), requests };
}

const BRANCH = "/git/refs/heads/renovate%2Fvictoriametrics-operator-0.x";

function githubRoutes(files: unknown[]): Record<string, unknown> {
  return {
    "GET /pulls/7": PR,
    "GET /pulls/7/commits?page=1&per_page=100": [
      { commit: { author: { email: "renovate@example.com" } } }
    ],
    "GET /pulls/7/commits?page=2&per_page=100": [],
    "GET /pulls/7/files?page=1&per_page=100": files,
    "GET /pulls/7/files?page=2&per_page=100": [],
    "PUT /pulls/7/merge": { merged: true },
    [`DELETE ${BRANCH}`]: {},
    "POST /actions/workflows/renovate.yaml/dispatches": {}
  };
}

describe("automerge on GitHub", () => {
  test("merges at the commit the CI checked, deletes the branch, runs Renovate", async () => {
    const { api, requests } = fakeGitHub(githubRoutes(RULES_BUMP));
    expect(await automerge(api, PATHS, { ...OPTIONS, dispatch: "renovate.yaml" })).toEqual({
      merged: true,
      refusals: [],
      dispatched: "renovate.yaml"
    });
    const writes = requests.filter((r) => r.method !== "GET");
    expect(writes.map((r) => [r.method, r.route, r.body])).toEqual([
      ["PUT", "/pulls/7/merge", { sha: SHA, merge_method: "merge" }],
      ["DELETE", BRANCH, undefined],
      ["POST", "/actions/workflows/renovate.yaml/dispatches", { ref: "main" }]
    ]);
    for (const { headers } of requests) {
      expect(headers).toMatchObject({
        Authorization: "Bearer t0k",
        Accept: "application/vnd.github+json",
        "User-Agent": "cdk8s-gitops-automerge"
      });
    }
  });

  test("the same rules: a change of cdk8s-dist is not merged", async () => {
    const { api, requests } = fakeGitHub(
      githubRoutes([...RULES_BUMP, { filename: "cdk8s-dist/prod/a.yaml" }])
    );
    expect((await automerge(api, PATHS, OPTIONS)).refusals).toEqual([
      "it changes cdk8s-dist (1 file)"
    ]);
    expect(requests.every((r) => r.method === "GET")).toBe(true);
  });

  test("the branch already deleted by the repository: merged", async () => {
    const { api } = fakeGitHub({ ...githubRoutes(RULES_BUMP), [`DELETE ${BRANCH}`]: 422 });
    expect((await automerge(api, PATHS, OPTIONS)).merged).toBe(true);
  });

  test("a merge refused (the head moved: 409) or a deletion failing: an error", async () => {
    const moved = fakeGitHub({ ...githubRoutes(RULES_BUMP), "PUT /pulls/7/merge": 409 });
    await expect(automerge(moved.api, PATHS, OPTIONS)).rejects.toThrow(
      "PUT /pulls/7/merge: HTTP 409"
    );
    const failing = fakeGitHub({ ...githubRoutes(RULES_BUMP), [`DELETE ${BRANCH}`]: 500 });
    await expect(automerge(failing.api, PATHS, OPTIONS)).rejects.toThrow("HTTP 500");
  });

  test("forgeApi: the API of the platform", () => {
    expect(forgeApi("github", "u", "o/r", "t")).toBeInstanceOf(GitHubApi);
    expect(forgeApi("gitea", "u", "o/r", "t")).toBeInstanceOf(GiteaApi);
  });
});

// The command runs with a token that can merge, in the job of a PR whose packages are not
// reviewed: it must load no package (automerge-cli.ts)
test("cdk8s-gitops-automerge imports only node and its own modules", () => {
  const allowed = new Set(["child_process", "path", "fs", "./automerge", "./config"]);
  for (const file of ["automerge-cli.ts", "automerge.ts", "config.ts"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "src", file), "utf8");
    const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    expect(imports.filter((i) => !allowed.has(i))).toEqual([]);
  }
});

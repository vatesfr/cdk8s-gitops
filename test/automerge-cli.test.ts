import { main, parseAutomergeArgs, USAGE } from "../src/automerge-cli";

const ARGS = [
  ...["--api-url", "https://git.example.com/api/v1", "--repository", "org/repo"],
  ...["--pr", "7", "--sha", "abc", "--author-email", "bot@example.com"]
];

let log: jest.SpyInstance;
let error: jest.SpyInstance;
beforeEach(() => {
  log = jest.spyOn(console, "log").mockImplementation(() => {});
  error = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test("the arguments, with their defaults", () => {
  expect(parseAutomergeArgs(ARGS)).toEqual({
    apiUrl: "https://git.example.com/api/v1",
    repository: "org/repo",
    platform: "gitea",
    pr: 7,
    sha: "abc",
    author: "renovate-bot",
    authorEmail: "bot@example.com",
    branchPrefix: "renovate/",
    style: "merge",
    dispatch: undefined,
    dryRun: false
  });
  expect(
    parseAutomergeArgs([
      ...ARGS,
      "--platform",
      "github",
      "--dispatch",
      "renovate.yaml",
      "--dry-run"
    ])
  ).toMatchObject({ platform: "github", dispatch: "renovate.yaml", dryRun: true });
});

test.each([
  [["--dryrun", ...ARGS], "Unknown option '--dryrun'"],
  [[...ARGS, "--dispatch"], "Option '--dispatch <value>' argument missing"],
  [[...ARGS, "extra"], "Unexpected argument 'extra'"],
  [ARGS.slice(2), "missing --api-url"],
  [[], "missing --api-url, --repository, --pr, --sha, --author-email"],
  [[...ARGS, "--pr", "x"], "--pr x: the number of a pull request"]
])("%j: a usage error, exit 2", async (argv, message) => {
  expect(parseAutomergeArgs(argv)).toEqual({ usage: expect.stringContaining(message) });
  expect(await main(argv)).toBe(2);
  expect(error.mock.calls[0][0]).toMatch(/^ERROR: /);
  expect(error).toHaveBeenLastCalledWith(USAGE);
  expect(log).not.toHaveBeenCalled();
});

test("--help: the usage on stdout, exit 0", async () => {
  expect(await main(["--help"])).toBe(0);
  expect(log).toHaveBeenCalledWith(USAGE);
  expect(error).not.toHaveBeenCalled();
});

test("no token: exit 1", async () => {
  const token = process.env.AUTOMERGE_TOKEN;
  delete process.env.AUTOMERGE_TOKEN;
  try {
    expect(await main(ARGS)).toBe(1);
    expect(error).toHaveBeenCalledWith("ERROR: AUTOMERGE_TOKEN is not set");
  } finally {
    if (token !== undefined) {
      process.env.AUTOMERGE_TOKEN = token;
    }
  }
});

test.each([
  [["--platform", "gitlab"], "ERROR: --platform gitlab: gitea or github"],
  [
    ["--style", "octopus"],
    "ERROR: --style octopus: merge, squash, rebase, rebase-merge, fast-forward-only"
  ]
])("%j: exit 1, before any request", async (option, message) => {
  const token = process.env.AUTOMERGE_TOKEN;
  process.env.AUTOMERGE_TOKEN = "token";
  try {
    expect(await main([...ARGS, ...option])).toBe(1);
    expect(error).toHaveBeenCalledWith(message);
  } finally {
    if (token === undefined) {
      delete process.env.AUTOMERGE_TOKEN;
    } else {
      process.env.AUTOMERGE_TOKEN = token;
    }
  }
});

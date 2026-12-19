import { ciSummary, resolveCiSteps, runCi } from "../src/ci";
import { DEFAULT_CONFIG } from "../src/config";

test("resolveCiSteps: the commands of cdk8s-gitops and the ones of the project", () => {
  expect(resolveCiSteps(["check-secrets", { name: "test", run: "npm test" }])).toEqual([
    { name: "check-secrets", cdk8sGitops: ["secrets", "check"] },
    { name: "test", run: "npm test" }
  ]);
  expect(() => resolveCiSteps(["check-everything"])).toThrow('unknown command "check-everything"');
  expect(() => resolveCiSteps(["kubeconform", { name: "kubeconform", run: "true" }])).toThrow(
    'step "kubeconform" twice'
  );
});

describe("runCi", () => {
  const config = {
    ...DEFAULT_CONFIG,
    ciSteps: [{ name: "lint", run: "npm run lint" }, "check-vendor", "check-images"]
  };
  // the output outside Actions by default, even when the tests run in a CI (which sets it)
  const actions = process.env.GITHUB_ACTIONS;
  let log: jest.SpyInstance;
  beforeEach(() => {
    delete process.env.GITHUB_ACTIONS;
    log = jest.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    log.mockRestore();
    if (actions === undefined) {
      delete process.env.GITHUB_ACTIONS;
    } else {
      process.env.GITHUB_ACTIONS = actions;
    }
  });

  test("every step, in order, even after a failure", () => {
    const ran: string[] = [];
    const result = runCi(config, {
      run: (step) => {
        ran.push(step.name);
        return step.name === "lint" ? 1 : 0;
      }
    });
    expect(ran).toEqual(["lint", "check-vendor", "check-images"]);
    expect(result).toEqual({
      passed: ["check-vendor", "check-images"],
      failed: ["lint"],
      skipped: []
    });
    expect(ciSummary(result)).toEqual({
      ok: false,
      message: "ERROR: CI failed: lint (2 passed)"
    });
    expect(log).toHaveBeenCalledWith("\n=== check-vendor: cdk8s-gitops check-vendor");
  });

  test("--skip: a step of the list only", () => {
    const result = runCi(config, { skip: ["check-images"], run: () => 0 });
    expect(ciSummary(result)).toEqual({
      ok: true,
      message: "CI OK: 2 steps, skipped: check-images"
    });
    expect(() => runCi(config, { skip: ["images"], run: () => 0 })).toThrow(
      "--skip: no step images"
    );
  });

  test("in GitHub or Gitea Actions: a group of the log per step", () => {
    process.env.GITHUB_ACTIONS = "true";
    runCi(config, { skip: ["lint", "check-images"], run: () => 0 });
    expect(log.mock.calls).toEqual([["::group::check-vendor"], ["::endgroup::"]]);
  });

  test("a real run: the exit code of the shell command", () => {
    const shell = {
      ...DEFAULT_CONFIG,
      ciSteps: [
        { name: "ok", run: "true" },
        { name: "ko", run: "exit 3" }
      ]
    };
    expect(runCi(shell)).toEqual({ passed: ["ok"], failed: ["ko"], skipped: [] });
  });
});

test("the default steps are known", () => {
  expect(resolveCiSteps(DEFAULT_CONFIG.ciSteps).map((s) => s.name)).toEqual([
    "check-format",
    "lint",
    "test",
    "check-vendor",
    "check-versions",
    "check-synth",
    "kubeconform",
    "check-images",
    "check-secrets",
    "check-namespaces"
  ]);
});

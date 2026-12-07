import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { checkSynth, kubeconformArgs, safeSynth } from "../src/checks";
import { DEFAULT_CONFIG } from "../src/config";

test("kubeconform: the Kubernetes version of charts.yaml, the CRDs-catalog, distDir", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checks-test-"));
  fs.writeFileSync(path.join(dir, "charts.yaml"), "k8sApiVersion: v1.37.0\n");
  const args = kubeconformArgs({ ...DEFAULT_CONFIG, chartsFile: path.join(dir, "charts.yaml") });
  expect(
    args.slice(args.indexOf("-kubernetes-version"), args.indexOf("-kubernetes-version") + 2)
  ).toEqual(["-kubernetes-version", "1.37.0"]);
  expect(args.join(" ")).toContain("datreeio/CRDs-catalog");
  expect(args[args.length - 1]).toBe(DEFAULT_CONFIG.distDir);
});

describe("safeSynth", () => {
  // A repo with the project in proj/ and its manifests in dist/ (distDir ../dist), committed
  // but for dist/dev/ (ignored: an environment without a cluster yet)
  function repo(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "safe-synth-test-"));
    const files: Record<string, string> = {
      ".gitignore": "dist/dev/\n",
      "proj/package.json": "{}\n",
      "dist/prod/a/x.yaml": "a\n",
      "dist/prod/b/y.yaml": "b\n",
      "dist/dev/a/x.yaml": "dev\n"
    };
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), content);
    }
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
    git("init", "-q");
    git("add", ".");
    git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "init");
    return dir;
  }
  const config = { ...DEFAULT_CONFIG, distDir: "../dist" };
  // like cdk8s synth: empties its output, then the first app only (b is gone), and a new file
  const partial = [
    "rm -rf ../dist/prod",
    "mkdir -p ../dist/prod/a",
    "echo new > ../dist/prod/a/x.yaml",
    "echo n > ../dist/prod/a/n.yaml"
  ].join(" && ");
  const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), "utf8");

  beforeEach(() => jest.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  test("a failed synth: distDir restored from git, its exit code returned", () => {
    const dir = repo();
    const proj = path.join(dir, "proj");
    expect(safeSynth(config, ["sh", "-c", `${partial} && exit 3`], proj)).toBe(3);
    expect(read(dir, "dist/prod/a/x.yaml")).toBe("a\n");
    expect(read(dir, "dist/prod/b/y.yaml")).toBe("b\n");
    expect(fs.existsSync(path.join(dir, "dist/prod/a/n.yaml"))).toBe(false);
    // the ignored files are left as they are
    expect(read(dir, "dist/dev/a/x.yaml")).toBe("dev\n");
  });

  test("a synth that succeeds: its output is kept", () => {
    const dir = repo();
    const proj = path.join(dir, "proj");
    expect(safeSynth(config, ["sh", "-c", partial], proj)).toBe(0);
    expect(read(dir, "dist/prod/a/x.yaml")).toBe("new\n");
    expect(fs.existsSync(path.join(dir, "dist/prod/b"))).toBe(false);
  });
});

describe("checkSynth", () => {
  // A repository with its manifests in dist/ (distDir ../dist), and a synth writing `content`
  function repo(commit: boolean): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-synth-test-"));
    fs.mkdirSync(path.join(dir, "proj"));
    fs.mkdirSync(path.join(dir, "dist/prod"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist/prod/a.yaml"), "a\n");
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
    git("init", "-q");
    git("add", ".");
    if (commit) {
      git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "init");
    }
    return dir;
  }
  const synth = (content: string) => ({
    ...DEFAULT_CONFIG,
    distDir: "../dist",
    synthCommand: `mkdir -p ../dist/prod && printf '${content}' > ../dist/prod/a.yaml`
  });

  test("the committed manifests: up to date, or the changed files", () => {
    const proj = path.join(repo(true), "proj");
    expect(checkSynth(synth("a\\n"), proj)).toEqual([]);
    expect(checkSynth(synth("b\\n"), proj)).toEqual([" M dist/prod/a.yaml"]);
  });

  // a new repository before its first commit, as init prints: synth, git add, ci, commit
  test("the staged manifests count", () => {
    const proj = path.join(repo(false), "proj");
    expect(checkSynth(synth("a\\n"), proj)).toEqual([]);
    expect(checkSynth(synth("b\\n"), proj)).toEqual(["AM dist/prod/a.yaml"]);
  });
});

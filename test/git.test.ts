import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { withTempDir } from "../src/files";
import { git, gitLine, nulSeparated, repositoryRoot } from "../src/git";

test("repositoryRoot, gitLine, nulSeparated: from a subdirectory of a repository", () => {
  withTempDir("git-test-", (dir) => {
    execFileSync("git", ["init", "-q", dir]);
    const sub = path.join(dir, "cdk8s");
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, "a b.txt"), "");
    fs.writeFileSync(path.join(dir, "c.txt"), "");
    git(["add", "-A"], { cwd: dir });

    expect(repositoryRoot(sub)).toBe(fs.realpathSync(dir));
    expect(gitLine(["rev-parse", "--show-prefix"], { cwd: sub })).toBe("cdk8s/");
    expect(nulSeparated(git(["ls-files", "-z"], { cwd: dir }))).toEqual(["c.txt", "cdk8s/a b.txt"]);
  });
});

test("git: throws when git fails, quiet keeps its stderr in the error", () => {
  withTempDir("git-test-", (dir) => {
    execFileSync("git", ["init", "-q", dir]);
    let error: unknown;
    try {
      git(["show", ":missing"], { cwd: dir, quiet: true });
    } catch (err) {
      error = err;
    }
    expect(String((error as { stderr: Buffer }).stderr)).toContain("missing");
  });
});

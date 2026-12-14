import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

// Helpers of the tests (not a test itself: testMatch is *.test.ts).

const perTest: string[] = [];
const perFile: string[] = [];
const remove = (dirs: string[]): void => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
afterEach(() => remove(perTest));
afterAll(() => remove(perFile));

// A new temporary directory, deleted after the test that created it (in the test or its
// beforeEach), else after the tests of the file (at the top of the file, in a beforeAll)
export function tmpDir(prefix = "test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  (expect.getState().currentTestName === undefined ? perFile : perTest).push(dir);
  return dir;
}

// Writes `content` to `file`, its directory created
export function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// Writes each file of `files` (relative to `dir`: path -> content; undefined: not written)
export function writeFiles(dir: string, files: Record<string, string | undefined>): void {
  for (const [file, content] of Object.entries(files)) {
    if (content !== undefined) {
      writeFile(path.join(dir, file), content);
    }
  }
}

// git in `dir` (its output, trimmed), as a test user and without the hooks of the developer
export function gitIn(dir: string): (...args: string[]) => string {
  return (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "core.hooksPath=/dev/null",
        ...args
      ],
      { cwd: dir, encoding: "utf8", stdio: "pipe" }
    ).trim();
}

import { execFileSync } from "child_process";

// git, for the tooling: its output as is (NUL-separated with -z, see nulSeparated).

// `git ls-files`, `git show` of a large file: more than the 1 MiB of execFileSync
const MAX_BUFFER = 256 * 1024 * 1024;

export interface GitOptions {
  // the working directory (default: the current one)
  readonly cwd?: string;
  // stderr not shown, kept in the error: a failure that is expected (a file not staged)
  readonly quiet?: boolean;
}

// The output of `git <args>`; throws if git fails
export function git(args: readonly string[], options: GitOptions = {}): Buffer {
  return execFileSync("git", args, {
    cwd: options.cwd,
    maxBuffer: MAX_BUFFER,
    ...(options.quiet ? { stdio: ["ignore", "pipe", "pipe"] } : {})
  });
}

// The output of `git <args>`, a single line: trimmed
export function gitLine(args: readonly string[], options: GitOptions = {}): string {
  return git(args, options).toString().trim();
}

// The root of the git repository of `cwd`
export function repositoryRoot(cwd?: string): string {
  return gitLine(["rev-parse", "--show-toplevel"], { cwd });
}

// The entries of an output of git with -z
export function nulSeparated(out: Buffer): string[] {
  return out
    .toString()
    .split("\0")
    .filter((f) => f);
}

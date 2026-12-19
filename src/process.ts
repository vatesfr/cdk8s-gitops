import { execFileSync, spawn, spawnSync } from "child_process";

// The external commands of the tooling (git, sops, helm, kubeconform, age-keygen, prettier, the
// commands of a project): every child process of src/ starts here. Not automerge-cli.ts, kept to
// the modules of node (it holds the token), nor cilium-preflight.ts, of the runtime, which takes
// its runner as a parameter.

// `git ls-files`, `helm template` of a large chart: more than the 1 MiB of node
const MAX_BUFFER = 256 * 1024 * 1024;

// What becomes of an output stream: shown as the command writes it, kept (in the result, or in
// the error thrown), or dropped
export type Stream = "inherit" | "pipe" | "ignore";

export interface ProcessOptions {
  // the working directory (default: the current one)
  readonly cwd?: string;
  // written to its stdin
  readonly input?: string | Buffer;
  // without `input`: inherit, the terminal of the user (a command of the project), else closed
  readonly stdin?: "inherit" | "ignore";
  // default: pipe (runProcess, runShell), and processOutput keeps it
  readonly stdout?: Stream;
  // default: inherit, the errors of the command shown
  readonly stderr?: Stream;
}

export interface ProcessResult {
  // its exit code, null when it could not start or was killed
  readonly status: number | null;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  // it could not start (not installed)
  readonly error?: Error;
}

// the environment of `process` named: in Jest, the one of the test (a copy), which the default
// (the environment of node) is not
const spawnOptions = (options: ProcessOptions) => ({
  cwd: options.cwd,
  input: options.input,
  env: process.env,
  maxBuffer: MAX_BUFFER,
  stdio: [
    options.input === undefined ? (options.stdin ?? "ignore") : "pipe",
    options.stdout ?? "pipe",
    options.stderr ?? "inherit"
  ] as [Stream, Stream, Stream]
});

const result = (r: ReturnType<typeof spawnSync>): ProcessResult => ({
  status: r.status,
  stdout: (r.stdout as Buffer | null) ?? Buffer.alloc(0),
  stderr: (r.stderr as Buffer | null) ?? Buffer.alloc(0),
  error: r.error
});

// Runs `command` with `args`, no shell: its result, whatever its exit code
export function runProcess(
  command: string,
  args: readonly string[],
  options: ProcessOptions = {}
): ProcessResult {
  return result(spawnSync(command, args, spawnOptions(options)));
}

// Runs a command line of the project (synthCommand, buildCommand, a step of the CI) through a
// shell: its result, whatever its exit code
export function runShell(commandLine: string, options: ProcessOptions = {}): ProcessResult {
  return result(spawnSync(commandLine, { ...spawnOptions(options), shell: true }));
}

// The stdout of `command`; throws if it fails, with its stderr (if piped) in `stderr` of the
// error, as execFileSync does
export function processOutput(
  command: string,
  args: readonly string[],
  options: ProcessOptions = {}
): Buffer {
  const { stdio, ...rest } = spawnOptions(options);
  return execFileSync(command, args, { ...rest, stdio: [stdio[0], "pipe", stdio[2]] });
}

// Runs `command` with `args` without blocking (downloads in parallel): its stdout and stderr,
// mixed; rejects with them if it fails
export function runProcessAsync(command: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    const chunks: Buffer[] = [];
    proc.stdout?.on("data", (d) => chunks.push(d));
    proc.stderr?.on("data", (d) => chunks.push(d));
    proc.on("error", reject);
    proc.on("close", (code) => {
      const out = Buffer.concat(chunks).toString();
      if (code !== 0) {
        reject(new Error(out));
      } else {
        resolve(out);
      }
    });
  });
}

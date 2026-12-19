import { processOutput, runProcess, runProcessAsync, runShell } from "../src/process";

// node itself: a command every machine of the tests has
const node = process.execPath;

test("runProcess: its exit code and its output, whatever the code", () => {
  const ok = runProcess(node, ["-e", "process.stdout.write('out')"]);
  expect(ok.status).toBe(0);
  expect(ok.stdout.toString()).toBe("out");
  const failed = runProcess(node, ["-e", "process.stderr.write('err'); process.exit(3)"], {
    stderr: "pipe"
  });
  expect(failed.status).toBe(3);
  expect(failed.stderr.toString()).toBe("err");
  expect(runProcess("no-such-command-cdk8s-gitops", []).error).toBeDefined();
});

test("runShell: a command line of the project, through a shell", () => {
  expect(runShell("echo a && echo b").stdout.toString()).toBe("a\nb\n");
});

test("processOutput: its stdout, its input; a failure throws with its stderr", () => {
  const echo = "process.stdin.pipe(process.stdout)";
  expect(processOutput(node, ["-e", echo], { input: "in" }).toString()).toBe("in");
  expect(() =>
    processOutput(node, ["-e", "process.stderr.write('err'); process.exit(1)"], { stderr: "pipe" })
  ).toThrow(expect.objectContaining({ stderr: Buffer.from("err") }));
});

test("runProcessAsync: its output, rejected with it on a failure", async () => {
  await expect(runProcessAsync(node, ["-e", "console.log('a')"])).resolves.toBe("a\n");
  await expect(
    runProcessAsync(node, ["-e", "console.error('bad'); process.exit(1)"])
  ).rejects.toThrow("bad");
});

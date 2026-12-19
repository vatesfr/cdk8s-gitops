import { runCi } from "../src/ci";
import { COMMANDS, main, USAGE } from "../src/cli";
import { DEFAULT_CONFIG } from "../src/config";
import { init } from "../src/init";
import { newApp } from "../src/new-app";
import { newSecret } from "../src/new-secret";
import { vendor } from "../src/vendor";

// The commands do nothing: main parses the arguments and calls them, on the default project
jest.mock("../src/config", () => {
  const actual = jest.requireActual("../src/config");
  return { ...actual, loadConfig: jest.fn(() => actual.DEFAULT_CONFIG) };
});
jest.mock("../src/ci", () => ({
  ...jest.requireActual("../src/ci"),
  runCi: jest.fn(() => ({ passed: ["lint"], failed: [], skipped: [] }))
}));
jest.mock("../src/init", () => ({ ...jest.requireActual("../src/init"), init: jest.fn(() => []) }));
jest.mock("../src/new-app", () => ({ newApp: jest.fn() }));
jest.mock("../src/new-secret", () => ({
  ...jest.requireActual("../src/new-secret"),
  newSecret: jest.fn()
}));
jest.mock("../src/vendor", () => ({ ...jest.requireActual("../src/vendor"), vendor: jest.fn() }));

let log: jest.SpyInstance;
let error: jest.SpyInstance;
beforeEach(() => {
  log = jest.spyOn(console, "log").mockImplementation(() => {});
  error = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});
const stderr = () => error.mock.calls.map((c) => c[0]).join("\n");

test.each([[[]], [["help"]], [["--help"]]])("%j: the usage on stdout, exit 0", async (argv) => {
  expect(await main(argv)).toBe(0);
  expect(log).toHaveBeenCalledWith(USAGE);
  expect(error).not.toHaveBeenCalled();
});

test.each([
  [["deploy"], 'unknown command "deploy"'],
  [
    ["secrets"],
    "secrets: missing command (new, encrypt, decrypt, remove, list, check, reencrypt, age)"
  ],
  [["secrets", "show"], 'secrets: unknown command "show"'],
  [["secrets", "age"], "secrets age: missing command (list, add, remove, rename)"],
  [["secrets", "age", "show"], 'secrets age: unknown command "show"'],
  [["secrets", "age", "add"], "missing argument"],
  [["secrets", "age", "add", "a", "b", "c"], "<name>=<key>... or <name> <key>"],
  [["secrets", "age", "add", "a=age1x", "--replace"], "--replace: the key of a cluster only"],
  [["secrets", "age", "add", "--cluster", "prod", "a=age1x"], "--cluster <env> <key>"],
  [["secrets", "age", "rename", "a"], "missing argument"],
  [["vendor", "--frce"], 'unknown argument "--frce"'],
  [["secrets", "check", "--stagd"], 'unknown argument "--stagd"'],
  [["ci", "--skip"], "--skip: a value is needed"],
  [["upgrade", "--check=yes"], "--check takes no value"],
  [["new"], "missing argument"],
  [["new", "a", "b"], 'unexpected argument "b"'],
  [["secrets", "new", "tls", "a", "b"], 'unexpected argument "b"'],
  [["init", "--name"], "--name: a value is needed"]
])("%j: a usage error, exit 2", async (argv, message) => {
  expect(await main(argv)).toBe(2);
  expect(stderr()).toMatch(new RegExp(`^ERROR: ${message.replace(/[()]/g, "\\$&")}.*\n`));
  expect(log).not.toHaveBeenCalled();
  expect(vendor).not.toHaveBeenCalled();
});

test("the usage of the command after its usage error", async () => {
  expect(await main(["vendor", "--frce"])).toBe(2);
  expect(stderr()).toBe('ERROR: unknown argument "--frce"\nUsage: cdk8s-gitops vendor [--force]');
});

test("the arguments of a command, parsed", async () => {
  expect(await main(["vendor", "--force"])).toBe(0);
  expect(vendor).toHaveBeenCalledWith(DEFAULT_CONFIG, { force: true });

  expect(await main(["ci", "--skip", "a,b", "--skip", "c"])).toBe(0);
  expect(runCi).toHaveBeenCalledWith(DEFAULT_CONFIG, { skip: ["a", "b", "c"] });
  expect(log).toHaveBeenLastCalledWith("\nCI OK: 1 steps");

  expect(await main(["new", "x", "--chart", "y", "--resource"])).toBe(0);
  expect(newApp).toHaveBeenCalledWith(DEFAULT_CONFIG, { name: "x", chart: "y", resource: true });

  expect(await main(["secrets", "new", "docker-registry", "x"])).toBe(0);
  expect(newSecret).toHaveBeenLastCalledWith(DEFAULT_CONFIG, {
    name: "x",
    type: "docker-registry"
  });
  expect(await main(["secrets", "new", "x"])).toBe(0);
  expect(newSecret).toHaveBeenLastCalledWith(DEFAULT_CONFIG, { name: "x", type: undefined });

  const initArgs = ["--name", "x", "--git-url", "u", "--no-renovate", "--no-sops"];
  expect(await main(["init", ...initArgs, "--cluster", "a", "--cluster", "b"])).toBe(0);
  expect(init).toHaveBeenCalledWith(
    ".",
    expect.objectContaining({ name: "x", clusters: ["a", "b"], renovate: false, sops: false })
  );
  expect(error).not.toHaveBeenCalled();
});

test("a failed command: ERROR on stderr, exit 1", async () => {
  jest.mocked(newApp).mockImplementationOnce(() => {
    throw new Error("x exists");
  });
  expect(await main(["new", "x"])).toBe(1);
  expect(stderr()).toBe("ERROR: x exists");

  error.mockClear();
  jest.mocked(runCi).mockReturnValueOnce({ passed: [], failed: ["lint"], skipped: [] });
  expect(await main(["ci"])).toBe(1);
  expect(stderr()).toBe("\nERROR: CI failed: lint (0 passed)");

  // an invalid value: not a usage error
  error.mockClear();
  expect(await main(["init", "--git-url", "u", "--no-renovate", "--cluster", "Prod"])).toBe(1);
  expect(stderr()).toMatch(/^ERROR: invalid cluster "Prod"/);
});

test("the usage names every option of a command", () => {
  for (const command of COMMANDS) {
    for (const option of Object.keys(command.options ?? {})) {
      expect(`${command.args} ${command.help}`).toContain(`--${option}`);
    }
  }
});

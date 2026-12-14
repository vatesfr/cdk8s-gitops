import * as fs from "fs";
import { parse } from "yaml";
import {
  CILIUM_PREFLIGHT_OBJECTS,
  Kubectl,
  preflightObjects,
  runCiliumPreflight
} from "../src/cilium-preflight";

const IMAGE = "quay.io/cilium/cilium:v1.20.5";

// A render of the chart with CILIUM_PREFLIGHT_VALUES: the pre-flight objects, and an object of
// the running Cilium the chart renders whatever the values
const RENDER = [
  ...CILIUM_PREFLIGHT_OBJECTS.map((o) => {
    const [kind, name] = o.split("/");
    return {
      apiVersion: "v1",
      kind,
      metadata: { name, namespace: "kube-system" },
      spec: { template: { spec: { containers: [{ image: IMAGE }] } } }
    };
  }),
  { apiVersion: "gateway.networking.k8s.io/v1", kind: "GatewayClass", metadata: { name: "cilium" } }
];

describe("preflightObjects", () => {
  test("keeps only the pre-flight objects, never those of the running Cilium", () => {
    const kept = preflightObjects(RENDER);
    expect(kept.map((o) => `${o.kind}/${o.metadata?.name}`).sort()).toEqual(
      CILIUM_PREFLIGHT_OBJECTS
    );
  });

  // a new chart version may rename or add objects
  test("refuses a render with other pre-flight objects", () => {
    const extra = {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "cilium-pre-flight-new" }
    };
    expect(() => preflightObjects([...RENDER, extra])).toThrow(/unexpected pre-flight objects/);
    expect(() => preflightObjects(RENDER.slice(1))).toThrow(/unexpected pre-flight objects/);
  });
});

describe("runCiliumPreflight", () => {
  // A kubectl recording its calls: `ready` pods ready in the DaemonSets, `failing` the
  // commands (their first two arguments joined) that fail
  function fakeKubectl(ready: { cilium: string; preflight: string }, failing: string[] = []) {
    const calls: string[][] = [];
    let applied = "";
    const kubectl: Kubectl = {
      run: (args) => {
        calls.push(args);
        if (args[0] === "apply") {
          applied = fs.readFileSync(args[2], "utf8");
        }
        return !failing.some((f) => args.join(" ").includes(f));
      },
      output: (args) => {
        calls.push(args);
        if (args[0] === "config") return "admin@management";
        if (args.includes("jsonpath={.status.numberReady}")) {
          return args.includes("cilium") ? ready.cilium : ready.preflight;
        }
        return "quay.io/cilium/cilium:v1.20.2";
      }
    };
    return { kubectl, calls, applied: () => applied };
  }

  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  test("ok: applies the pre-flight objects only, waits, deletes them", async () => {
    const fake = fakeKubectl({ cilium: "3", preflight: "3" });
    expect(await runCiliumPreflight(RENDER, { kubectl: fake.kubectl, yes: true })).toBe("ok");
    const applied = fake
      .applied()
      .split("---\n")
      .map((d) => parse(d));
    expect(applied.map((o) => o.kind)).not.toContain("GatewayClass");
    expect(applied).toHaveLength(CILIUM_PREFLIGHT_OBJECTS.length);
    const commands = fake.calls.map((c) => c.join(" "));
    expect(commands).toContainEqual(
      expect.stringContaining("rollout status daemonset/cilium-pre-flight-check")
    );
    expect(commands[commands.length - 1]).toMatch(/^delete -f .*preflight\.yaml/);
  });

  // a node without the images: the upgrade would leave it without an agent
  test("failed: fewer pre-flight pods than Cilium pods, still deleted", async () => {
    const fake = fakeKubectl({ cilium: "3", preflight: "2" });
    expect(await runCiliumPreflight(RENDER, { kubectl: fake.kubectl, yes: true })).toBe("failed");
    const commands = fake.calls.map((c) => c.join(" "));
    expect(commands).toContainEqual(expect.stringContaining("-c cnp-validator"));
    expect(commands[commands.length - 1]).toMatch(/^delete -f/);
  });

  test("failed: a rollout that times out, still deleted", async () => {
    const fake = fakeKubectl({ cilium: "3", preflight: "3" }, ["deployment/cilium-pre-flight"]);
    expect(await runCiliumPreflight(RENDER, { kubectl: fake.kubectl, yes: true })).toBe("failed");
    expect(fake.calls[fake.calls.length - 1][0]).toBe("delete");
  });

  test("cancelled: nothing deployed without a confirmation", async () => {
    const fake = fakeKubectl({ cilium: "3", preflight: "3" });
    const confirm = jest.fn(async () => false);
    expect(await runCiliumPreflight(RENDER, { kubectl: fake.kubectl, confirm })).toBe("cancelled");
    expect(confirm).toHaveBeenCalled();
    expect(fake.calls.map((c) => c[0])).not.toContain("apply");
  });
});

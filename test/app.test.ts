import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { App, ApiObject } from "cdk8s";
import { Chart, CustomApp, moveCrds, splitCollidingFiles, toYamlString } from "../src/app";
import { tmpDir } from "./helpers";

function generateName(name: string | undefined, kind = "Deployment"): string {
  const chart = new Chart(new App(), "chart");
  const apiObject = new ApiObject(chart, "obj", {
    apiVersion: "v1",
    kind,
    metadata: name ? { name } : undefined
  });
  return chart.generateObjectName(apiObject);
}

describe("Chart.generateObjectName", () => {
  test("lowercases and removes invalid characters", () => {
    expect(generateName("My_Deployment!")).toBe("mydeployment");
  });

  test("strips the <kind>- prefix", () => {
    expect(generateName("deployment-my-app")).toBe("my-app");
  });

  test("only strips the prefix when it is an exact match", () => {
    expect(generateName("deploymentmy-app")).toBe("deploymentmy-app");
  });

  test("falls back to node.id when metadata.name is missing", () => {
    expect(generateName(undefined)).toBe("obj");
  });

  test("limits the name to 63 characters", () => {
    expect(generateName("a".repeat(100))).toHaveLength(63);
  });
});

describe("toYamlString", () => {
  test("converts a plain object to a YAML string", () => {
    expect(toYamlString({ apiVersion: "v1alpha1", kind: "KubeProxyConfig", enabled: false })).toBe(
      "apiVersion: v1alpha1\nkind: KubeProxyConfig\nenabled: false\n"
    );
  });

  test("keeps special keys such as $patch unquoted", () => {
    expect(toYamlString({ kind: "KubeFlannelCNIConfig", $patch: "delete" })).toBe(
      "kind: KubeFlannelCNIConfig\n$patch: delete\n"
    );
  });
});

describe("moveCrds", () => {
  let dir: string;

  beforeEach(() => {
    dir = tmpDir("crds-test-");
  });

  afterEach(() => fs.rmSync(`${dir}-crds`, { recursive: true, force: true }));

  test("moves the CRDs to <outdir>-crds", () => {
    fs.writeFileSync(path.join(dir, "CustomResourceDefinition.foo.k8s.yaml"), "crd");
    fs.writeFileSync(path.join(dir, "Deployment.bar.k8s.yaml"), "dep");

    moveCrds(dir);

    expect(fs.readdirSync(`${dir}-crds`)).toEqual(["CustomResourceDefinition.foo.k8s.yaml"]);
    expect(fs.readdirSync(dir)).toEqual(["Deployment.bar.k8s.yaml"]);
  });

  test("does nothing when there are no CRDs, or only CRDs", () => {
    fs.writeFileSync(path.join(dir, "CustomResourceDefinition.foo.k8s.yaml"), "crd");
    moveCrds(dir);
    expect(fs.existsSync(`${dir}-crds`)).toBe(false);
  });

  test("no directory: nothing; a file where it should be: an error, not hidden", () => {
    expect(() => moveCrds(path.join(dir, "none"))).not.toThrow();
    fs.writeFileSync(path.join(dir, "file"), "");
    expect(() => moveCrds(path.join(dir, "file"))).toThrow(/ENOTDIR/);
  });
});

describe("splitCollidingFiles", () => {
  test("same kind and name in two namespaces: one file each, with the namespace", () => {
    const dir = tmpDir("split-test-");
    const secret = (namespace: string) => ({
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "pull", namespace }
    });
    fs.writeFileSync(path.join(dir, "Secret.pull.k8s.yaml"), "overwritten");

    splitCollidingFiles(dir, [secret("a"), secret("b")]);

    expect(fs.readdirSync(dir).sort()).toEqual([
      "Secret.a.pull.k8s.yaml",
      "Secret.b.pull.k8s.yaml"
    ]);
  });

  test("twice the same object in a namespace fails", () => {
    const obj = { apiVersion: "v1", kind: "Secret", metadata: { name: "pull", namespace: "a" } };
    expect(() => splitCollidingFiles(os.tmpdir(), [obj, obj])).toThrow(/Duplicate Secret.pull/);
  });
});

describe("CustomApp", () => {
  const DIGEST = `sha256:${"a".repeat(64)}`;

  test("the lock of its projectDir, from any working directory", () => {
    const dir = tmpDir("custom-app-test-");
    fs.writeFileSync(path.join(dir, "images.lock.yaml"), `images:\n  nginx:1.29: "${DIGEST}"\n`);
    expect(new CustomApp({ projectDir: dir, outdir: dir }).imageLock).toEqual({
      "nginx:1.29": DIGEST
    });
    expect(new CustomApp({ projectDir: dir, outdir: dir, imageLock: null }).imageLock).toBe(
      undefined
    );
  });

  test("its imagesLockFile, relative to projectDir", () => {
    const dir = tmpDir("custom-app-test-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ "cdk8s-gitops": { imagesLockFile: "locks/images.yaml" } })
    );
    fs.mkdirSync(path.join(dir, "locks"));
    fs.writeFileSync(path.join(dir, "locks", "images.yaml"), `images:\n  a:1: "${DIGEST}"\n`);
    expect(new CustomApp({ projectDir: dir, outdir: dir }).imageLock).toEqual({ "a:1": DIGEST });
  });
});

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { App, ApiObject, JsonPatch, Testing } from "cdk8s";
import {
  Chart,
  CustomApp,
  DeepPartial,
  Helm,
  applyChartNamespace,
  helmObject,
  moveCrds,
  splitCollidingFiles,
  toYamlString
} from "../src/wrapper";

const CHART = path.resolve(__dirname, "fixtures/chart");

function generateName(name: string | undefined, kind = "Deployment"): string {
  const chart = new Chart(new App(), "chart");
  const apiObject = new ApiObject(chart, "obj", {
    apiVersion: "v1",
    kind,
    metadata: name ? { name } : undefined
  });
  return chart.generateObjectName(apiObject);
}

// type-checked by ts-jest: a key at any level can be left out, a wrong one cannot be set
describe("DeepPartial", () => {
  interface Values {
    image: { repository: string; tag: string };
    args: string[];
    // optional, with required subkeys (values.schema.json: required keys with a default)
    autoscaling?: { enabled: boolean; maxReplicas: number; scaleDown: { podsPerPeriod: number } };
  }

  test("every key is optional, at every level", () => {
    const values: DeepPartial<Values> = { image: { tag: "v1" } };
    // @ts-expect-error not a key of the values
    const typo: DeepPartial<Values> = { image: { tga: "v1" } };
    expect([values, typo]).toHaveLength(2);
  });

  test("under an optional key too", () => {
    const values: DeepPartial<Values> = { autoscaling: { scaleDown: {} } };
    // @ts-expect-error not a key of the values
    const typo: DeepPartial<Values> = { autoscaling: { maxReplica: 4 } };
    // @ts-expect-error a number
    const type: DeepPartial<Values> = { autoscaling: { maxReplicas: "4" } };
    expect([values, typo, type]).toHaveLength(3);
  });
});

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
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "crds-test-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(`${dir}-crds`, { recursive: true, force: true });
  });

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
});

describe("splitCollidingFiles", () => {
  test("same kind and name in two namespaces: one file each, with the namespace", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "split-test-"));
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
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("twice the same object in a namespace fails", () => {
    const obj = { kind: "Secret", metadata: { name: "pull", namespace: "a" } };
    expect(() => splitCollidingFiles(os.tmpdir(), [obj, obj])).toThrow(/Duplicate Secret.pull/);
  });
});

// The Helm wrapper reads charts.yaml (k8sApiVersion) from the project directory
describe("Helm", () => {
  const cwd = process.cwd();
  beforeAll(() => process.chdir(path.resolve(__dirname, "fixtures/project")));
  afterAll(() => process.chdir(cwd));

  function render() {
    const chart = new Chart(Testing.app(), "chart");
    const helm = new Helm(chart, "demo", { chart: CHART, namespace: "demo" });
    return { chart, helm };
  }

  test("renders the APIs gated on the capabilities of the cluster (HELM_API_VERSIONS)", () => {
    const { chart } = render();
    // and not the Pod of `helm test` (templates/tests/): --skip-tests
    expect(
      Testing.synth(chart)
        .map((o) => o.kind)
        .sort()
    ).toEqual(["Deployment", "PodDisruptionBudget", "ServiceAccount"]);
  });

  test("the same output at every synth (no test Pod named at random)", () => {
    expect(Testing.synth(render().chart)).toEqual(Testing.synth(render().chart));
  });

  test("applyChartNamespace sets the namespace of the namespaced objects", () => {
    const { chart, helm } = render();
    applyChartNamespace(helm, "demo");
    expect(Testing.synth(chart).every((o) => o.metadata.namespace === "demo")).toBe(true);
  });

  describe("applyChartNamespace: the scope of each kind", () => {
    const crd = (kind: string, scope: string) => ({
      apiVersion: "apiextensions.k8s.io/v1",
      kind: "CustomResourceDefinition",
      metadata: { name: `${kind.toLowerCase()}s.example.com` },
      spec: { group: "example.com", names: { kind, plural: `${kind.toLowerCase()}s` }, scope }
    });
    const namespaces = (options = {}) => {
      const app = Testing.app();
      const chart = new Chart(app, "chart");
      const helm = new Helm(chart, "s", {
        chart: path.resolve(__dirname, "fixtures/scoped-chart"),
        namespace: "demo"
      });
      applyChartNamespace(helm, "demo", options);
      // the CRDs in another chart, added after: read at the synth
      const crds = new Chart(app, "crds");
      new ApiObject(crds, "widget", crd("Widget", "Cluster"));
      new ApiObject(crds, "gadget", crd("Gadget", "Namespaced"));
      return Object.fromEntries(Testing.synth(chart).map((o) => [o.kind, o.metadata.namespace]));
    };

    test("the namespaced objects only, the CRDs of the app read at the synth", () => {
      expect(namespaces()).toEqual({
        ConfigMap: "demo",
        ValidatingWebhookConfiguration: undefined,
        IngressClass: undefined,
        Widget: undefined,
        Gadget: "demo",
        // its CRD is not in the app
        ClusterIssuer: "demo"
      });
    });

    test("clusterScoped: the kinds whose CRD is elsewhere", () => {
      expect(namespaces({ clusterScoped: ["ClusterIssuer"] }).ClusterIssuer).toBeUndefined();
    });

    test("once, whatever the number of synths", () => {
      const app = Testing.app();
      const chart = new Chart(app, "chart");
      const helm = new Helm(chart, "s", {
        chart: path.resolve(__dirname, "fixtures/scoped-chart"),
        namespace: "demo"
      });
      applyChartNamespace(helm, "demo");
      Testing.synth(chart);
      Testing.synth(chart);
      const configMap = helm.apiObjects.find((o) => o.kind === "ConfigMap")!;
      expect(configMap.toJson().metadata.namespace).toBe("demo");
      expect((configMap as unknown as { patches: unknown[] }).patches.length).toBe(1);
    });
  });

  test("helmObject patches an object rendered by the chart", () => {
    const { chart, helm } = render();
    helmObject(helm, "Deployment", "demo-web").addJsonPatch(JsonPatch.add("/spec/replicas", 2));
    const deployment = Testing.synth(chart).find((o) => o.kind === "Deployment");
    expect(deployment.spec.replicas).toBe(2);
  });

  test("in a CustomApp: k8sApiVersion read from its projectDir, not the working directory", () => {
    process.chdir(os.tmpdir());
    try {
      const app = new CustomApp({
        outdir: fs.mkdtempSync(path.join(os.tmpdir(), "custom-app-test-")),
        projectDir: path.resolve(__dirname, "fixtures/project")
      });
      const chart = new Chart(app, "chart");
      new Helm(chart, "demo", { chart: CHART, namespace: "demo" });
      expect(Testing.synth(chart).map((o) => o.kind)).toContain("PodDisruptionBudget");
    } finally {
      process.chdir(path.resolve(__dirname, "fixtures/project"));
    }
  });

  test("helmObject throws when the chart does not render it", () => {
    const { helm } = render();
    expect(() => helmObject(helm, "Deployment", "renamed")).toThrow(
      /Deployment renamed not rendered by the Helm chart demo/
    );
  });
});

describe("CustomApp", () => {
  const DIGEST = `sha256:${"a".repeat(64)}`;

  test("the lock of its projectDir, from any working directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "custom-app-test-"));
    fs.writeFileSync(path.join(dir, "images.lock.yaml"), `images:\n  nginx:1.29: "${DIGEST}"\n`);
    expect(new CustomApp({ projectDir: dir, outdir: dir }).imageLock).toEqual({
      "nginx:1.29": DIGEST
    });
    expect(new CustomApp({ projectDir: dir, outdir: dir, imageLock: null }).imageLock).toBe(
      undefined
    );
  });

  test("its imagesLockFile, relative to projectDir", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "custom-app-test-"));
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ "cdk8s-gitops": { imagesLockFile: "locks/images.yaml" } })
    );
    fs.mkdirSync(path.join(dir, "locks"));
    fs.writeFileSync(path.join(dir, "locks", "images.yaml"), `images:\n  a:1: "${DIGEST}"\n`);
    expect(new CustomApp({ projectDir: dir, outdir: dir }).imageLock).toEqual({ "a:1": DIGEST });
  });
});

import * as path from "path";
import { ApiObject, Testing } from "cdk8s";
import { Chart, CustomApp } from "../src/app";
import { applyChartNamespace } from "../src/chart-namespace";
import { Helm } from "../src/helm";
import { tmpDir, writeFiles } from "./helpers";

const PROJECT = path.resolve(__dirname, "fixtures/project");
const projectApp = () => new CustomApp({ outdir: tmpDir("helm-test-"), projectDir: PROJECT });

function render() {
  const chart = new Chart(projectApp(), "chart");
  const helm = new Helm(chart, "demo", {
    chart: path.resolve(__dirname, "fixtures/chart"),
    namespace: "demo"
  });
  return { chart, helm };
}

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
    const app = projectApp();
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
      ClusterIssuer: "demo",
      Role: "kube-system",
      GatewayClass: undefined
    });
  });

  test("clusterScoped: the kinds whose CRD is elsewhere", () => {
    expect(namespaces({ clusterScoped: ["ClusterIssuer"] }).ClusterIssuer).toBeUndefined();
  });

  test("once, whatever the number of synths", () => {
    const app = projectApp();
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

describe("Helm applies its namespace", () => {
  const SCOPED = path.resolve(__dirname, "fixtures/scoped-chart");
  const namespaces = (app: CustomApp, props: { applyNamespace?: boolean } = {}) => {
    const chart = new Chart(app, "chart");
    new Helm(chart, "s", { chart: SCOPED, namespace: "demo", ...props });
    return Object.fromEntries(Testing.synth(chart).map((o) => [o.kind, o.metadata.namespace]));
  };

  test("without applyChartNamespace, as helm install; applyNamespace: false, none", () => {
    expect(namespaces(projectApp()).ConfigMap).toBe("demo");
    expect(namespaces(projectApp()).IngressClass).toBeUndefined();
    expect(namespaces(projectApp(), { applyNamespace: false }).ConfigMap).toBeUndefined();
  });

  // a project with cert-manager vendored (its CRDs rendered by vendor), a CRD of another project
  function project(packageJson: object = {}): CustomApp {
    const root = tmpDir("chart-namespace-test-");
    writeFiles(root, {
      "package.json": JSON.stringify(packageJson),
      "charts.yaml":
        "k8sApiVersion: 1.37.0\nhelmCharts:\n  - repo: oci://quay.io/jetstack/charts\n" +
        "    name: cert-manager\n    revision: 1.21.3\n",
      "vendor/quay.io/jetstack/charts/cert-manager@1.21.3.crds/clusterissuers.cert-manager.io.yaml":
        JSON.stringify({
          apiVersion: "apiextensions.k8s.io/v1",
          kind: "CustomResourceDefinition",
          metadata: { name: "clusterissuers.cert-manager.io" },
          spec: { group: "cert-manager.io", scope: "Cluster", names: { kind: "ClusterIssuer" } }
        })
    });
    return new CustomApp({ outdir: tmpDir("helm-test-"), projectDir: root });
  }

  test("the CRDs of the project: those vendor renders from the other charts", () => {
    expect(namespaces(projectApp()).ClusterIssuer).toBe("demo");
    expect(namespaces(project()).ClusterIssuer).toBeUndefined();
  });

  test("clusterScopedKinds of the configuration", () => {
    expect(namespaces(project()).Gadget).toBe("demo");
    const app = project({ "cdk8s-gitops": { clusterScopedKinds: ["Gadget"] } });
    expect(namespaces(app).Gadget).toBeUndefined();
  });
});

import * as path from "path";
import { ApiObject, Testing } from "cdk8s";
import { Chart, CustomApp } from "../src/app";
import { applyChartNamespace } from "../src/chart-namespace";
import { Helm } from "../src/helm";
import { tmpDir } from "./helpers";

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
      ClusterIssuer: "demo"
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

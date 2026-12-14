import * as path from "path";
import { JsonPatch, Testing } from "cdk8s";
import { Chart, CustomApp } from "../src/app";
import { loadConfig } from "../src/config";
import { DeepPartial, Helm, helmObject } from "../src/helm";
import { projectContext } from "../src/project";
import { tmpDir } from "./helpers";

const CHART = path.resolve(__dirname, "fixtures/chart");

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

// The Helm wrapper reads charts.yaml (k8sApiVersion) from the project of its app
describe("Helm", () => {
  const PROJECT = path.resolve(__dirname, "fixtures/project");
  const projectApp = () => new CustomApp({ outdir: tmpDir("helm-test-"), projectDir: PROJECT });

  function render() {
    const chart = new Chart(projectApp(), "chart");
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

  test("helmObject patches an object rendered by the chart", () => {
    const { chart, helm } = render();
    helmObject(helm, "Deployment", "demo-web").addJsonPatch(JsonPatch.add("/spec/replicas", 2));
    const deployment = Testing.synth(chart).find((o) => o.kind === "Deployment");
    expect(deployment.spec.replicas).toBe(2);
  });

  // the working directory (this package) has no charts.yaml
  test("in a CustomApp: k8sApiVersion read from its projectDir, not the working directory", () => {
    const chart = new Chart(projectApp(), "chart");
    new Helm(chart, "demo", { chart: CHART, namespace: "demo" });
    expect(Testing.synth(chart).map((o) => o.kind)).toContain("PodDisruptionBudget");
  });

  test("another App: the project of the working directory", () => {
    expect(projectContext(Testing.app()).config).toEqual(loadConfig());
    expect(projectContext(new Chart(projectApp(), "chart")).config.root).toBe(PROJECT);
  });

  test("helmObject throws when the chart does not render it", () => {
    const { helm } = render();
    expect(() => helmObject(helm, "Deployment", "renamed")).toThrow(
      /Deployment renamed not rendered by the Helm chart demo/
    );
  });
});

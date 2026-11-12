import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { chartDefaultValues, inferValuesSchema, valuesTypeName } from "../src/helm-values-types";

describe("inferValuesSchema", () => {
  test("an object accepts its keys only, typed by their defaults", () => {
    expect(inferValuesSchema({ replicas: 1, enabled: true, image: { tag: "v1" } })).toEqual({
      type: "object",
      properties: {
        replicas: { type: "number" },
        enabled: { type: "boolean" },
        image: {
          type: "object",
          properties: { tag: { type: "string" } },
          additionalProperties: false
        }
      },
      additionalProperties: false
    });
  });

  // the placeholders of free values: resources: {}, nodeSelector: {}, tolerations: []
  test.each([
    ["an empty object", {}, { type: "object" }],
    ["an empty array", [], { type: "array" }],
    ["null", null, {}]
  ])("%s accepts anything", (_, value, schema) => {
    expect(inferValuesSchema(value)).toEqual(schema);
  });

  test("the items of an array have the keys of all its elements", () => {
    expect(inferValuesSchema([{ name: "a" }, { name: "b", port: 80 }])).toEqual({
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, port: { type: "number" } },
        additionalProperties: false
      }
    });
  });

  test("elements of different types: any item", () => {
    expect(inferValuesSchema(["a", 1])).toEqual({ type: "array", items: {} });
  });
});

describe("chartDefaultValues", () => {
  let dir: string;
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "chart-"));
    write(
      "Chart.yaml",
      [
        "name: parent",
        "dependencies:",
        "  - name: exporter",
        "  - name: dashboards",
        "    alias: monitoring",
        "  - name: common",
        "  - name: missing"
      ].join("\n")
    );
    write("values.yaml", "replicas: 1\nexporter:\n  enabled: true\n");
    write("charts/exporter/Chart.yaml", "name: exporter\n");
    write("charts/exporter/values.yaml", "enabled: false\nnamespaceOverride: ''\n");
    write("charts/dashboards/Chart.yaml", "name: dashboards\n");
    write("charts/dashboards/values.yaml", "create: false\n");
    write("charts/common/Chart.yaml", "name: common\ntype: library\n");
    write("charts/common/values.yaml", "unused: true\n");
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  // a subchart without its directory (not vendored) is skipped, a library chart has no values
  test("the defaults of the subcharts under their key, overridden by the parent", () => {
    expect(chartDefaultValues(dir)).toEqual({
      replicas: 1,
      exporter: { enabled: true, namespaceOverride: "" },
      monitoring: { create: false }
    });
  });
});

// the name json-schema-to-typescript writes: `new` imports the types by this name
test.each([
  ["cert-manager", "CertManagerValues"],
  ["victoria-metrics-k8s-stack", "VictoriaMetricsK8SStackValues"],
  ["flux2", "Flux2Values"],
  ["cluster-api-operator", "ClusterApiOperatorValues"]
])("valuesTypeName(%s) is %s", (chart, name) => {
  expect(valuesTypeName(chart)).toBe(name);
});

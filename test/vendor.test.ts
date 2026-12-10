import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { DEFAULT_CONFIG } from "../src/config";
import {
  capiMetadataUrl,
  needsDownload,
  toKey,
  undeclaredUrlFiles,
  vendor,
  vendorConfigModule,
  vendoredSources
} from "../src/vendor";

// json-schema-to-typescript (the types of the Helm values) does not load in Jest
jest.mock("../src/helm-values-types", () => ({ generateHelmValuesTypes: jest.fn() }));

describe("needsDownload", () => {
  const url = "https://example.com/v1/components.yaml";

  test.each([
    ["missing file", false, url, url, false, true],
    ["same URL", true, url, url, false, false],
    ["new URL (revision bump)", true, url, "https://example.com/v2/components.yaml", false, true],
    ["no recorded URL", true, undefined, url, false, true],
    ["forced", true, url, url, true, true]
  ])("%s", (_, exists, recorded, declared, force, expected) => {
    expect(needsDownload(exists, recorded, declared, force)).toBe(expected);
  });
});

test.each([
  ["cert-manager", "CERT_MANAGER"],
  ["victoria-metrics-k8s-stack", "VICTORIA_METRICS_K8S_STACK"],
  ["gatewayApi", "GATEWAY_API"],
  ["--", "ITEM"]
])("toKey(%s)", (name, key) => {
  expect(toKey(name)).toBe(key);
});

describe("vendoredSources", () => {
  const sources = vendoredSources(
    {
      helmCharts: [
        { repo: "oci://quay.io/jetstack/charts", name: "cert-manager", revision: "1.21.2" }
      ],
      manifests: [{ name: "gateway-api", url: "https://example.com/standard-install.yaml" }],
      capiComponents: [
        { name: "vatesinfra", url: "https://example.com/v1.0.0/infrastructure-components.yaml" }
      ],
      dashboards: [{ name: "vmagent", url: "https://example.com/vmagent.json" }],
      rules: [
        { name: "vmagent", url: "https://example.com/vmagent.yaml" },
        { name: "vmagent", url: "https://example.com/other/vmagent.yaml" }
      ]
    },
    "vendor"
  );

  test("one constant per source, its path in the vendor directory", () => {
    expect(vendorConfigModule(sources).split("\n").slice(1, -1)).toEqual([
      'export const CERT_MANAGER_CHART_DIR = "vendor/quay.io/jetstack/charts/cert-manager@1.21.2";',
      'export const VATESINFRA_COMPONENTS = "vendor/capi/vatesinfra.yaml";',
      'export const VATESINFRA_METADATA = "vendor/capi/vatesinfra.metadata.yaml";',
      'export const GATEWAY_API_MANIFEST = "vendor/manifests/gateway-api.yaml";',
      'export const VMAGENT_DASHBOARD = "vendor/dashboards/vmagent.json";',
      'export const VMAGENT_RULES = "vendor/rules/vmagent.yaml";',
      'export const VMAGENT_2_RULES = "vendor/rules/vmagent.yaml";'
    ]);
  });
});

// the contract of the Cluster API providers: metadata.yaml next to the components
test("capiMetadataUrl: the metadata.yaml of the release of the components", () => {
  expect(
    capiMetadataUrl(
      "https://github.com/org/provider/releases/download/v1.0.0/infrastructure-components.yaml"
    )
  ).toBe("https://github.com/org/provider/releases/download/v1.0.0/metadata.yaml");
});

// the components and their metadata in the same directory: neither is undeclared
test("undeclaredUrlFiles: the metadata of the Cluster API providers are declared", () => {
  const v = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-test-"));
  fs.mkdirSync(path.join(v, "capi"));
  for (const f of [
    "capi.yaml",
    "capi.yaml.source",
    "capi.metadata.yaml",
    "capi.metadata.yaml.source",
    "old.yaml"
  ]) {
    fs.writeFileSync(path.join(v, "capi", f), "x");
  }
  expect(
    undeclaredUrlFiles({ capiComponents: [{ name: "capi", url: "https://e.com/v1/core.yaml" }] }, v)
  ).toEqual([{ kind: "capiComponents", file: path.join(v, "capi", "old.yaml") }]);
});

describe("a source removed from charts.yaml", () => {
  const URL = "https://example.com/v1/standard-install.yaml";
  // gateway-api still declared; old, and the whole crdImports section, removed
  function project() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-test-"));
    const write = (file: string, content: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), content);
    };
    write("charts.yaml", `manifests:\n  - name: gateway-api\n    url: ${URL}\n`);
    write("vendor/manifests/gateway-api.yaml", "kind: CustomResourceDefinition\n");
    write("vendor/manifests/gateway-api.yaml.source", `${URL}\n`);
    write("vendor/manifests/old.yaml", "kind: ConfigMap\n");
    write("vendor/crds/flux.yaml", "kind: CustomResourceDefinition\n");
    write("vendor/crds/flux.yaml.source", "https://example.com/install.yaml\n");
    return {
      dir,
      config: {
        ...DEFAULT_CONFIG,
        chartsFile: path.join(dir, "charts.yaml"),
        vendorDir: path.join(dir, "vendor"),
        vendorConfigFile: path.join(dir, "src", "config-vendor.ts"),
        helmValuesTypesDir: path.join(dir, "src", "imports", "helm-values")
      }
    };
  }

  test("undeclaredUrlFiles: its files, by kind", () => {
    const { dir } = project();
    const v = path.join(dir, "vendor");
    expect(undeclaredUrlFiles({ manifests: [{ name: "gateway-api", url: URL }] }, v)).toEqual([
      { kind: "manifests", file: path.join(v, "manifests", "old.yaml") },
      { kind: "crdImports", file: path.join(v, "crds", "flux.yaml") },
      { kind: "crdImports", file: path.join(v, "crds", "flux.yaml.source") }
    ]);
  });

  test("vendor deletes them, and the directory of a removed section", async () => {
    const { dir, config } = project();
    jest.spyOn(console, "log").mockImplementation(() => {});
    await vendor(config);
    expect(fs.readdirSync(path.join(dir, "vendor")).sort()).toEqual(["manifests"]);
    expect(fs.readdirSync(path.join(dir, "vendor", "manifests")).sort()).toEqual([
      "gateway-api.yaml",
      "gateway-api.yaml.source"
    ]);
  });
});

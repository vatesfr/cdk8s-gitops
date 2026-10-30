import { needsDownload, toKey, vendorConfigModule, vendoredSources } from "../src/vendor";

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
      'export const GATEWAY_API_MANIFEST = "vendor/manifests/gateway-api.yaml";',
      'export const VMAGENT_DASHBOARD = "vendor/dashboards/vmagent.json";',
      'export const VMAGENT_RULES = "vendor/rules/vmagent.yaml";',
      'export const VMAGENT_2_RULES = "vendor/rules/vmagent.yaml";'
    ]);
  });
});

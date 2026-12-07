import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { checkVendor, vendorConstants } from "../src/check-vendor";
import { DEFAULT_CONFIG } from "../src/config";

test("vendorConstants: wrapped by the formatter or not", () => {
  const content = `// Generated
export const CERT_MANAGER_CHART_DIR = "vendor/quay.io/jetstack/charts/cert-manager@1.21.2";
export const VICTORIA_METRICS_K8S_STACK_CHART_DIR =
  "vendor/ghcr.io/victoriametrics/helm-charts/victoria-metrics-k8s-stack@0.98.1";
`;
  expect(vendorConstants(content)).toEqual(
    new Map([
      ["CERT_MANAGER_CHART_DIR", "vendor/quay.io/jetstack/charts/cert-manager@1.21.2"],
      [
        "VICTORIA_METRICS_K8S_STACK_CHART_DIR",
        "vendor/ghcr.io/victoriametrics/helm-charts/victoria-metrics-k8s-stack@0.98.1"
      ]
    ])
  );
});

describe("checkVendor", () => {
  const CHARTS = `helmCharts:
  - repo: oci://quay.io/jetstack/charts
    name: cert-manager
    revision: v1.21.2
manifests:
  - name: gateway-api
    url: https://example.com/v1.6.3/standard-install.yaml
dashboards:
  - name: nodes
    url: https://example.com/nodes.json
`;
  const CHART_DIR = "vendor/quay.io/jetstack/charts/cert-manager@v1.21.2";
  // the files `vendor` writes for CHARTS
  const VENDORED: Record<string, string> = {
    "charts.yaml": CHARTS,
    [`${CHART_DIR}/Chart.yaml`]: "name: cert-manager\nversion: 1.21.2\n",
    "vendor/manifests/gateway-api.yaml": "kind: CustomResourceDefinition\n",
    "vendor/manifests/gateway-api.yaml.source":
      "https://example.com/v1.6.3/standard-install.yaml\n",
    "vendor/dashboards/nodes.json": "{}\n",
    "vendor/dashboards/nodes.json.source": "https://example.com/nodes.json\n",
    "src/config-vendor.ts": `// Generated
export const CERT_MANAGER_CHART_DIR = "${CHART_DIR}";
export const GATEWAY_API_MANIFEST = "vendor/manifests/gateway-api.yaml";
export const NODES_DASHBOARD = "vendor/dashboards/nodes.json";
`
  };

  // a project of `files`: the working directory of the check (relative paths, as in a project)
  function check(files: Record<string, string | undefined>): string[] {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-vendor-test-"));
    for (const [file, content] of Object.entries(files)) {
      if (content !== undefined) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), content);
      }
    }
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      return checkVendor(DEFAULT_CONFIG);
    } finally {
      process.chdir(cwd);
    }
  }

  test("what charts.yaml declares is vendored (the v of the revision aside)", () => {
    expect(check(VENDORED)).toEqual([]);
  });

  test("a revision bumped without vendor: not vendored, its constant out of date", () => {
    const bumped = { ...VENDORED, "charts.yaml": CHARTS.replace("v1.21.2", "v1.22.0") };
    expect(check(bumped)).toEqual([
      "cert-manager v1.22.0: not vendored (vendor/quay.io/jetstack/charts/cert-manager@v1.22.0)",
      "src/config-vendor.ts: CERT_MANAGER_CHART_DIR is not " +
        '"vendor/quay.io/jetstack/charts/cert-manager@v1.22.0"'
    ]);
  });

  test("a Chart.yaml of another version, an old revision left", () => {
    expect(
      check({
        ...VENDORED,
        [`${CHART_DIR}/Chart.yaml`]: "version: 1.20.0\n",
        "vendor/quay.io/jetstack/charts/cert-manager@v1.20.0/Chart.yaml": "version: 1.20.0\n"
      })
    ).toEqual([
      `cert-manager v1.21.2: ${CHART_DIR}/Chart.yaml is version 1.20.0`,
      "cert-manager v1.21.2: other revision left in the vendor: cert-manager@v1.20.0"
    ]);
  });

  test("a URL changed without vendor, a file no longer declared, a dashboard not JSON", () => {
    expect(
      check({
        ...VENDORED,
        "vendor/manifests/gateway-api.yaml.source":
          "https://example.com/v1.5.0/standard-install.yaml\n",
        "vendor/manifests/old.yaml": "kind: ConfigMap\n",
        "vendor/dashboards/nodes.json": "<html>\n"
      })
    ).toEqual([
      "manifests gateway-api: https://example.com/v1.6.3/standard-install.yaml not vendored " +
        "(vendor/manifests/gateway-api.yaml)",
      "manifests: vendor/manifests/old.yaml is not in charts.yaml",
      "dashboards nodes: vendor/dashboards/nodes.json is not JSON"
    ]);
  });

  test("the types of an import no longer in cdk8s.yaml", () => {
    expect(
      check({
        ...VENDORED,
        "cdk8s.yaml": "importDirectory: imports\nimports:\n  - k8s@1.37.0\n",
        "imports/k8s.ts": "x",
        "imports/flux-helm.toolkit.fluxcd.io.ts": "x",
        "imports/helm-values/cert-manager.ts": "x"
      })
    ).toEqual([
      "imports/flux-helm.toolkit.fluxcd.io.ts: no import of cdk8s.yaml generates it " +
        "(update-imports removes it)"
    ]);
  });

  test("a constant edited by hand, or left from a removed source", () => {
    const edited = VENDORED["src/config-vendor.ts"]
      .replace("nodes.json", "pods.json")
      .concat('export const OLD_CHART_DIR = "vendor/old";\n');
    expect(check({ ...VENDORED, "src/config-vendor.ts": edited })).toEqual([
      'src/config-vendor.ts: NODES_DASHBOARD is not "vendor/dashboards/nodes.json"',
      "src/config-vendor.ts: OLD_CHART_DIR is not in charts.yaml"
    ]);
  });
});

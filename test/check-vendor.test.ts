import { checkVendor, vendorConstants } from "../src/check-vendor";
import { DEFAULT_CONFIG } from "../src/config";
import { tmpDir, writeFiles } from "./helpers";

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

  // a project of `files`, its root (the paths of the messages relative to it)
  function check(files: Record<string, string | undefined>): string[] {
    const dir = tmpDir("check-vendor-test-");
    writeFiles(dir, files);
    return checkVendor({ ...DEFAULT_CONFIG, root: dir });
  }

  test("what charts.yaml declares is vendored (the v of the revision aside)", () => {
    expect(check(VENDORED)).toEqual([]);
  });

  test("the CRDs written next to a source: what it renders now", () => {
    const crd = "kind: CustomResourceDefinition\nmetadata:\n  name: gateways.example.com\n";
    const manifest = { ...VENDORED, "vendor/manifests/gateway-api.yaml": crd };
    expect(check(manifest)).toEqual([
      "manifests gateway-api: vendor/manifests/gateway-api.yaml.crds/gateways.example.com.yaml " +
        "missing (vendor writes them again)"
    ]);
    expect(
      check({
        ...manifest,
        "vendor/manifests/gateway-api.yaml.crds/gateways.example.com.yaml": crd
      })
    ).toEqual([]);
  });

  test("a revision bumped without vendor: not vendored, its constant out of date", () => {
    const bumped = { ...VENDORED, "charts.yaml": CHARTS.replace("v1.21.2", "v1.22.0") };
    expect(check(bumped)).toEqual([
      "cert-manager v1.22.0: not vendored (vendor/quay.io/jetstack/charts/cert-manager@v1.22.0)",
      "vendor/quay.io/jetstack/charts/cert-manager@v1.21.2 is not in charts.yaml (vendor deletes it)",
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
      "vendor/quay.io/jetstack/charts/cert-manager@v1.20.0 is not in charts.yaml (vendor deletes it)"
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
      "dashboards nodes: vendor/dashboards/nodes.json is not JSON",
      "vendor/manifests/old.yaml is not in charts.yaml (vendor deletes it)"
    ]);
  });

  // what cluster-api-operator installs a provider from (CapiComponents): its components and
  // the metadata.yaml of their release
  test("a Cluster API provider: its components and their metadata", () => {
    const URL = "https://example.com/v1.0.0/infrastructure-components.yaml";
    const capi = {
      ...VENDORED,
      "charts.yaml": `${CHARTS}capiComponents:\n  - name: vates\n    url: ${URL}\n`,
      "vendor/capi/vates.yaml": "kind: CustomResourceDefinition\n",
      "vendor/capi/vates.yaml.source": `${URL}\n`,
      "src/config-vendor.ts": `${VENDORED["src/config-vendor.ts"]}export const VATES_COMPONENTS = "vendor/capi/vates.yaml";
export const VATES_METADATA = "vendor/capi/vates.metadata.yaml";
`
    };
    expect(check(capi)).toEqual([
      "capiComponents metadata vates: https://example.com/v1.0.0/metadata.yaml not vendored " +
        "(vendor/capi/vates.metadata.yaml)"
    ]);
    expect(
      check({
        ...capi,
        "vendor/capi/vates.metadata.yaml": "kind: Metadata\n",
        "vendor/capi/vates.metadata.yaml.source": "https://example.com/v1.0.0/metadata.yaml\n"
      })
    ).toEqual([]);
  });

  test("a Helm chart or a Git repository removed from charts.yaml, a path of one", () => {
    const git = {
      ...VENDORED,
      "charts.yaml": `${CHARTS}gitRepositories:
  - url: https://github.com/org/repo
    revision: v1
    paths: [deploy/crds, deploy/rbac]
`,
      "vendor/github.com/org/repo@v1/crds/a.yaml": "x",
      "src/config-vendor.ts": `${VENDORED["src/config-vendor.ts"]}export const DEPLOY_CRDS = "vendor/github.com/org/repo@v1/crds";
export const DEPLOY_RBAC = "vendor/github.com/org/repo@v1/rbac";
`
    };
    expect(check(git)).toEqual([
      "https://github.com/org/repo v1: vendor/github.com/org/repo@v1/rbac not vendored"
    ]);
    expect(
      check({
        ...VENDORED,
        "vendor/quay.io/jetstack/charts/trust-manager@v0.1.0/Chart.yaml": "version: 0.1.0\n",
        "vendor/github.com/org/repo@v1/crds/a.yaml": "x",
        "vendor/.gitkeep": ""
      })
    ).toEqual([
      "vendor/github.com is not in charts.yaml (vendor deletes it)",
      "vendor/quay.io/jetstack/charts/trust-manager@v0.1.0 is not in charts.yaml (vendor deletes it)"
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

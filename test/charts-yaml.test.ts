import * as fs from "fs";
import * as path from "path";
import { parse } from "yaml";
import {
  CHARTS_SCHEMA_FILE,
  chartsConfigErrors,
  chartsSchema,
  formatChartsYaml,
  loadChartsYaml
} from "../src/charts-yaml";
import { tmpDir } from "./helpers";

// every section, as a project writes them
const CHARTS = `k8sApiVersion: 1.37.0
helmCharts:
  - repo: oci://quay.io/jetstack/charts
    name: cert-manager
    revision: v1.21.2
    crdValues:
      crds:
        enabled: true
  - repo: https://helm.cilium.io
    name: cilium
    revision: 1.19.4
gitRepositories:
  - url: https://github.com/alam00000/bentopdf
    revision: v2.8.11
    charts:
      chart: bentopdf
  - url: https://github.com/example/files
    revision: v1.0.0
    paths:
      - deploy/crds.yaml
httpURLs:
  - https://example.com/files/crds.yaml
capiComponents:
  - name: capi
    url: https://github.com/kubernetes-sigs/cluster-api/releases/download/v1.14.4/core-components.yaml
manifests: []
crdImports:
  - name: flux
    url: https://github.com/fluxcd/flux2/releases/download/v2.9.0/install.yaml
dashboards:
  - name: node-exporter-full
    url: https://example.com/node-exporter-full.json
rules:
  - name: vmagent
    url: https://example.com/vmagent.yaml
`;

// the errors of CHARTS with `change` applied to its parsed content
function errors(change: (charts: any) => void): string[] {
  const charts = parse(CHARTS);
  change(charts);
  return chartsConfigErrors(charts);
}

describe("chartsConfigErrors", () => {
  test("none for a valid charts.yaml, an empty one, or empty sections", () => {
    expect(chartsConfigErrors(parse(CHARTS))).toEqual([]);
    expect(chartsConfigErrors(null)).toEqual([]);
    expect(
      chartsConfigErrors(parse("k8sApiVersion: 1.37.0\nhelmCharts: []\nmanifests:\n"))
    ).toEqual([]);
  });

  test("an unknown key, with the one it is close to", () => {
    expect(chartsConfigErrors({ helmChart: [] })).toEqual([
      'unknown key "helmChart" (did you mean "helmCharts"?)'
    ]);
    expect(chartsConfigErrors({ charts: [] })).toEqual(['unknown key "charts"']);
    expect(
      errors((c) => {
        c.helmCharts[0].revison = c.helmCharts[0].revision;
        delete c.helmCharts[0].revision;
      })
    ).toEqual([
      'helmCharts[0] (cert-manager): unknown key "revison" (did you mean "revision"?)',
      'helmCharts[0] (cert-manager): missing "revision"'
    ]);
  });

  test("a number where YAML needs a quoted string: 1.30 would be 1.3", () => {
    expect(chartsConfigErrors(parse("k8sApiVersion: 1.30"))).toEqual([
      'k8sApiVersion must be a string, quote it: "1.3"'
    ]);
    expect(errors((c) => (c.helmCharts[1].revision = 1.2))).toEqual([
      'helmCharts[1] (cilium): "revision" must be a string, quote it: "1.2"'
    ]);
    expect(chartsConfigErrors({ k8sApiVersion: "latest" })).toEqual([
      "k8sApiVersion must be a Kubernetes version (1.37.0): latest"
    ]);
  });

  test("crdValues: a mapping, after the revision (the Renovate preset reads them in a row)", () => {
    expect(errors((c) => (c.helmCharts[0].crdValues = "crds.enabled=true"))).toEqual([
      'helmCharts[0] (cert-manager): "crdValues" must be a mapping of values'
    ]);
    expect(
      errors((c) => {
        const { revision, crdValues } = c.helmCharts[0];
        c.helmCharts[0] = { repo: c.helmCharts[0].repo, name: "cert-manager", crdValues, revision };
      })
    ).toEqual([
      'helmCharts[0] (cert-manager): "crdValues" must come after "revision" (Renovate reads ' +
        "repo, name and revision in a row)"
    ]);
  });

  test("a name that is not a file name of the vendor directory", () => {
    expect(errors((c) => (c.rules[0].name = "../vmagent"))).toEqual([
      'rules[0] (../vmagent): "name" must be a file name (letters, digits, ".", "_", "-"): ../vmagent'
    ]);
    expect(errors((c) => (c.gitRepositories[0].charts = { "../chart": "bentopdf" }))).toEqual([
      'gitRepositories[0]: "charts" must map a path in the repository to a chart name'
    ]);
    expect(errors((c) => (c.gitRepositories[1].paths = ["/etc/passwd"]))).toEqual([
      'gitRepositories[1]: "paths" must be a list of paths in the repository'
    ]);
  });

  test("a URL that is not one, or not of its kind", () => {
    expect(errors((c) => (c.manifests = [{ name: "x", url: "example.com/x.yaml" }]))).toEqual([
      'manifests[0] (x): "url": not a URL: example.com/x.yaml'
    ]);
    expect(errors((c) => (c.dashboards[0].url = "oci://example.com/x"))).toEqual([
      'dashboards[0] (node-exporter-full): "url": not a https:// or http:// URL: oci://example.com/x'
    ]);
    expect(errors((c) => (c.httpURLs = ["ftp://example.com/x"]))).toEqual([
      "httpURLs[0]: not a https:// or http:// URL: ftp://example.com/x"
    ]);
  });

  test("a source named twice in its section: the second would overwrite the first", () => {
    expect(
      errors((c) => c.rules.push({ name: "vmagent", url: "https://example.com/other.yaml" }))
    ).toEqual(['rules[1] (vmagent): "name" used twice in rules, it names the vendored file']);
    // in two sections: two files
    expect(
      errors((c) => c.manifests.push({ name: "vmagent", url: "https://example.com/x.yaml" }))
    ).toEqual([]);
  });

  test("a section or an entry of the wrong shape", () => {
    expect(chartsConfigErrors("helmCharts")).toEqual([
      "must be a mapping (k8sApiVersion, helmCharts, ...)"
    ]);
    expect(errors((c) => (c.helmCharts = { name: "cilium" }))).toEqual([
      "helmCharts must be a list"
    ]);
    expect(errors((c) => (c.crdImports = ["flux"]))).toEqual([
      "crdImports[0] must be a mapping (name, url)"
    ]);
    expect(errors((c) => delete c.gitRepositories[1].paths)).toEqual([
      'gitRepositories[1]: "paths" or "charts": what to vendor from the repository'
    ]);
  });
});

// shipped for the editors: `mise run charts-schema` writes it again after a change of the spec
test("charts.schema.json is the schema of the spec of chartsConfigErrors", () => {
  expect(JSON.parse(fs.readFileSync(CHARTS_SCHEMA_FILE, "utf8"))).toEqual(chartsSchema());
});

// The form the regexes of the Renovate preset read, the comments kept
test("formatChartsYaml: block style, plain scalars, no blank line in a section, the comments", () => {
  const file = path.join(tmpDir("charts-yaml-test-"), "charts.yaml");
  fs.writeFileSync(
    file,
    `# the sources of the project
k8sApiVersion: "1.37.0"

helmCharts:
  # pinned: the CRDs need a migration first
  - repo: "oci://quay.io/jetstack/charts"
    name: cert-manager

    revision: 'v1.21.2' # see the upgrade notes
  - {repo: https://grafana.github.io/helm-charts, name: grafana, revision: "10.1"}
manifests: []
crdImports:
  []
`
  );
  formatChartsYaml(file);
  const formatted = `# the sources of the project
k8sApiVersion: 1.37.0

helmCharts:
  # pinned: the CRDs need a migration first
  - repo: oci://quay.io/jetstack/charts
    name: cert-manager
    revision: v1.21.2 # see the upgrade notes
  - repo: https://grafana.github.io/helm-charts
    name: grafana
    revision: "10.1"
manifests: []
crdImports: []
`;
  expect(fs.readFileSync(file, "utf8")).toBe(formatted);
  formatChartsYaml(file);
  expect(fs.readFileSync(file, "utf8")).toBe(formatted);
});

describe("loadChartsYaml", () => {
  function file(content: string): string {
    const dir = tmpDir("charts-yaml-test-");
    fs.writeFileSync(path.join(dir, "charts.yaml"), content);
    return path.join(dir, "charts.yaml");
  }

  test("the content of a valid file", () => {
    expect(loadChartsYaml(file(CHARTS)).helmCharts?.[1].name).toBe("cilium");
    expect(loadChartsYaml(file(""))).toEqual({});
  });

  test("a file not found: named as given", () => {
    const charts = path.join(tmpDir("charts-yaml-test-"), "sources.yaml");
    expect(() => loadChartsYaml(charts)).toThrow(`${charts} not found`);
  });

  test("fails with every error of the file", () => {
    const charts = file("k8sApiVersion: 1.30\nhelmChart: []\n");
    expect(() => loadChartsYaml(charts)).toThrow(
      `${charts} is invalid:\n` +
        '  unknown key "helmChart" (did you mean "helmCharts"?)\n' +
        '  k8sApiVersion must be a string, quote it: "1.3"'
    );
  });
});

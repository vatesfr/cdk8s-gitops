import * as fs from "fs";
import * as path from "path";
import { readCrds, renderCrds, staleCrds, writeCrds } from "../src/source-crds";
import { CrdSource, crdSources, crdsDirOf, undeclaredVendorPaths } from "../src/vendor-layout";
import { tmpDir, writeFiles } from "./helpers";

// a chart with a CRD in crds/ (widgets) and one in its templates, behind crds.enabled (gadgets)
const CHART = path.resolve(__dirname, "fixtures/crds-chart");

const chart = (values?: Record<string, unknown>): CrdSource => ({
  what: "helmCharts crds",
  kind: "chart",
  path: CHART,
  ...(values && { values })
});

// a copy of the chart in a project, its CRDs written next to it
function project(): { root: string; source: CrdSource } {
  const root = tmpDir("source-crds-test-");
  fs.cpSync(CHART, path.join(root, "vendor/crds@1.0.0"), { recursive: true });
  return { root, source: { ...chart({ crds: { enabled: true } }), path: "vendor/crds@1.0.0" } };
}

describe("renderCrds", () => {
  test("a chart: the CRDs of crds/, those of its templates with crdValues, nothing else", () => {
    expect([...renderCrds(chart(), ".").files.keys()]).toEqual(["widgets.example.com.yaml"]);
    const { files } = renderCrds(chart({ crds: { enabled: true } }), ".");
    expect([...files.keys()]).toEqual(["gadgets.example.com.yaml", "widgets.example.com.yaml"]);
    expect(files.get("gadgets.example.com.yaml")).toMatch(/^apiVersion: apiextensions/);
    expect(files.get("gadgets.example.com.yaml")).toContain("kind: Gadget");
  });

  test("a chart that does not render: its error, no CRD", () => {
    const { files, error } = renderCrds(chart({ fail: true }), ".");
    expect(files.size).toBe(0);
    expect(error).toContain("a value is required");
  });

  test("a file of manifests: its CRDs", () => {
    const root = tmpDir("source-crds-test-");
    const crds = fs.readFileSync(path.join(CHART, "crds/widgets.yaml"), "utf8");
    writeFiles(root, {
      "vendor/manifests/release.yaml": `${crds}---\napiVersion: v1\nkind: Namespace\nmetadata:\n  name: x\n`
    });
    const source: CrdSource = {
      what: "manifests release",
      kind: "manifest",
      path: "vendor/manifests/release.yaml"
    };
    expect([...renderCrds(source, root).files.keys()]).toEqual(["widgets.example.com.yaml"]);
  });

  test("a source not vendored: nothing", () => {
    expect(renderCrds({ ...chart(), path: "missing" }, tmpDir()).files.size).toBe(0);
  });
});

describe("writeCrds, staleCrds", () => {
  test("written next to the source, then up to date", () => {
    const { root, source } = project();
    writeCrds(source, root);
    expect([...readCrds(source, root).keys()]).toEqual([
      "gadgets.example.com.yaml",
      "widgets.example.com.yaml"
    ]);
    expect(staleCrds(source, root)).toEqual([]);
  });

  test("a CRD edited, added or missing", () => {
    const { root, source } = project();
    writeCrds(source, root);
    const dir = path.join(root, crdsDirOf(source.path));
    fs.appendFileSync(path.join(dir, "gadgets.example.com.yaml"), "# edited\n");
    fs.writeFileSync(path.join(dir, "other.example.com.yaml"), "");
    fs.rmSync(path.join(dir, "widgets.example.com.yaml"));
    expect(staleCrds(source, root)).toEqual([
      "vendor/crds@1.0.0.crds/widgets.example.com.yaml missing",
      "vendor/crds@1.0.0.crds/other.example.com.yaml not rendered",
      "vendor/crds@1.0.0.crds/gadgets.example.com.yaml differs"
    ]);
  });

  test("no CRD: no directory, an old one deleted", () => {
    const { root, source } = project();
    writeCrds(source, root);
    fs.rmSync(path.join(root, source.path, "crds"), { recursive: true });
    writeCrds({ ...source, values: {} }, root);
    expect(fs.existsSync(path.join(root, crdsDirOf(source.path)))).toBe(false);
  });
});

test("crdSources: the Helm charts, the charts of Git repositories, the manifests", () => {
  const cfg = {
    helmCharts: [
      {
        repo: "oci://quay.io/jetstack/charts",
        name: "cert-manager",
        revision: "1.21.3",
        crdValues: { crds: { enabled: true } }
      }
    ],
    gitRepositories: [
      { url: "https://github.com/org/repo", revision: "v1", charts: { "deploy/chart": "app" } }
    ],
    manifests: [{ name: "gateway-api", url: "https://example.com/standard-install.yaml" }]
  };
  expect(crdSources(cfg, "vendor")).toEqual([
    {
      what: "helmCharts cert-manager",
      kind: "chart",
      path: "vendor/quay.io/jetstack/charts/cert-manager@1.21.3",
      values: { crds: { enabled: true } }
    },
    { what: "gitRepositories app", kind: "chart", path: "vendor/github.com/org/repo@v1/app" },
    { what: "manifests gateway-api", kind: "manifest", path: "vendor/manifests/gateway-api.yaml" }
  ]);

  // their CRDs are vendored, those of an old revision are not
  const root = tmpDir();
  writeFiles(root, {
    "vendor/quay.io/jetstack/charts/cert-manager@1.21.3.crds/a.yaml": "",
    "vendor/quay.io/jetstack/charts/cert-manager@1.21.2.crds/a.yaml": "",
    "vendor/manifests/gateway-api.yaml.crds/b.yaml": ""
  });
  expect(undeclaredVendorPaths(cfg, "vendor", root)).toEqual([
    "vendor/quay.io/jetstack/charts/cert-manager@1.21.2.crds"
  ]);
});

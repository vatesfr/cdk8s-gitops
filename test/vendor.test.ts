import * as fs from "fs";
import * as path from "path";
import { DEFAULT_CONFIG } from "../src/config";
import { needsDownload, vendor } from "../src/vendor";
import {
  capiMetadataUrl,
  toKey,
  undeclaredVendorPaths,
  vendorConfigModule,
  vendoredSources
} from "../src/vendor-layout";
import { gitIn, tmpDir, writeFile } from "./helpers";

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

test("vendoredSources: the extension of a URL removed, not a dot of a directory", () => {
  const [source] = vendoredSources({ httpURLs: ["https://h/v1.2/LICENSE"] }, "vendor");
  expect(source.key).toBe("V1_2_LICENSE");
});

test.each([
  ["cert-manager", "CERT_MANAGER"],
  ["victoria-metrics-k8s-stack", "VICTORIA_METRICS_K8S_STACK"],
  ["gatewayApi", "GATEWAY_API"],
  ["--", "ITEM"],
  // the name of a constant: no leading digit
  ["1password", "_1PASSWORD"]
])("toKey(%s)", (name, key) => {
  expect(toKey(name)).toBe(key);
});

describe("vendoredSources", () => {
  const sources = vendoredSources(
    {
      helmCharts: [
        { repo: "oci://quay.io/jetstack/charts", name: "cert-manager", revision: "1.21.2" }
      ],
      gitRepositories: [
        {
          url: "https://github.com/org/repo",
          revision: "v1",
          paths: ["deploy/crds"],
          charts: { "charts/app": "app" }
        }
      ],
      httpURLs: ["https://example.com/files/crds.yaml"],
      manifests: [{ name: "gateway-api", url: "https://example.com/standard-install.yaml" }],
      // imported only: no constant
      crdImports: [{ name: "flux", url: "https://example.com/install.yaml" }],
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
      'export const DEPLOY_CRDS = "vendor/github.com/org/repo@v1/crds";',
      'export const APP_CHART_DIR = "vendor/github.com/org/repo@v1/app";',
      'export const FILES_CRDS = "vendor/example.com/files/crds.yaml";',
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
test("undeclaredVendorPaths: the metadata of the Cluster API providers are declared", () => {
  const v = tmpDir("vendor-test-");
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
    undeclaredVendorPaths(
      { capiComponents: [{ name: "capi", url: "https://e.com/v1/core.yaml" }] },
      v,
      "."
    )
  ).toEqual([path.join(v, "capi", "old.yaml")]);
});

// each URL section in its directory, the URL of each file recorded next to it
test("undeclaredVendorPaths: the files of the URL sections", () => {
  const v = tmpDir("vendor-test-");
  const source = (name: string) => [{ name, url: `https://example.com/${name}` }];
  const declared = [
    "capi/capi.yaml",
    "capi/capi.metadata.yaml",
    "manifests/gateway-api.yaml",
    "crds/flux.yaml",
    "dashboards/nodes.json",
    "rules/vmagent.yaml"
  ];
  for (const f of [...declared, ...declared.map((d) => `${d}.source`), "rules/nodes.json"]) {
    writeFile(path.join(v, f), "x");
  }
  expect(
    undeclaredVendorPaths(
      {
        capiComponents: source("capi"),
        manifests: source("gateway-api"),
        crdImports: source("flux"),
        dashboards: source("nodes"),
        rules: source("vmagent")
      },
      v,
      "."
    )
  ).toEqual([path.join(v, "rules", "nodes.json")]);
});

test("undeclaredVendorPaths: a chart, an old revision, a repository or one of its paths removed", () => {
  const v = tmpDir("vendor-test-");
  for (const f of [
    ".gitkeep",
    "quay.io/jetstack/charts/cert-manager@v1.21.2/Chart.yaml",
    "quay.io/jetstack/charts/cert-manager@v1.20.0/Chart.yaml",
    "quay.io/jetstack/charts/trust-manager@v0.1.0/Chart.yaml",
    "github.com/org/repo@v1/crds/a.yaml",
    "github.com/org/repo@v1/old/b.yaml",
    "github.com/org/other@v2/x.yaml",
    "example.com/files/kept.yaml",
    "example.com/files/removed.yaml",
    "README.md"
  ]) {
    writeFile(path.join(v, f), "x");
  }
  expect(
    undeclaredVendorPaths(
      {
        helmCharts: [
          { repo: "oci://quay.io/jetstack/charts", name: "cert-manager", revision: "v1.21.2" }
        ],
        gitRepositories: [
          { url: "https://github.com/org/repo", revision: "v1", paths: ["deploy/crds"] }
        ],
        httpURLs: ["https://example.com/files/kept.yaml"]
      },
      v,
      "."
    )
  ).toEqual(
    [
      "README.md",
      "example.com/files/removed.yaml",
      "github.com/org/other@v2",
      "github.com/org/repo@v1/old",
      "quay.io/jetstack/charts/cert-manager@v1.20.0",
      "quay.io/jetstack/charts/trust-manager@v0.1.0"
    ].map((f) => path.join(v, f))
  );
});

describe("a source removed from charts.yaml", () => {
  const URL = "https://example.com/v1/standard-install.yaml";
  // gateway-api still declared; old, the whole crdImports section and a Helm chart removed
  function project() {
    const dir = tmpDir("vendor-test-");
    const write = (file: string, content: string) => writeFile(path.join(dir, file), content);
    write("charts.yaml", `manifests:\n  - name: gateway-api\n    url: ${URL}\n`);
    write("vendor/manifests/gateway-api.yaml", "kind: CustomResourceDefinition\n");
    write("vendor/manifests/gateway-api.yaml.source", `${URL}\n`);
    write("vendor/manifests/old.yaml", "kind: ConfigMap\n");
    write("vendor/crds/flux.yaml", "kind: CustomResourceDefinition\n");
    write("vendor/crds/flux.yaml.source", "https://example.com/install.yaml\n");
    write("vendor/quay.io/jetstack/charts/cert-manager@v1.21.2/Chart.yaml", "version: 1.21.2\n");
    write("vendor/.gitkeep", "");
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

  test("undeclaredVendorPaths: its files", () => {
    const { dir } = project();
    const v = path.join(dir, "vendor");
    expect(
      undeclaredVendorPaths({ manifests: [{ name: "gateway-api", url: URL }] }, v, ".")
    ).toEqual([
      path.join(v, "crds"),
      path.join(v, "manifests", "old.yaml"),
      path.join(v, "quay.io")
    ]);
  });

  test("vendor deletes them, and the directories left empty", async () => {
    const { dir, config } = project();
    jest.spyOn(console, "log").mockImplementation(() => {});
    await vendor(config);
    expect(fs.readdirSync(path.join(dir, "vendor")).sort()).toEqual([".gitkeep", "manifests"]);
    expect(fs.readdirSync(path.join(dir, "vendor", "manifests")).sort()).toEqual([
      "gateway-api.yaml",
      "gateway-api.yaml.source"
    ]);
  });

  // nothing listens on port 1: curl fails at once, without the network
  test("a download failing: vendor fails, its module and the other files left", async () => {
    const { dir, config } = project();
    jest.spyOn(console, "log").mockImplementation(() => {});
    fs.appendFileSync(config.chartsFile, "httpURLs:\n  - http://127.0.0.1:1/a.yaml\n");
    // the failure named by its source
    await expect(vendor(config)).rejects.toThrow(/^vendor failed:\n {2}\S+a\.yaml: curl: \(7\)/);
    expect(fs.existsSync(config.vendorConfigFile)).toBe(false);
    expect(fs.existsSync(path.join(dir, "vendor", "manifests", "old.yaml"))).toBe(true);
    // nothing written where the file goes: the next run downloads it again
    const written = (d: string): string[] =>
      fs
        .readdirSync(d, { withFileTypes: true })
        .flatMap((e) => (e.isDirectory() ? written(path.join(d, e.name)) : [e.name]));
    expect(written(path.join(dir, "vendor"))).not.toContain("a.yaml");
  });

  test("two sources going to the same place: refused before any download", async () => {
    const { config } = project();
    fs.appendFileSync(
      config.chartsFile,
      "httpURLs:\n  - http://127.0.0.1:1/a.yaml\n  - http://127.0.0.1:1/a.yaml?v=2\n"
    );
    await expect(vendor(config)).rejects.toThrow(/sources vendored to the same place .*a\.yaml/);
  });

  test("a vendorDir holding the project: refused, nothing deleted", async () => {
    const { dir, config } = project();
    await expect(vendor({ ...config, root: dir, vendorDir: "." })).rejects.toThrow(
      /the project is in it/
    );
    expect(fs.existsSync(path.join(dir, "vendor", "manifests", "old.yaml"))).toBe(true);
  });
});

// A repository of gitRepositories, without the network: a local one, which git clones in place
// of its https URL (url.<base>.insteadOf, from the environment of the git commands of vendor)
describe("gitRepositories", () => {
  const URL = "https://git.example.com/org/manifests";
  const env = { ...process.env };

  function project(paths: string[]) {
    const dir = tmpDir("vendor-test-");
    const repo = path.join(dir, "upstream");
    const git = gitIn(repo);
    fs.mkdirSync(path.join(repo, "deploy", "crds"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "deploy", "crds", "a.yaml"),
      "kind: CustomResourceDefinition\n"
    );
    fs.writeFileSync(path.join(repo, "README.md"), "upstream\n");
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-q", "-m", "v1");
    git("tag", "v1");
    process.env.GIT_CONFIG_COUNT = "2";
    process.env.GIT_CONFIG_KEY_0 = `url.file://${repo}.insteadOf`;
    process.env.GIT_CONFIG_VALUE_0 = URL;
    // the --filter of the clone, on a local repository
    process.env.GIT_CONFIG_KEY_1 = "uploadpack.allowFilter";
    process.env.GIT_CONFIG_VALUE_1 = "true";
    fs.writeFileSync(
      path.join(dir, "charts.yaml"),
      `gitRepositories:\n  - url: ${URL}\n    revision: v1\n    paths:\n${paths.map((p) => `      - ${p}\n`).join("")}`
    );
    return {
      dir,
      dest: path.join(dir, "vendor", "git.example.com", "org", "manifests@v1"),
      config: {
        ...DEFAULT_CONFIG,
        chartsFile: path.join(dir, "charts.yaml"),
        vendorDir: path.join(dir, "vendor"),
        vendorConfigFile: path.join(dir, "src", "config-vendor.ts"),
        helmValuesTypesDir: path.join(dir, "src", "imports", "helm-values")
      }
    };
  }

  beforeEach(() => jest.spyOn(console, "log").mockImplementation(() => {}));
  afterEach(() => {
    process.env = { ...env };
  });

  test("the paths of the repository at its revision", async () => {
    const { dest, config } = project(["deploy/crds"]);
    await vendor(config);
    expect(fs.readdirSync(dest)).toEqual(["crds"]);
    expect(fs.readdirSync(path.join(dest, "crds"))).toEqual(["a.yaml"]);
  });

  test("a path not in the repository: vendor fails, nothing vendored", async () => {
    const { dest, config } = project(["deploy/crds", "deploy/typo"]);
    await expect(vendor(config)).rejects.toThrow(`: ${URL}@v1: not in the repository: deploy/typo`);
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(config.vendorConfigFile)).toBe(false);
  });

  test("a path added to a repository already vendored: vendored, without --force", async () => {
    const first = project(["deploy/crds"]);
    await vendor(first.config);
    fs.writeFileSync(
      first.config.chartsFile,
      fs.readFileSync(first.config.chartsFile, "utf8") + "      - README.md\n"
    );
    await vendor(first.config);
    expect(fs.readdirSync(first.dest).sort()).toEqual(["README.md", "crds"]);
  });
});

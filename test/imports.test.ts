import * as fs from "fs";
import * as path from "path";
import { kubeMinorVersion } from "../src/charts-yaml";
import { DEFAULT_CONFIG } from "../src/config";
import {
  cdk8sImports,
  collectLocalCrds,
  collectVendoredCrds,
  importDirectory,
  readCdk8sYaml,
  staleImportFiles,
  updateImports
} from "../src/imports";
import { tmpDir, writeFile } from "./helpers";

const tmpdir = (): string => tmpDir("imports-test-");

describe("collectVendoredCrds", () => {
  test("[] when the directory does not exist", () => {
    expect(collectVendoredCrds(path.join(tmpdir(), "missing"), ".")).toEqual([]);
  });

  test("one import per .yaml file, named after the file (.source, metadata ignored)", () => {
    const dir = tmpdir();
    fs.writeFileSync(path.join(dir, "capi.yaml"), "x");
    fs.writeFileSync(path.join(dir, "capi.yaml.source"), "https://example.com/capi");
    fs.writeFileSync(path.join(dir, "README.md"), "x");
    // the metadata of a Cluster API provider: not a CRD
    fs.writeFileSync(path.join(dir, "capi.metadata.yaml"), "kind: Metadata");
    expect(collectVendoredCrds(dir, ".")).toEqual([`capi:=${path.join(dir, "capi.yaml")}`]);
  });
});

describe("collectLocalCrds", () => {
  test("the CRDs of the -crds directories, once each", () => {
    const dir = tmpdir();
    for (const app of ["a-crds", "b-crds", "c"]) {
      fs.mkdirSync(path.join(dir, app));
    }
    fs.writeFileSync(
      path.join(dir, "a-crds", "CustomResourceDefinition.foo.example.com.k8s.yaml"),
      ""
    );
    fs.writeFileSync(
      path.join(dir, "b-crds", "CustomResourceDefinition.foo.example.com.k8s.yaml"),
      ""
    );
    fs.writeFileSync(
      path.join(dir, "b-crds", "CustomResourceDefinition.bar.example.com.k8s.yaml"),
      ""
    );
    // not a -crds directory
    fs.writeFileSync(path.join(dir, "c", "CustomResourceDefinition.baz.example.com.k8s.yaml"), "");

    expect(collectLocalCrds(dir, ".").map((i) => i.split(":=")[0])).toEqual(["foo", "bar"]);
  });

  test("several environments: their CRDs, once each, the first environment first", () => {
    const dir = tmpdir();
    const crdFile = (env: string, name: string) => {
      fs.mkdirSync(path.join(dir, env, "app-crds"), { recursive: true });
      const file = path.join(dir, env, "app-crds", `CustomResourceDefinition.${name}.k8s.yaml`);
      fs.writeFileSync(file, "");
      return file;
    };
    const foo = crdFile("b", "foo.example.com");
    crdFile("a", "foo.example.com");
    const bar = crdFile("a", "bar.example.com");
    expect(collectLocalCrds([path.join(dir, "b"), path.join(dir, "a")], ".")).toEqual([
      `foo:=${foo}`,
      `bar:=${bar}`
    ]);
  });
});

test("collectLocalCrds: the CRDs of the vendored sources first, then those of the synth", () => {
  const dir = tmpdir();
  writeFile(path.join(dir, "dist/app-crds/CustomResourceDefinition.foo.example.com.k8s.yaml"), "");
  writeFile(path.join(dir, "dist/app-crds/CustomResourceDefinition.bar.example.com.k8s.yaml"), "");
  writeFile(path.join(dir, "vendor/chart@1.0.0.crds/foo.example.com.yaml"), "");
  expect(collectLocalCrds("dist", dir, ["vendor/chart@1.0.0.crds", "vendor/none.crds"])).toEqual([
    "foo:=vendor/chart@1.0.0.crds/foo.example.com.yaml",
    "bar:=dist/app-crds/CustomResourceDefinition.bar.example.com.k8s.yaml"
  ]);
});

test("collectLocalCrds: two CRDs of the same plural in two groups, both", () => {
  const dir = tmpdir();
  writeFile(path.join(dir, "vendor/cnpg@1.0.0.crds/clusters.postgresql.cnpg.io.yaml"), "");
  writeFile(
    path.join(dir, "dist/capi-crds/CustomResourceDefinition.clusters.cluster.x-k8s.io.k8s.yaml"),
    ""
  );
  expect(collectLocalCrds("dist", dir, ["vendor/cnpg@1.0.0.crds"])).toEqual([
    "clusters:=vendor/cnpg@1.0.0.crds/clusters.postgresql.cnpg.io.yaml",
    "clusters:=dist/capi-crds/CustomResourceDefinition.clusters.cluster.x-k8s.io.k8s.yaml"
  ]);
});

test("cdk8sImports: k8s at the version of charts.yaml first, then the CRDs", () => {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, "charts.yaml"), "k8sApiVersion: 1.37.0\n");
  fs.mkdirSync(path.join(dir, "vendor", "crds"), { recursive: true });
  fs.writeFileSync(path.join(dir, "vendor", "crds", "pools.yaml"), "x");
  const config = {
    ...DEFAULT_CONFIG,
    chartsFile: path.join(dir, "charts.yaml"),
    vendorDir: path.join(dir, "vendor"),
    crdSourceDir: path.join(dir, "missing")
  };
  expect(cdk8sImports(config)).toEqual([
    "k8s@1.37.0",
    `pools:=${path.join(dir, "vendor", "crds", "pools.yaml")}`
  ]);

  // the CRDs vendor writes next to a chart
  fs.appendFileSync(
    path.join(dir, "charts.yaml"),
    "helmCharts:\n  - repo: https://example.com/charts\n    name: app\n    revision: 1.0.0\n"
  );
  const crd = path.join(dir, "vendor/example.com/charts/app@1.0.0.crds/apps.example.com.yaml");
  writeFile(crd, "");
  expect(cdk8sImports(config)).toEqual([
    "k8s@1.37.0",
    `apps:=${crd}`,
    `pools:=${path.join(dir, "vendor", "crds", "pools.yaml")}`
  ]);
});

describe("updateImports", () => {
  // a project whose flux crdImport was removed from charts.yaml (its vendored file with it)
  function project() {
    const dir = tmpdir();
    const write = (file: string, content: string) => writeFile(path.join(dir, file), content);
    write("charts.yaml", "k8sApiVersion: 1.37.0\n");
    write("vendor/crds/pools.yaml", "x");
    write(
      "cdk8s.yaml",
      "importDirectory: src/imports\nimports:\n  - k8s@1.37.0\n  - flux:=vendor/crds/flux.yaml\n"
    );
    for (const file of [
      "k8s.ts",
      "pools-example.com.ts",
      "flux-helm.toolkit.fluxcd.io.ts",
      "flux-source.toolkit.fluxcd.io.ts",
      "helm-values/flux2.ts"
    ]) {
      write(`src/imports/${file}`, "x");
    }
    const config = {
      ...DEFAULT_CONFIG,
      chartsFile: path.join(dir, "charts.yaml"),
      vendorDir: path.join(dir, "vendor"),
      crdSourceDir: path.join(dir, "missing"),
      cdk8sFile: path.join(dir, "cdk8s.yaml")
    };
    return { dir, config };
  }

  test("the types of a removed import deleted, the others and the subdirectories kept", () => {
    const { dir, config } = project();
    const imports = path.join(dir, "src", "imports");
    // before: pools is not imported yet, flux still is
    expect(staleImportFiles(config)).toEqual([path.join(imports, "pools-example.com.ts")]);

    updateImports(config);
    expect(fs.readdirSync(imports).sort()).toEqual([
      "helm-values",
      "k8s.ts",
      "pools-example.com.ts"
    ]);
    expect(staleImportFiles(config)).toEqual([]);
  });

  test("staleImportFiles: nothing without cdk8s.yaml", () => {
    expect(
      staleImportFiles({ ...DEFAULT_CONFIG, cdk8sFile: path.join(tmpdir(), "cdk8s.yaml") })
    ).toEqual([]);
  });
});

describe("readCdk8sYaml", () => {
  const configOf = (text?: string) => {
    const root = tmpdir();
    if (text !== undefined) {
      fs.writeFileSync(path.join(root, "cdk8s.yaml"), text);
    }
    return { ...DEFAULT_CONFIG, root };
  };

  test("its imports and their directory; undefined without the file", () => {
    const config = configOf(
      "language: typescript\nimportDirectory: src/imports\nimports:\n  - k8s\n"
    );
    expect(readCdk8sYaml(config)).toEqual({
      language: "typescript",
      importDirectory: "src/imports",
      imports: ["k8s"]
    });
    expect(importDirectory(config)).toBe("src/imports");
    expect(readCdk8sYaml(configOf())).toBeUndefined();
    expect(importDirectory(configOf())).toBe("imports");
  });

  test.each([
    ["- k8s\n", "not a map"],
    ["importDirectory: 3\n", "importDirectory is not a string"],
    ["imports: k8s\n", "imports is not an array of strings"]
  ])("%j: an error naming the file", (text, message) => {
    const config = configOf(text);
    expect(() => readCdk8sYaml(config)).toThrow(
      `${path.join(config.root, "cdk8s.yaml")}: ${message}`
    );
  });
});

describe("kubeMinorVersion", () => {
  test("keeps major.minor", () => {
    expect(kubeMinorVersion("1.37.0")).toBe("1.37");
    expect(kubeMinorVersion("v1.37")).toBe("1.37");
  });

  test("rejects a missing or invalid version", () => {
    expect(() => kubeMinorVersion(undefined)).toThrow();
    expect(() => kubeMinorVersion("latest")).toThrow();
  });
});

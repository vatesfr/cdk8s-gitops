import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { kubeMinorVersion } from "../src/charts-yaml";
import { DEFAULT_CONFIG } from "../src/config";
import {
  cdk8sImports,
  collectLocalCrds,
  collectVendoredCrds,
  staleImportFiles,
  updateImports
} from "../src/imports";

function tmpdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "imports-test-"));
}

describe("collectVendoredCrds", () => {
  test("[] when the directory does not exist", () => {
    expect(collectVendoredCrds(path.join(tmpdir(), "missing"))).toEqual([]);
  });

  test("one import per .yaml file, named after the file (.source, metadata ignored)", () => {
    const dir = tmpdir();
    fs.writeFileSync(path.join(dir, "capi.yaml"), "x");
    fs.writeFileSync(path.join(dir, "capi.yaml.source"), "https://example.com/capi");
    fs.writeFileSync(path.join(dir, "README.md"), "x");
    // the metadata of a Cluster API provider: not a CRD
    fs.writeFileSync(path.join(dir, "capi.metadata.yaml"), "kind: Metadata");
    expect(collectVendoredCrds(dir)).toEqual([`capi:=${path.join(dir, "capi.yaml")}`]);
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

    expect(collectLocalCrds(dir).map((i) => i.split(":=")[0])).toEqual(["foo", "bar"]);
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
    expect(collectLocalCrds([path.join(dir, "b"), path.join(dir, "a")])).toEqual([
      `foo:=${foo}`,
      `bar:=${bar}`
    ]);
  });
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
});

describe("updateImports", () => {
  // a project whose flux crdImport was removed from charts.yaml (its vendored file with it)
  function project() {
    const dir = tmpdir();
    const write = (file: string, content: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), content);
    };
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

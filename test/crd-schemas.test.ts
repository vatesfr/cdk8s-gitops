import * as fs from "fs";
import * as path from "path";
import { stringify } from "yaml";
import { kubeconformArgs } from "../src/checks";
import { DEFAULT_CONFIG } from "../src/config";
import { crdSchemas, toJsonSchema, writeCrdSchemas } from "../src/crd-schemas";
import { tmpDir } from "./helpers";

const crd = (group: string, kind: string, versions: Record<string, object>) => ({
  apiVersion: "apiextensions.k8s.io/v1",
  kind: "CustomResourceDefinition",
  metadata: { name: `${kind.toLowerCase()}s.${group}` },
  spec: {
    group,
    names: { kind, plural: `${kind.toLowerCase()}s` },
    versions: Object.entries(versions).map(([name, openAPIV3Schema]) => ({
      name,
      schema: { openAPIV3Schema }
    }))
  }
});

describe("toJsonSchema", () => {
  test("nullable: the type allows null", () => {
    expect(toJsonSchema({ type: "string", nullable: true })).toEqual({ type: ["string", "null"] });
  });

  test("int-or-string: a string or an integer", () => {
    const oneOf = [{ type: "string" }, { type: "integer" }];
    expect(toJsonSchema({ "x-kubernetes-int-or-string": true })).toEqual({
      "x-kubernetes-int-or-string": true,
      oneOf
    });
    expect(toJsonSchema({ type: "string", format: "int-or-string" })).toEqual({ oneOf });
  });

  test("a property named like a keyword is a field", () => {
    expect(toJsonSchema({ type: "object", properties: { nullable: { type: "boolean" } } })).toEqual(
      { type: "object", properties: { nullable: { type: "boolean" } } }
    );
  });
});

test("crdSchemas: one schema per version, at <group>/<kind>_<version>.json", () => {
  const yaml = [
    stringify({ kind: "Namespace", metadata: { name: "x" } }),
    stringify(crd("garage.example", "GarageBucket", { v1: { type: "object" }, v2: {} }))
  ].join("---\n");
  expect(crdSchemas(yaml).map((s) => s.file)).toEqual([
    "garage.example/garagebucket_v1.json",
    "garage.example/garagebucket_v2.json"
  ]);
});

test("writeCrdSchemas: the CRDs of <app>-crds/ and of the vendor directory, once each", () => {
  const dir = tmpDir("crd-schemas-test-");
  const dist = path.join(dir, "dist");
  for (const sub of ["app-crds", "app", "vendor/capi", "vendor/crds"]) {
    fs.mkdirSync(path.join(dir, sub.startsWith("vendor") ? sub : `dist/${sub}`), {
      recursive: true
    });
  }
  const write = (file: string, obj: object) =>
    fs.writeFileSync(path.join(dir, file), stringify(obj));
  write("dist/app-crds/CustomResourceDefinition.a.k8s.yaml", crd("a.example", "A", { v1: {} }));
  // not a -crds directory: not read
  write("dist/app/CustomResourceDefinition.b.k8s.yaml", crd("b.example", "B", { v1: {} }));
  write("vendor/capi/provider.yaml", crd("c.example", "C", { v1beta1: {} }));
  write("vendor/crds/pools.yaml", crd("a.example", "A", { v1: {} }));

  const out = path.join(dir, "schemas");
  const config = { ...DEFAULT_CONFIG, crdSourceDir: dist, vendorDir: path.join(dir, "vendor") };
  expect(writeCrdSchemas(config, out)).toBe(2);
  expect(fs.existsSync(path.join(out, "a.example/a_v1.json"))).toBe(true);
  expect(fs.existsSync(path.join(out, "c.example/c_v1beta1.json"))).toBe(true);
});

test("writeCrdSchemas: the CRDs vendor renders from a chart, deployed by the project or not", () => {
  const dir = tmpDir("crd-schemas-test-");
  fs.writeFileSync(
    path.join(dir, "charts.yaml"),
    "helmCharts:\n  - repo: https://example.com/charts\n    name: app\n    revision: 1.0.0\n"
  );
  const crds = path.join(dir, "vendor/example.com/charts/app@1.0.0.crds");
  fs.mkdirSync(crds, { recursive: true });
  fs.writeFileSync(
    path.join(crds, "ds.d.example.yaml"),
    stringify(crd("d.example", "D", { v1: {} }))
  );
  const config = {
    ...DEFAULT_CONFIG,
    chartsFile: path.join(dir, "charts.yaml"),
    crdSourceDir: path.join(dir, "missing"),
    vendorDir: path.join(dir, "vendor")
  };
  const out = path.join(dir, "schemas");
  expect(writeCrdSchemas(config, out)).toBe(1);
  expect(fs.existsSync(path.join(out, "d.example/d_v1.json"))).toBe(true);
});

test("writeCrdSchemas: the CRDs of every environment of crdSourceDir", () => {
  const dir = tmpDir("crd-schemas-envs-");
  for (const [env, group, kind] of [
    ["a", "a.example", "A"],
    ["b", "b.example", "B"]
  ]) {
    fs.mkdirSync(path.join(dir, env, "app-crds"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, env, "app-crds", "CustomResourceDefinition.x.k8s.yaml"),
      stringify(crd(group, kind, { v1: {} }))
    );
  }
  const out = path.join(dir, "schemas");
  const config = {
    ...DEFAULT_CONFIG,
    crdSourceDir: [path.join(dir, "a"), path.join(dir, "b")],
    vendorDir: path.join(dir, "vendor")
  };
  expect(writeCrdSchemas(config, out)).toBe(2);
  expect(fs.existsSync(path.join(out, "b.example/b_v1.json"))).toBe(true);
});

test("kubeconform: the schemas of the CRDs of the project before the CRDs-catalog", () => {
  const dir = tmpDir("checks-test-");
  fs.writeFileSync(path.join(dir, "charts.yaml"), "k8sApiVersion: 1.37.0\n");
  const args = kubeconformArgs(
    { ...DEFAULT_CONFIG, chartsFile: path.join(dir, "charts.yaml") },
    "/tmp/schemas"
  );
  const locations = args.filter((_, i) => args[i - 1] === "-schema-location");
  expect(locations[0]).toBe("default");
  expect(locations[1]).toBe(
    "/tmp/schemas/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json"
  );
  expect(locations[2]).toMatch(/datreeio\/CRDs-catalog/);
});

test("crdSchemas: a CRD without its group or kind, an error naming it", () => {
  const broken = { ...crd("example.com", "Pool", {}), spec: { names: { kind: "Pool" } } };
  expect(() => crdSchemas(stringify(broken))).toThrow(
    "CustomResourceDefinition pools.example.com: no spec.group or spec.names.kind"
  );
});

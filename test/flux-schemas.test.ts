import * as fs from "fs";
import * as path from "path";
import { stringify } from "yaml";
import {
  FLUX_KINDS,
  FLUX_SCHEMAS_FILE,
  FLUX_VERSION,
  fluxSchemaFile,
  fluxSchemasOf,
  writeFluxSchemas,
  writeFluxSchemasFile
} from "../src/flux-schemas";
import { tmpDir } from "./helpers";

const crd = (group: string, kind: string, version: string) => ({
  apiVersion: "apiextensions.k8s.io/v1",
  kind: "CustomResourceDefinition",
  metadata: { name: `${kind.toLowerCase()}s.${group}` },
  spec: {
    group,
    names: { kind },
    versions: [{ name: version, schema: { openAPIV3Schema: { type: "object", nullable: true } } }]
  }
});

// install.yaml of Flux: its CRDs among the rest
const INSTALL_YAML = [
  { apiVersion: "v1", kind: "Namespace", metadata: { name: "flux-system" } },
  crd("source.toolkit.fluxcd.io", "GitRepository", "v1"),
  crd("source.toolkit.fluxcd.io", "OCIRepository", "v1"),
  crd("kustomize.toolkit.fluxcd.io", "Kustomization", "v1")
]
  .map((d) => stringify(d))
  .join("---\n");

// shipped: `mise run flux-schemas` writes it again after a bump of FLUX_VERSION
test("flux-schemas.json: the schemas of the Flux kinds of the package, at FLUX_VERSION", () => {
  const file = JSON.parse(fs.readFileSync(FLUX_SCHEMAS_FILE, "utf8"));
  expect({ version: file.version, files: Object.keys(file.schemas) }).toEqual({
    version: FLUX_VERSION,
    files: FLUX_KINDS.map(fluxSchemaFile)
  });
});

test("fluxSchemasOf: the schemas of the Flux kinds of the package only, converted", () => {
  expect(fluxSchemasOf(INSTALL_YAML, "2.0.0")).toEqual({
    version: "2.0.0",
    schemas: {
      "source.toolkit.fluxcd.io/gitrepository_v1.json": { type: ["object", "null"] },
      "kustomize.toolkit.fluxcd.io/kustomization_v1.json": { type: ["object", "null"] }
    }
  });
  expect(() =>
    fluxSchemasOf(stringify(crd("source.toolkit.fluxcd.io", "GitRepository", "v1")), "2.0.0")
  ).toThrow("Flux 2.0.0: no CRD of Kustomization kustomize.toolkit.fluxcd.io/v1");
});

test("writeFluxSchemasFile: from install.yaml of FLUX_VERSION", async () => {
  const file = path.join(tmpDir("flux-schemas-test-"), "flux-schemas.json");
  const urls: string[] = [];
  const fetchFn = (async (url: string) => {
    urls.push(url);
    return new Response(INSTALL_YAML);
  }) as typeof fetch;
  await writeFluxSchemasFile({ fetchFn, file });
  expect(urls).toEqual([
    `https://github.com/fluxcd/flux2/releases/download/v${FLUX_VERSION}/install.yaml`
  ]);
  expect(JSON.parse(fs.readFileSync(file, "utf8")).version).toBe(FLUX_VERSION);

  const notFound = (async () => new Response("", { status: 404 })) as typeof fetch;
  await expect(writeFluxSchemasFile({ fetchFn: notFound, file })).rejects.toThrow("HTTP 404");
});

test("writeFluxSchemas: those the project has not, its own CRDs of Flux first", () => {
  const dir = tmpDir("flux-schemas-test-");
  const own = path.join(dir, "kustomize.toolkit.fluxcd.io/kustomization_v1.json");
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, "{}");
  expect(writeFluxSchemas(dir)).toBe(1);
  expect(fs.readFileSync(own, "utf8")).toBe("{}");
  expect(
    JSON.parse(
      fs.readFileSync(path.join(dir, "source.toolkit.fluxcd.io/gitrepository_v1.json"), "utf8")
    )
  ).toHaveProperty("properties.spec");
  expect(writeFluxSchemas(dir)).toBe(0);
});

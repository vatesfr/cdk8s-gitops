import * as fs from "fs";
import * as path from "path";
import { parseAllDocuments } from "yaml";
import { crdSourceDirs, ProjectConfig } from "./config";

// JSON schemas of the custom resources for kubeconform, from the CRDs of the project itself:
// the CRDs its charts deploy (<crdSourceDir>/<app>-crds/) and the ones vendored for import
// (<vendor>/capi/, <vendor>/crds/: Cluster API providers, CRDs created by an operator). They
// are the versions the cluster runs, unlike the CRDs-catalog (latest upstream, and only the
// popular projects): kubeconform tries them first.

// Where a schema goes, as kubeconform finds it with the schema location
// `<dir>/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json` (the layout of the
// CRDs-catalog): kind in lowercase.
export const CRD_SCHEMA_LOCATION = "{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json";

export interface CrdSchema {
  // Relative to the schema directory, e.g. garage.rajsingh.info/garagebucket_v1beta1.json
  readonly file: string;
  readonly schema: object;
}

// OpenAPI v3 (CRD) to JSON schema (kubeconform): the OpenAPI keywords JSON schema does not
// know, done as the openapi2jsonschema script of the CRDs-catalog does.
//   nullable: true                 the type also allows null
//   format: int-or-string          a string or an integer
//   x-kubernetes-int-or-string     same (no `type` in the CRD)
export function toJsonSchema(openApi: unknown): unknown {
  if (Array.isArray(openApi)) {
    return openApi.map(toJsonSchema);
  }
  if (!openApi || typeof openApi !== "object") {
    return openApi;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(openApi)) {
    // the names of `properties` are field names, not keywords: converted as values only
    out[key] =
      key === "properties" && value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJsonSchema(v)]))
        : toJsonSchema(value);
  }
  if (out["x-kubernetes-int-or-string"] === true || out.format === "int-or-string") {
    delete out.type;
    delete out.format;
    out.oneOf = [{ type: "string" }, { type: "integer" }];
  }
  if (out.nullable === true) {
    delete out.nullable;
    if (typeof out.type === "string") {
      out.type = [out.type, "null"];
    }
  }
  return out;
}

// The schemas of the CustomResourceDefinitions of a YAML file (any other object is skipped)
export function crdSchemas(yamlText: string): CrdSchema[] {
  const schemas: CrdSchema[] = [];
  for (const doc of parseAllDocuments(yamlText)) {
    const crd = doc.toJS() as any;
    if (crd?.kind !== "CustomResourceDefinition") {
      continue;
    }
    const { group, names } = crd.spec ?? {};
    for (const version of crd.spec?.versions ?? []) {
      const openApi = version.schema?.openAPIV3Schema;
      if (!openApi) {
        continue;
      }
      schemas.push({
        file: path.join(group, `${String(names.kind).toLowerCase()}_${version.name}.json`),
        schema: toJsonSchema(openApi) as object
      });
    }
  }
  return schemas;
}

function yamlFiles(dir: string, recurse: (name: string) => boolean): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return recurse(entry.name) ? yamlFiles(full, () => false) : [];
    }
    return entry.name.endsWith(".yaml") ? [full] : [];
  });
}

// The files holding the CRDs of the project
export function crdFiles(config: ProjectConfig): string[] {
  return [
    ...crdSourceDirs(config).flatMap((dir) => yamlFiles(dir, (name) => name.endsWith("-crds"))),
    ...yamlFiles(path.join(config.vendorDir, "capi"), () => false),
    ...yamlFiles(path.join(config.vendorDir, "crds"), () => false)
  ].sort();
}

// Writes the schemas of the CRDs of the project to `dir` (layout of CRD_SCHEMA_LOCATION),
// the first one found for a kind and version: the number written.
export function writeCrdSchemas(config: ProjectConfig, dir: string): number {
  const written = new Set<string>();
  for (const file of crdFiles(config)) {
    for (const { file: schemaFile, schema } of crdSchemas(fs.readFileSync(file, "utf8"))) {
      if (written.has(schemaFile)) {
        continue;
      }
      written.add(schemaFile);
      fs.mkdirSync(path.join(dir, path.dirname(schemaFile)), { recursive: true });
      fs.writeFileSync(path.join(dir, schemaFile), JSON.stringify(schema));
    }
  }
  return written.size;
}

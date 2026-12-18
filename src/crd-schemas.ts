import * as fs from "fs";
import * as path from "path";
import { parseAllDocuments } from "yaml";
import { loadChartsYaml } from "./charts-yaml";
import { crdSourceDirs, ProjectConfig, projectPath } from "./config";
import { walkFiles } from "./files";
import { errorMessage } from "./util";
import { crdsDirOf, crdSources } from "./vendor-layout";

// JSON schemas of the custom resources for kubeconform, from the CRDs of the project itself:
// the CRDs `vendor` renders from its charts and manifests (<source>.crds/), the CRDs its apps
// deploy (<crdSourceDir>/<app>-crds/) and the ones vendored for import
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

// What is read of a CustomResourceDefinition, unchecked but group and kind
interface CrdDoc {
  readonly kind?: unknown;
  readonly metadata?: { readonly name?: string };
  readonly spec?: {
    readonly group?: unknown;
    readonly names?: { readonly kind?: unknown };
    readonly versions?: readonly {
      readonly name: string;
      readonly schema?: { readonly openAPIV3Schema?: object };
    }[];
  };
}

// The schemas of the CustomResourceDefinitions of a YAML file (any other object is skipped)
export function crdSchemas(yamlText: string): CrdSchema[] {
  const schemas: CrdSchema[] = [];
  for (const doc of parseAllDocuments(yamlText)) {
    const crd: CrdDoc | null = doc.toJS();
    if (crd?.kind !== "CustomResourceDefinition") {
      continue;
    }
    const group = crd.spec?.group;
    const kind = crd.spec?.names?.kind;
    if (typeof group !== "string" || typeof kind !== "string") {
      throw new Error(
        `CustomResourceDefinition ${crd.metadata?.name}: no spec.group or spec.names.kind`
      );
    }
    for (const version of crd.spec?.versions ?? []) {
      const openApi = version.schema?.openAPIV3Schema;
      if (!openApi) {
        continue;
      }
      schemas.push({
        file: path.join(group, `${kind.toLowerCase()}_${version.name}.json`),
        schema: toJsonSchema(openApi) as object
      });
    }
  }
  return schemas;
}

// The YAML files of `dir`, and of its subdirectories `enter` accepts (not theirs)
const yamlFiles = (dir: string, enter: (name: string) => boolean = () => false): string[] =>
  walkFiles(dir, { ext: ".yaml", enter: (name, depth) => depth === 0 && enter(name) });

// The files holding the CRDs of the project: those of the vendored charts and manifests too,
// even when the project does not deploy them (installed by another project)
export function crdFiles(config: ProjectConfig): string[] {
  const at = (file: string) => projectPath(config, file);
  const charts = fs.existsSync(at(config.chartsFile)) ? loadChartsYaml(at(config.chartsFile)) : {};
  return [
    ...crdSources(charts, config.vendorDir).flatMap((s) => yamlFiles(at(crdsDirOf(s.path)))),
    ...crdSourceDirs(config).flatMap((dir) => yamlFiles(at(dir), (name) => name.endsWith("-crds"))),
    ...yamlFiles(at(path.join(config.vendorDir, "capi"))),
    ...yamlFiles(at(path.join(config.vendorDir, "crds")))
  ].sort();
}

// Writes the schemas of the CRDs of the project to `dir` (layout of CRD_SCHEMA_LOCATION),
// the first one found for a kind and version: the number written.
export function writeCrdSchemas(config: ProjectConfig, dir: string): number {
  const written = new Set<string>();
  for (const file of crdFiles(config)) {
    let schemas: CrdSchema[];
    try {
      schemas = crdSchemas(fs.readFileSync(file, "utf8"));
    } catch (err) {
      throw new Error(`${file}: ${errorMessage(err)}`, { cause: err });
    }
    for (const { file: schemaFile, schema } of schemas) {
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

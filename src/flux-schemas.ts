import * as fs from "fs";
import * as path from "path";
import { crdSchemas } from "./crd-schemas";
import { readJson } from "./files";
import { FLUX_GIT_REPOSITORY, FLUX_KUSTOMIZATION } from "./flux";

// The JSON schemas of the Flux kinds the package generates (FluxApps), shipped with it as
// flux-schemas.json: kubeconform checks them without the network when the project does not
// vendor the CRDs of Flux (the CRDs-catalog, its fallback, is a download at every check, which
// fails at times). `mise run flux-schemas` writes the file again from the CRDs of FLUX_VERSION;
// a test compares its version to FLUX_VERSION, so that a bump of Renovate fails until then.

// renovate: datasource=github-releases depName=fluxcd/flux2 extractVersion=^v(?<version>.*)$
export const FLUX_VERSION = "2.10.2";

export const FLUX_SCHEMAS_FILE = path.join(__dirname, "..", "flux-schemas.json");

export const FLUX_KINDS: readonly { readonly apiVersion: string; readonly kind: string }[] = [
  FLUX_GIT_REPOSITORY,
  FLUX_KUSTOMIZATION
];

export interface FluxSchemas {
  // the version of Flux of the CRDs
  readonly version: string;
  // by file, in the layout of CRD_SCHEMA_LOCATION
  readonly schemas: Readonly<Record<string, object>>;
}

// The file of the schema of a kind, in the layout of CRD_SCHEMA_LOCATION
export function fluxSchemaFile({ apiVersion, kind }: { apiVersion: string; kind: string }): string {
  const [group, version] = apiVersion.split("/");
  return path.posix.join(group, `${kind.toLowerCase()}_${version}.json`);
}

// The schemas of FLUX_KINDS from the manifests of Flux (install.yaml: its CRDs among the rest)
export function fluxSchemasOf(installYaml: string, version: string): FluxSchemas {
  const all = new Map(crdSchemas(installYaml).map((s) => [s.file, s.schema]));
  const schemas: Record<string, object> = {};
  for (const kind of FLUX_KINDS) {
    const file = fluxSchemaFile(kind);
    const schema = all.get(file);
    if (!schema) {
      throw new Error(`Flux ${version}: no CRD of ${kind.kind} ${kind.apiVersion}`);
    }
    schemas[file] = schema;
  }
  return { version, schemas };
}

// Downloads the CRDs of FLUX_VERSION and writes FLUX_SCHEMAS_FILE (`mise run flux-schemas`)
export async function writeFluxSchemasFile({
  fetchFn = fetch,
  file = FLUX_SCHEMAS_FILE
}: { fetchFn?: typeof fetch; file?: string } = {}): Promise<void> {
  const url = `https://github.com/fluxcd/flux2/releases/download/v${FLUX_VERSION}/install.yaml`;
  const response = await fetchFn(url);
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  const schemas = fluxSchemasOf(await response.text(), FLUX_VERSION);
  fs.writeFileSync(file, `${JSON.stringify(schemas)}\n`);
}

// Writes to `dir` the schemas of FLUX_KINDS the project has not (its CRDs of Flux, written
// before by writeCrdSchemas, are the versions its cluster runs): the number written.
export function writeFluxSchemas(
  dir: string,
  { file = FLUX_SCHEMAS_FILE }: { readonly file?: string } = {}
): number {
  const { schemas } = readJson(file) as FluxSchemas;
  let written = 0;
  for (const [schemaFile, schema] of Object.entries(schemas)) {
    const target = path.join(dir, schemaFile);
    if (fs.existsSync(target)) {
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(schema));
    written++;
  }
  return written;
}

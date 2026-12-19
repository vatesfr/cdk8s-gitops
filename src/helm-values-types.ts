import * as fs from "fs";
import * as path from "path";
import type { JSONSchema } from "json-schema-to-typescript";
import { readJson, readYaml } from "./files";
import { CONSOLE, Reporter } from "./report";

export function toPascal(name: string): string {
  return name
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("");
}

// The name of the interface of the values of a chart, as json-schema-to-typescript writes it:
// it upper-cases a letter after digits ("victoria-metrics-k8s-stack" ->
// VictoriaMetricsK8SStackValues), which toPascal alone does not
export function valuesTypeName(chartName: string): string {
  return `${toPascal(chartName)}Values`.replace(/\d+[a-zA-Z]/g, (m) => m.toUpperCase());
}

// The schema of a chart without values.schema.json, inferred from the defaults of its
// values.yaml. An object accepts its keys only: a typo in a key is an error. An empty object,
// an empty array or null accepts anything: the placeholders of free values (`resources: {}`,
// `nodeSelector: {}`). The items of an array have the merged schema of its elements. Only the
// keys of the defaults are known: a value the chart passes through (the spec of a CRD,
// `extraArgs`) is completed where it is set, e.g. `Values & { agent?: { spec?: AgentSpec } }`;
// one that is `{}` replaced (`Omit<Values, "spec"> & { spec?: AgentSpec }`), else its index
// signature still accepts any key.
export function inferValuesSchema(value: unknown): JSONSchema {
  if (value === null || value === undefined) return {};
  if (Array.isArray(value)) {
    if (value.length === 0) return { type: "array" };
    return { type: "array", items: value.map(inferValuesSchema).reduce(mergeSchemas) };
  }
  if (typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) return { type: "object" };
    return {
      type: "object",
      properties: Object.fromEntries(entries.map(([key, v]) => [key, inferValuesSchema(v)])),
      additionalProperties: false
    };
  }
  if (typeof value === "number") return { type: "number" };
  if (typeof value === "boolean") return { type: "boolean" };
  return { type: "string" };
}

// Two objects: the keys of both. Anything else differing: any value
function mergeSchemas(a: JSONSchema, b: JSONSchema): JSONSchema {
  if (a.properties && b.properties) {
    const properties = { ...a.properties };
    for (const [key, schema] of Object.entries(b.properties)) {
      properties[key] = key in properties ? mergeSchemas(properties[key], schema) : schema;
    }
    return { type: "object", properties, additionalProperties: false };
  }
  return JSON.stringify(a) === JSON.stringify(b) ? a : {};
}

// The schema of a chart and where it comes from: its values.schema.json, else inferred from
// its values.yaml (inferValuesSchema). Undefined when it has neither
function chartValuesSchema(
  dir: string,
  root: string
): { schema: JSONSchema; source: string } | undefined {
  const at = (file: string) => (path.isAbsolute(file) ? file : path.join(root, file));
  const schemaFile = path.join(dir, "values.schema.json");
  if (fs.existsSync(at(schemaFile))) {
    return {
      schema: readJson(at(schemaFile)) as JSONSchema,
      source: schemaFile
    };
  }
  const valuesFile = path.join(dir, "values.yaml");
  if (fs.existsSync(at(valuesFile))) {
    return {
      schema: inferValuesSchema(chartDefaultValues(at(dir))),
      source: `${valuesFile} (no values.schema.json: inferred, the keys of the defaults only)`
    };
  }
  return undefined;
}

interface ChartDependency {
  name: string;
  alias?: string;
}

// The default values of a chart as Helm sees them: its values.yaml, and under the key of each
// subchart (its alias, else its name) the defaults of the subchart (charts/<name>/), recursively,
// overridden by those the parent sets. Library charts have no values of their own
export function chartDefaultValues(dir: string): Record<string, unknown> {
  const valuesFile = path.join(dir, "values.yaml");
  const values = fs.existsSync(valuesFile)
    ? ((readYaml(valuesFile, { merge: true }) ?? {}) as Record<string, unknown>)
    : {};
  const chartFile = path.join(dir, "Chart.yaml");
  if (!fs.existsSync(chartFile)) return values;
  const chart = readYaml(chartFile) as { dependencies?: ChartDependency[] };
  for (const dependency of chart.dependencies ?? []) {
    const subchartDir = path.join(dir, "charts", dependency.name);
    const subchartFile = path.join(subchartDir, "Chart.yaml");
    if (!fs.existsSync(subchartFile)) continue;
    if ((readYaml(subchartFile) as { type?: string }).type === "library") {
      continue;
    }
    const key = dependency.alias ?? dependency.name;
    values[key] = mergeValues(chartDefaultValues(subchartDir), values[key]);
  }
  return values;
}

// `override` over `base`, key by key for objects
function mergeValues(base: unknown, override: unknown): unknown {
  if (!isObject(base) || !isObject(override)) return override ?? base;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) merged[key] = mergeValues(base[key], value);
  return merged;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Generates `<outDir>/<chart>.ts` from the chart's `values.schema.json`, or from its
// `values.yaml` without one (chartValuesSchema), exporting a `<Chart>Values` interface to type
// the `values` of the Helm wrapper. Charts with neither are skipped. outDir is emptied first:
// a removed chart leaves no types behind.
// `chartDirs` and `outDir` relative to `root` (the project), unless absolute: the paths of the
// banners and of the messages
export interface HelmValuesTypesOptions {
  // the project (default: the working directory)
  readonly root?: string;
  // the types generated and the charts skipped (default: the console)
  readonly reporter?: Reporter;
}

export async function generateHelmValuesTypes(
  chartDirs: string[],
  outDir: string,
  options: HelmValuesTypesOptions = {}
): Promise<void> {
  const { root = ".", reporter = CONSOLE } = options;
  const at = (file: string) => (path.isAbsolute(file) ? file : path.join(root, file));
  // loaded here only: it loads Prettier on import, with a dynamic import that fails in Jest
  const { compile } = await import("json-schema-to-typescript");
  fs.rmSync(at(outDir), { recursive: true, force: true });
  fs.mkdirSync(at(outDir), { recursive: true });

  for (const dir of chartDirs) {
    const found = chartValuesSchema(dir, root);
    if (!found) {
      reporter.info(`No values.schema.json nor values.yaml in ${dir}, skipping types`);
      continue;
    }
    const { schema, source } = found;

    const chartName = path.basename(dir).replace(/@.*$/, "");
    const typeName = valuesTypeName(chartName);
    schema.title = typeName;

    let ts: string;
    try {
      ts = await compile(schema, typeName, {
        bannerComment: `// Generated by \`cdk8s-gitops vendor\` from ${source}. Do not edit.`,
        cwd: at(dir)
      });
    } catch (err) {
      reporter.warn(`Failed to generate types from ${source}, skipping: ${err}`);
      continue;
    }

    const dest = path.join(outDir, `${chartName}.ts`);
    fs.writeFileSync(at(dest), ts);
    reporter.info(`Generated ${dest} (${typeName})`);
  }
}

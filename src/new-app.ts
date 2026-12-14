import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { ProjectConfig, projectPath } from "./config";
import { readYaml } from "./files";
import { toPascal, valuesTypeName } from "./helm-values-types";
import { errorMessage, escapeRegExp } from "./util";
import { toKey } from "./vendor-layout";

// `cdk8s-gitops new <name> [--resource] [--chart <chart>]`: the scaffold of a new app. Its
// chart in chartsDir (a vendored Helm chart, else plain Kubernetes resources), its namespace
// in the NAMESPACES object of namespacesFile, and its entries in the arrays of
// appRegistrations (its CustomApp, its Flux Kustomization). Every change is computed before
// any file is written: an error leaves the project as it was.

const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export interface NewAppOptions {
  // kebab-case: the directory of the app, its namespace, its file in chartsDir
  readonly name: string;
  // The vendored Helm chart (charts.yaml), when its name is not the one of the app
  readonly chart?: string;
  // Plain Kubernetes resources, even if a chart of this name is vendored
  readonly resource?: boolean;
}

// The names derived from the name of the app, for the templates of appRegistrations:
// {{name}}, {{className}}, {{namespaceKey}}
export interface NewAppNames {
  readonly name: string;
  readonly className: string;
  readonly namespaceKey: string;
}

export function newAppNames(name: string): NewAppNames {
  const className = toPascal(name);
  return { name, className, namespaceKey: className[0].toLowerCase() + className.slice(1) };
}

export function fillTemplate(template: string, names: NewAppNames): string {
  return template.replace(/\{\{(\w+)\}\}/g, (m, key: string) =>
    key in names ? names[key as keyof NewAppNames] : m
  );
}

// The index of the last character of the string or the comment starting at `i` of the
// TypeScript source (its length if it does not end), else `i`
function skipStringOrComment(source: string, i: number): number {
  const c = source[i];
  if (c === '"' || c === "'" || c === "`") {
    for (i++; i < source.length && source[i] !== c; i++) {
      if (source[i] === "\\") {
        i++;
      }
    }
    return i;
  }
  if (source.startsWith("//", i)) {
    const end = source.indexOf("\n", i);
    return end < 0 ? source.length : end;
  }
  if (source.startsWith("/*", i)) {
    const end = source.indexOf("*/", i);
    return end < 0 ? source.length : end + 1;
  }
  return i;
}

// The index of the bracket closing the one at `open` ((, [ or {), skipping the strings and
// the comments of the TypeScript source
export function closingBracket(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const skipped = skipStringOrComment(source, i);
    if (skipped !== i) {
      i = skipped;
    } else if ("([{".includes(source[i])) {
      depth++;
    } else if (")]}".includes(source[i]) && --depth === 0) {
      return i;
    }
  }
  throw new Error(`unbalanced bracket at ${open}`);
}

// A key at the start of an entry of an object literal: an identifier or a string, then ":"
const OBJECT_KEY = /([A-Za-z_$][\w$]*|"[^"\\]*"|'[^'\\]*')\s*:/y;

// The keys of the object literal whose "{" is at `open`: its own, not the ones of the objects
// of its values
function objectKeys(source: string, open: number): string[] {
  const close = closingBracket(source, open);
  const keys: string[] = [];
  let entryStart = true;
  for (let i = open + 1; i < close; i++) {
    const c = source[i];
    const skipped = skipStringOrComment(source, i);
    // whitespace and comments: an entry may still start after them
    if (/\s/.test(c) || (c === "/" && skipped !== i)) {
      i = skipped;
      continue;
    }
    if (entryStart) {
      OBJECT_KEY.lastIndex = i;
      const key = OBJECT_KEY.exec(source)?.[1];
      if (key !== undefined) {
        keys.push(/^["']/.test(key) ? key.slice(1, -1) : key);
      }
      entryStart = false;
    }
    if (skipped !== i) {
      i = skipped; // a string
    } else if ("([{".includes(c)) {
      i = closingBracket(source, i); // a value: an array, an object, a call
    } else if (c === ",") {
      entryStart = true;
    }
  }
  return keys;
}

// The index of the "{" of the object `name` of `source` (`const <name> ... = {`)
function objectOpen(source: string, name: string): number {
  const match = new RegExp(`\\bconst ${escapeRegExp(name)}\\b[^=]*=\\s*\\{`).exec(source);
  if (!match) {
    throw new Error(`no object ${name}`);
  }
  return match.index + match[0].length - 1;
}

// Whether the object `name` of `source` (`const <name> ... = {`) has the key `key`
export function hasObjectKey(source: string, name: string, key: string): boolean {
  return objectKeys(source, objectOpen(source, name)).includes(key);
}

// `line` (an import) added after the imports at the top of `source` (an import may span
// several lines), unless it is already there
export function addImport(source: string, line: string): string {
  if (source.split("\n").includes(line)) {
    return source;
  }
  // the comments and the imports at the top, one by one: the end of the last import
  const token = /\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/|import\b[^"'`;]*["'][^"']*["'][ \t]*;?)/y;
  let end = 0;
  for (let m = token.exec(source); m; m = token.exec(source)) {
    if (m[0].trimStart().startsWith("import")) {
      end = token.lastIndex;
    }
  }
  return end === 0 ? `${line}\n${source}` : `${source.slice(0, end)}\n${line}${source.slice(end)}`;
}

// The entry `key: value` added first in the object `name` of `source` (`const <name> ... = {`).
// Undefined when the object already has this key (a key of another object does not count).
export function addObjectEntry(
  source: string,
  name: string,
  key: string,
  value: string
): string | undefined {
  const open = objectOpen(source, name);
  if (objectKeys(source, open).includes(key)) {
    return undefined;
  }
  // a trailing comma: the formatter removes it if the entry is the only one
  const entry = `\n  ${key}: ${JSON.stringify(value)},`;
  return source.slice(0, open + 1) + entry + source.slice(open + 1);
}

// `entry` added first in the array `name` of `source` (`const <name> ... = [`), unless it is
// already there (whitespace aside)
export function addArrayEntry(source: string, name: string, entry: string): string {
  const match = new RegExp(`\\bconst ${escapeRegExp(name)}\\b[^=]*=\\s*\\[`).exec(source);
  if (!match) {
    throw new Error(`no array ${name}`);
  }
  const open = match.index + match[0].length - 1;
  const strip = (s: string) => s.replace(/\s+/g, "");
  if (strip(source.slice(open + 1, closingBracket(source, open))).includes(strip(entry))) {
    return source;
  }
  return `${source.slice(0, open + 1)}\n  ${entry},${source.slice(open + 1)}`;
}

// The module path of `file` imported from a file of `fromDir` ("./x", "../config")
export function modulePath(fromDir: string, file: string): string {
  const rel = path
    .relative(fromDir, file)
    .replace(/\.(ts|js)$/, "")
    .split(path.sep)
    .join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

// The directory of the imports of `cdk8s import` (importDirectory of cdk8s.yaml)
export function importDirectory(config: ProjectConfig): string {
  const cdk8sFile = projectPath(config, config.cdk8sFile);
  const cdk8s = fs.existsSync(cdk8sFile) ? readYaml(cdk8sFile) : undefined;
  return path.join(path.dirname(config.cdk8sFile), cdk8s?.importDirectory ?? "imports");
}

interface ChartTemplate {
  readonly names: NewAppNames;
  readonly namespaces: string;
  readonly vendorConfig: string;
  readonly constant: string;
  // the module of the types of its values and their name, when `vendor` generated them
  readonly valuesTypes?: { readonly module: string; readonly name: string };
}

export function helmChartSource(t: ChartTemplate): string {
  const values = t.valuesTypes ? `<DeepPartial<${t.valuesTypes.name}>>` : "";
  return `import { Construct } from "constructs";
import { Chart, ${t.valuesTypes ? "DeepPartial, " : ""}Helm } from "@vates/cdk8s-gitops";
import { NAMESPACES } from "${t.namespaces}";
import { ${t.constant} } from "${t.vendorConfig}";
${t.valuesTypes ? `import { ${t.valuesTypes.name} } from "${t.valuesTypes.module}";\n` : ""}
export class ${t.names.className} extends Chart {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    new Helm${values}(this, "${t.names.name}", {
      chart: ${t.constant},
      releaseName: "${t.names.name}",
      namespace: NAMESPACES.${t.names.namespaceKey},
      values: {
        // crds: { enabled: true } // if the chart ships CRDs
      }
    });
  }
}
`;
}

export function resourceChartSource(names: NewAppNames, namespaces: string, k8s: string): string {
  return `import { Construct } from "constructs";
import { Chart } from "@vates/cdk8s-gitops";
import { NAMESPACES } from "${namespaces}";
import * as k8s from "${k8s}";

export class ${names.className} extends Chart {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    const namespace = NAMESPACES.${names.namespaceKey};
    const labels = { app: id };

    new k8s.KubeDeployment(this, "deployment", {
      metadata: { name: id, namespace },
      spec: {
        replicas: 1,
        selector: { matchLabels: labels },
        template: {
          metadata: { labels },
          spec: {
            // the Pod Security level restricted (the default of a namespace): non-root, no
            // privilege escalation, every capability dropped, RuntimeDefault seccomp
            securityContext: { runAsNonRoot: true, seccompProfile: { type: "RuntimeDefault" } },
            containers: [
              {
                name: id,
                // a pinned version, updated by Renovate (e.g. a constant of src/versions.ts);
                // the non-root nginx, listening on 8080
                image: "nginxinc/nginx-unprivileged:1.31-alpine",
                ports: [{ containerPort: 8080 }],
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] }
                }
              }
            ]
          }
        }
      }
    });

    new k8s.KubeService(this, "service", {
      metadata: { name: id, namespace },
      spec: {
        selector: labels,
        ports: [{ port: 80, targetPort: k8s.IntOrString.fromNumber(8080) }]
      }
    });
  }
}
`;
}

// The files `new` writes (path -> content), and what it prints. Throws, before anything is
// written, if the app or its chart is not right.
export function newAppChanges(
  config: ProjectConfig,
  options: NewAppOptions
): { files: Map<string, string>; messages: string[] } {
  const { name } = options;
  if (!KEBAB.test(name)) {
    throw new Error(`invalid name "${name}": kebab-case, e.g. external-secrets`);
  }
  const names = newAppNames(name);
  // the paths of the changes relative to the project, the files read from `at` of them
  const at = (file: string) => projectPath(config, file);
  const chartFile = path.join(config.chartsDir, `${name}.ts`);
  if (fs.existsSync(at(chartFile))) {
    throw new Error(`${chartFile} already exists`);
  }

  // the chart: the vendored one of this name (or --chart), else plain resources
  const chart = options.chart ?? name;
  const constant = `${toKey(chart)}_CHART_DIR`;
  const vendored =
    fs.existsSync(at(config.vendorConfigFile)) &&
    new RegExp(`^export const ${escapeRegExp(constant)}\\b`, "m").test(
      fs.readFileSync(at(config.vendorConfigFile), "utf8")
    );
  if (options.chart !== undefined && !vendored) {
    throw new Error(
      `${constant} not in ${config.vendorConfigFile}: add ${chart} to charts.yaml and vendor it`
    );
  }
  const helm = vendored && !options.resource;

  const messages: string[] = [];
  if (!helm && !options.resource) {
    messages.push(`No vendored chart "${chart}" (${constant}): plain Kubernetes resources`);
  }
  const files = new Map<string, string>();
  const namespaces = modulePath(config.chartsDir, config.namespacesFile);
  if (helm) {
    const typesFile = path.join(config.helmValuesTypesDir, `${chart}.ts`);
    files.set(
      chartFile,
      helmChartSource({
        names,
        namespaces,
        vendorConfig: modulePath(config.chartsDir, config.vendorConfigFile),
        constant,
        valuesTypes: fs.existsSync(at(typesFile))
          ? { module: modulePath(config.chartsDir, typesFile), name: valuesTypeName(chart) }
          : undefined
      })
    );
  } else {
    const k8s = path.join(importDirectory(config), "k8s");
    files.set(chartFile, resourceChartSource(names, namespaces, modulePath(config.chartsDir, k8s)));
  }
  messages.push(`Created ${chartFile}${helm ? ` (Helm chart ${chart})` : ""}`);

  // read once, changed in turn: a file may be both the namespaces file and a registration one
  const read = (file: string) => files.get(file) ?? fs.readFileSync(at(file), "utf8");
  const edit = (file: string, change: (source: string) => string | undefined) => {
    try {
      const changed = change(read(file));
      if (changed !== undefined) {
        files.set(file, changed);
      }
      return changed !== undefined;
    } catch (err) {
      throw new Error(`${file}: ${errorMessage(err)}`, { cause: err });
    }
  };

  if (
    edit(config.namespacesFile, (s) => addObjectEntry(s, "NAMESPACES", names.namespaceKey, name))
  ) {
    messages.push(`Added NAMESPACES.${names.namespaceKey} to ${config.namespacesFile}`);
  }
  for (const registration of config.appRegistrations) {
    const entry = fillTemplate(registration.entry, names);
    edit(registration.file, (source) => {
      let changed = addArrayEntry(source, registration.array, entry);
      if (entry.includes(names.className)) {
        const module = modulePath(path.dirname(registration.file), chartFile);
        changed = addImport(changed, `import { ${names.className} } from "${module}";`);
      }
      return changed;
    });
    messages.push(`Added ${name} to ${registration.array} of ${registration.file}`);
  }
  return { files, messages };
}

// Writes the changes of newAppChanges, then formats them with the Prettier of the project
export function newApp(config: ProjectConfig, options: NewAppOptions, format = true): void {
  writeChanges(config, newAppChanges(config, options), format);
}

// Writes `files` (path of the project -> content), prints `messages`, then formats the files
// with the Prettier of the project
export function writeChanges(
  config: ProjectConfig,
  { files, messages }: { files: Map<string, string>; messages: string[] },
  format: boolean
): void {
  for (const [file, content] of files) {
    fs.mkdirSync(path.dirname(projectPath(config, file)), { recursive: true });
    fs.writeFileSync(projectPath(config, file), content);
  }
  messages.forEach((m) => console.log(m));
  if (format) {
    const prettier = spawnSync("npx", ["--no-install", "prettier", "--write", ...files.keys()], {
      cwd: config.root,
      stdio: ["ignore", "ignore", "inherit"]
    });
    if (prettier.status !== 0) {
      console.warn("Not formatted: Prettier failed or is not installed");
    }
  }
}

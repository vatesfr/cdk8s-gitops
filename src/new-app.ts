import * as fs from "fs";
import * as path from "path";
import { ProjectConfig, projectPath } from "./config";
import { toPascal, valuesTypeName } from "./helm-values-types";
import { importDirectory } from "./imports";
import { fillTemplate } from "./templates";
import { addArrayEntry, addImport, addObjectEntry, modulePath } from "./source-edit";
import { errorMessage, escapeRegExp } from "./util";
import { toKey } from "./vendor-layout";
import { runProcess } from "./process";
import { CONSOLE, Reporter } from "./report";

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
  // newApp: format the files written with the Prettier of the project (default true)
  readonly format?: boolean;
  // newApp: what it created and added (default: the console)
  readonly reporter?: Reporter;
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
        // its values (its CRDs: crdValues of charts.yaml, merged)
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
export function newApp(config: ProjectConfig, options: NewAppOptions): void {
  writeChanges(config, newAppChanges(config, options), options);
}

// Writes `files` (path of the project -> content), prints `messages`, then formats the files
// with the Prettier of the project
export function writeChanges(
  config: ProjectConfig,
  { files, messages }: { files: Map<string, string>; messages: string[] },
  {
    format = true,
    reporter = CONSOLE
  }: { readonly format?: boolean; readonly reporter?: Reporter } = {}
): void {
  for (const [file, content] of files) {
    fs.mkdirSync(path.dirname(projectPath(config, file)), { recursive: true });
    fs.writeFileSync(projectPath(config, file), content);
  }
  messages.forEach((m) => reporter.info(m));
  if (format) {
    const prettier = runProcess("npx", ["--no-install", "prettier", "--write", ...files.keys()], {
      cwd: config.root,
      stdout: "ignore"
    });
    if (prettier.status !== 0) {
      reporter.warn("Not formatted: Prettier failed or is not installed");
    }
  }
}

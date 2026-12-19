import * as fs from "fs";
import * as path from "path";
import { DEFAULT_CONFIG, ProjectConfig } from "../src/config";
import { newApp, newAppChanges, newAppNames } from "../src/new-app";
import {
  addArrayEntry,
  addImport,
  addObjectEntry,
  closingBracket,
  hasObjectKey
} from "../src/source-edit";
import { fillTemplate } from "../src/templates";
import { tmpDir, writeFiles } from "./helpers";

test("newAppNames, fillTemplate", () => {
  const names = newAppNames("victoria-metrics-k8s-stack");
  expect(names).toEqual({
    name: "victoria-metrics-k8s-stack",
    className: "VictoriaMetricsK8sStack",
    namespaceKey: "victoriaMetricsK8sStack"
  });
  expect(fillTemplate('{ dir: "{{name}}", c: {{className}}, x: {{other}} }', names)).toBe(
    '{ dir: "victoria-metrics-k8s-stack", c: VictoriaMetricsK8sStack, x: {{other}} }'
  );
});

test("closingBracket: strings and comments skipped", () => {
  const source = 'const A = { a: "}", b: [1, 2], // }\n c: `}` /* } */ };';
  expect(closingBracket(source, source.indexOf("{"))).toBe(source.length - 2);
});

describe("addImport", () => {
  const line = 'import { New } from "./charts/new";';

  test("after the last import, even one on several lines", () => {
    const source = `// header
import * as path from "path";
import {
  A,
  B
} from "./a";

const x = 1;
`;
    expect(addImport(source, line)).toBe(`// header
import * as path from "path";
import {
  A,
  B
} from "./a";
${line}

const x = 1;
`);
  });

  test("a comment after the imports is not an import", () => {
    const source = 'import { A } from "./a";\n// the apps\nconst x = 1;\n';
    expect(addImport(source, line)).toBe(
      `import { A } from "./a";\n${line}\n// the apps\nconst x = 1;\n`
    );
  });

  test("at the top without imports, once only", () => {
    expect(addImport("const x = 1;\n", line)).toBe(`${line}\nconst x = 1;\n`);
    expect(addImport(`${line}\nconst x = 1;\n`, line)).toBe(`${line}\nconst x = 1;\n`);
  });
});

describe("addObjectEntry", () => {
  const source = `export const SECRETS = {
  alertsWebhook: "alerts-webhook"
};

export const NAMESPACES = {
  // the Grafana of the cluster
  grafana: "grafana"
};
`;

  test("first in the object", () => {
    expect(addObjectEntry(source, "NAMESPACES", "fooBar", "foo-bar")).toContain(
      'export const NAMESPACES = {\n  fooBar: "foo-bar",\n  // the Grafana'
    );
  });

  test("the key of another object does not count, the one of this object does", () => {
    expect(addObjectEntry(source, "NAMESPACES", "alertsWebhook", "alerts-webhook")).toContain(
      'NAMESPACES = {\n  alertsWebhook: "alerts-webhook",'
    );
    expect(addObjectEntry(source, "NAMESPACES", "grafana", "grafana")).toBeUndefined();
  });

  test("no such object", () => {
    expect(() => addObjectEntry(source, "OTHER", "a", "a")).toThrow("no object OTHER");
  });
});

test("hasObjectKey: the keys of the object, not of the objects of its values", () => {
  const source = `const NAMESPACES = {
  // grafana: "commented"
  monitoring: { grafana: "monitoring", list: [{ loki: "x" }] },
  "quoted-key": "q", 'single': "s",
  call: f({ inCall: 1 }),
  text: "a, b: c"
};`;
  for (const key of ["monitoring", "quoted-key", "single", "call", "text"]) {
    expect(hasObjectKey(source, "NAMESPACES", key)).toBe(true);
  }
  for (const key of ["grafana", "loki", "inCall", "b"]) {
    expect(hasObjectKey(source, "NAMESPACES", key)).toBe(false);
  }
  expect(addObjectEntry(source, "NAMESPACES", "grafana", "grafana")).toContain(
    'NAMESPACES = {\n  grafana: "grafana",'
  );
  // a name is not a RegExp
  expect(() => hasObjectKey(source, "NAME.PACES", "a")).toThrow("no object NAME.PACES");
});

test("addArrayEntry: first, not twice, the array found by its name", () => {
  const source = 'const APPS: App[] = [\n  { dir: "a" }\n];\nconst FLUX_APPS = [];\n';
  const added = addArrayEntry(source, "FLUX_APPS", '{ dir: "b" }');
  expect(added).toBe(
    'const APPS: App[] = [\n  { dir: "a" }\n];\nconst FLUX_APPS = [\n  { dir: "b" },];\n'
  );
  expect(addArrayEntry(added, "FLUX_APPS", '{dir:"b"}')).toBe(added);
  expect(() => addArrayEntry(source, "NONE", "{}")).toThrow("no array NONE");
});

describe("new", () => {
  // the layout of internal-it-kubernetes-1: two registrations, the app and its Kustomization
  const CONFIG: ProjectConfig = {
    ...DEFAULT_CONFIG,
    appRegistrations: [
      {
        file: "src/main.ts",
        array: "APPS",
        entry:
          '{ outdir: `${PROD_DIR}/{{name}}`, name: "{{name}}", build: (app, name) => new {{className}}(app, name) }'
      },
      { file: "src/charts/fluxcd-apps.ts", array: "FLUX_APPS", entry: '{ dir: "{{name}}" }' }
    ]
  };
  const STACK_DIR = "vendor/ghcr.io/victoriametrics/victoria-metrics-k8s-stack@0.98.1";
  const FILES: Record<string, string> = {
    "cdk8s.yaml": "importDirectory: src/imports\n",
    "src/config-vendor.ts": `export const VICTORIA_METRICS_K8S_STACK_CHART_DIR =\n  "${STACK_DIR}";\n`,
    "src/imports/helm-values/victoria-metrics-k8s-stack.ts":
      "export interface VictoriaMetricsK8SStackValues {}\n",
    "src/config.ts": `export const SECRETS = {\n  litellm: "litellm"\n};\n\nexport const NAMESPACES = {\n  grafana: "grafana"\n};\n`,
    "src/main.ts": `import { PROD_DIR } from "./config";
import {
  FLUX_APPS
} from "./charts/fluxcd-apps";

const APPS: AppDefinition[] = [
  { outdir: \`\${PROD_DIR}/grafana\`, name: "grafana", build: (app, name) => new Grafana(app, name) }
];
`,
    "src/charts/fluxcd-apps.ts": 'export const FLUX_APPS: FluxApp[] = [\n  { dir: "grafana" }\n];\n'
  };

  let dir: string;
  let config: ProjectConfig;
  beforeEach(() => {
    dir = tmpDir("new-app-test-");
    writeFiles(dir, FILES);
    config = { ...CONFIG, root: dir };
  });
  // a file of the project
  const read = (file: string) => fs.readFileSync(path.join(dir, file), "utf8");

  test("a vendored chart: its values typed by the name vendor generates", () => {
    const { files } = newAppChanges(config, { name: "victoria-metrics-k8s-stack" });
    const chart = files.get("src/charts/victoria-metrics-k8s-stack.ts")!;
    expect(chart).toContain(
      'import { VictoriaMetricsK8SStackValues } from "../imports/helm-values/victoria-metrics-k8s-stack";'
    );
    expect(chart).toContain("new Helm<DeepPartial<VictoriaMetricsK8SStackValues>>");
    expect(chart).toContain(
      'import { VICTORIA_METRICS_K8S_STACK_CHART_DIR } from "../config-vendor";'
    );
    expect(chart).toContain('import { NAMESPACES } from "../config";');
    expect(chart).toContain("namespace: NAMESPACES.victoriaMetricsK8sStack,");
  });

  test("every registration: the app and its Flux Kustomization, the class imported", () => {
    newApp(config, { name: "foo-bar", format: false });
    const main = read("src/main.ts");
    expect(main).toContain(
      '} from "./charts/fluxcd-apps";\nimport { FooBar } from "./charts/foo-bar";\n'
    );
    expect(main).toContain(
      'const APPS: AppDefinition[] = [\n  { outdir: `${PROD_DIR}/foo-bar`, name: "foo-bar", build: (app, name) => new FooBar(app, name) },'
    );
    const flux = read("src/charts/fluxcd-apps.ts");
    expect(flux).toContain('FLUX_APPS: FluxApp[] = [\n  { dir: "foo-bar" },');
    // no class in the entry: no import
    expect(flux).not.toContain("import");
    expect(read("src/config.ts")).toContain('NAMESPACES = {\n  fooBar: "foo-bar",');
  });

  test("plain resources: the k8s import of importDirectory, the port the image listens on", () => {
    newApp(config, { name: "foo-bar", format: false });
    const chart = read("src/charts/foo-bar.ts");
    expect(chart).toContain('import * as k8s from "../imports/k8s";');
    expect(chart).toContain("containerPort: 8080");
    expect(chart).toContain("fromNumber(8080)");
    expect(chart).not.toContain(":latest");
  });

  test("a namespace key of another object (SECRETS) is still added to NAMESPACES", () => {
    newApp(config, { name: "litellm", format: false });
    expect(read("src/config.ts")).toContain('NAMESPACES = {\n  litellm: "litellm",');
  });

  test("--chart: a chart of another name; one not vendored fails", () => {
    const { files } = newAppChanges(config, {
      name: "monitoring",
      chart: "victoria-metrics-k8s-stack"
    });
    expect(files.get("src/charts/monitoring.ts")).toContain(
      "export class Monitoring extends Chart"
    );
    expect(files.get("src/charts/monitoring.ts")).toContain("VICTORIA_METRICS_K8S_STACK_CHART_DIR");
    expect(() => newAppChanges(config, { name: "monitoring", chart: "prometheus" })).toThrow(
      "PROMETHEUS_CHART_DIR not in src/config-vendor.ts"
    );
  });

  test("--resource: plain resources even if the chart is vendored", () => {
    const { files } = newAppChanges(config, { name: "victoria-metrics-k8s-stack", resource: true });
    expect(files.get("src/charts/victoria-metrics-k8s-stack.ts")).toContain("KubeDeployment");
  });

  test("an error writes nothing: an array not found, an existing chart, a bad name", () => {
    const broken = {
      ...config,
      appRegistrations: [
        ...config.appRegistrations,
        { file: "src/main.ts", array: "NONE", entry: "{}" }
      ]
    };
    expect(() => newApp(broken, { name: "foo-bar", format: false })).toThrow(
      "src/main.ts: no array NONE"
    );
    expect(fs.existsSync(path.join(dir, "src/charts/foo-bar.ts"))).toBe(false);
    for (const [file, content] of Object.entries(FILES)) {
      expect(read(file)).toBe(content);
    }

    newApp(config, { name: "foo-bar", format: false });
    expect(() => newApp(config, { name: "foo-bar", format: false })).toThrow("already exists");
    expect(() => newApp(config, { name: "Foo_bar", format: false })).toThrow("kebab-case");
  });
});

import { crdSourceDirs, DEFAULT_CONFIG } from "../config";
import { readJson } from "../files";
import { PACKAGE_JSON_FILE, packageVersion } from "../renovate-preset";
import { fillTemplate, readTemplate } from "../templates";
import { GIT_SECRET, InitOptions, k8sApiVersion } from "./options";
import { CDK8S_CLI_VERSION } from "./versions";

// The files of the cdk8s project of init (paths of the project -> content), in the layout of
// DEFAULT_CONFIG: a Namespaces app, the Flux Kustomizations applying cdk8s-dist/<cluster>/, the
// tests of the Pod Security levels.

// The files of the project read as they are from templates/init/cdk8s/
const STATIC_FILES = [
  ".prettierrc",
  ".prettierignore",
  "eslint.config.js",
  "jest.config.js",
  "tsconfig.json",
  "tsconfig.test.json"
];

export function projectFiles(o: InitOptions): Map<string, string> {
  const files = new Map<string, string>();
  const template = (file: string) => readTemplate(`init/cdk8s/${file}`);
  const filled = (file: string, values: Readonly<Record<string, string>>) =>
    files.set(file, fillTemplate(template(file), values));

  files.set("package.json", packageJson(o));
  // /lib/: the output of tsc only, not a directory src/lib/ of the code
  files.set(
    ".gitignore",
    ["node_modules/", "/lib/", ...(o.sops ? ["src/secrets/"] : [])].join("\n") + "\n"
  );
  for (const file of STATIC_FILES) {
    files.set(file, template(file));
  }
  // rewritten by update-imports (the CRDs it finds): k8s only until then
  filled("cdk8s.yaml", { distDir: DEFAULT_CONFIG.distDir, k8sApiVersion: k8sApiVersion(o) });
  filled("charts.yaml", { k8sApiVersion: k8sApiVersion(o) });
  filled("src/main.ts", {
    secretsFirst: o.sops ? ",\n  // and the Secrets of cdk8s-secrets/ it uses" : "",
    secretsFound: o.sops ? ",\n  // the apps using a Secret of cdk8s-secrets/" : "",
    secrets: o.sops
      ? ", {\n      secretsDir: `" +
        DEFAULT_CONFIG.secretsDistDir +
        "/${env.name}`,\n" +
        "      // the Secrets the apps use that an operator or a person creates: <namespace>/<name>\n" +
        "      externalSecrets: []\n    }"
      : "",
    gitSecret: GIT_SECRET,
    gitUrl: JSON.stringify(o.gitUrl),
    secretsPath: o.sops ? "    secretsPath: `cdk8s-secrets/${env.name}`," : ""
  });
  filled("src/config.ts", {
    // after a blank line
    secrets: o.sops
      ? "\n// The names of the Secrets of src/secrets/ (gitignored, `mise sops`), for the charts\n" +
        "export const SECRETS = {};\n"
      : ""
  });
  filled("src/environments.ts", environmentsValues(o));
  if (o.renovate) {
    files.set("src/versions.ts", template("src/versions.ts"));
  }
  if (o.sops) {
    files.set("src/secrets.example/canary.ts", template("src/secrets.example/canary.ts"));
  }
  files.set("test/clusters.test.ts", template("test/clusters.test.ts"));
  return files;
}

// The versions of the tooling: the ones of this package (its own version, its peers)
function packageJson(o: InitOptions): string {
  const own = readJson(PACKAGE_JSON_FILE) as {
    devDependencies: Record<string, string>;
  };
  const pick = (names: string[]) =>
    Object.fromEntries(names.map((n) => [n, own.devDependencies[n]]));
  // the CRDs of every cluster (each its apps), unless the default
  const crdSourceDir = o.clusters.map((c) => `${DEFAULT_CONFIG.distDir}/${c}`);
  const config = {
    ...(crdSourceDir.join() === crdSourceDirs(DEFAULT_CONFIG).join() ? {} : { crdSourceDir }),
    // without sops no .sops.yaml: the default steps but check-secrets (the hook still checks
    // the staged files)
    ...(o.sops ? {} : { ciSteps: DEFAULT_CONFIG.ciSteps.filter((s) => s !== "check-secrets") })
  };
  return (
    JSON.stringify(
      {
        name: o.name,
        version: "0.1.0",
        private: true,
        scripts: {
          build: "tsc",
          synth: "npm run build && cdk8s-gitops synth",
          vendor: "cdk8s-gitops vendor && prettier --write --log-level warn src/config-vendor.ts",
          "update-imports": "cdk8s-gitops update-imports && cdk8s import --check-upgrade=false",
          new: "cdk8s-gitops new",
          lint: 'eslint "src/**/*.ts" "test/**/*.ts"',
          format: 'prettier --write "src/**/*.ts" "test/**/*.ts"',
          test: "jest"
        },
        dependencies: {
          "@vates/cdk8s-gitops": `^${packageVersion()}`,
          ...pick(["cdk8s", "constructs"])
        },
        devDependencies: {
          "cdk8s-cli": CDK8S_CLI_VERSION,
          ...pick([
            "@eslint/js",
            "@types/jest",
            "@types/node",
            "eslint",
            "jest",
            "prettier",
            "ts-jest",
            "typescript",
            "typescript-eslint"
          ])
        },
        ...(Object.keys(config).length > 0 ? { "cdk8s-gitops": config } : {})
      },
      null,
      2
    ) + "\n"
  );
}

// The environments of src/environments.ts: one per cluster
function environmentsValues(o: InitOptions): Readonly<Record<string, string>> {
  const key = (c: string) => (/^[a-z]\w*$/i.test(c) ? c : JSON.stringify(c));
  return {
    environmentNames: o.clusters.map((c) => JSON.stringify(c)).join(" | "),
    environments: o.clusters
      .map((c) => `  ${key(c)}: { name: ${JSON.stringify(c)}, gitRef: { branch: "main" } }`)
      .join(",\n"),
    distDir: DEFAULT_CONFIG.distDir,
    cluster: o.clusters[0]
  };
}

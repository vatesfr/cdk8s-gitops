const js = require("@eslint/js");
const tseslint = require("typescript-eslint");

// The modules of the tooling (tooling.ts, @vates/cdk8s-gitops/tooling): the commands, their
// packages (json-schema-to-typescript...). The other modules of src/, the constructs and the
// helpers of the tests of a project (index.ts), never import them: the synth loads none.
const TOOLING = [
  "automerge",
  "automerge-cli",
  "check-images",
  "check-namespaces",
  "check-vendor",
  "check-versions",
  "checks",
  "ci",
  "cli",
  "crd-schemas",
  "flux-schemas",
  "forge",
  "git",
  "helm-values-types",
  "imports",
  "init",
  "init/mise",
  "init/options",
  "init/project",
  "init/repository",
  "init/versions",
  "init/vscode",
  "init/workflows",
  "new-app",
  "new-secret",
  "pin-images",
  "process",
  "renovate-preset",
  "report",
  "secrets",
  "secrets-age",
  "secrets-check",
  "sops",
  "sops-config",
  "source-edit",
  "source-crds",
  "templates",
  "tooling",
  "upgrade",
  "vendor"
];

module.exports = tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // templates/: the files of a project, with their {{keys}} (and their own eslint.config.js),
    // checked once filled (test/init.test.ts)
    ignores: ["lib/", "node_modules/", "coverage/", "templates/"]
  },
  {
    files: ["**/*.js"],
    languageOptions: { sourceType: "commonjs", globals: { module: "writable", require: "readonly", process: "readonly" } },
    rules: { "@typescript-eslint/no-require-imports": "off" }
  },
  {
    rules: { "@typescript-eslint/no-explicit-any": "off" }
  },
  {
    // the logic writes to the Reporter it is given (report.ts, AGENTS.md); the console is for
    // the entry points, and cilium-preflight, a script of the runtime (which has no Reporter)
    files: ["src/**/*.ts"],
    ignores: [
      "src/cli.ts",
      "src/automerge-cli.ts",
      "src/pinned-images-exporter-main.ts",
      "src/xo/tokens-exporter-main.ts",
      "src/report.ts",
      "src/cilium-preflight.ts"
    ],
    rules: { "no-console": "error" }
  },
  {
    // the child processes start in process.ts (AGENTS.md); automerge-cli holds the token and
    // imports the modules of node only, cilium-preflight is of the runtime
    files: ["src/**/*.ts"],
    ignores: ["src/process.ts", "src/automerge-cli.ts", "src/cilium-preflight.ts"],
    // the rule of typescript-eslint: the one of eslint is set below, for the tooling
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { paths: [{ name: "child_process", message: "through src/process.ts (AGENTS.md)" }] }
      ]
    }
  },
  {
    files: ["src/**/*.ts"],
    // secrets: a directory of the tooling (src/secrets/), imported as ./secrets
    ignores: [...TOOLING.map((m) => `src/${m}.ts`), "src/secrets/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: TOOLING.map((m) => ({
            name: `./${m}`,
            message: "a module of the tooling: the constructs never import it (eslint.config.js)"
          }))
        }
      ]
    }
  }
);

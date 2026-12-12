const js = require("@eslint/js");
const tseslint = require("typescript-eslint");

// The modules of the tooling (tooling.ts, @vates/cdk8s-gitops/tooling): the commands, their
// packages (json-schema-to-typescript...). The other modules of src/, the constructs and the
// helpers of the tests of a project (index.ts), never import them: the synth loads none.
// index.ts aside, until its deprecated re-exports of the tooling are removed.
const TOOLING = [
  "automerge",
  "automerge-cli",
  "check-images",
  "check-vendor",
  "check-versions",
  "checks",
  "ci",
  "cli",
  "crd-schemas",
  "helm-values-types",
  "imports",
  "init",
  "new-app",
  "new-secret",
  "pin-images",
  "renovate-preset",
  "secrets",
  "secrets-check",
  "tooling",
  "upgrade",
  "vendor"
];

module.exports = tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ["lib/", "node_modules/", "coverage/"]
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
    files: ["src/**/*.ts"],
    ignores: ["src/index.ts", ...TOOLING.map((m) => `src/${m}.ts`)],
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

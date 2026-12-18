import * as path from "path";
import { DEFAULT_CONFIG } from "../config";
import { InitOptions, PROJECT_DIR } from "./options";

// The settings of VS Code for the repository (.vscode/), opened at its root: the extensions it
// proposes, and their settings for the project in PROJECT_DIR. TypeScript needs none: the
// completion, the documentation on hover and the errors of the code come with VS Code.

export const VSCODE_DIR = ".vscode";

// Prettier and ESLint, as `mise ci` runs them; YAML, for the schema of charts.yaml (its first line)
export const VSCODE_EXTENSIONS = [
  "esbenp.prettier-vscode",
  "dbaeumer.vscode-eslint",
  "redhat.vscode-yaml"
];

// The files of .vscode/ (path relative to the repository -> content)
export function vscodeFiles(options: InitOptions): Map<string, string> {
  // a path of the project, from the root of the repository
  const project = (file: string) => path.posix.normalize(path.posix.join(PROJECT_DIR, file));
  // written by a command, never by hand: the synth, import, vendor, secrets encrypt
  const generated = [
    DEFAULT_CONFIG.distDir,
    path.posix.dirname(DEFAULT_CONFIG.helmValuesTypesDir),
    DEFAULT_CONFIG.vendorDir,
    ...(options.sops ? [DEFAULT_CONFIG.secretsDistDir, DEFAULT_CONFIG.encryptedSecretsDir] : [])
  ];
  const settings = {
    // the TypeScript of the project, the one of `mise synth`
    "typescript.tsdk": project("node_modules/typescript/lib"),
    "typescript.enablePromptUseWorkspaceTsdk": true,
    "[typescript]": {
      "editor.defaultFormatter": "esbenp.prettier-vscode",
      "editor.formatOnSave": true
    },
    // eslint.config.js is in the project, not at the root
    "eslint.workingDirectories": [PROJECT_DIR],
    "files.readonlyInclude": Object.fromEntries(
      generated.map((dir) => [`${project(dir)}/**`, true])
    )
  };
  return new Map([
    [
      `${VSCODE_DIR}/extensions.json`,
      JSON.stringify({ recommendations: VSCODE_EXTENSIONS }, null, 2) + "\n"
    ],
    [`${VSCODE_DIR}/settings.json`, JSON.stringify(settings, null, 2) + "\n"]
  ]);
}

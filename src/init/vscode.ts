import * as path from "path";
import { DEFAULT_CONFIG } from "../config";
import { PROJECT_DIR } from "./options";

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

// The files of .vscode/ (path relative to the repository -> content), for a repository with
// sops or not
export function vscodeFiles(options: { readonly sops: boolean }): Map<string, string> {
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// `value` with what `wanted` has that it has not: the keys missing added, at every level of an
// object, the items missing appended to an array. A value of the project is never changed
function withMissing(value: unknown, wanted: unknown): unknown {
  if (isObject(value) && isObject(wanted)) {
    const merged: Record<string, unknown> = { ...value };
    for (const [key, v] of Object.entries(wanted)) {
      merged[key] = key in value ? withMissing(value[key], v) : v;
    }
    return merged;
  }
  if (Array.isArray(value) && Array.isArray(wanted)) {
    return [...value, ...wanted.filter((v) => !value.includes(v))];
  }
  return value;
}

// `content` (a file of .vscode/ of the repository) with what `wanted` (the one of init) has that
// it has not, its values kept; undefined when nothing is missing. An extension the project lists
// in unwantedRecommendations is not recommended again. Throws on a file that is not plain JSON
// (VS Code allows comments): the project merges it by hand
export function upgradeVscodeFile(content: string, wanted: string): string | undefined {
  const current: unknown = JSON.parse(content);
  const target = JSON.parse(wanted) as Record<string, unknown>;
  if (isObject(current) && Array.isArray(current.unwantedRecommendations)) {
    const unwanted = current.unwantedRecommendations as unknown[];
    target.recommendations = (target.recommendations as unknown[]).filter(
      (e) => !unwanted.includes(e)
    );
  }
  const merged = withMissing(current, target);
  return JSON.stringify(merged) === JSON.stringify(current)
    ? undefined
    : JSON.stringify(merged, null, 2) + "\n";
}

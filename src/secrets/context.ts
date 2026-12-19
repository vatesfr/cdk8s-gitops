import * as fs from "fs";
import * as path from "path";
import { ProjectConfig, projectPath } from "../config";
import { CONSOLE, Reporter } from "../report";
import { SOPS, Sops } from "../sops";
import { KEBAB } from "../util";

// What the functions of the secrets work with: the project, the paths of its secrets, sops, and
// where to say what they do. Each exported function builds it once, from its options.

export interface SecretsOptions {
  // sops (default: the one of the machine): another for a test, or a script
  readonly sops?: Sops;
  // what is decrypted, encrypted, deleted (default: the console)
  readonly reporter?: Reporter;
}

export interface SecretsContext {
  // the project as given, its paths relative to its root: for git, and the messages
  readonly project: ProjectConfig;
  // the project with the paths of the secrets from the working directory (its root joined): the
  // paths the files are read and written at
  readonly config: ProjectConfig;
  readonly sops: Sops;
  readonly reporter: Reporter;
}

export function secretsContext(
  project: ProjectConfig,
  options: SecretsOptions = {}
): SecretsContext {
  const at = (file: string) => projectPath(project, file);
  return {
    project,
    config: {
      ...project,
      root: ".",
      secretsDir: at(project.secretsDir),
      encryptedSecretsDir: at(project.encryptedSecretsDir),
      secretsDistDir: at(project.secretsDistDir),
      compiledSecretsDir: at(project.compiledSecretsDir),
      environmentsModule: at(project.environmentsModule)
    },
    sops: options.sops ?? SOPS,
    reporter: options.reporter ?? CONSOLE
  };
}

// A path from the working directory (SecretsContext.config), as printed: relative to the project
export const shown = (ctx: SecretsContext, file: string): string =>
  path.relative(ctx.project.root, file) || ".";

export const sopsConfigFile = (root: string): string => path.join(root, ".sops.yaml");

// Editor swap/backup files (.app.ts.swp, app.ts~): not secret code, never encrypted
export function isJunk(file: string): boolean {
  const name = path.basename(file);
  return name.startsWith(".") || name.endsWith("~");
}

// The directory of the project, relative to the repository root ("" at the root)
export function projectDir(config: ProjectConfig, root: string): string {
  return path
    .relative(fs.realpathSync(root), fs.realpathSync(config.root))
    .split(path.sep)
    .join("/");
}

// Fails unless `name` can be the name of an app of the secrets
export function validateApp(name: string): void {
  if (!KEBAB.test(name)) {
    throw new Error(`invalid name "${name}": kebab-case, e.g. external-secrets`);
  }
}

import * as fs from "fs";
import * as path from "path";
import { ProjectConfig } from "../config";
import { secretsContext, SecretsOptions, shown, validateApp } from "./context";

// `secrets remove <app>`: the secrets of an app deleted, no key needed: its code in clear and
// encrypted, its example, its Secrets of every environment (the directories of secretsDistDir).
// Returns what was deleted (paths of the project); throws if the app has no secrets.
export function removeSecrets(
  project: ProjectConfig,
  name: string,
  options: SecretsOptions = {}
): string[] {
  const ctx = secretsContext(project, options);
  const { config } = ctx;
  validateApp(name);
  const envs = fs.existsSync(config.secretsDistDir)
    ? fs
        .readdirSync(config.secretsDistDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => path.join(config.secretsDistDir, e.name, name))
    : [];
  const paths = [
    path.join(config.secretsDir, `${name}.ts`),
    path.join(config.encryptedSecretsDir, `${name}.ts.sops`),
    path.join(`${config.secretsDir}.example`, `${name}.ts`),
    ...envs
  ].filter((p) => fs.existsSync(p));
  if (paths.length === 0) {
    throw new Error(`${name}: no secrets (${project.encryptedSecretsDir}/${name}.ts.sops)`);
  }
  for (const p of paths) {
    fs.rmSync(p, { recursive: true });
    ctx.reporter.info(`Deleted ${shown(ctx, p)}`);
  }
  return paths.map((p) => shown(ctx, p));
}

import * as fs from "fs";
import * as path from "path";
import { projectPath, ProjectConfig } from "../config";
import { walkFiles, withTempDir } from "../files";
import { git, gitLine } from "../git";
import {
  isJunk,
  SecretsContext,
  secretsContext,
  SecretsOptions,
  shown,
  validateApp
} from "./context";

// `secrets decrypt`: the code of encryptedSecretsDir decrypted back into secretsDir, the plain
// files whose encrypted file a commit deleted deleted

// The commit of git that deleted `file` (a path from `cwd`), if it was tracked and is deleted now
function deletedIn(file: string, cwd: string): string | undefined {
  return gitLine(["log", "-1", "--format=%H", "--diff-filter=D", "--", file], { cwd }) || undefined;
}

// The plain files of secretsDir whose encrypted file a commit deleted (`secrets remove`, on
// another workstation): encrypting would bring their Secrets back. Deleted if they are the last
// encrypted version (decrypted from git), kept with a warning otherwise. A file never encrypted
// (a new secret, not committed yet) is left alone.
function removeStaleSources(ctx: SecretsContext): void {
  const { project, config } = ctx;
  withTempDir("stale-secrets-", (tmp) => {
    for (const src of walkFiles(config.secretsDir)) {
      const rel = path.relative(config.secretsDir, src);
      // from the project, for git
      const encrypted = path.join(project.encryptedSecretsDir, `${rel}.sops`);
      const sha =
        isJunk(src) || fs.existsSync(projectPath(project, encrypted))
          ? undefined
          : deletedIn(encrypted, project.root);
      if (sha === undefined) {
        continue;
      }
      const short = sha.slice(0, 7);
      // its last version: "./" makes the path relative to the current directory
      const last = path.join(tmp, "last.sops");
      fs.writeFileSync(last, git(["show", `${sha}^:./${encrypted}`], { cwd: project.root }));
      let same = false;
      try {
        same = ctx.sops.decrypt(last, "binary").equals(fs.readFileSync(src));
      } catch {
        // not readable with this key: kept
      }
      if (same) {
        fs.rmSync(src);
        ctx.reporter.info(`Deleted ${shown(ctx, src)}: its encrypted file was deleted in ${short}`);
      } else {
        ctx.reporter.warn(
          `Kept ${shown(ctx, src)}: its encrypted file was deleted in ${short}, but it differs from it. ` +
            `Delete it if its secrets are gone, or encrypt it to bring them back`
        );
      }
    }
  });
}

// The encrypted code of `app` (<app>.ts) and of the files of secretsDir it imports (a relative
// import: "./helpers"), by encrypted file: its plain content
function appSources(ctx: SecretsContext, app: string): Map<string, Buffer> {
  const { project, config } = ctx;
  validateApp(app);
  const encrypted = (rel: string) => path.join(config.encryptedSecretsDir, `${rel}.sops`);
  const first = `${app}.ts`;
  if (!fs.existsSync(encrypted(first))) {
    throw new Error(`${app}: no secrets (${project.encryptedSecretsDir}/${first}.sops)`);
  }
  const sources = new Map<string, Buffer>();
  const visit = (rel: string): void => {
    const file = encrypted(rel);
    if (sources.has(file)) {
      return;
    }
    const plain = ctx.sops.decrypt(file, "binary");
    sources.set(file, plain);
    for (const [, spec] of plain
      .toString()
      .matchAll(/(?:from|import|require\()\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      const target = path.normalize(path.join(path.dirname(rel), spec));
      const found = [target, `${target}.ts`, path.join(target, "index.ts")].find(
        (t) => !t.startsWith("..") && fs.existsSync(encrypted(t))
      );
      if (found !== undefined) {
        visit(found);
      }
    }
  };
  visit(first);
  return sources;
}

export interface DecryptOptions extends SecretsOptions {
  // Overwrite the local changes, which fail without
  readonly force?: boolean;
  // The code of this app only (and the files it imports), not every file
  readonly app?: string;
}

// Decrypts the code of the secrets into secretsDir (every file, or the code of one app), and
// deletes the plain files whose encrypted file a commit deleted (removeStaleSources). A plain file
// changed since its last encryption fails, unless `force` (overwritten).
export function decryptSecrets(project: ProjectConfig, options: DecryptOptions = {}): void {
  const { force = false, app } = options;
  const ctx = secretsContext(project, options);
  const { config } = ctx;
  const conflicts: string[] = [];

  // also without any secret yet: the directory to write the first one in
  fs.mkdirSync(config.secretsDir, { recursive: true, mode: 0o700 });

  const sources =
    app === undefined
      ? new Map(
          walkFiles(config.encryptedSecretsDir, { ext: ".sops" }).map((file): [string, Buffer] => [
            file,
            ctx.sops.decrypt(file, "binary")
          ])
        )
      : appSources(ctx, app);
  for (const [file, plain] of sources) {
    const rel = path.relative(config.encryptedSecretsDir, file).replace(/\.sops$/, "");
    const dest = path.join(config.secretsDir, rel);
    if (fs.existsSync(dest) && !fs.readFileSync(dest).equals(plain) && !force) {
      conflicts.push(shown(ctx, dest));
      continue;
    }
    // plain secrets: readable by the owner only
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    fs.writeFileSync(dest, plain, { mode: 0o600 });
    fs.chmodSync(dest, 0o600); // also when the file already existed
    ctx.reporter.info(`Decrypted ${shown(ctx, dest)}`);
  }

  removeStaleSources(ctx);

  // compiled plain secrets, if any: only encrypt needs them (and the build recreates them)
  fs.rmSync(config.compiledSecretsDir, { recursive: true, force: true });

  if (conflicts.length > 0) {
    throw new Error(
      `Local changes not encrypted yet (encrypt them, or decrypt with --force to discard ` +
        `them):\n${conflicts.join("\n")}`
    );
  }
}

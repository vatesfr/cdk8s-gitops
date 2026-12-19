import * as fs from "fs";
import * as path from "path";
import { isDeepStrictEqual } from "util";
import { parse } from "yaml";
import { CustomApp } from "../app";
import { ProjectConfig, projectPath } from "../config";
import { walkFiles, withTempDir } from "../files";
import { repositoryRoot } from "../git";
import { runShell } from "../process";
import { checkRecipients } from "../secrets-check";
import { SopsType } from "../sops";
import {
  isJunk,
  SecretsContext,
  secretsContext,
  SecretsOptions,
  shown,
  sopsConfigFile
} from "./context";

// `secrets encrypt`: the code of secretsDir encrypted into encryptedSecretsDir, and synthesized
// for every environment into encrypted manifests in secretsDistDir/<env>/<app>/

// An environment of the project, given to each app of secretsDir: `new App(scope, id, env)`
export interface SecretsEnvironment {
  readonly name: string;
}

// sops encryption is not deterministic: re-encrypt only what changed, so that encrypting
// twice does not produce a diff. A file encrypted for other recipients than .sops.yaml
// (recipient added or removed) has changed too.
function unchanged(
  ctx: SecretsContext,
  root: string,
  src: string,
  dest: string,
  type: SopsType
): boolean {
  if (!fs.existsSync(dest)) {
    return false;
  }
  const destFromRoot = path.relative(root, path.resolve(dest)).split(path.sep).join("/");
  const sopsConfig = fs.readFileSync(sopsConfigFile(root), "utf8");
  if (checkRecipients(sopsConfig, destFromRoot, fs.readFileSync(dest, "utf8"))) {
    return false;
  }
  const current = ctx.sops.decrypt(dest, type);
  const wanted = fs.readFileSync(src);
  return type === "binary"
    ? current.equals(wanted)
    : isDeepStrictEqual(parse(current.toString()), parse(wanted.toString()));
}

// Removes `dir` and its parents while they are empty, up to the encrypted roots (the
// environment directories keep their .gitkeep)
function removeEmptyDirs(config: ProjectConfig, dir: string): void {
  const roots = [config.encryptedSecretsDir, config.secretsDistDir].map((d) => path.resolve(d));
  for (let d = path.resolve(dir); !roots.includes(d); d = path.dirname(d)) {
    if (fs.readdirSync(d).length > 0) {
      return;
    }
    fs.rmdirSync(d);
  }
}

// The files encryptSecrets starts from, as found (paths from the working directory)
export interface SecretsFiles {
  // the code of secretsDir
  readonly sources: readonly string[];
  // the manifests synthesized from it, in `synthDir` (<env>/<app>/...)
  readonly synthDir: string;
  readonly manifests: readonly string[];
  // the encrypted files there are: the code of encryptedSecretsDir (.sops), the manifests of
  // secretsDistDir (.yaml)
  readonly encryptedSources: readonly string[];
  readonly encryptedManifests: readonly string[];
}

// What encryptSecrets encrypts and deletes: the encrypted file of each plain one, the code and
// the manifests (plain -> encrypted), and the encrypted files with no plain one (orphans)
export interface EncryptionPlan {
  readonly sources: ReadonlyMap<string, string>;
  readonly manifests: ReadonlyMap<string, string>;
  readonly orphans: readonly string[];
}

// The plan of `files`, from their paths only (no sops, no file read); `config` with its paths
// from the working directory (SecretsContext.config)
export function planEncryption(config: ProjectConfig, files: SecretsFiles): EncryptionPlan {
  const sources = new Map(
    files.sources
      .filter((src) => !isJunk(src))
      .map((src) => [
        src,
        path.join(config.encryptedSecretsDir, `${path.relative(config.secretsDir, src)}.sops`)
      ])
  );
  const manifests = new Map(
    files.manifests.map((file) => [
      file,
      path.join(config.secretsDistDir, path.relative(files.synthDir, file))
    ])
  );
  const orphans = (pairs: ReadonlyMap<string, string>, encrypted: readonly string[]) => {
    const wanted = new Set(pairs.values());
    return encrypted.filter((f) => !wanted.has(f));
  };
  return {
    sources,
    manifests,
    orphans: [
      ...orphans(sources, files.encryptedSources),
      ...orphans(manifests, files.encryptedManifests)
    ]
  };
}

// The encrypted content of each file of `pairs` (plain -> encrypted) that changed, by encrypted
// file: written by the caller once every file is encrypted
function encryptChanged(
  ctx: SecretsContext,
  root: string,
  pairs: ReadonlyMap<string, string>,
  type: SopsType
): Map<string, Buffer> {
  const encrypted = new Map<string, Buffer>();
  for (const [src, dest] of pairs) {
    if (!unchanged(ctx, root, src, dest, type)) {
      // the .sops.yaml of the repository: sops would look for it from the working directory
      encrypted.set(dest, ctx.sops.encrypt(src, dest, type, { config: sopsConfigFile(root) }));
    }
  }
  return encrypted;
}

// The environments of the project: the ENVIRONMENTS export (a record or an array) of its
// compiled environmentsModule
export function loadEnvironments(config: ProjectConfig): SecretsEnvironment[] {
  const file = path.resolve(projectPath(config, config.environmentsModule));
  if (!fs.existsSync(file)) {
    throw new Error(`${config.environmentsModule} not found: build the project first`);
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const exported = require(file).ENVIRONMENTS;
  const envs: unknown[] = Array.isArray(exported) ? exported : Object.values(exported ?? {});
  if (
    envs.length === 0 ||
    !envs.every((e) => typeof (e as SecretsEnvironment)?.name === "string")
  ) {
    throw new Error(
      `${config.environmentsModule}: ENVIRONMENTS must be a non-empty record or array of ` +
        `objects with a name`
    );
  }
  return envs as SecretsEnvironment[];
}

// Each top-level secretsDir/<app>.ts whose default export is a Chart class is an app,
// synthesized for every environment into `outRoot/<env>/<app>/`, with the environment as
// third constructor argument (`new App(scope, id, env)`). An app creating nothing for an
// environment has no manifest there. Other files (helpers) are only encrypted.
function synthSecrets(ctx: SecretsContext, outRoot: string): void {
  const { project, config } = ctx;
  const compiled = config.compiledSecretsDir;
  if (!fs.existsSync(compiled)) {
    return; // no secret code left
  }
  let envs: SecretsEnvironment[] | undefined;
  for (const f of fs.readdirSync(compiled).sort()) {
    // tsc does not delete the output of a removed source: skip it, or `--prune` would keep
    // the manifests of a deleted app
    const source = path.join(config.secretsDir, f.replace(/\.js$/, ".ts"));
    if (!f.endsWith(".js") || !fs.existsSync(source)) {
      continue;
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const chart = require(path.resolve(compiled, f)).default;
    if (typeof chart !== "function") {
      continue;
    }
    envs ??= loadEnvironments(project);
    const name = path.basename(f, ".js");
    for (const env of envs) {
      const app = new CustomApp({
        outdir: path.join(outRoot, env.name, name),
        projectDir: project.root
      });
      new chart(app, name, env);
      app.synth();
    }
  }
}

// The encrypted code with no plain copy in secretsDir: the plain file each one decrypts to
function sourcesNotInClear(config: ProjectConfig): Map<string, string> {
  return new Map(
    walkFiles(config.encryptedSecretsDir, { ext: ".sops" })
      .map((file): [string, string] => [
        file,
        path.join(
          config.secretsDir,
          path.relative(config.encryptedSecretsDir, file).replace(/\.sops$/, "")
        )
      ])
      .filter(([, plain]) => !fs.existsSync(plain))
  );
}

export interface EncryptOptions extends SecretsOptions {
  // Delete the encrypted Secrets the code no longer synthesizes (an environment removed); without
  // it, they fail
  readonly prune?: boolean;
  // Delete the code in clear once encrypted: nothing of the secrets left in clear
  readonly clean?: boolean;
}

// Encrypts secretsDir, the project built first (buildCommand: compiledSecretsDir,
// environmentsModule). The code not in clear is decrypted there for the synth, and deleted
// after: a secret can be changed alone, without decrypting the others, and a plain file missing
// never deletes a secret (`secrets remove` does).
export function encryptSecrets(project: ProjectConfig, options: EncryptOptions = {}): void {
  const { prune = false, clean = false } = options;
  const ctx = secretsContext(project, options);
  const { config } = ctx;
  const root = repositoryRoot(project.root);
  const notInClear = sourcesNotInClear(config);
  if (!fs.existsSync(config.secretsDir) && notInClear.size === 0) {
    throw new Error(
      `${project.secretsDir}/ not found: no secret to encrypt ('cdk8s-gitops secrets new')`
    );
  }

  const decrypted: string[] = [];
  try {
    for (const [file, plain] of notInClear) {
      // decrypted before anything is written: a key missing writes nothing
      const content = ctx.sops.decrypt(file, "binary");
      fs.mkdirSync(path.dirname(plain), { recursive: true, mode: 0o700 });
      fs.writeFileSync(plain, content, { mode: 0o600 });
      decrypted.push(plain);
    }
    if (decrypted.length > 0) {
      ctx.reporter.info(
        `Decrypted for the synth, deleted after: ${decrypted.map((f) => shown(ctx, f)).join(", ")}`
      );
    }
    const build = runShell(project.buildCommand, {
      cwd: project.root,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit"
    });
    if (build.status !== 0) {
      throw new Error(`${project.buildCommand} failed (exit ${build.status})`);
    }
    encryptPlain(ctx, root, prune);
    if (clean) {
      // the code decrypted for the synth first: it was not in clear before
      for (const plain of decrypted) {
        fs.rmSync(plain, { force: true });
      }
      cleanSecrets(ctx);
    }
  } finally {
    // compiled plain secrets, regenerated by every build
    fs.rmSync(config.compiledSecretsDir, { recursive: true, force: true });
    for (const plain of decrypted) {
      fs.rmSync(plain, { force: true });
    }
  }
}

// Deletes the code in clear of secretsDir, every file of it encrypted: the editor files
// (swap, backup) are not, kept with a warning
function cleanSecrets(ctx: SecretsContext): void {
  const { config } = ctx;
  const files = walkFiles(config.secretsDir);
  const plain = files.filter((f) => !isJunk(f));
  for (const f of plain) {
    fs.rmSync(f);
  }
  for (const dir of new Set(plain.map((f) => path.dirname(f)))) {
    for (let d = dir; path.resolve(d) !== path.resolve(config.secretsDir); d = path.dirname(d)) {
      if (fs.readdirSync(d).length > 0) {
        break;
      }
      fs.rmdirSync(d);
    }
  }
  if (plain.length > 0) {
    ctx.reporter.info(`Deleted the code in clear: ${plain.map((f) => shown(ctx, f)).join(", ")}`);
  }
  const junk = files.filter(isJunk);
  if (junk.length > 0) {
    ctx.reporter.warn(
      `Kept, not encrypted (editor files, delete them): ${junk.map((f) => shown(ctx, f)).join(", ")}`
    );
  }
}

// encryptSecrets, once every source is in clear
function encryptPlain(ctx: SecretsContext, root: string, prune: boolean): void {
  const { config } = ctx;
  const sources = walkFiles(config.secretsDir);
  // mode 0700: the plain manifests stay private
  withTempDir("secrets-", (tmp) => {
    // Synthesize first: if a secrets app fails, nothing is encrypted, so the encrypted code
    // and the encrypted manifests never get out of sync.
    synthSecrets(ctx, tmp);
    const plan = planEncryption(config, {
      sources,
      synthDir: tmp,
      manifests: walkFiles(tmp),
      encryptedSources: walkFiles(config.encryptedSecretsDir, { ext: ".sops" }),
      encryptedManifests: walkFiles(config.secretsDistDir, { ext: ".yaml" })
    });
    const { orphans } = plan;
    if (orphans.length > 0 && !prune) {
      throw new Error(
        `Encrypted files the code no longer synthesizes (encrypt with --prune to delete ` +
          `them, or 'cdk8s-gitops secrets remove <app>' for a whole app):\n` +
          orphans.map((o) => shown(ctx, o)).join("\n")
      );
    }

    // Everything encrypted before anything is written: if sops fails (a key, a recipient), the
    // encrypted code and the encrypted manifests stay as they were, in sync
    const encrypted = new Map([
      ...encryptChanged(ctx, root, plan.sources, "binary"),
      ...encryptChanged(ctx, root, plan.manifests, "yaml")
    ]);
    for (const orphan of orphans) {
      fs.rmSync(orphan);
      ctx.reporter.info(`Deleted ${shown(ctx, orphan)}`);
      removeEmptyDirs(config, path.dirname(orphan));
    }
    for (const [dest, content] of encrypted) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
      ctx.reporter.info(`Encrypted ${shown(ctx, dest)}`);
    }
  });
}

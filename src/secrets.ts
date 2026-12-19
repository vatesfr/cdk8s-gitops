import * as fs from "fs";
import * as path from "path";
import { isDeepStrictEqual } from "util";
import { parse } from "yaml";
import { ProjectConfig, projectPath } from "./config";
import { readYamlObjects, walkFiles, withTempDir } from "./files";
import { git, gitLine, nulSeparated, repositoryRoot } from "./git";
import {
  checkFile,
  checkRecipients,
  SecretsLayout,
  secretsLayout,
  validateSopsConfig
} from "./secrets-check";
import { KEBAB } from "./new-secret";
import { sopsDecrypt, sopsEncrypt, SopsType } from "./sops";
import { checkSopsConfig } from "./sops-config";
import { CustomApp } from "./app";
import { runShell } from "./process";

// Secrets are written as cdk8s code in secretsDir (gitignored), never committed in clear.
// - `secrets encrypt` encrypts secretsDir/**/* into encryptedSecretsDir/**/*.sops (to share
//                     the code) and synthesizes each secretsDir/<app>.ts, for every
//                     environment, into encrypted manifests in secretsDistDir/<env>/<app>/
//                     (Flux decrypts them when applying).
// - `secrets decrypt` decrypts encryptedSecretsDir/**/*.sops back into secretsDir, and deletes
//                     the plain files whose encrypted file a commit deleted.
// - `secrets remove`  deletes the secrets of an app, encrypted and in clear (no key needed).
// - `secrets check`   fails if a tracked file has a secret in clear (CI); `--staged`: the
//                     staged files, and an encrypted file left out of a commit of the others
//                     (pre-commit hook).
// Encryption rules (age recipients, encrypted keys) are in the .sops.yaml of the repository
// root.

// An environment of the project, given to each app of secretsDir: `new App(scope, id, env)`
export interface SecretsEnvironment {
  readonly name: string;
}

// The directory of the project, relative to the repository root ("" at the root)
export function projectDir(config: ProjectConfig, root: string): string {
  return path
    .relative(fs.realpathSync(root), fs.realpathSync(config.root))
    .split(path.sep)
    .join("/");
}

// `config` with the paths of the secrets from the working directory (its root joined): the
// paths the files are read and written at
function fromCwd(config: ProjectConfig): ProjectConfig {
  const at = (file: string) => projectPath(config, file);
  return {
    ...config,
    root: ".",
    secretsDir: at(config.secretsDir),
    encryptedSecretsDir: at(config.encryptedSecretsDir),
    secretsDistDir: at(config.secretsDistDir),
    compiledSecretsDir: at(config.compiledSecretsDir),
    environmentsModule: at(config.environmentsModule)
  };
}

// A path from the working directory (fromCwd), as printed: relative to the project
const shown = (project: ProjectConfig, file: string): string =>
  path.relative(project.root, file) || ".";

const sopsConfigFile = (root: string): string => path.join(root, ".sops.yaml");

// Editor swap/backup files (.app.ts.swp, app.ts~): not secret code, never encrypted
function isJunk(file: string): boolean {
  const name = path.basename(file);
  return name.startsWith(".") || name.endsWith("~");
}

// -----------------------
// Check (no key needed): every tracked file, or the staged ones
// -----------------------
// Every tracked file: the problems found, and the number of files checked; the warnings of
// .sops.yaml (a classic key, a key no rule uses)
export function checkSecrets(config: ProjectConfig): {
  errors: string[];
  warnings: string[];
  files: number;
} {
  const root = repositoryRoot(config.root);
  const layout = secretsLayout(config, projectDir(config, root));
  const sopsConfig = fs.readFileSync(sopsConfigFile(root), "utf8");
  // Regular files only: skip symlinks, submodules and files deleted in the working tree
  const files = nulSeparated(git(["ls-files", "-z"], { cwd: root })).filter((f) =>
    fs.lstatSync(path.join(root, f), { throwIfNoEntry: false })?.isFile()
  );

  const keys = checkSopsConfig(sopsConfig, layout);
  const errors = [
    ...validateSopsConfig(sopsConfigFile(root), root, layout),
    ...keys.errors,
    ...files.flatMap((f) =>
      checkFile(layout, f, fs.readFileSync(path.join(root, f), "utf8"), sopsConfig)
    )
  ];
  return { errors, warnings: keys.warnings, files: files.length };
}

// The staged content (index), not the working tree: that is what gets committed. Same for
// .sops.yaml, to check that encrypted files are readable by its recipients.
export function checkStagedSecrets(config: ProjectConfig): string[] {
  const root = repositoryRoot(config.root);
  const layout = secretsLayout(config, projectDir(config, root));
  // quiet: git show of a .sops.yaml not staged fails, expected
  const inRoot = (...args: string[]): Buffer => git(args, { cwd: root, quiet: true });

  // Added, copied, modified or renamed: the files whose content is going to be committed
  const staged = nulSeparated(
    inRoot("diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z")
  );

  // A change of .sops.yaml (recipients) concerns every encrypted file, staged or not
  if (staged.includes(".sops.yaml")) {
    const encrypted = nulSeparated(
      inRoot("ls-files", "-z", "--", layout.encryptedSources, layout.encryptedManifests)
    );
    staged.push(...encrypted.filter((f) => !staged.includes(f)));
  }

  let sopsConfig: string | undefined;
  try {
    sopsConfig = inRoot("show", ":.sops.yaml").toString();
  } catch {
    // no .sops.yaml staged: recipients not checked
  }
  const errors: string[] = [];

  // A staged .sops.yaml must be loadable by sops (validated from its staged content)
  if (sopsConfig !== undefined && staged.includes(".sops.yaml")) {
    const content = sopsConfig;
    withTempDir("staged-sops-", (tmp) => {
      const config = path.join(tmp, ".sops.yaml");
      fs.writeFileSync(config, content);
      errors.push(...validateSopsConfig(config, root, layout));
    });
    errors.push(...checkSopsConfig(content, layout).errors);
  }

  errors.push(
    ...staged.flatMap((f) => checkFile(layout, f, inRoot("show", `:${f}`).toString(), sopsConfig)),
    ...unstagedEncryptedFiles(inRoot, layout)
  );
  return errors;
}

// `secrets encrypt` writes the code and the Secrets of the clusters together: a commit of some
// of the encrypted files must have the others, or the code says a Secret exists that no cluster
// gets (e.g. a <app>.ts.sops committed without its cdk8s-secrets/<env>/<app>/: the Secret is
// never deployed). Only when the commit has an encrypted file: other commits are not concerned.
function unstagedEncryptedFiles(
  inRoot: (...args: string[]) => Buffer,
  layout: SecretsLayout
): string[] {
  const dirs = [layout.encryptedSources, layout.encryptedManifests].map((d) => d || ".");
  if (nulSeparated(inRoot("diff", "--cached", "--name-only", "-z", "--", ...dirs)).length === 0) {
    return [];
  }
  // "XY <path>" (a rename or copy: then its old path); Y, the working tree against the index
  const entries = nulSeparated(
    inRoot("status", "--porcelain", "-z", "--untracked-files=all", "--", ...dirs)
  );
  const errors: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const [x, y, file] = [entries[i][0], entries[i][1], entries[i].slice(3)];
    if (x === "R" || x === "C") {
      i++;
    }
    if (y === "?") {
      errors.push(`${file}: encrypted with the staged files, not staged (git add it)`);
    } else if (y === "D") {
      errors.push(`${file}: deleted with the staged files, not staged (git rm it)`);
    } else if (y !== " ") {
      errors.push(`${file}: encrypted again with the staged files, not staged (git add it)`);
    }
  }
  return errors;
}

// -----------------------
// Encrypt, decrypt, remove
// -----------------------
// sops encryption is not deterministic: re-encrypt only what changed, so that encrypting
// twice does not produce a diff. A file encrypted for other recipients than .sops.yaml
// (recipient added or removed) has changed too.
function unchanged(root: string, src: string, dest: string, type: SopsType): boolean {
  if (!fs.existsSync(dest)) {
    return false;
  }
  const destFromRoot = path.relative(root, path.resolve(dest)).split(path.sep).join("/");
  const sopsConfig = fs.readFileSync(sopsConfigFile(root), "utf8");
  if (checkRecipients(sopsConfig, destFromRoot, fs.readFileSync(dest, "utf8"))) {
    return false;
  }
  const current = sopsDecrypt(dest, type);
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
// from the working directory (fromCwd)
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
  root: string,
  pairs: ReadonlyMap<string, string>,
  type: SopsType
): Map<string, Buffer> {
  const encrypted = new Map<string, Buffer>();
  for (const [src, dest] of pairs) {
    if (!unchanged(root, src, dest, type)) {
      // the .sops.yaml of the repository: sops would look for it from the working directory
      encrypted.set(dest, sopsEncrypt(src, dest, type, { config: sopsConfigFile(root) }));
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
function synthSecrets(project: ProjectConfig, outRoot: string): void {
  const config = fromCwd(project);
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

export interface EncryptOptions {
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
  const config = fromCwd(project);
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
      const content = sopsDecrypt(file, "binary");
      fs.mkdirSync(path.dirname(plain), { recursive: true, mode: 0o700 });
      fs.writeFileSync(plain, content, { mode: 0o600 });
      decrypted.push(plain);
    }
    if (decrypted.length > 0) {
      console.log(
        `Decrypted for the synth, deleted after: ${decrypted.map((f) => shown(project, f)).join(", ")}`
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
    encryptPlain(project, root, prune);
    if (clean) {
      // the code decrypted for the synth first: it was not in clear before
      for (const plain of decrypted) {
        fs.rmSync(plain, { force: true });
      }
      cleanSecrets(project);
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
function cleanSecrets(project: ProjectConfig): void {
  const config = fromCwd(project);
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
    console.log(`Deleted the code in clear: ${plain.map((f) => shown(project, f)).join(", ")}`);
  }
  const junk = files.filter(isJunk);
  if (junk.length > 0) {
    console.warn(
      `Kept, not encrypted (editor files, delete them): ${junk.map((f) => shown(project, f)).join(", ")}`
    );
  }
}

// encryptSecrets, once every source is in clear
function encryptPlain(project: ProjectConfig, root: string, prune: boolean): void {
  const config = fromCwd(project);
  const sources = walkFiles(config.secretsDir);
  // mode 0700: the plain manifests stay private
  withTempDir("secrets-", (tmp) => {
    // Synthesize first: if a secrets app fails, nothing is encrypted, so the encrypted code
    // and the encrypted manifests never get out of sync.
    synthSecrets(project, tmp);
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
          orphans.map((o) => shown(project, o)).join("\n")
      );
    }

    // Everything encrypted before anything is written: if sops fails (a key, a recipient), the
    // encrypted code and the encrypted manifests stay as they were, in sync
    const encrypted = new Map([
      ...encryptChanged(root, plan.sources, "binary"),
      ...encryptChanged(root, plan.manifests, "yaml")
    ]);
    for (const orphan of orphans) {
      fs.rmSync(orphan);
      console.log(`Deleted ${shown(project, orphan)}`);
      removeEmptyDirs(config, path.dirname(orphan));
    }
    for (const [dest, content] of encrypted) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
      console.log(`Encrypted ${shown(project, dest)}`);
    }
  });
}

// The commit of git that deleted `file` (a path from `cwd`), if it was tracked and is deleted now
function deletedIn(file: string, cwd: string): string | undefined {
  return gitLine(["log", "-1", "--format=%H", "--diff-filter=D", "--", file], { cwd }) || undefined;
}

// The plain files of secretsDir whose encrypted file a commit deleted (`secrets remove`, on
// another workstation): encrypting would bring their Secrets back. Deleted if they are the last
// encrypted version (decrypted from git), kept with a warning otherwise. A file never encrypted
// (a new secret, not committed yet) is left alone.
function removeStaleSources(project: ProjectConfig): void {
  const config = fromCwd(project);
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
        same = sopsDecrypt(last, "binary").equals(fs.readFileSync(src));
      } catch {
        // not readable with this key: kept
      }
      if (same) {
        fs.rmSync(src);
        console.log(`Deleted ${shown(project, src)}: its encrypted file was deleted in ${short}`);
      } else {
        console.warn(
          `Kept ${shown(project, src)}: its encrypted file was deleted in ${short}, but it differs from it. ` +
            `Delete it if its secrets are gone, or encrypt it to bring them back`
        );
      }
    }
  });
}

// `secrets remove <app>`: the secrets of an app deleted, no key needed: its code in clear and
// encrypted, its example, its Secrets of every environment (the directories of secretsDistDir).
// Returns what was deleted (paths of the project); throws if the app has no secrets.
export function removeSecrets(project: ProjectConfig, name: string): string[] {
  const config = fromCwd(project);
  if (!KEBAB.test(name)) {
    throw new Error(`invalid name "${name}": kebab-case, e.g. external-secrets`);
  }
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
    console.log(`Deleted ${shown(project, p)}`);
  }
  return paths.map((p) => shown(project, p));
}

// Decrypts encryptedSecretsDir into secretsDir, and deletes the plain files whose encrypted
// file a commit deleted (removeStaleSources). A plain file changed since its last encryption
// fails, unless `force` (overwritten).
// The encrypted code of `app` (<app>.ts) and of the files of secretsDir it imports (a relative
// import: "./helpers"), by encrypted file: its plain content
function appSources(project: ProjectConfig, app: string): Map<string, Buffer> {
  const config = fromCwd(project);
  if (!KEBAB.test(app)) {
    throw new Error(`invalid name "${app}": kebab-case, e.g. external-secrets`);
  }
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
    const plain = sopsDecrypt(file, "binary");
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

export interface DecryptOptions {
  // Overwrite the local changes, which fail without
  readonly force?: boolean;
  // The code of this app only (and the files it imports), not every file
  readonly app?: string;
}

// Decrypts the code of the secrets into secretsDir: every file, or the code of one app
export function decryptSecrets(project: ProjectConfig, options: DecryptOptions = {}): void {
  const { force = false, app } = options;
  const config = fromCwd(project);
  const conflicts: string[] = [];

  // also without any secret yet: the directory to write the first one in
  fs.mkdirSync(config.secretsDir, { recursive: true, mode: 0o700 });

  const sources =
    app === undefined
      ? new Map(
          walkFiles(config.encryptedSecretsDir, { ext: ".sops" }).map((file): [string, Buffer] => [
            file,
            sopsDecrypt(file, "binary")
          ])
        )
      : appSources(project, app);
  for (const [file, plain] of sources) {
    const rel = path.relative(config.encryptedSecretsDir, file).replace(/\.sops$/, "");
    const dest = path.join(config.secretsDir, rel);
    if (fs.existsSync(dest) && !fs.readFileSync(dest).equals(plain) && !force) {
      conflicts.push(shown(project, dest));
      continue;
    }
    // plain secrets: readable by the owner only
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    fs.writeFileSync(dest, plain, { mode: 0o600 });
    fs.chmodSync(dest, 0o600); // also when the file already existed
    console.log(`Decrypted ${shown(project, dest)}`);
  }

  removeStaleSources(project);

  // compiled plain secrets, if any: only encrypt needs them (and the build recreates them)
  fs.rmSync(config.compiledSecretsDir, { recursive: true, force: true });

  if (conflicts.length > 0) {
    throw new Error(
      `Local changes not encrypted yet (encrypt them, or decrypt with --force to discard ` +
        `them):\n${conflicts.join("\n")}`
    );
  }
}

// -----------------------
// List
// -----------------------
// Whether the code of a file of the secrets is in clear, in secretsDir:
// - encrypted: not in clear
// - same: in clear, the same as encrypted
// - changed: in clear, not the same: a change to encrypt, or an old copy (after a pull)
// - new: in clear only, never encrypted
// - clear: in clear, not compared with the encrypted one (no key)
export type SecretClearState = "encrypted" | "same" | "changed" | "new" | "clear";

// A Secret of an app in an environment
export interface ListedSecret {
  // "<namespace>/<name>"
  readonly name: string;
  // the keys of its data and stringData, sorted
  readonly keys: readonly string[];
}

// A file of the code of the secrets
export interface SecretsFile {
  // its path in secretsDir, e.g. podinfo.ts, lib/helpers.ts
  readonly file: string;
  // the app, for a top-level <app>.ts: its name (secrets decrypt <app>, secrets remove <app>)
  readonly app?: string;
  readonly clear: SecretClearState;
  // the Secrets of the app, by environment, read from secretsDistDir: their names and their
  // keys are not encrypted, only the values
  readonly secrets: Readonly<Record<string, readonly ListedSecret[]>>;
}

// The Secrets of `app` by environment of `envs` (those it has some in), from secretsDistDir
function appSecrets(
  config: ProjectConfig,
  envs: readonly string[],
  app: string
): Record<string, ListedSecret[]> {
  const keysOf = (v: unknown) =>
    typeof v === "object" && v !== null && !Array.isArray(v) ? Object.keys(v) : [];
  const secrets: Record<string, ListedSecret[]> = {};
  for (const env of envs) {
    const listed = walkFiles(path.join(config.secretsDistDir, env, app), { ext: ".yaml" })
      .flatMap(readYamlObjects)
      .filter((o) => o.kind === "Secret" && o.metadata?.name !== undefined)
      .map((o) => ({
        name: `${o.metadata?.namespace ?? "default"}/${o.metadata?.name}`,
        keys: [...new Set([...keysOf(o.data), ...keysOf(o.stringData)])].sort()
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (listed.length > 0) {
      secrets[env] = listed;
    }
  }
  return secrets;
}

export interface ListSecretsOptions {
  // Compare the files in clear with their encrypted one, which needs a key that decrypts it
  // (default true): `clear` otherwise
  readonly decrypt?: boolean;
}

// The code of the secrets, encrypted or in clear, sorted
export function listSecrets(
  project: ProjectConfig,
  options: ListSecretsOptions = {}
): SecretsFile[] {
  const { decrypt = true } = options;
  const config = fromCwd(project);
  const encrypted = walkFiles(config.encryptedSecretsDir, { ext: ".sops" }).map((f) =>
    path.relative(config.encryptedSecretsDir, f).replace(/\.sops$/, "")
  );
  const plain = walkFiles(config.secretsDir)
    .filter((f) => !isJunk(f))
    .map((f) => path.relative(config.secretsDir, f));
  const envs = fs.existsSync(config.secretsDistDir)
    ? fs
        .readdirSync(config.secretsDistDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
    : [];
  return [...new Set([...encrypted, ...plain])].sort().map((file) => {
    const isApp = !file.includes(path.sep) && file.endsWith(".ts");
    const app = isApp ? file.slice(0, -".ts".length) : undefined;
    const sops = path.join(config.encryptedSecretsDir, `${file}.sops`);
    const src = path.join(config.secretsDir, file);
    let clear: SecretClearState;
    if (!fs.existsSync(src)) {
      clear = "encrypted";
    } else if (!fs.existsSync(sops)) {
      clear = "new";
    } else if (!decrypt) {
      clear = "clear";
    } else {
      try {
        clear = sopsDecrypt(sops, "binary").equals(fs.readFileSync(src)) ? "same" : "changed";
      } catch {
        clear = "clear";
      }
    }
    const secrets = app === undefined ? {} : appSecrets(config, envs, app);
    return {
      file: file.split(path.sep).join("/"),
      ...(app === undefined ? {} : { app }),
      clear,
      secrets
    };
  });
}

const CLEAR_STATES: Readonly<Record<SecretClearState, string>> = {
  encrypted: "no",
  same: "yes",
  changed: "yes, differs from the encrypted code",
  new: "yes, never encrypted",
  clear: "yes, not compared (no key)"
};

// listSecrets as a table: an app by its name, another file by its path
export function secretsTable(files: readonly SecretsFile[]): string {
  if (files.length === 0) {
    return "No secrets: 'cdk8s-gitops secrets new <app>'";
  }
  const rows = [
    ["APP", "IN CLEAR", "SECRETS"],
    ...files.map((f) => [
      f.app ?? f.file,
      CLEAR_STATES[f.clear],
      Object.entries(f.secrets)
        .map(
          ([env, listed]) =>
            `${env}: ${listed.map((s) => (s.keys.length > 0 ? `${s.name} (${s.keys.join(", ")})` : s.name)).join(", ")}`
        )
        .join("; ")
    ])
  ];
  const widths = [0, 1].map((i) => Math.max(...rows.map((r) => r[i].length)));
  return rows
    .map((r) => `${r[0].padEnd(widths[0])}   ${r[1].padEnd(widths[1])}   ${r[2]}`.trimEnd())
    .join("\n");
}

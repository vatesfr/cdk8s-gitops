import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { isDeepStrictEqual } from "util";
import { parse } from "yaml";
import { ProjectConfig } from "./config";
import {
  checkFile,
  checkRecipients,
  SecretsLayout,
  secretsLayout,
  validateSopsConfig
} from "./secrets-check";
import { KEBAB } from "./new-secret";
import { CustomApp } from "./wrapper";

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

type SopsType = "binary" | "yaml";

// An environment of the project, given to each app of secretsDir: `new App(scope, id, env)`
export interface SecretsEnvironment {
  readonly name: string;
}

function repoRoot(): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"]).toString().trim();
}

// The directory of the project, relative to the repository root ("" at the root)
function projectDir(root: string): string {
  return path.relative(fs.realpathSync(root), fs.realpathSync(".")).split(path.sep).join("/");
}

const sopsConfigFile = (root: string): string => path.join(root, ".sops.yaml");

// Editor swap/backup files (.app.ts.swp, app.ts~): not secret code, never encrypted
function isJunk(file: string): boolean {
  const name = path.basename(file);
  return name.startsWith(".") || name.endsWith("~");
}

// Files of `dir` (recursive) ending with `ext`, e.g. not the .gitkeep of an empty dir.
function* walk(dir: string, ext = ""): Generator<string> {
  if (!fs.existsSync(dir)) {
    return;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full, ext);
    } else if (full.endsWith(ext)) {
      yield full;
    }
  }
}

// -----------------------
// Check (no key needed): every tracked file, or the staged ones
// -----------------------
const lines = (out: Buffer): string[] =>
  out
    .toString()
    .split("\0")
    .filter((f) => f);

// Every tracked file: the problems found, and the number of files checked
export function checkSecrets(config: ProjectConfig): { errors: string[]; files: number } {
  const root = repoRoot();
  const layout = secretsLayout(config, projectDir(root));
  const sopsConfig = fs.readFileSync(sopsConfigFile(root), "utf8");
  // Regular files only: skip symlinks, submodules and files deleted in the working tree
  const files = lines(execFileSync("git", ["ls-files", "-z"], { cwd: root })).filter((f) =>
    fs.lstatSync(path.join(root, f), { throwIfNoEntry: false })?.isFile()
  );

  const errors = [
    ...validateSopsConfig(sopsConfigFile(root), root, layout),
    ...files.flatMap((f) =>
      checkFile(layout, f, fs.readFileSync(path.join(root, f), "utf8"), sopsConfig)
    )
  ];
  return { errors, files: files.length };
}

// The staged content (index), not the working tree: that is what gets committed. Same for
// .sops.yaml, to check that encrypted files are readable by its recipients.
export function checkStagedSecrets(config: ProjectConfig): string[] {
  const root = repoRoot();
  const layout = secretsLayout(config, projectDir(root));
  // stderr kept for the error (git show of a .sops.yaml not staged fails, expected)
  const git = (...args: string[]): Buffer =>
    execFileSync("git", args, {
      cwd: root,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });

  // Added, copied, modified or renamed: the files whose content is going to be committed
  const staged = lines(git("diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"));

  // A change of .sops.yaml (recipients) concerns every encrypted file, staged or not
  if (staged.includes(".sops.yaml")) {
    const encrypted = lines(
      git("ls-files", "-z", "--", layout.encryptedSources, layout.encryptedManifests)
    );
    staged.push(...encrypted.filter((f) => !staged.includes(f)));
  }

  let sopsConfig: string | undefined;
  try {
    sopsConfig = git("show", ":.sops.yaml").toString();
  } catch {
    // no .sops.yaml staged: recipients not checked
  }
  const errors: string[] = [];

  // A staged .sops.yaml must be loadable by sops (validated from its staged content)
  if (sopsConfig !== undefined && staged.includes(".sops.yaml")) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "staged-sops-"));
    try {
      const config = path.join(tmp, ".sops.yaml");
      fs.writeFileSync(config, sopsConfig);
      errors.push(...validateSopsConfig(config, root, layout));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  errors.push(
    ...staged.flatMap((f) => checkFile(layout, f, git("show", `:${f}`).toString(), sopsConfig)),
    ...unstagedEncryptedFiles(git, layout)
  );
  return errors;
}

// `secrets encrypt` writes the code and the Secrets of the clusters together: a commit of some
// of the encrypted files must have the others, or the code says a Secret exists that no cluster
// gets (e.g. a <app>.ts.sops committed without its cdk8s-secrets/<env>/<app>/: the Secret is
// never deployed). Only when the commit has an encrypted file: other commits are not concerned.
function unstagedEncryptedFiles(
  git: (...args: string[]) => Buffer,
  layout: SecretsLayout
): string[] {
  const dirs = [layout.encryptedSources, layout.encryptedManifests].map((d) => d || ".");
  if (lines(git("diff", "--cached", "--name-only", "-z", "--", ...dirs)).length === 0) {
    return [];
  }
  // "XY <path>" (a rename or copy: then its old path); Y, the working tree against the index
  const entries = lines(git("status", "--porcelain", "-z", "--untracked-files=all", "--", ...dirs));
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
// sops
// -----------------------
function sopsDecrypt(file: string, type: SopsType): Buffer {
  try {
    return execFileSync("sops", ["decrypt", "--input-type", type, "--output-type", type, file], {
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 64 * 1024 * 1024
    });
  } catch {
    throw new Error(
      `Cannot decrypt ${file} (see the sops error above): your age private key must be in ` +
        `~/.config/sops/age/keys.txt (or SOPS_AGE_KEY_FILE) and its public key in .sops.yaml`
    );
  }
}

// The encrypted content of `src`: `dest` selects the creation rule of .sops.yaml; the plain
// content never touches it.
function sopsEncrypt(src: string, dest: string, type: SopsType): Buffer {
  return execFileSync(
    "sops",
    [
      "encrypt",
      "--filename-override",
      path.resolve(dest),
      "--input-type",
      type,
      "--output-type",
      type,
      src
    ],
    { stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 }
  );
}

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

// Encrypted files of `destDir` with no plain counterpart in `pairs` (plain -> encrypted)
function findOrphans(pairs: Map<string, string>, destDir: string, ext: string): string[] {
  const wanted = new Set(pairs.values());
  return [...walk(destDir, ext)].filter((f) => !wanted.has(f));
}

// The encrypted content of each file of `pairs` (plain -> encrypted) that changed, by encrypted
// file: written by the caller once every file is encrypted
function encryptChanged(
  root: string,
  pairs: Map<string, string>,
  type: SopsType
): Map<string, Buffer> {
  const encrypted = new Map<string, Buffer>();
  for (const [src, dest] of pairs) {
    if (!unchanged(root, src, dest, type)) {
      encrypted.set(dest, sopsEncrypt(src, dest, type));
    }
  }
  return encrypted;
}

// The environments of the project: the ENVIRONMENTS export (a record or an array) of its
// compiled environmentsModule
export function loadEnvironments(config: ProjectConfig): SecretsEnvironment[] {
  const file = path.resolve(config.environmentsModule);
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
function synthSecrets(config: ProjectConfig, outRoot: string): void {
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
    envs ??= loadEnvironments(config);
    const name = path.basename(f, ".js");
    for (const env of envs) {
      const app = new CustomApp({ outdir: path.join(outRoot, env.name, name) });
      new chart(app, name, env);
      app.synth();
    }
  }
}

// Encrypts secretsDir (the project built: compiledSecretsDir, environmentsModule). `prune`
// deletes the encrypted files with no plain source; without it, they fail.
export function encryptSecrets(config: ProjectConfig, prune = false): void {
  const root = repoRoot();
  if (!fs.existsSync(config.secretsDir)) {
    throw new Error(`${config.secretsDir}/ not found: run 'cdk8s-gitops secrets decrypt' first`);
  }

  const sources = new Map<string, string>();
  for (const src of walk(config.secretsDir)) {
    if (isJunk(src)) {
      continue;
    }
    const rel = path.relative(config.secretsDir, src);
    sources.set(src, path.join(config.encryptedSecretsDir, `${rel}.sops`));
  }

  // mkdtemp creates the directory with mode 0700: the plain manifests stay private
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "secrets-"));
  try {
    // Synthesize first: if a secrets app fails, nothing is encrypted, so the encrypted code
    // and the encrypted manifests never get out of sync.
    synthSecrets(config, tmp);
    const manifests = new Map<string, string>();
    for (const file of walk(tmp)) {
      manifests.set(file, path.join(config.secretsDistDir, path.relative(tmp, file)));
    }

    const orphans = [
      ...findOrphans(sources, config.encryptedSecretsDir, ".sops"),
      ...findOrphans(manifests, config.secretsDistDir, ".yaml")
    ];
    if (orphans.length > 0 && !prune) {
      throw new Error(
        `Encrypted files with no plain source (decrypt them first, or encrypt with --prune ` +
          `to delete them):\n${orphans.join("\n")}`
      );
    }

    // Everything encrypted before anything is written: if sops fails (a key, a recipient), the
    // encrypted code and the encrypted manifests stay as they were, in sync
    const encrypted = new Map([
      ...encryptChanged(root, sources, "binary"),
      ...encryptChanged(root, manifests, "yaml")
    ]);
    for (const orphan of orphans) {
      fs.rmSync(orphan);
      console.log(`Deleted ${orphan}`);
      removeEmptyDirs(config, path.dirname(orphan));
    }
    for (const [dest, content] of encrypted) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
      console.log(`Encrypted ${dest}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    // compiled plain secrets, regenerated by every build
    fs.rmSync(config.compiledSecretsDir, { recursive: true, force: true });
  }
}

// The commit of git that deleted `file` (a path from the current directory), if it was
// tracked and is deleted now
function deletedIn(file: string): string | undefined {
  const sha = execFileSync("git", ["log", "-1", "--format=%H", "--diff-filter=D", "--", file])
    .toString()
    .trim();
  return sha || undefined;
}

// The plain files of secretsDir whose encrypted file a commit deleted (`secrets remove`, on
// another workstation): encrypting would bring their Secrets back. Deleted if they are the last
// encrypted version (decrypted from git), kept with a warning otherwise. A file never encrypted
// (a new secret, not committed yet) is left alone.
function removeStaleSources(config: ProjectConfig): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stale-secrets-"));
  try {
    for (const src of walk(config.secretsDir)) {
      const rel = path.relative(config.secretsDir, src);
      const encrypted = path.join(config.encryptedSecretsDir, `${rel}.sops`);
      const sha = isJunk(src) || fs.existsSync(encrypted) ? undefined : deletedIn(encrypted);
      if (sha === undefined) {
        continue;
      }
      const short = sha.slice(0, 7);
      // its last version: "./" makes the path relative to the current directory
      const last = path.join(tmp, "last.sops");
      fs.writeFileSync(last, execFileSync("git", ["show", `${sha}^:./${encrypted}`]));
      let unchanged = false;
      try {
        unchanged = sopsDecrypt(last, "binary").equals(fs.readFileSync(src));
      } catch {
        // not readable with this key: kept
      }
      if (unchanged) {
        fs.rmSync(src);
        console.log(`Deleted ${src}: its encrypted file was deleted in ${short}`);
      } else {
        console.warn(
          `Kept ${src}: its encrypted file was deleted in ${short}, but it differs from it. ` +
            `Delete it if its secrets are gone, or encrypt it to bring them back`
        );
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// `secrets remove <app>`: the secrets of an app deleted, no key needed: its code in clear and
// encrypted, its example, its Secrets of every environment (the directories of secretsDistDir).
// Returns what was deleted; throws if the app has no secrets.
export function removeSecrets(config: ProjectConfig, name: string): string[] {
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
    throw new Error(`${name}: no secrets (${config.encryptedSecretsDir}/${name}.ts.sops)`);
  }
  for (const p of paths) {
    fs.rmSync(p, { recursive: true });
    console.log(`Deleted ${p}`);
  }
  return paths;
}

// Decrypts encryptedSecretsDir into secretsDir, and deletes the plain files whose encrypted
// file a commit deleted (removeStaleSources). A plain file changed since its last encryption
// fails, unless `force` (overwritten).
export function decryptSecrets(config: ProjectConfig, force = false): void {
  const conflicts: string[] = [];

  // also without any secret yet: the directory to write the first one in
  fs.mkdirSync(config.secretsDir, { recursive: true, mode: 0o700 });

  for (const file of walk(config.encryptedSecretsDir, ".sops")) {
    const rel = path.relative(config.encryptedSecretsDir, file).replace(/\.sops$/, "");
    const dest = path.join(config.secretsDir, rel);
    const plain = sopsDecrypt(file, "binary");
    if (fs.existsSync(dest) && !fs.readFileSync(dest).equals(plain) && !force) {
      conflicts.push(dest);
      continue;
    }
    // plain secrets: readable by the owner only
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    fs.writeFileSync(dest, plain, { mode: 0o600 });
    fs.chmodSync(dest, 0o600); // also when the file already existed
    console.log(`Decrypted ${dest}`);
  }

  removeStaleSources(config);

  // compiled plain secrets, if any: only encrypt needs them (and the build recreates them)
  fs.rmSync(config.compiledSecretsDir, { recursive: true, force: true });

  if (conflicts.length > 0) {
    throw new Error(
      `Local changes not encrypted yet (encrypt them, or decrypt with --force to discard ` +
        `them):\n${conflicts.join("\n")}`
    );
  }
}

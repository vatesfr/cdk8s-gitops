import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ProjectConfig } from "./config";
import { walkFiles, withTempDir } from "./files";
import { repositoryRoot } from "./git";
import { listSecrets, loadEnvironments, projectDir } from "./secrets";
import {
  expectedRecipients,
  fileRecipients,
  SecretsLayout,
  secretsLayout,
  validateSopsConfig
} from "./secrets-check";
import { AgeKey, isPostQuantum, SopsConfig, validateKey } from "./sops-config";
import { SOPS, Sops, SopsType } from "./sops";
import { errorMessage } from "./util";
import { processOutput } from "./process";

// `cdk8s-gitops secrets age list|add|remove|rename`: the age keys of .sops.yaml (sops-config),
// who can decrypt what. They change .sops.yaml only, no key needed: a newcomer adds their own
// key in a pull request. `secrets reencrypt` then encrypts the files for the keys of .sops.yaml,
// once for every change, by someone whose key decrypts them.

// The .sops.yaml of the repository of a project
interface SopsFiles {
  readonly root: string;
  readonly layout: SecretsLayout;
  readonly file: string;
}

function sopsFiles(project: ProjectConfig): SopsFiles {
  const root = repositoryRoot(project.root);
  return {
    root,
    layout: secretsLayout(project, projectDir(project, root)),
    file: path.join(root, ".sops.yaml")
  };
}

function readSopsConfig(files: SopsFiles): SopsConfig {
  if (!fs.existsSync(files.file)) {
    throw new Error(`${files.file} not found: no sops in this repository (init --no-sops)`);
  }
  return SopsConfig.parse(fs.readFileSync(files.file, "utf8"), files.layout);
}

// `config` written, once sops loads it (a key it does not take, an anchor): nothing written if
// not
function writeSopsConfig(files: SopsFiles, config: SopsConfig): void {
  const errors = withTempDir("sops-age-", (tmp) => {
    const file = path.join(tmp, ".sops.yaml");
    fs.writeFileSync(file, config.text);
    return validateSopsConfig(file, files.root, files.layout);
  });
  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }
  fs.writeFileSync(files.file, config.text);
}

// An encrypted file, and how its recipients differ from those .sops.yaml gives it
interface EncryptedFile {
  // from the root of the repository
  readonly file: string;
  readonly type: SopsType;
  // the recipients it is not encrypted for yet, and those it should not be encrypted for any
  // more; undefined if no rule of .sops.yaml matches it
  readonly missing?: readonly string[];
  readonly extra?: readonly string[];
}

// The encrypted files of the repository: the code of the secrets, the Secrets
function encryptedFiles(files: SopsFiles): EncryptedFile[] {
  const sopsConfig = fs.readFileSync(files.file, "utf8");
  const found = (dir: string, ext: string, type: SopsType) =>
    walkFiles(path.join(files.root, dir || "."), { ext }).map((f) => ({
      file: path.relative(files.root, f).split(path.sep).join("/"),
      type
    }));
  return [
    ...found(files.layout.encryptedSources, ".sops", "binary"),
    ...found(files.layout.encryptedManifests, ".yaml", "yaml")
  ].map(({ file, type }) => {
    const expected = expectedRecipients(sopsConfig, file);
    if (expected === undefined) {
      return { file, type };
    }
    const actual = fileRecipients(fs.readFileSync(path.join(files.root, file), "utf8"));
    return {
      file,
      type,
      missing: expected.filter((r) => !actual.includes(r)),
      extra: actual.filter((r) => !expected.includes(r))
    };
  });
}

const outdated = (f: EncryptedFile): boolean =>
  f.missing === undefined || f.missing.length > 0 || f.extra!.length > 0;

// The public keys of the private keys of this workstation, as sops finds them: SOPS_AGE_KEY,
// SOPS_AGE_KEY_FILE, else keys.txt of the configuration directory of sops
export function localRecipients(): string[] {
  const configDir =
    process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : (process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"));
  const keyFile = process.env.SOPS_AGE_KEY_FILE ?? path.join(configDir, "sops", "age", "keys.txt");
  const recipients = (input: string | Buffer): string[] => {
    try {
      return processOutput("age-keygen", ["-y"], { input, stderr: "ignore" })
        .toString()
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l);
    } catch {
      return [];
    }
  };
  return [
    ...(process.env.SOPS_AGE_KEY ? recipients(process.env.SOPS_AGE_KEY) : []),
    ...(fs.existsSync(keyFile) ? recipients(fs.readFileSync(keyFile)) : [])
  ];
}

// -----------------------
// List
// -----------------------
export interface AgeRecipient extends AgeKey {
  // what it decrypts: "code" (the code of the secrets), the environments (their Secrets)
  readonly access: readonly string[];
  readonly postQuantum: boolean;
  // the encrypted files of its rules not encrypted for it yet
  readonly pending: number;
  // a key of this workstation
  readonly you: boolean;
}

export interface AgeList {
  readonly recipients: readonly AgeRecipient[];
  // the encrypted files not encrypted for the keys of .sops.yaml: `secrets reencrypt`
  readonly outdated: number;
}

// The keys of .sops.yaml, and the encrypted files to encrypt again for them (no key needed)
export function listAge(project: ProjectConfig): AgeList {
  const files = sopsFiles(project);
  const config = readSopsConfig(files);
  const encrypted = encryptedFiles(files);
  const local = localRecipients();
  return {
    recipients: config.keys.map((key) => ({
      ...key,
      access: config.rules.filter((r) => r.keys.includes(key.name)).map((r) => r.env ?? "code"),
      postQuantum: isPostQuantum(key.key),
      pending: encrypted.filter((f) => f.missing?.includes(key.key)).length,
      you: local.includes(key.key)
    })),
    outdated: encrypted.filter(outdated).length
  };
}

// A public key, shortened: age1pq1qz3k…8f3kx9
function shortKey(key: string): string {
  return key.length > 24 ? `${key.slice(0, 12)}…${key.slice(-6)}` : key;
}

const fileCount = (n: number): string => `${n} file${n === 1 ? "" : "s"}`;

// listAge as a table, and what to do next
export function ageTable(list: AgeList): string {
  const rows = [
    ["NAME", "TYPE", "KEY", "ACCESS", "TO ENCRYPT"],
    ...list.recipients.map((r) => [
      r.you ? `${r.name} (you)` : r.name,
      `${r.cluster === undefined ? "person" : "cluster"}${r.postQuantum ? "" : " (classic key)"}`,
      shortKey(r.key),
      r.access.join(", ") || "-",
      r.pending > 0 ? fileCount(r.pending) : "-"
    ])
  ];
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const table = rows.map((r) =>
    r
      .map((c, i) => c.padEnd(widths[i]))
      .join("   ")
      .trimEnd()
  );
  if (list.outdated > 0) {
    table.push(
      "",
      `${fileCount(list.outdated)} not encrypted for the keys of .sops.yaml: 'cdk8s-gitops secrets ` +
        `reencrypt', with a key that decrypts them`
    );
  }
  return table.join("\n");
}

// -----------------------
// Add, remove, rename: .sops.yaml only
// -----------------------
const REENCRYPT =
  "Then, by someone whose key is in .sops.yaml already: 'cdk8s-gitops secrets reencrypt' " +
  "(mise secret-reencrypt), and commit .sops.yaml with the encrypted files";

export interface AddAgeOptions {
  // a classic key (age1..., ssh-ed25519): post-quantum keys only by default
  readonly allowClassic?: boolean;
}

// People added to .sops.yaml, each in every rule: what it printed
export function addAge(
  project: ProjectConfig,
  people: ReadonlyArray<{ readonly name: string; readonly key: string }>,
  options: AddAgeOptions = {}
): string[] {
  const files = sopsFiles(project);
  let config = readSopsConfig(files);
  for (const { name, key } of people) {
    validateKey(key, { allowClassic: options.allowClassic });
    config = config.addPerson(name, key);
  }
  writeSopsConfig(files, config);
  const access = config.rules.map((r) => r.env ?? "code").join(", ");
  return [`Added ${people.map((p) => p.name).join(", ")} to .sops.yaml (${access})`, REENCRYPT];
}

export interface AddClusterOptions extends AddAgeOptions {
  // replace the key of the cluster
  readonly replace?: boolean;
}

// The key of the cluster of `env`, in the rule of its Secrets only: what it printed
export function addAgeCluster(
  project: ProjectConfig,
  env: string,
  key: string,
  options: AddClusterOptions = {}
): string[] {
  const files = sopsFiles(project);
  const config = readSopsConfig(files);
  validateKey(key, { allowClassic: options.allowClassic });
  if (config.ruleOf(env) === undefined && !isEnvironment(project, files, env)) {
    throw new Error(
      `${env}: not an environment of the project (ENVIRONMENTS, ` +
        `${files.layout.encryptedManifests}${env}/)`
    );
  }
  const replaced = config.keys.some((k) => k.cluster === env);
  writeSopsConfig(files, config.addCluster(env, key, options.replace));
  return [
    `${replaced ? "Replaced" : "Added"} the key of the cluster ${env} in .sops.yaml ` +
      `(fluxcd_${env}, the rule of ${files.layout.encryptedManifests}${env}/). Its private key: ` +
      `the Secret sops-age of flux-system (age.agekey), never committed`,
    REENCRYPT
  ];
}

// An environment of the project: the directory of its Secrets, or ENVIRONMENTS (if built)
function isEnvironment(project: ProjectConfig, files: SopsFiles, env: string): boolean {
  if (fs.existsSync(path.join(files.root, files.layout.encryptedManifests, env))) {
    return true;
  }
  try {
    return loadEnvironments(project).some((e) => e.name === env);
  } catch {
    return false;
  }
}

// Keys removed from .sops.yaml: what it printed, with what they could decrypt (the values to
// change: the git history keeps the files they could decrypt)
export function removeAge(project: ProjectConfig, names: readonly string[]): string[] {
  const files = sopsFiles(project);
  const before = readSopsConfig(files);
  const config = names.reduce((c, name) => c.remove(name), before);
  writeSopsConfig(files, config);
  const secrets = listSecrets(project, { decrypt: false });
  const apps = secrets.flatMap((f) => (f.app === undefined ? [] : [f.app]));
  const lines = [`Removed ${names.join(", ")} from .sops.yaml`];
  const access = new Set(
    before.rules.filter((r) => names.some((n) => r.keys.includes(n))).map((r) => r.env ?? "code")
  );
  const readable = [
    ...(access.has("code") && apps.length > 0
      ? [`  the code of the secrets: ${apps.join(", ")}`]
      : []),
    ...[...access]
      .filter((env) => env !== "code")
      .sort()
      .flatMap((env) => {
        const listed = secrets.flatMap((f) => (f.secrets[env] ?? []).map((s) => s.name));
        return listed.length > 0 ? [`  the Secrets of ${env}: ${listed.join(", ")}`] : [];
      })
  ];
  if (readable.length > 0) {
    lines.push(
      "What they could decrypt, which the git history keeps: change these values once " +
        "encrypted again",
      ...readable
    );
  }
  lines.push(`${REENCRYPT}: a new data key, which the keys removed never had`);
  return lines;
}

// A person renamed (its anchor): nothing to encrypt again
export function renameAge(project: ProjectConfig, from: string, to: string): string[] {
  const files = sopsFiles(project);
  writeSopsConfig(files, readSopsConfig(files).rename(from, to));
  return [`Renamed ${from} to ${to} in .sops.yaml: commit it (nothing to encrypt again)`];
}

// -----------------------
// Encrypt again
// -----------------------
// The encrypted files encrypted again for the recipients of .sops.yaml, without anything in
// clear on the disk, once for all the changes of .sops.yaml. A file with recipients added only:
// the same data key (sops updatekeys), only the recipients change in the diff. A file with a
// recipient removed: a new data key (sops rotate), its values encrypted again, so that the old
// data key decrypts nothing new. Needs a private key among the recipients of each file. Returns
// what it printed. `sops`: the one of the machine by default.
export function reencryptSecrets(
  project: ProjectConfig,
  { sops = SOPS }: { readonly sops?: Sops } = {}
): string[] {
  const files = sopsFiles(project);
  const encrypted = encryptedFiles(files);
  const unmatched = encrypted.filter((f) => f.missing === undefined);
  if (unmatched.length > 0) {
    throw new Error(
      `No creation rule of .sops.yaml matches: ${unmatched.map((f) => f.file).join(", ")}`
    );
  }
  const lines: string[] = [];
  for (const f of encrypted.filter(outdated)) {
    const file = path.join(files.root, f.file);
    const removed = f.extra!.length > 0;
    try {
      if (removed) {
        sops.rotate(file, f.type, f.missing!, f.extra!);
      } else {
        sops.updateKeys(file, f.type, files.file);
      }
    } catch (err) {
      // the files before it are encrypted again: running it again goes on from this one
      throw new Error(`${f.file}: ${errorMessage(err)}`, { cause: err });
    }
    lines.push(
      `Encrypted again ${f.file} (${removed ? "a key removed: a new data key" : "a key added"})`
    );
  }
  lines.push(
    lines.length > 0
      ? `${fileCount(lines.length)} encrypted again: commit them with .sops.yaml`
      : "Every file is encrypted for the keys of .sops.yaml"
  );
  return lines;
}

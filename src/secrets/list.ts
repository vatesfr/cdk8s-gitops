import * as fs from "fs";
import * as path from "path";
import { ProjectConfig } from "../config";
import { readYamlObjects, walkFiles } from "../files";
import { isJunk, secretsContext, SecretsOptions } from "./context";

// `secrets list`: the code of the secrets, in clear or not, and the Secrets of each app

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

export interface ListSecretsOptions extends Omit<SecretsOptions, "reporter"> {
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
  const ctx = secretsContext(project, options);
  const { config } = ctx;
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
        clear = ctx.sops.decrypt(sops, "binary").equals(fs.readFileSync(src)) ? "same" : "changed";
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

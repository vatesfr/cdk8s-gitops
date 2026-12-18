import { execFileSync } from "child_process";
import * as path from "path";

// sops, for the secrets: the creation rules of the .sops.yaml of the repository (or `config`)
// select the age recipients from the path of the encrypted file.

// The cdk8s code of the secrets (any file: binary, a .sops file in JSON), or the Secrets it
// synthesizes (YAML: only the values encrypted, the rest readable in a diff)
export type SopsType = "binary" | "yaml";

const MAX_BUFFER = 64 * 1024 * 1024;

const typeArgs = (type: SopsType): string[] => ["--input-type", type, "--output-type", type];

// The plain content of the encrypted `file`; the error of sops shown
export function sopsDecrypt(file: string, type: SopsType): Buffer {
  try {
    return execFileSync("sops", ["decrypt", ...typeArgs(type), file], {
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: MAX_BUFFER
    });
  } catch {
    throw new Error(
      `Cannot decrypt ${file} (see the sops error above): your age private key must be in ` +
        `~/.config/sops/age/keys.txt (or SOPS_AGE_KEY_FILE) and its public key in .sops.yaml`
    );
  }
}

export interface SopsEncryptOptions {
  // the .sops.yaml to read (default: the one sops finds from `dest`)
  readonly config?: string;
  // "pipe": the error of sops kept in the error thrown (sopsErrorMessage), not shown
  readonly stderr?: "inherit" | "pipe";
}

// The encrypted content of `src`: `dest` selects the creation rule of .sops.yaml; the plain
// content never touches it.
export function sopsEncrypt(
  src: string,
  dest: string,
  type: SopsType,
  options: SopsEncryptOptions = {}
): Buffer {
  return execFileSync(
    "sops",
    [
      // a global flag: before the subcommand
      ...(options.config === undefined ? [] : ["--config", options.config]),
      "encrypt",
      "--filename-override",
      path.resolve(dest),
      ...typeArgs(type),
      src
    ],
    { stdio: ["ignore", "pipe", options.stderr ?? "inherit"], maxBuffer: MAX_BUFFER }
  );
}

// The message of a failed sops whose stderr was piped: of `[CMD] time="..." level=fatal
// msg="..."`, the msg
export function sopsErrorMessage(err: unknown): string {
  const stderr = String((err as { stderr?: Buffer }).stderr ?? err).trim();
  return /msg="(.*)"/.exec(stderr)?.[1] ?? stderr.split("\n")[0];
}

// The error of `sops updatekeys` or `sops rotate`, its stderr piped: of its logs and of the keys
// it lists, the error only
function sopsFailed(err: unknown): Error {
  const stderr = String((err as { stderr?: Buffer }).stderr ?? "");
  const message =
    /msg="(.*)"/.exec(stderr)?.[1] ??
    stderr
      .split("\n")
      .filter(
        (l) =>
          l.trim() &&
          !/^(\d{4}\/\d\d\/\d\d |The following changes|Group \d|\s|\+\+\+ |--- )/.test(l)
      )
      .join(" ");
  return new Error(
    `${message || sopsErrorMessage(err)} (your age private key must be one of its recipients: ` +
      `~/.config/sops/age/keys.txt or SOPS_AGE_KEY_FILE)`,
    { cause: err }
  );
}

// `file` encrypted for the recipients .sops.yaml (`config`) gives it, with the same data key:
// its values unchanged, only its recipients (needs the private key of one of them)
export function sopsUpdateKeys(file: string, type: SopsType, config: string): void {
  try {
    execFileSync(
      "sops",
      ["--config", config, "updatekeys", "--yes", "--input-type", type, file],
      // its stderr lists the keys: shown only if it fails
      { stdio: ["ignore", "ignore", "pipe"], maxBuffer: MAX_BUFFER }
    );
  } catch (err) {
    throw sopsFailed(err);
  }
}

// `file` encrypted again with a new data key, for its recipients with `add` and without `rm`:
// a recipient removed cannot decrypt what is encrypted with it from now on, even with the old
// data key (the git history)
export function sopsRotate(
  file: string,
  type: SopsType,
  add: readonly string[],
  rm: readonly string[]
): void {
  try {
    execFileSync(
      "sops",
      [
        "rotate",
        "--in-place",
        ...typeArgs(type),
        ...(add.length > 0 ? ["--add-age", add.join(",")] : []),
        ...(rm.length > 0 ? ["--rm-age", rm.join(",")] : []),
        file
      ],
      { stdio: ["ignore", "ignore", "pipe"], maxBuffer: MAX_BUFFER }
    );
  } catch (err) {
    throw sopsFailed(err);
  }
}

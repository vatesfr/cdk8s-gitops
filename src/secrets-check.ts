import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { parse, parseAllDocuments } from "yaml";
import { ProjectConfig } from "./config";

// Rules that keep secrets out of git in clear, shared by `cdk8s-gitops secrets check` (CI,
// every tracked file) and `cdk8s-gitops secrets check --staged` (pre-commit hook).

// Where the secrets are, as paths relative to the root of the git repository (the paths git
// gives), with a trailing "/".
export interface SecretsLayout {
  // the cdk8s code of the Secrets, in clear: never committed
  readonly plainSources: string;
  // the same code, sops-encrypted (binary, <file>.sops)
  readonly encryptedSources: string;
  // the synthesized Secrets, sops-encrypted (YAML, only the values)
  readonly encryptedManifests: string;
  // vendored Helm templates: not manifests (and often not valid YAML)
  readonly vendor: string;
  // the cdk8s code, where declaring a Secret is forbidden (it would be synthesized in clear
  // into distDir) ...
  readonly code: string;
  // ... except in these directories: the secrets, their examples (fake values, never
  // synthesized), the generated imports
  readonly codeExceptions: readonly string[];
}

// The layout of a project at `projectDir` (relative to the repository root, "" for the root)
export function secretsLayout(config: ProjectConfig, projectDir: string): SecretsLayout {
  const fromRoot = (dir: string): string => {
    const p = path.posix.normalize(path.posix.join(projectDir || ".", dir));
    if (p === ".." || p.startsWith("../") || path.posix.isAbsolute(p)) {
      throw new Error(`${dir}: outside the git repository`);
    }
    return p === "." ? "" : `${p}/`;
  };
  // the code is the parent of secretsDir (src/), its imports the parent of the Helm values
  // types (src/imports/)
  return {
    plainSources: fromRoot(config.secretsDir),
    encryptedSources: fromRoot(config.encryptedSecretsDir),
    encryptedManifests: fromRoot(config.secretsDistDir),
    vendor: fromRoot(config.vendorDir),
    code: fromRoot(path.posix.dirname(config.secretsDir)),
    codeExceptions: [
      fromRoot(config.secretsDir),
      fromRoot(`${config.secretsDir}.example`),
      fromRoot(path.posix.dirname(config.helmValuesTypesDir))
    ]
  };
}

const SECRET_CONSTRUCT = /\bnew\s+(?:\w+\.)?(?:KubeSecret|SharedSecret|RegistryPullSecret)\s*\(/;

// a classic (X25519) or a post-quantum (ML-KEM-768 + X25519, `age-keygen -pq`) age private key
const AGE_PRIVATE_KEY = /AGE-SECRET-KEY-(?:PQ-)?1[0-9A-Z]{58}/;

// sops leaves empty values as they are: an empty value is not a secret
function isEncryptedValue(v: unknown): boolean {
  return typeof v === "string" && (v === "" || v.startsWith("ENC["));
}

// Returns why a sops-encrypted manifest is not safely encrypted, or undefined when it is.
export function checkEncryptedManifest(content: string): string | undefined {
  const doc = parse(content);
  if (!doc?.sops?.mac) {
    return "not encrypted by sops (no sops.mac)";
  }
  for (const key of ["data", "stringData"]) {
    for (const [k, v] of Object.entries(doc[key] ?? {})) {
      if (!isEncryptedValue(v)) {
        return `${key}.${k} is not encrypted`;
      }
    }
  }
  return undefined;
}

// Returns the names of the `Secret` documents of a manifest with a value in clear: not
// sops-encrypted, or with a value left in clear (e.g. edited by hand after encryption).
export function findPlainSecrets(content: string): string[] {
  return parseAllDocuments(content)
    .map((d) => d.toJS())
    .filter(
      (d) =>
        d?.kind === "Secret" &&
        (!d.sops ||
          ![...Object.values(d.data ?? {}), ...Object.values(d.stringData ?? {})].every(
            isEncryptedValue
          ))
    )
    .map((d) => d.metadata?.name ?? "<unnamed>");
}

// -----------------------
// Recipients: every encrypted file must be readable by the age recipients of .sops.yaml
// -----------------------
interface CreationRule {
  path_regex?: string;
  age?: string | string[];
}

// Age recipients .sops.yaml gives to `file` (first matching creation rule, like sops), or
// undefined when no rule matches.
export function expectedRecipients(sopsConfig: string, file: string): string[] | undefined {
  const rules: CreationRule[] = parse(sopsConfig)?.creation_rules ?? [];
  const rule = rules.find((r) => r.path_regex === undefined || new RegExp(r.path_regex).test(file));
  if (rule?.age === undefined) {
    return undefined;
  }
  const age = Array.isArray(rule.age) ? rule.age.join(",") : rule.age;
  return age
    .split(",")
    .map((r) => r.trim())
    .filter((r) => r)
    .sort();
}

// Age recipients a sops file (YAML, or JSON for binary files) is encrypted for.
export function fileRecipients(content: string): string[] {
  const doc = parse(content); // JSON is YAML
  return ((doc?.sops?.age ?? []) as Array<{ recipient: string }>).map((a) => a.recipient).sort();
}

// Returns why `file` is not encrypted for the recipients of .sops.yaml, or undefined.
export function checkRecipients(
  sopsConfig: string,
  file: string,
  content: string
): string | undefined {
  const expected = expectedRecipients(sopsConfig, file);
  if (expected === undefined) {
    return "no creation rule of .sops.yaml matches it";
  }
  const actual = fileRecipients(content);
  if (expected.join(",") !== actual.join(",")) {
    return "encrypted for other age recipients than .sops.yaml (run 'cdk8s-gitops secrets encrypt')";
  }
  return undefined;
}

// Asks sops itself to load `configFile` (a .sops.yaml) and encrypt a dummy file for each kind
// of encrypted file: catches what sops cannot parse (e.g. '.' in an anchor name, unknown
// alias) or rules without recipients, even before any secret exists. Encrypting needs the
// public keys only: no private key, so the CI can run it.
export function validateSopsConfig(
  configFile: string,
  repoRoot: string,
  layout: SecretsLayout
): string[] {
  // one manifest target per environment (<encryptedManifests>/<env>/), and the code
  const manifestsDir = path.join(repoRoot, layout.encryptedManifests);
  const envs = fs.existsSync(manifestsDir)
    ? fs
        .readdirSync(manifestsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    : [];
  const targets: Array<[string, string]> = [
    ...envs.map((env): [string, string] => [
      `${layout.encryptedManifests}${env}/sops-config-check.yaml`,
      "yaml"
    ]),
    [`${layout.encryptedSources}sops-config-check.ts.sops`, "binary"]
  ];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sops-config-"));
  try {
    const input = path.join(tmp, "dummy");
    fs.writeFileSync(input, "kind: Secret\nstringData:\n  check: dummy\n");
    return targets.flatMap(([target, type]) => {
      try {
        execFileSync(
          "sops",
          [
            "--config", // global flag: before the subcommand
            configFile,
            "encrypt",
            "--filename-override",
            path.join(repoRoot, target),
            "--input-type",
            type,
            "--output-type",
            type,
            input
          ],
          { stdio: ["ignore", "ignore", "pipe"] }
        );
        return [];
      } catch (err) {
        const stderr = String((err as { stderr?: Buffer }).stderr ?? err).trim();
        // keep the message only: `[CMD] time="..." level=fatal msg="..."`
        const message = /msg="(.*)"/.exec(stderr)?.[1] ?? stderr.split("\n")[0];
        return [`.sops.yaml: sops cannot encrypt ${target}: ${message}`];
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const isIn = (file: string, dir: string): boolean => dir === "" || file.startsWith(dir);

// Returns the problems of the file `file` (path relative to the repository root).
// `sopsConfig` is the content of .sops.yaml, to check the recipients of encrypted files.
export function checkFile(
  layout: SecretsLayout,
  file: string,
  content: string,
  sopsConfig?: string
): string[] {
  const errors: string[] = [];

  if (AGE_PRIVATE_KEY.test(content)) {
    errors.push(`${file}: contains an age private key`);
  }

  let encrypted = false;
  if (isIn(file, layout.plainSources)) {
    errors.push(
      `${file}: plain secret code, must stay gitignored (encrypt it with 'cdk8s-gitops secrets encrypt')`
    );
  } else if (isIn(file, layout.encryptedSources) && file.endsWith(".sops")) {
    try {
      encrypted = Boolean(JSON.parse(content).sops?.mac);
    } catch {
      // not JSON: not a sops binary file
    }
    if (!encrypted) {
      errors.push(`${file}: not encrypted by sops (no sops.mac)`);
    }
  } else if (isIn(file, layout.encryptedManifests) && file.endsWith(".yaml")) {
    let reason: string | undefined;
    try {
      reason = checkEncryptedManifest(content);
    } catch {
      reason = "invalid YAML";
    }
    if (reason) {
      errors.push(`${file}: ${reason}`);
    }
    encrypted = !reason;
  } else if (/\.ya?ml$/.test(file) && !isIn(file, layout.vendor)) {
    let names: string[] = [];
    try {
      names = findPlainSecrets(content);
    } catch {
      // not YAML a Kubernetes API server would accept either
    }
    for (const name of names) {
      errors.push(`${file}: Secret ${name} in clear, declare it in ${layout.plainSources}`);
    }
  } else if (
    file.endsWith(".ts") &&
    isIn(file, layout.code) &&
    !layout.codeExceptions.some((dir) => isIn(file, dir)) &&
    SECRET_CONSTRUCT.test(content)
  ) {
    errors.push(`${file}: declares a Secret, move it to ${layout.plainSources}`);
  }

  if (encrypted && sopsConfig !== undefined) {
    const reason = checkRecipients(sopsConfig, file, content);
    if (reason) {
      errors.push(`${file}: ${reason}`);
    }
  }

  return errors;
}

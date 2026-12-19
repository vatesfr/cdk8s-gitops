// The secrets of a project, written as cdk8s code in secretsDir (gitignored), never committed in
// clear:
// - encrypt.ts  `secrets encrypt` encrypts secretsDir/**/* into encryptedSecretsDir/**/*.sops (to
//               share the code) and synthesizes each secretsDir/<app>.ts, for every environment,
//               into encrypted manifests in secretsDistDir/<env>/<app>/ (Flux decrypts them when
//               applying).
// - decrypt.ts  `secrets decrypt` decrypts encryptedSecretsDir/**/*.sops back into secretsDir,
//               and deletes the plain files whose encrypted file a commit deleted.
// - remove.ts   `secrets remove` deletes the secrets of an app, encrypted and in clear (no key).
// - list.ts     `secrets list`: the code, in clear or not, and the Secrets of each app.
// - check.ts    `secrets check` fails if a tracked file has a secret in clear (CI); `--staged`:
//               the staged files, and an encrypted file left out of a commit of the others
//               (pre-commit hook).
// - context.ts  what they work with: the project, its paths, sops (a port), the reporter.
// Encryption rules (age recipients, encrypted keys) are in the .sops.yaml of the repository root.

export { checkSecrets, checkStagedSecrets } from "./check";
export { projectDir, SecretsOptions } from "./context";
export { decryptSecrets, DecryptOptions } from "./decrypt";
export {
  EncryptionPlan,
  encryptSecrets,
  EncryptOptions,
  loadEnvironments,
  planEncryption,
  SecretsEnvironment,
  SecretsFiles
} from "./encrypt";
export {
  ListedSecret,
  listSecrets,
  ListSecretsOptions,
  SecretClearState,
  SecretsFile,
  secretsTable
} from "./list";
export { removeSecrets } from "./remove";

import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { parse } from "yaml";
import { DEFAULT_CONFIG, ProjectConfig } from "../src/config";
import { checkSecrets } from "../src/secrets";
import {
  addAge,
  addAgeCluster,
  ageTable,
  listAge,
  reencryptSecrets,
  removeAge,
  renameAge
} from "../src/secrets-age";
import { sopsEncrypt } from "../src/sops";
import { tmpDir, writeFile } from "./helpers";

// A repository with the default layout (the cdk8s project in cdk8s/), the code of a secret and
// its Secret of prod encrypted for the key of the tests (test/global-setup.js: "me") and the key
// of the cluster prod. Needs sops and age (mise.toml). The tests follow each
// other: a person added, removed, the clusters, a rename.
let root: string;
let config: ProjectConfig;
let keys: string;

const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const read = (file: string): string => fs.readFileSync(path.join(root, file), "utf8");

// A new post-quantum key: its public key, its private key in keys/<name>.txt
function newKey(name: string): string {
  const file = path.join(keys, `${name}.txt`);
  execFileSync("age-keygen", ["-pq", "-o", file], { stdio: "ignore" });
  return execFileSync("age-keygen", ["-y", file], { encoding: "utf8" }).trim();
}

// `file` decrypted with the private key of `name` (keys/<name>.txt), or with the key of the tests
function decrypt(file: string, name?: string): string {
  return execFileSync(
    "sops",
    [
      "decrypt",
      "--input-type",
      file.endsWith(".sops") ? "binary" : "yaml",
      "--output-type",
      file.endsWith(".sops") ? "binary" : "yaml",
      path.join(root, file)
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env:
        name === undefined
          ? process.env
          : { ...process.env, SOPS_AGE_KEY_FILE: path.join(keys, `${name}.txt`) }
    }
  );
}

const CODE = "cdk8s/secrets/db.ts.sops";
const SECRET = "cdk8s-secrets/prod/db/Secret.db.k8s.yaml";
// the encrypted value of the Secret: the same data key keeps it
const encryptedValue = (): string => parse(read(SECRET)).stringData.password;
// the errors of `secrets check`, every file staged
const checkErrors = (): string[] => {
  git("add", "-A");
  return checkSecrets(config).errors;
};

let me: string;
let prod: string;
let alice: string;

beforeAll(() => {
  root = fs.realpathSync(tmpDir("secrets-age-test-"));
  keys = tmpDir("secrets-age-keys-");
  me = execFileSync("age-keygen", ["-y", process.env.SOPS_AGE_KEY_FILE!], {
    encoding: "utf8"
  }).trim();
  prod = newKey("prod");
  alice = newKey("alice");
  git("init", "-q");
  writeFile(
    path.join(root, ".sops.yaml"),
    [
      "# who can decrypt what",
      "keys:",
      `  - &me ${me}`,
      `  - &fluxcd_prod ${prod}`,
      "creation_rules:",
      "  - path_regex: cdk8s-secrets/prod/.*\\.yaml$",
      "    encrypted_regex: ^(data|stringData)$",
      "    age: [*me, *fluxcd_prod]",
      "  # the code: people only",
      "  - path_regex: cdk8s/secrets/.*\\.sops$",
      "    age: [*me]",
      ""
    ].join("\n")
  );
  config = { ...DEFAULT_CONFIG, root: path.join(root, "cdk8s") };
  const plain = tmpDir("secrets-age-plain-");
  const encrypt = (content: string, dest: string, type: "binary" | "yaml") => {
    const src = path.join(plain, "plain");
    fs.writeFileSync(src, content);
    const encrypted = sopsEncrypt(src, path.join(root, dest), type, {
      config: path.join(root, ".sops.yaml")
    });
    writeFile(path.join(root, dest), encrypted.toString());
  };
  encrypt("export default class Db {}\n", CODE, "binary");
  encrypt(
    "apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\n  namespace: default\nstringData:\n  password: pw\n",
    SECRET,
    "yaml"
  );
});

describe("secrets age", () => {
  test("list: the keys, what they decrypt, this workstation's", () => {
    const list = listAge(config);
    expect(list).toEqual({
      recipients: [
        {
          name: "me",
          key: me,
          access: ["prod", "code"],
          postQuantum: true,
          pending: 0,
          you: true
        },
        {
          name: "fluxcd_prod",
          key: prod,
          cluster: "prod",
          access: ["prod"],
          postQuantum: true,
          pending: 0,
          you: false
        }
      ],
      outdated: 0
    });
    const table = ageTable(list).split("\n");
    expect(table[0]).toMatch(/^NAME +TYPE +KEY +ACCESS +TO ENCRYPT$/);
    expect(table[1]).toMatch(/^me \(you\) +person +age1pq1\S+…\S+ +prod, code +-$/);
    expect(table[2]).toMatch(/^fluxcd_prod +cluster +age1pq1\S+…\S+ +prod +-$/);
    expect(checkErrors()).toEqual([]);
  });

  test("add: .sops.yaml only; reencrypt, the same data key", () => {
    const before = encryptedValue();
    expect(addAge(config, [{ name: "alice", key: alice }])).toEqual([
      "Added alice to .sops.yaml (prod, code)",
      expect.stringContaining("'cdk8s-gitops secrets reencrypt'")
    ]);
    expect(read(".sops.yaml")).toContain(`  - &alice ${alice}\n`);
    expect(read(".sops.yaml")).toContain("age: [*me, *fluxcd_prod, *alice]");
    const list = listAge(config);
    expect(list.recipients.find((r) => r.name === "alice")?.pending).toBe(2);
    expect(list.outdated).toBe(2);
    expect(ageTable(list)).toContain("2 files not encrypted for the keys of .sops.yaml");
    // the CI says so
    expect(checkErrors()).toEqual([
      `${SECRET}: encrypted for other age recipients than .sops.yaml (run 'cdk8s-gitops secrets reencrypt')`,
      `${CODE}: encrypted for other age recipients than .sops.yaml (run 'cdk8s-gitops secrets reencrypt')`
    ]);

    expect(reencryptSecrets(config)).toEqual([
      `Encrypted again ${CODE} (a key added)`,
      `Encrypted again ${SECRET} (a key added)`,
      "2 files encrypted again: commit them with .sops.yaml"
    ]);
    expect(encryptedValue()).toBe(before);
    expect(decrypt(CODE, "alice")).toBe("export default class Db {}\n");
    expect(parse(decrypt(SECRET, "alice")).stringData.password).toBe("pw");
    expect(listAge(config).outdated).toBe(0);
    expect(checkErrors()).toEqual([]);
    expect(reencryptSecrets(config)).toEqual([
      "Every file is encrypted for the keys of .sops.yaml"
    ]);
  });

  test("add: a classic key, an invalid one, a name taken: nothing written", () => {
    const before = read(".sops.yaml");
    expect(() => addAge(config, [{ name: "bob", key: "age1abc" }])).toThrow("--allow-classic");
    // sops refuses it
    expect(() =>
      addAge(config, [{ name: "bob", key: "ssh-ed25519 AAAAnotakey" }], { allowClassic: true })
    ).toThrow("sops cannot encrypt");
    expect(() =>
      addAge(config, [
        { name: "bob", key: newKey("bob") },
        { name: "alice", key: newKey("other") }
      ])
    ).toThrow("alice: already a key");
    expect(() => addAgeCluster(config, "dev", newKey("dev"))).toThrow(
      "dev: not an environment of the project"
    );
    expect(read(".sops.yaml")).toBe(before);
  });

  test("remove: what they could decrypt; reencrypt, a new data key", () => {
    const before = encryptedValue();
    expect(removeAge(config, ["alice"])).toEqual([
      "Removed alice from .sops.yaml",
      "What they could decrypt, which the git history keeps: change these values once encrypted again",
      "  the code of the secrets: db",
      "  the Secrets of prod: default/db",
      expect.stringMatching(
        /'cdk8s-gitops secrets reencrypt'.*: a new data key, which the keys removed never had$/
      )
    ]);
    expect(read(".sops.yaml")).not.toContain("alice");
    expect(reencryptSecrets(config)).toEqual([
      `Encrypted again ${CODE} (a key removed: a new data key)`,
      `Encrypted again ${SECRET} (a key removed: a new data key)`,
      "2 files encrypted again: commit them with .sops.yaml"
    ]);
    expect(encryptedValue()).not.toBe(before);
    expect(() => decrypt(SECRET, "alice")).toThrow();
    expect(parse(decrypt(SECRET)).stringData.password).toBe("pw");
    expect(checkErrors()).toEqual([]);
    expect(() => removeAge(config, ["me"])).toThrow("the last person of the rule");
  });

  test("a cluster: a new environment, its rule; a key replaced", () => {
    const staging = newKey("staging");
    // a new environment: its directory (or ENVIRONMENTS)
    writeFile(path.join(root, "cdk8s-secrets/staging/.gitkeep"), "");
    expect(addAgeCluster(config, "staging", staging)[0]).toBe(
      "Added the key of the cluster staging in .sops.yaml (fluxcd_staging, the rule of " +
        "cdk8s-secrets/staging/). Its private key: the Secret sops-age of flux-system " +
        "(age.agekey), never committed"
    );
    expect(read(".sops.yaml")).toContain(
      "  - path_regex: cdk8s-secrets/staging/.*\\.yaml$\n" +
        "    encrypted_regex: ^(data|stringData)$\n" +
        "    age: [*me, *fluxcd_staging]\n" +
        "  # the code: people only\n"
    );
    expect(reencryptSecrets(config)).toEqual([
      "Every file is encrypted for the keys of .sops.yaml"
    ]);

    expect(() => addAgeCluster(config, "prod", newKey("prod2"))).toThrow("--replace");
    const prod2 = fs.readFileSync(path.join(keys, "prod2.txt"), "utf8");
    const key = execFileSync("age-keygen", ["-y"], { input: prod2, encoding: "utf8" }).trim();
    expect(addAgeCluster(config, "prod", key, { replace: true })[0]).toMatch(
      /^Replaced the key of the cluster prod/
    );
    expect(reencryptSecrets(config)).toEqual([
      `Encrypted again ${SECRET} (a key removed: a new data key)`,
      "1 file encrypted again: commit them with .sops.yaml"
    ]);
    expect(parse(decrypt(SECRET, "prod2")).stringData.password).toBe("pw");
    expect(() => decrypt(SECRET, "prod")).toThrow();
    expect(checkErrors()).toEqual([]);
  });

  test("rename: the anchor and its aliases, nothing to encrypt again", () => {
    expect(renameAge(config, "me", "joseph")).toEqual([
      "Renamed me to joseph in .sops.yaml: commit it (nothing to encrypt again)"
    ]);
    expect(listAge(config).recipients.map((r) => r.name)).toEqual([
      "joseph",
      "fluxcd_prod",
      "fluxcd_staging"
    ]);
    expect(read(".sops.yaml")).toContain("age: [*joseph]\n");
    expect(reencryptSecrets(config)).toEqual([
      "Every file is encrypted for the keys of .sops.yaml"
    ]);
  });

  test("reencrypt without a key of the file: the error of sops, the file as it was", () => {
    // a file encrypted for bob only: the key of the tests cannot decrypt it (the key file of the
    // tests is left alone, the other test files use it at the same time)
    const bob = newKey("bob2");
    const other = "cdk8s/secrets/other.ts.sops";
    const bobOnly = path.join(keys, "bob-only.sops.yaml");
    fs.writeFileSync(bobOnly, `creation_rules:\n  - age: ${bob}\n`);
    const src = path.join(keys, "other.ts");
    fs.writeFileSync(src, "export const other = 1;\n");
    writeFile(
      path.join(root, other),
      sopsEncrypt(src, path.join(root, other), "binary", { config: bobOnly }).toString()
    );
    const before = read(other);
    expect(() => reencryptSecrets(config)).toThrow(
      `${other}: Failed to get the data key required to decrypt the SOPS file. Recovery ` +
        "failed because no master key was able to decrypt the file. In order for SOPS to " +
        "recover the file, at least one key has to be successful, but none were. (your age " +
        "private key must be one of its recipients"
    );
    expect(read(other)).toBe(before);
  });
});

import { DEFAULT_CONFIG } from "../src/config";
import {
  checkEncryptedManifest,
  checkFile as checkFileOf,
  checkRecipients,
  expectedRecipients,
  findPlainSecrets,
  secretsLayout
} from "../src/secrets-check";

// the default layout, the cdk8s project in cdk8s/
const layout = secretsLayout(DEFAULT_CONFIG, "cdk8s");
const checkFile = (file: string, content: string, sopsConfig?: string): string[] =>
  checkFileOf(layout, file, content, sopsConfig);

describe("secretsLayout", () => {
  test("the paths of the config, from the repository root", () => {
    expect(layout).toEqual({
      plainSources: "cdk8s/src/secrets/",
      encryptedSources: "cdk8s/secrets/",
      encryptedManifests: "cdk8s-secrets/",
      vendor: "cdk8s/vendor/",
      code: "cdk8s/src/",
      codeExceptions: ["cdk8s/src/secrets/", "cdk8s/src/secrets.example/", "cdk8s/src/imports/"]
    });
  });

  test("a trailing slash in the configuration: the same layout", () => {
    expect(
      secretsLayout(
        { ...DEFAULT_CONFIG, secretsDir: "src/secrets/", secretsDistDir: "../cdk8s-secrets/" },
        "cdk8s"
      )
    ).toEqual(layout);
  });

  test("a project at the root of the repository", () => {
    const root = secretsLayout({ ...DEFAULT_CONFIG, secretsDistDir: "secrets-dist" }, "");
    expect(root.plainSources).toBe("src/secrets/");
    expect(root.encryptedManifests).toBe("secrets-dist/");
  });

  test("a directory outside the repository fails", () => {
    expect(() => secretsLayout(DEFAULT_CONFIG, "")).toThrow(/outside the git repository/);
  });
});

describe("findPlainSecrets", () => {
  test("finds Secret documents, also in multi-document files", () => {
    const content = [
      "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: cm",
      "apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\nstringData:\n  password: x"
    ].join("\n---\n");
    expect(findPlainSecrets(content)).toEqual(["db"]);
  });

  test("ignores other kinds and empty files", () => {
    expect(findPlainSecrets("kind: Deployment\nmetadata:\n  name: app")).toEqual([]);
    expect(findPlainSecrets("")).toEqual([]);
  });
});

describe("checkEncryptedManifest", () => {
  const sops = "sops:\n  mac: ENC[AES256_GCM,data:abc,type:str]\n";

  test("accepts an encrypted Secret", () => {
    const content = `kind: Secret\nstringData:\n  password: ENC[AES256_GCM,data:x,type:str]\n${sops}`;
    expect(checkEncryptedManifest(content)).toBeUndefined();
  });

  test("rejects a file without sops metadata", () => {
    expect(checkEncryptedManifest("kind: Secret\nstringData:\n  password: x\n")).toMatch(
      /not encrypted by sops/
    );
  });

  test("rejects a value left in clear", () => {
    const content = `kind: Secret\ndata:\n  a: ENC[x]\n  b: clear\n${sops}`;
    expect(checkEncryptedManifest(content)).toBe("data.b is not encrypted");
  });
});

describe("checkFile", () => {
  const plainSecret = "apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\nstringData:\n  p: x\n";
  const encrypted =
    "kind: Secret\nmetadata:\n  name: db\nstringData:\n  p: ENC[AES256_GCM,data:x,type:str]\n" +
    "sops:\n  mac: ENC[AES256_GCM,data:abc,type:str]\n";

  test("rejects plain secret code, whatever its content", () => {
    expect(checkFile("cdk8s/src/secrets/app.ts", "export default 1;")).toHaveLength(1);
  });

  test("rejects a plain Secret in any manifest", () => {
    expect(checkFile("cdk8s-dist/prod/app/Secret.db.k8s.yaml", plainSecret)).toEqual([
      "cdk8s-dist/prod/app/Secret.db.k8s.yaml: Secret db in clear, declare it in cdk8s/src/secrets/"
    ]);
    expect(checkFile("somewhere/else.yml", plainSecret)).toHaveLength(1);
  });

  test("accepts sops-encrypted manifests and sources", () => {
    expect(checkFile("cdk8s-secrets/prod/app/Secret.db.k8s.yaml", encrypted)).toEqual([]);
    expect(
      checkFile("cdk8s/secrets/app.ts.sops", '{"data":"ENC[x]","sops":{"mac":"ENC[y]"}}')
    ).toEqual([]);
  });

  test("rejects a decrypted file where an encrypted one is expected", () => {
    expect(checkFile("cdk8s-secrets/prod/app/Secret.db.k8s.yaml", plainSecret)).toEqual([
      "cdk8s-secrets/prod/app/Secret.db.k8s.yaml: not encrypted by sops (no sops.mac)"
    ]);
    expect(checkFile("cdk8s/secrets/app.ts.sops", "export default 1;")).toHaveLength(1);
  });

  test.each(["AGE-SECRET-KEY-1", "AGE-SECRET-KEY-PQ-1"])(
    "rejects an age private key anywhere: %s...",
    (prefix) => {
      const key = prefix + "Q".repeat(58);
      expect(checkFile("notes.txt", `# my key\n${key}\n`)).toEqual([
        "notes.txt: contains an age private key"
      ]);
    }
  );

  test("ignores vendored Helm templates and non-YAML files", () => {
    expect(checkFile("cdk8s/vendor/x/templates/secret.yaml", plainSecret)).toEqual([]);
    expect(
      checkFile("cdk8s/vendor/x/templates/bad.yaml", "{{- if .Values.x }}\nkind: Secret")
    ).toEqual([]);
    expect(checkFile("cdk8s/src/charts/app.ts", plainSecret)).toEqual([]);
  });
});

describe("empty values (left as is by sops)", () => {
  test("an encrypted Secret with an empty value is accepted", () => {
    const content = 'kind: Secret\nstringData:\n  a: ENC[x]\n  empty: ""\nsops:\n  mac: ENC[y]\n';
    expect(checkEncryptedManifest(content)).toBeUndefined();
  });
});

describe("findPlainSecrets with a sops block", () => {
  test("flags a value left in clear in a sops-encrypted Secret", () => {
    const content =
      "kind: Secret\nmetadata:\n  name: half\nstringData:\n  t: clear\nsops:\n  mac: x\n";
    expect(findPlainSecrets(content)).toEqual(["half"]);
  });

  test("accepts a fully encrypted Secret", () => {
    const content =
      "kind: Secret\nmetadata:\n  name: ok\nstringData:\n  t: ENC[x]\nsops:\n  mac: x\n";
    expect(findPlainSecrets(content)).toEqual([]);
  });
});

describe("Secret constructs outside src/secrets/", () => {
  const code = 'new k8s.KubeSecret(this, "s", { stringData: { password: "hunter2" } });';

  test("rejected in charts and main", () => {
    expect(checkFile("cdk8s/src/charts/app.ts", code)).toHaveLength(1);
    expect(checkFile("cdk8s/src/main.ts", "new SharedSecret(this, 'x', {})")).toHaveLength(1);
  });

  test("allowed in secrets, their examples, imports and tests", () => {
    expect(checkFile("cdk8s/src/secrets.example/app.ts", code)).toEqual([]);
    expect(checkFile("cdk8s/src/imports/k8s.ts", "new KubeSecret(")).toEqual([]);
    expect(checkFile("cdk8s/test/shared-secret.test.ts", code)).toEqual([]);
  });
});

describe("recipients", () => {
  const config = [
    "keys:",
    "  - &a age1aaa",
    "  - &b age1bbb",
    "creation_rules:",
    "  - path_regex: cdk8s-secrets/.*\\.yaml$",
    "    age: age1bbb, age1aaa",
    "  - path_regex: cdk8s/secrets/.*\\.sops$",
    "    age: *a"
  ].join("\n");
  const encryptedFor = (...r: string[]) =>
    "kind: Secret\nstringData:\n  t: ENC[x]\nsops:\n  mac: ENC[y]\n  age:\n" +
    r.map((x) => `    - recipient: ${x}\n      enc: x\n`).join("");

  test("first matching rule, comma-separated, anchors resolved", () => {
    expect(expectedRecipients(config, "cdk8s-secrets/prod/a/Secret.s.k8s.yaml")).toEqual([
      "age1aaa",
      "age1bbb"
    ]);
    expect(expectedRecipients(config, "cdk8s/secrets/app.ts.sops")).toEqual(["age1aaa"]);
    expect(expectedRecipients(config, "other.yaml")).toBeUndefined();
  });

  test("same recipients in any order: OK", () => {
    const file = "cdk8s-secrets/prod/a/Secret.s.k8s.yaml";
    expect(checkRecipients(config, file, encryptedFor("age1bbb", "age1aaa"))).toBeUndefined();
  });

  test("recipient added in .sops.yaml but file not re-encrypted: rejected", () => {
    const file = "cdk8s-secrets/prod/a/Secret.s.k8s.yaml";
    expect(checkRecipients(config, file, encryptedFor("age1aaa"))).toMatch(/other age recipients/);
    expect(checkFile(file, encryptedFor("age1aaa"), config)).toHaveLength(1);
  });

  test("binary (JSON) encrypted sources", () => {
    const json = JSON.stringify({
      data: "ENC[x]",
      sops: { mac: "ENC[y]", age: [{ recipient: "age1aaa" }] }
    });
    expect(checkFile("cdk8s/secrets/app.ts.sops", json, config)).toEqual([]);
  });
});

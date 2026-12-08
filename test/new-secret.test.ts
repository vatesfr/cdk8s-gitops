import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { DEFAULT_CONFIG } from "../src/config";
import { newSecret, newSecretChanges, SecretType } from "../src/new-secret";

describe("secrets new", () => {
  const config = DEFAULT_CONFIG;
  const cwd = process.cwd();
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "new-secret-test-"));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(
      path.join(dir, "src/config.ts"),
      'export const NAMESPACES = {\n  certManager: "cert-manager"\n};\n'
    );
    fs.writeFileSync(path.join(dir, "cdk8s.yaml"), "importDirectory: src/imports\n");
    process.chdir(dir);
  });
  afterEach(() => process.chdir(cwd));
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };

  test("a copy of its example, the example untouched", () => {
    write("src/secrets.example/grafana.ts", "// fake values\n");
    const { files, messages } = newSecretChanges(config, "grafana");
    expect([...files]).toEqual([["src/secrets/grafana.ts", "// fake values\n"]]);
    expect(messages[0]).toBe("Created src/secrets/grafana.ts, from src/secrets.example/grafana.ts");
  });

  test("no example: a Secret written to both, in the namespace of the app", () => {
    const { files } = newSecretChanges(config, "cert-manager");
    const source = files.get("src/secrets/cert-manager.ts");
    expect(files.get("src/secrets.example/cert-manager.ts")).toBe(source);
    expect(source).toContain('import { NAMESPACES } from "../config";');
    expect(source).toContain('import * as k8s from "../imports/k8s";');
    expect(source).toContain("export default class CertManagerSecrets extends Chart");
    expect(source).toContain(
      'metadata: { name: "cert-manager", namespace: NAMESPACES.certManager }'
    );
  });

  test("an app without namespace: default, to change", () => {
    const source = newSecretChanges(config, "canary").files.get("src/secrets/canary.ts");
    expect(source).not.toContain("NAMESPACES");
    expect(source).toContain("// default: the namespace of the app instead\n");
    expect(source).toContain('metadata: { name: "canary", namespace: "default" }');
  });

  // the types of kubectl create secret
  test("docker-registry: a RegistryPullSecret, without the k8s imports", () => {
    const source = newSecretChanges(config, "cert-manager", "docker-registry").files.get(
      "src/secrets/cert-manager.ts"
    );
    expect(source).toContain('import { Chart, RegistryPullSecret } from "@vates/cdk8s-gitops";');
    expect(source).not.toContain("imports/k8s");
    expect(source).toContain("namespaces: [NAMESPACES.certManager]");
    expect(source).toContain('registry: "registry.example.com"');
  });

  test("tls: a kubernetes.io/tls Secret", () => {
    const source = newSecretChanges(config, "cert-manager", "tls").files.get(
      "src/secrets/cert-manager.ts"
    );
    expect(source).toContain('type: "kubernetes.io/tls"');
    expect(source).toContain('stringData: { "tls.crt": "change-me", "tls.key": "change-me" }');
  });

  test("a type: unknown, or with an example, refused", () => {
    expect(() => newSecretChanges(config, "grafana", "opaque" as SecretType)).toThrow(
      'invalid type "opaque": generic, docker-registry, tls'
    );
    write("src/secrets.example/grafana.ts", "// fake values\n");
    expect(() => newSecretChanges(config, "grafana", "tls")).toThrow(
      "src/secrets.example/grafana.ts exists: its copy, without a type"
    );
  });

  test("an app with secrets, in clear or encrypted: nothing written", () => {
    write("src/secrets/grafana.ts", "mine");
    expect(() => newSecretChanges(config, "grafana")).toThrow(
      "src/secrets/grafana.ts already exists"
    );
    write("secrets/loki.ts.sops", "encrypted");
    expect(() => newSecret(config, "loki", undefined, false)).toThrow(
      "secrets/loki.ts.sops exists: decrypt it"
    );
    expect(fs.existsSync("src/secrets/loki.ts")).toBe(false);
    expect(() => newSecretChanges(config, "Grafana")).toThrow('invalid name "Grafana"');
  });

  test("written", () => {
    newSecret(config, "grafana", undefined, false);
    expect(fs.readFileSync("src/secrets/grafana.ts", "utf8")).toBe(
      fs.readFileSync("src/secrets.example/grafana.ts", "utf8")
    );
  });
});

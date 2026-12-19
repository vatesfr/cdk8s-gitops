import * as fs from "fs";
import * as path from "path";
import { DEFAULT_CONFIG, ProjectConfig } from "../src/config";
import {
  isSecretType,
  newSecret,
  newSecretChanges,
  secretType,
  SecretType
} from "../src/new-secret";
import { tmpDir, writeFile } from "./helpers";

describe("secrets new", () => {
  let dir: string;
  let config: ProjectConfig;
  // a path of the project
  const at = (file: string) => path.join(dir, file);

  beforeEach(() => {
    dir = tmpDir("new-secret-test-");
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(
      path.join(dir, "src/config.ts"),
      'export const NAMESPACES = {\n  certManager: "cert-manager"\n};\n'
    );
    fs.writeFileSync(path.join(dir, "cdk8s.yaml"), "importDirectory: src/imports\n");
    config = { ...DEFAULT_CONFIG, root: dir };
  });
  const write = (file: string, content: string) => writeFile(at(file), content);

  test("a copy of its example, the example untouched", () => {
    write("src/secrets.example/grafana.ts", "// fake values\n");
    const { files, messages } = newSecretChanges(config, { name: "grafana" });
    expect([...files]).toEqual([["src/secrets/grafana.ts", "// fake values\n"]]);
    expect(messages[0]).toBe("Created src/secrets/grafana.ts, from src/secrets.example/grafana.ts");
  });

  test("no example: a Secret written to both, in the namespace of the app", () => {
    const { files } = newSecretChanges(config, { name: "cert-manager" });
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
    const source = newSecretChanges(config, { name: "canary" }).files.get("src/secrets/canary.ts");
    expect(source).not.toContain("NAMESPACES");
    expect(source).toContain("// default: the namespace of the app instead\n");
    expect(source).toContain('metadata: { name: "canary", namespace: "default" }');
  });

  test("a namespaces file without NAMESPACES fails, rather than the namespace default", () => {
    write("src/config.ts", "export const NAMESPACE = {};\n");
    expect(() => newSecretChanges(config, { name: "cert-manager" })).toThrow(
      "src/config.ts: no object NAMESPACES"
    );
    fs.rmSync(at("src/config.ts"));
    expect(
      newSecretChanges(config, { name: "cert-manager" }).files.get("src/secrets/cert-manager.ts")
    ).toContain('namespace: "default"');
  });

  test("a SECRETS object: the name added to it, and the Secret named from it", () => {
    write(
      "src/config.ts",
      'export const NAMESPACES = {\n  certManager: "cert-manager"\n};\n\n' +
        "export const SECRETS = {};\n"
    );
    const { files, messages } = newSecretChanges(config, {
      name: "cert-manager",
      type: "docker-registry"
    });
    expect(files.get("src/config.ts")).toContain(
      'export const SECRETS = {\n  certManager: "cert-manager",}'
    );
    expect(messages).toContain("Added SECRETS.certManager to src/config.ts, for the charts");
    const source = files.get("src/secrets/cert-manager.ts");
    expect(source).toContain('import { NAMESPACES, SECRETS } from "../config";');
    expect(source).toContain("// imagePullSecrets: [{ name: SECRETS.certManager }]");
    expect(source).toContain("name: SECRETS.certManager,");
    // already there: the file unchanged; an app without namespace: SECRETS only
    write(
      "src/config.ts",
      'export const NAMESPACES = {};\nexport const SECRETS = { canary: "c" };\n'
    );
    const canary = newSecretChanges(config, { name: "canary" });
    expect(canary.files.has("src/config.ts")).toBe(false);
    expect(canary.files.get("src/secrets/canary.ts")).toContain(
      'import { SECRETS } from "../config";'
    );
    expect(canary.files.get("src/secrets/canary.ts")).toContain(
      'metadata: { name: SECRETS.canary, namespace: "default" }'
    );
  });

  test("no SECRETS object (an older init): the name a string, the file unchanged", () => {
    const { files } = newSecretChanges(config, { name: "cert-manager", type: "docker-registry" });
    expect(files.has("src/config.ts")).toBe(false);
    expect(files.get("src/secrets/cert-manager.ts")).toContain('name: "cert-manager",');
  });

  // the types of kubectl create secret
  test("docker-registry: a RegistryPullSecret, without the k8s imports", () => {
    const source = newSecretChanges(config, {
      name: "cert-manager",
      type: "docker-registry"
    }).files.get("src/secrets/cert-manager.ts");
    expect(source).toContain('import { Chart, RegistryPullSecret } from "@vates/cdk8s-gitops";');
    expect(source).not.toContain("imports/k8s");
    expect(source).toContain("namespaces: [NAMESPACES.certManager]");
    expect(source).toContain('registry: "registry.example.com"');
  });

  test("tls: a kubernetes.io/tls Secret", () => {
    const source = newSecretChanges(config, { name: "cert-manager", type: "tls" }).files.get(
      "src/secrets/cert-manager.ts"
    );
    expect(source).toContain('type: "kubernetes.io/tls"');
    expect(source).toContain('stringData: { "tls.crt": "change-me", "tls.key": "change-me" }');
  });

  test("a type: unknown, or with an example, refused", () => {
    expect(() =>
      newSecretChanges(config, { name: "grafana", type: "opaque" as SecretType })
    ).toThrow('invalid type "opaque": generic, docker-registry, tls');
    write("src/secrets.example/grafana.ts", "// fake values\n");
    expect(() => newSecretChanges(config, { name: "grafana", type: "tls" })).toThrow(
      "src/secrets.example/grafana.ts exists: its copy, without a type"
    );
  });

  test("an app with secrets, in clear or encrypted: nothing written", () => {
    write("src/secrets/grafana.ts", "mine");
    expect(() => newSecretChanges(config, { name: "grafana" })).toThrow(
      "src/secrets/grafana.ts already exists"
    );
    write("secrets/loki.ts.sops", "encrypted");
    expect(() => newSecret(config, { name: "loki", format: false })).toThrow(
      "secrets/loki.ts.sops exists: decrypt it"
    );
    expect(fs.existsSync(at("src/secrets/loki.ts"))).toBe(false);
    expect(() => newSecretChanges(config, { name: "Grafana" })).toThrow('invalid name "Grafana"');
  });

  test("written", () => {
    newSecret(config, { name: "grafana", format: false });
    expect(fs.readFileSync(at("src/secrets/grafana.ts"), "utf8")).toBe(
      fs.readFileSync(at("src/secrets.example/grafana.ts"), "utf8")
    );
  });
});

test("isSecretType, secretType: a type of `kubectl create secret`, else an error", () => {
  expect(["generic", "tls", "opaque"].map(isSecretType)).toEqual([true, true, false]);
  expect(secretType("docker-registry")).toBe("docker-registry");
  expect(() => secretType("opaque")).toThrow(
    'invalid type "opaque": generic, docker-registry, tls'
  );
});

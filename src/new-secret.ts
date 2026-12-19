import * as fs from "fs";
import * as path from "path";
import { ProjectConfig, projectPath } from "./config";
import { importDirectory } from "./imports";
import { newAppNames, writeChanges } from "./new-app";
import { addObjectEntry, hasObjectKey, modulePath } from "./source-edit";
import { errorMessage } from "./util";
import { Reporter } from "./report";

// `cdk8s-gitops secrets new [<type>] <name>`: the file of the secrets of an app in secretsDir,
// to fill in, then encrypt. Its example (<secretsDir>.example/<name>.ts, fake values, committed)
// when there is one, else a Secret of `type` (the ones of `kubectl create secret`) written to
// both: the example, and the copy to fill in, its name added to the SECRETS object of the
// project when it has one. Nothing written if the app already has secrets, in clear or encrypted.

export const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

// The types of `kubectl create secret`: values (Opaque), image pull credentials
// (kubernetes.io/dockerconfigjson), a certificate and its key (kubernetes.io/tls)
export const SECRET_TYPES = ["generic", "docker-registry", "tls"] as const;
export type SecretType = (typeof SECRET_TYPES)[number];

export function isSecretType(value: string): value is SecretType {
  return (SECRET_TYPES as readonly string[]).includes(value);
}

// `type` (an argument of `secrets new`) as a SecretType, else an error
export function secretType(type: string): SecretType {
  if (!isSecretType(type)) {
    throw new Error(`invalid type "${type}": ${SECRET_TYPES.join(", ")}`);
  }
  return type;
}

export interface SecretTemplate {
  readonly name: string;
  readonly className: string;
  readonly type: SecretType;
  // the module of the k8s imports, from the file
  readonly k8s: string;
  // the module of NAMESPACES and SECRETS (the namespaces file)
  readonly config: string;
  // the key of the app in NAMESPACES, when it has one
  readonly namespaceKey?: string;
  // the key of the Secret in SECRETS, when the project has it
  readonly secretKey?: string;
}

// The construct of each type, `namespace` its namespace expression, `name` its name one
function secretConstruct(t: SecretTemplate, namespace: string, name: string): string {
  switch (t.type) {
    case "generic":
      return `new k8s.KubeSecret(this, "${t.name}", {
      metadata: { name: ${name}, namespace: ${namespace} },
      stringData: { password: "change-me" }
    });`;
    case "docker-registry":
      return `// imagePullSecrets: [{ name: ${name} }] in the pods (or their ServiceAccount)
    new RegistryPullSecret(this, "${t.name}", {
      name: ${name},
      namespaces: [${namespace}],
      // read-only access is enough to pull
      credentials: [{ registry: "registry.example.com", username: "change-me", password: "change-me" }]
    });`;
    case "tls":
      return `new k8s.KubeSecret(this, "${t.name}", {
      metadata: { name: ${name}, namespace: ${namespace} },
      type: "kubernetes.io/tls",
      // PEM: the certificate followed by its intermediates, and its private key
      stringData: { "tls.crt": "change-me", "tls.key": "change-me" }
    });`;
  }
}

export function secretSource(t: SecretTemplate): string {
  const namespace = t.namespaceKey
    ? `NAMESPACES.${t.namespaceKey}`
    : // a Secret in a missing namespace blocks the reconciliation of the whole Kustomization
      `"default"`;
  const name = t.secretKey ? `SECRETS.${t.secretKey}` : JSON.stringify(t.name);
  const objects = [t.namespaceKey && "NAMESPACES", t.secretKey && "SECRETS"].filter(Boolean);
  const configImport = objects.length
    ? `import { ${objects.join(", ")} } from "${t.config}";\n`
    : "";
  const lib = t.type === "docker-registry" ? "Chart, RegistryPullSecret" : "Chart";
  return `// The Secrets of ${t.name}: an app of cdk8s-secrets/<env>/, synthesized for every environment
// (its third argument). The example (src/secrets.example/, fake values) is committed; its copy
// in src/secrets/ (gitignored) has the real values, encrypted by \`secrets encrypt\` (mise sops).
import { Construct } from "constructs";
import { ${lib} } from "@vates/cdk8s-gitops";
${configImport}${t.type === "docker-registry" ? "" : `import * as k8s from "${t.k8s}";\n`}
export default class ${t.className} extends Chart {
  constructor(scope: Construct, id: string) {
    super(scope, id);
${t.namespaceKey ? "" : "\n    // default: the namespace of the app instead"}
    ${secretConstruct(t, namespace, name)}
  }
}
`;
}

// The key of the app `name` in the NAMESPACES object of namespacesFile, if it has one, and
// whether the file has a SECRETS object, with the file changed when `name` is to be added to it
// (none without the file). A file that cannot be read, or without NAMESPACES, fails: else the
// Secret would be in the namespace "default", silently
function configKeys(
  config: ProjectConfig,
  name: string
): { namespace?: string; secrets?: { added?: string } } {
  const namespacesFile = projectPath(config, config.namespacesFile);
  if (!fs.existsSync(namespacesFile)) {
    return {};
  }
  const key = newAppNames(name).namespaceKey;
  const source = fs.readFileSync(namespacesFile, "utf8");
  try {
    return {
      namespace: hasObjectKey(source, "NAMESPACES", key) ? key : undefined,
      // a project of an older init has no SECRETS: the name stays a string
      secrets: /\bconst SECRETS\b[^=]*=\s*\{/.test(source)
        ? { added: addObjectEntry(source, "SECRETS", key, name) }
        : undefined
    };
  } catch (err) {
    throw new Error(`${config.namespacesFile}: ${errorMessage(err)}`, { cause: err });
  }
}

// The files `secrets new` writes (path -> content), and what it prints. Throws, before anything
// is written, if the app already has secrets.
// `type`: generic if not given; not with an example (its type is the one of the example).
export interface NewSecretOptions {
  // kebab-case: the app of the secrets, its file in secretsDir
  readonly name: string;
  // generic if not given; not with an example (its type is the one of the example)
  readonly type?: SecretType;
  // newSecret: format the files written with the Prettier of the project (default true)
  readonly format?: boolean;
  // newSecret: what it created and added (default: the console)
  readonly reporter?: Reporter;
}

export function newSecretChanges(
  config: ProjectConfig,
  { name, type }: NewSecretOptions
): { files: Map<string, string>; messages: string[] } {
  if (!KEBAB.test(name)) {
    throw new Error(`invalid name "${name}": kebab-case, e.g. external-secrets`);
  }
  // a type given by a script in JavaScript, unchecked
  if (type !== undefined) {
    secretType(type);
  }
  const plainFile = path.join(config.secretsDir, `${name}.ts`);
  const encryptedFile = path.join(config.encryptedSecretsDir, `${name}.ts.sops`);
  const exampleDir = `${config.secretsDir}.example`;
  const exampleFile = path.join(exampleDir, `${name}.ts`);
  // the paths of the changes relative to the project, the files read from `at` of them
  const at = (file: string) => projectPath(config, file);
  if (fs.existsSync(at(plainFile))) {
    throw new Error(`${plainFile} already exists`);
  }
  // encrypting the new file would replace the secrets of the others
  if (fs.existsSync(at(encryptedFile))) {
    throw new Error(`${encryptedFile} exists: decrypt it ('cdk8s-gitops secrets decrypt')`);
  }

  const files = new Map<string, string>();
  const messages: string[] = [];
  if (fs.existsSync(at(exampleFile))) {
    if (type !== undefined) {
      throw new Error(`${exampleFile} exists: its copy, without a type`);
    }
    files.set(plainFile, fs.readFileSync(at(exampleFile), "utf8"));
    messages.push(`Created ${plainFile}, from ${exampleFile}`);
  } else {
    const keys = configKeys(config, name);
    // the example and the secrets: the same depth, the same module paths
    const source = secretSource({
      name,
      className: `${newAppNames(name).className}Secrets`,
      type: type ?? "generic",
      k8s: modulePath(config.secretsDir, path.join(importDirectory(config), "k8s")),
      config: modulePath(config.secretsDir, config.namespacesFile),
      namespaceKey: keys.namespace,
      secretKey: keys.secrets && newAppNames(name).namespaceKey
    });
    files.set(exampleFile, source);
    files.set(plainFile, source);
    messages.push(`Created ${exampleFile} (commit it) and ${plainFile}: ${type ?? "generic"}`);
    if (keys.secrets?.added !== undefined) {
      files.set(config.namespacesFile, keys.secrets.added);
      messages.push(
        `Added SECRETS.${newAppNames(name).namespaceKey} to ${config.namespacesFile}, for the charts`
      );
    }
  }
  messages.push(
    `Set the values in ${plainFile}, then encrypt: cdk8s-gitops secrets encrypt (it deletes ` +
      `the code in clear after; 'cdk8s-gitops secrets decrypt ${name}' to change it again)`
  );
  return { files, messages };
}

// Writes the changes of newSecretChanges, then formats them with the Prettier of the project
export function newSecret(config: ProjectConfig, options: NewSecretOptions): void {
  writeChanges(config, newSecretChanges(config, options), options);
}

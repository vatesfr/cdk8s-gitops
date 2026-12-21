import { programFile } from "../pinned-images-exporter";
import { XO_TOKEN_SECRET_FORMATS, XoTokenSecretFormat } from "./credentials";

// The Secrets of the tokens XoTokensExporter is given, and the pod running its program on Node.

export interface XoTokenSecret {
  readonly namespace: string;
  readonly name: string;
  // how it stores the credentials: "keys" (the keys url, token, insecure: the Secret
  // xo-credentials of the provider vates), "config-yaml" (the same fields in the YAML document
  // of its key config.yaml: the cloud controller manager and the CSI driver)
  readonly format: XoTokenSecretFormat;
}

export const NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
export const SECRET_NAME = /^[a-z0-9]([-.a-z0-9]*[a-z0-9])?$/;

// Fails on Secrets that are not valid, or given twice; their names by namespace
export function tokenSecretsByNamespace(
  owner: string,
  secrets: readonly XoTokenSecret[]
): Map<string, string[]> {
  if (secrets.length === 0) {
    throw new Error(`${owner}: no Secret in secrets`);
  }
  const byNamespace = new Map<string, string[]>();
  for (const s of secrets) {
    const ref = `${s.namespace}/${s.name}`;
    if (!NAME.test(s.namespace) || !SECRET_NAME.test(s.name)) {
      throw new Error(`${owner}: ${ref}, not a namespace and a name of Secret`);
    }
    if (!(XO_TOKEN_SECRET_FORMATS as readonly string[]).includes(s.format)) {
      throw new Error(
        `${owner}: ${ref}, format "${s.format}", ${XO_TOKEN_SECRET_FORMATS.join(" or ")}`
      );
    }
    if (byNamespace.get(s.namespace)?.includes(s.name)) {
      throw new Error(`${owner}: ${ref} twice`);
    }
    byNamespace.set(s.namespace, [...(byNamespace.get(s.namespace) ?? []), s.name]);
  }
  return byNamespace;
}

// SECRETS of the programs
export const secretsEnv = (secrets: readonly XoTokenSecret[]) => ({
  name: "SECRETS",
  value: secrets.map((s) => `${s.namespace}/${s.name}:${s.format}`).join(",")
});

// The modules of the program `main` (credentials.js, api.js, kube.js and its own), for a
// ConfigMap mounted on /app: they require one another side by side
export function programFiles(main: string): Record<string, string> {
  return Object.fromEntries(
    ["credentials", "api", "kube", main].map((f) => [`${f}.js`, programFile(`xo/${f}`)])
  );
}

// The pod of a program: restricted Pod Security (the user node of the image), its ConfigMap on
// /app, the CA of the API server for fetch
export const POD_SECURITY_CONTEXT = {
  runAsNonRoot: true,
  runAsUser: 1000,
  runAsGroup: 1000,
  seccompProfile: { type: "RuntimeDefault" }
};
export const CONTAINER_SECURITY_CONTEXT = {
  allowPrivilegeEscalation: false,
  readOnlyRootFilesystem: true,
  capabilities: { drop: ["ALL"] }
};
export const API_SERVER_CA_ENV = {
  name: "NODE_EXTRA_CA_CERTS",
  value: "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"
};
export const PROGRAM_VOLUME_MOUNT = { name: "program", mountPath: "/app", readOnly: true };
export const programVolume = (configMap: string) => ({
  name: "program",
  configMap: { name: configMap }
});
export const RESOURCES = {
  requests: { cpu: "10m", memory: "64Mi" },
  limits: { memory: "128Mi" }
};

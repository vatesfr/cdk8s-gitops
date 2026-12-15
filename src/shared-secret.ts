import { ApiObject } from "cdk8s";
import { Construct } from "constructs";

// A Secret can only be used by pods of its own namespace: sharing one (e.g. an image pull
// token) means copying it in every namespace that needs it. Used from the secrets of the
// project only (secretsDir), so the values stay encrypted (`cdk8s-gitops secrets`).
export interface SharedSecretProps {
  readonly name: string;
  readonly namespaces: readonly string[];
  readonly type?: string;
  readonly stringData: Record<string, string>;
}

export class SharedSecret extends Construct {
  // the Secret of each namespace, in the order of `namespaces`
  public readonly secrets: readonly ApiObject[];

  constructor(scope: Construct, id: string, props: SharedSecretProps) {
    super(scope, id);

    this.secrets = [...new Set(props.namespaces)].map(
      (namespace) =>
        new ApiObject(this, namespace, {
          apiVersion: "v1",
          kind: "Secret",
          metadata: { name: props.name, namespace },
          type: props.type,
          stringData: props.stringData
        })
    );
  }
}

export interface RegistryCredentials {
  // Registry host, as in the image name (e.g. "registry.gitlab.com", "ghcr.io")
  readonly registry: string;
  readonly username: string;
  // Password or API token (read-only scope is enough to pull)
  readonly password: string;
}

// Content of `.dockerconfigjson`, the format kubelet reads for `imagePullSecrets`.
export function dockerConfigJson(credentials: readonly RegistryCredentials[]): string {
  const auths = Object.fromEntries(
    credentials.map(({ registry, username, password }) => [
      registry,
      { username, password, auth: Buffer.from(`${username}:${password}`).toString("base64") }
    ])
  );
  return JSON.stringify({ auths });
}

export interface RegistryPullSecretProps {
  readonly name: string;
  readonly namespaces: readonly string[];
  readonly credentials: readonly RegistryCredentials[];
}

// Image pull secret shared between namespaces. Pods use it with
// `imagePullSecrets: [{ name }]` (or through their ServiceAccount).
export class RegistryPullSecret extends SharedSecret {
  constructor(scope: Construct, id: string, props: RegistryPullSecretProps) {
    super(scope, id, {
      name: props.name,
      namespaces: props.namespaces,
      type: "kubernetes.io/dockerconfigjson",
      stringData: { ".dockerconfigjson": dockerConfigJson(props.credentials) }
    });
  }
}

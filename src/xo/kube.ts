import * as fs from "fs";
import { REQUEST_TIMEOUT_MS } from "./api";

// A client of the API server of the cluster, with the token of the ServiceAccount of the pod:
// its Secrets. A module of the programs of src/xo/ (only the modules of Node and of this
// directory).

// A request to the API server, with the token of the ServiceAccount (read at each call: it is
// rotated). Its CA: NODE_EXTRA_CA_CERTS. Its status, and its body as JSON when it has one
export type Kube = (path: string) => Promise<{ readonly status: number; readonly body: unknown }>;

export const kube: Kube = async (path) => {
  const dir = "/var/run/secrets/kubernetes.io/serviceaccount";
  const token = fs.readFileSync(`${dir}/token`, "utf8").trim();
  const server = `https://${process.env.KUBERNETES_SERVICE_HOST}:${process.env.KUBERNETES_SERVICE_PORT}`;
  const res = await fetch(`${server}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  return { status: res.status, body };
};

// The data of a Secret, undefined when it does not exist
export async function getSecret(
  namespace: string,
  name: string,
  k: Kube = kube
): Promise<Record<string, string> | undefined> {
  const res = await k(`/api/v1/namespaces/${namespace}/secrets/${name}`);
  if (res.status === 404) {
    return undefined;
  }
  if (res.status !== 200) {
    throw new Error(`${namespace}/${name}: HTTP ${res.status}`);
  }
  return (res.body as { data?: Record<string, string> } | undefined)?.data ?? {};
}

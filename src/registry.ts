import * as crypto from "crypto";

// A client of the registries of container images (the OCI distribution API): the digest of the
// manifest of an image, anonymously or with Basic credentials, as a node pulls it. No
// dependency but Node: the pinned images exporter runs this file as it is (pinned-images-exporter).

export interface ImageRef {
  // Registry host, as contacted (Docker Hub: registry-1.docker.io)
  readonly registry: string;
  // Repository in the registry (Docker Hub: library/<name> for official images)
  readonly repository: string;
  // Tag or digest (sha256:...)
  readonly reference: string;
}

// Parses an image reference like docker/containerd do: the first component is a registry
// when it has a "." or a ":" or is "localhost"; no tag means "latest". With both a tag and a
// digest (name:tag@sha256:...), the digest is what is pulled: the tag is ignored.
export function parseImageRef(image: string): ImageRef {
  let rest = image;
  let reference = "latest";
  const at = rest.indexOf("@");
  if (at >= 0) {
    reference = rest.slice(at + 1);
    rest = rest.slice(0, at);
  }
  const colon = rest.lastIndexOf(":");
  if (colon > rest.lastIndexOf("/")) {
    if (at < 0) {
      reference = rest.slice(colon + 1);
    }
    rest = rest.slice(0, colon);
  }
  const slash = rest.indexOf("/");
  const first = slash >= 0 ? rest.slice(0, slash) : "";
  let registry = "docker.io";
  if (first && (first.includes(".") || first.includes(":") || first === "localhost")) {
    registry = first;
    rest = rest.slice(slash + 1);
  }
  if (registry === "docker.io" || registry === "index.docker.io") {
    registry = "registry-1.docker.io";
    if (!rest.includes("/")) {
      rest = `library/${rest}`;
    }
  }
  return { registry, repository: rest, reference };
}

// The time a request to a registry (its answer and its body) may take: a registry that does not
// answer fails the check instead of hanging the CI, or the exporter, forever
export const REQUEST_TIMEOUT_MS = 30_000;

// Registry host -> base64 of "user:password" (the Basic credentials of a registry)
export type RegistryAuths = Record<string, string>;

const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json"
].join(", ");

// The parameters of the Bearer challenge of a `WWW-Authenticate` header. A registry can send
// several challenges (Gitea: Bearer and Basic, joined by fetch with ", "): only the Bearer one.
export function bearerChallenge(header: string): Record<string, string> | undefined {
  const bearer = /Bearer\s+((?:\w+="[^"]*"(?:\s*,\s*)?)+)/i.exec(header);
  if (!bearer) {
    return undefined;
  }
  return Object.fromEntries([...bearer[1].matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
}

// A pull token from the realm of the Bearer challenge of a 401 (the registry token flow):
// anonymous, or with the Basic credentials of the registry.
async function pullToken(
  header: string,
  repository: string,
  fetchFn: typeof fetch,
  basic?: string
): Promise<string | undefined> {
  const params = bearerChallenge(header);
  if (!params?.realm) {
    return undefined;
  }
  const url = new URL(params.realm);
  if (params.service) {
    url.searchParams.set("service", params.service);
  }
  url.searchParams.set("scope", `repository:${repository}:pull`);
  const res = await fetchFn(url, {
    ...(basic ? { headers: { Authorization: `Basic ${basic}` } } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!res.ok) {
    return undefined;
  }
  const body = (await res.json()) as { token?: string; access_token?: string };
  return body.token ?? body.access_token;
}

// The digest of the manifest of `image` in its registry (a multi-architecture image: of its
// index, what a node pulls whatever its architecture), or why it cannot be pulled. A HEAD
// request: the digest is in its Docker-Content-Digest header; a registry that does not send it
// is asked the manifest (GET), its digest computed (the sha256 of its bytes).
export async function manifestDigest(
  image: string,
  fetchFn: typeof fetch = fetch,
  auths: RegistryAuths = {}
): Promise<{ digest: string } | { error: string; notFound?: boolean }> {
  const { registry, repository, reference } = parseImageRef(image);
  const url = `https://${registry}/v2/${repository}/manifests/${reference}`;
  const basic = auths[registry];
  const request = (method: string, authorization?: string) =>
    fetchFn(url, {
      method,
      headers: {
        Accept: MANIFEST_TYPES,
        ...(authorization ? { Authorization: authorization } : {})
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  try {
    let authorization: string | undefined;
    let res = await request("HEAD");
    if (res.status === 401) {
      const header = res.headers.get("www-authenticate") ?? "";
      const token = await pullToken(header, repository, fetchFn, basic);
      if (token) {
        authorization = `Bearer ${token}`;
      } else if (basic && /(^|,\s*)Basic\b/i.test(header)) {
        // a registry with Basic authentication only
        authorization = `Basic ${basic}`;
      }
      if (authorization) {
        res = await request("HEAD", authorization);
      }
    }
    if (res.ok) {
      const digest = res.headers.get("docker-content-digest");
      if (digest) {
        return { digest };
      }
      const get = await request("GET", authorization);
      if (get.ok) {
        const bytes = Buffer.from(await get.arrayBuffer());
        return { digest: `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}` };
      }
      res = get;
    }
    // Docker Hub answers 401 for a repository that does not exist
    if (res.status === 404 || res.status === 401) {
      const why = basic ? "" : ", or private: credentials in the Docker config";
      return { error: `${image}: not found in ${registry}${why}`, notFound: true };
    }
    return { error: `${image}: ${registry} answered HTTP ${res.status}` };
  } catch (err) {
    if ((err as Error).name === "TimeoutError") {
      return {
        error: `${image}: ${registry} did not answer within ${REQUEST_TIMEOUT_MS / 1000} s`
      };
    }
    // fetch says "fetch failed", the network error in its cause (ECONNREFUSED, ENOTFOUND...)
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    const why = [(err as Error).message, cause?.code ?? cause?.message].filter((w) => w).join(": ");
    return { error: `${image}: cannot reach ${registry} (${why})` };
  }
}

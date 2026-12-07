import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { parseAllDocuments } from "yaml";

// Checks that every container image of the generated manifests exists in its registry, so
// that a version that does not exist (typo, tag not published for one of two images of a
// release, ...) fails the CI instead of an ImagePullBackOff in the cluster. Images are
// read from the synthesized manifests (CRDs excepted), in both forms found there:
//   image: <registry>/<name>:<tag>                  containers (Helm charts, plain resources)
//   image: { repository: <name>, tag: <tag> }       custom resources (e.g. VictoriaMetrics)
// The check asks the registry for the manifest (HEAD): nothing is pulled, and HEAD requests
// do not count against the Docker Hub pull rate limit. Anonymously, or with the credentials
// of the registry in the Docker config (private images, see dockerAuths).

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

// Images of a manifest object: every `image` key, string or { repository, tag }.
// A { repository } without tag is left to the operator's default: not checked.
export function findImages(obj: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(obj)) {
    obj.forEach((o) => findImages(o, found));
  } else if (obj && typeof obj === "object") {
    for (const [key, value] of Object.entries(obj)) {
      if (key === "image" && typeof value === "string" && value) {
        found.add(value);
      } else if (
        key === "image" &&
        value &&
        typeof value === "object" &&
        typeof (value as any).repository === "string" &&
        typeof (value as any).tag === "string"
      ) {
        found.add(`${(value as any).repository}:${(value as any).tag}`);
      } else {
        findImages(value, found);
      }
    }
  }
  return found;
}

// Images of every manifest of distDir (CRDs excepted: their schemas have `image` properties
// that are not images), sorted.
export function distImages(distDir: string): string[] {
  const found = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.endsWith("-crds")) {
          walk(full);
        }
      } else if (entry.name.endsWith(".yaml")) {
        for (const doc of parseAllDocuments(fs.readFileSync(full, "utf8"))) {
          const obj = doc.toJS();
          if (obj?.kind !== "CustomResourceDefinition") {
            findImages(obj, found);
          }
        }
      }
    }
  };
  if (fs.existsSync(distDir)) {
    walk(distDir);
  }
  return [...found].sort();
}

const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json"
].join(", ");

// The credentials of the registries, as `docker login` stores them: the `auths` of
// $DOCKER_CONFIG/config.json (default ~/.docker/config.json), registry host -> base64 of
// "user:password". Credential helpers (credsStore) are not supported.
export type RegistryAuths = Record<string, string>;

export function dockerAuths(
  configDir = process.env.DOCKER_CONFIG ?? path.join(os.homedir(), ".docker")
): RegistryAuths {
  const file = path.join(configDir, "config.json");
  if (!fs.existsSync(file)) {
    return {};
  }
  const auths: Record<string, { auth?: string; username?: string; password?: string }> =
    JSON.parse(fs.readFileSync(file, "utf8")).auths ?? {};
  const result: RegistryAuths = {};
  for (const [key, entry] of Object.entries(auths)) {
    // a host, or a URL (https://index.docker.io/v1/ for Docker Hub)
    let host = key.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (host === "index.docker.io" || host === "docker.io") {
      host = "registry-1.docker.io";
    }
    const auth =
      entry.auth ??
      (entry.username !== undefined
        ? Buffer.from(`${entry.username}:${entry.password ?? ""}`).toString("base64")
        : undefined);
    if (auth) {
      result[host] = auth;
    }
  }
  return result;
}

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
  const res = await fetchFn(url, basic ? { headers: { Authorization: `Basic ${basic}` } } : {});
  if (!res.ok) {
    return undefined;
  }
  const body = (await res.json()) as { token?: string; access_token?: string };
  return body.token ?? body.access_token;
}

// Returns why `image` cannot be pulled, or undefined when it exists.
export async function checkImage(
  image: string,
  fetchFn: typeof fetch = fetch,
  auths: RegistryAuths = {}
): Promise<string | undefined> {
  const { registry, repository, reference } = parseImageRef(image);
  const url = `https://${registry}/v2/${repository}/manifests/${reference}`;
  const basic = auths[registry];
  const head = (authorization?: string) =>
    fetchFn(url, {
      method: "HEAD",
      headers: {
        Accept: MANIFEST_TYPES,
        ...(authorization ? { Authorization: authorization } : {})
      }
    });
  try {
    let res = await head();
    if (res.status === 401) {
      const header = res.headers.get("www-authenticate") ?? "";
      const token = await pullToken(header, repository, fetchFn, basic);
      if (token) {
        res = await head(`Bearer ${token}`);
      } else if (basic && /(^|,\s*)Basic\b/i.test(header)) {
        // a registry with Basic authentication only
        res = await head(`Basic ${basic}`);
      }
    }
    if (res.ok) {
      return undefined;
    }
    // Docker Hub answers 401 for a repository that does not exist
    if (res.status === 404 || res.status === 401) {
      const why = basic ? "" : ", or private: credentials in the Docker config";
      return `${image}: not found in ${registry}${why}`;
    }
    return `${image}: ${registry} answered HTTP ${res.status}`;
  } catch (err) {
    return `${image}: cannot reach ${registry} (${(err as Error).message})`;
  }
}

// Checks the images of distDir, 8 at a time (a few registries, a few dozen images): the
// errors, empty when every image exists.
export async function checkImages(
  distDir: string,
  fetchFn: typeof fetch = fetch,
  auths: RegistryAuths = dockerAuths()
): Promise<{ images: string[]; errors: string[] }> {
  const images = distImages(distDir);
  const errors: string[] = [];
  for (let i = 0; i < images.length; i += 8) {
    const results = await Promise.all(
      images.slice(i, i + 8).map((image) => checkImage(image, fetchFn, auths))
    );
    errors.push(...results.filter((r): r is string => r !== undefined));
  }
  return { images, errors };
}

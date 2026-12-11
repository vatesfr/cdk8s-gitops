import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { parseAllDocuments } from "yaml";
import { manifestDigest, RegistryAuths } from "./registry";

export {
  bearerChallenge,
  ImageRef,
  manifestDigest,
  parseImageRef,
  RegistryAuths
} from "./registry";

// Checks that every container image of the generated manifests exists in its registry, so
// that a version that does not exist (typo, tag not published for one of two images of a
// release, ...) fails the CI instead of an ImagePullBackOff in the cluster. Images are
// read from the synthesized manifests (CRDs excepted), in both forms found there:
//   image: <registry>/<name>:<tag>                  containers (Helm charts, plain resources)
//   image: { repository: <name>, tag: <tag> }       custom resources (e.g. VictoriaMetrics)
// The check asks the registry for the manifest (HEAD): nothing is pulled, and HEAD requests
// do not count against the Docker Hub pull rate limit. Anonymously, or with the credentials
// of the registry in the Docker config (private images, see dockerAuths).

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

// The objects of every manifest of distDir, CRDs excepted (their schemas have `image`
// properties that are not images)
function distObjects(distDir: string): any[] {
  const objects: any[] = [];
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
          if (obj && obj.kind !== "CustomResourceDefinition") {
            objects.push(obj);
          }
        }
      }
    }
  };
  if (fs.existsSync(distDir)) {
    walk(distDir);
  }
  return objects;
}

// Images of every manifest of distDir (CRDs excepted), sorted.
export function distImages(distDir: string): string[] {
  const found = new Set<string>();
  distObjects(distDir).forEach((obj) => findImages(obj, found));
  return [...found].sort();
}

// The `image` of a custom resource with a tag but no repository ({ tag }: the operator adds its
// default repository): not an image of the manifests, so neither checked nor pinned. As
// "<kind>/<namespace>/<name>: <tag>", sorted.
export function tagOnlyImages(distDir: string): string[] {
  const found = new Set<string>();
  const visit = (where: string, value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach((v) => visit(where, v));
    } else if (value && typeof value === "object") {
      for (const [key, v] of Object.entries(value)) {
        if (
          key === "image" &&
          v &&
          typeof v === "object" &&
          typeof (v as any).tag === "string" &&
          (v as any).repository === undefined
        ) {
          found.add(`${where}: ${(v as any).tag}`);
        } else {
          visit(where, v);
        }
      }
    }
  };
  for (const obj of distObjects(distDir)) {
    const meta = obj.metadata ?? {};
    visit([obj.kind, meta.namespace, meta.name].filter((p) => p).join("/"), obj);
  }
  return [...found].sort();
}

// The credentials of the registries, as `docker login` stores them: the `auths` of
// $DOCKER_CONFIG/config.json (default ~/.docker/config.json), registry host -> base64 of
// "user:password". Credential helpers (credsStore) are not supported.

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

// Returns why `image` cannot be pulled, or undefined when it exists.
export async function checkImage(
  image: string,
  fetchFn: typeof fetch = fetch,
  auths: RegistryAuths = {}
): Promise<string | undefined> {
  const result = await manifestDigest(image, fetchFn, auths);
  return "error" in result ? result.error : undefined;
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

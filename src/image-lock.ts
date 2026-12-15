import * as fs from "fs";
import { IResolver, ResolutionContext } from "cdk8s";
import { Construct } from "constructs";
import { stringify } from "yaml";
import { readYaml } from "./files";
import { projectContext } from "./project";

// The images of the manifests pinned by digest: what a node pulls is the image the review of
// its version saw, not what its tag points to when the pod starts (a tag can be pushed again:
// a compromised or republished image). The lock (imagesLockFile, committed) maps each image of
// the manifests to the digest of its manifest; the synth writes <image>@<digest> (CustomApp,
// CapiComponents), offline. `pin-images` adds the digests of the new images, from their
// registries; an image already locked keeps its digest until `pin-images --refresh`.
// A project without the lock file pins nothing (`pin-images --init` creates it).
//
// What the synth needs only: the commands (pin-images, check-images) are in pin-images.ts.

// <image> (name:tag, as in the manifests) -> sha256:<digest>
export type ImageLock = Readonly<Record<string, string>>;

const LOCK_HEADER = `# The digests of the images of the manifests (cdk8s-gitops pin-images): the synth writes
# <image>@<digest>. Generated: \`mise pin-images\` (run by \`mise regenerate\`) adds the new
# images; an image here keeps its digest until \`pin-images --refresh\`.
`;

// The lock of `file`, undefined without the file (the images not pinned)
export function readImageLock(file: string): ImageLock | undefined {
  if (!fs.existsSync(file)) {
    return undefined;
  }
  const images: unknown = readYaml(file)?.images ?? {};
  if (typeof images !== "object" || images === null || Array.isArray(images)) {
    throw new Error(`${file}: "images" is not a map of image -> digest`);
  }
  for (const [image, digest] of Object.entries(images)) {
    if (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
      throw new Error(`${file}: the digest of ${image} is not sha256:<64 hex>`);
    }
  }
  return images as ImageLock;
}

export function imageLockText(lock: ImageLock): string {
  const sorted = Object.fromEntries(Object.entries(lock).sort(([a], [b]) => a.localeCompare(b)));
  return LOCK_HEADER + stringify({ images: sorted }, { lineWidth: 0 });
}

// Whether `image` is pinned by a digest already (the chart of Cilium pins its own)
export function isPinned(image: string): boolean {
  return image.includes("@");
}

// `image` with the digest of the lock, unchanged if it is pinned already or not in the lock
export function pinImage(image: string, lock: ImageLock): string {
  const digest = lock[image];
  return isPinned(image) || digest === undefined ? image : `${image}@${digest}`;
}

// The `image` of a custom resource as an object (VictoriaMetrics): { repository, tag }, or
// { tag } alone (the operator adds its default repository)
export interface ImageObject {
  readonly repository?: string;
  readonly tag: string;
  readonly [key: string]: unknown;
}

export function isImageObject(value: unknown): value is ImageObject {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { repository, tag } = value as Record<string, unknown>;
  return typeof tag === "string" && (repository === undefined || typeof repository === "string");
}

// A cdk8s resolver pinning the images of every object of the app (CustomApp, with the lock of
// the project): every `image` key, a string or the { repository, tag } of custom resources
// (VictoriaMetrics: the tag gets the digest). CRDs excepted (their schemas have `image`
// properties).
export class ImagePinResolver implements IResolver {
  constructor(private readonly lock: ImageLock) {}

  public resolve(context: ResolutionContext): void {
    if (
      context.key[context.key.length - 1] !== "image" ||
      context.obj.kind === "CustomResourceDefinition"
    ) {
      return;
    }
    const value = context.value;
    if (typeof value === "string") {
      const pinned = pinImage(value, this.lock);
      if (pinned !== value) {
        context.replaceValue(pinned);
      }
    } else if (isImageObject(value) && value.repository !== undefined) {
      const image = `${value.repository}:${value.tag}`;
      const pinned = pinImage(image, this.lock);
      if (pinned !== image) {
        context.replaceValue({ ...value, tag: `${value.tag}@${this.lock[image]}` });
      }
    }
  }
}

// The lock of the app of `scope` (CustomApp), undefined if it pins nothing
export function imageLockOf(scope: Construct): ImageLock | undefined {
  return projectContext(scope).imageLock;
}

// `text` with its `image: <image>` lines pinned (the components of a Cluster API provider, a
// text in a ConfigMap, not objects of the app): the rest of the text unchanged
export function pinImagesInText(text: string, lock: ImageLock): string {
  return text.replace(
    /^([ \t]*(?:-[ \t]+)?image:[ \t]*)(["']?)([^\s"'#]+)\2([ \t]*)$/gm,
    (_m, prefix: string, quote: string, image: string, suffix: string) =>
      `${prefix}${quote}${pinImage(image, lock)}${quote}${suffix}`
  );
}

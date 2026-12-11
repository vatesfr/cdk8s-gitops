import * as fs from "fs";
import { IResolver, ResolutionContext } from "cdk8s";
import { Construct } from "constructs";
import { parse, parseAllDocuments, stringify } from "yaml";
import { loadChartsYaml } from "./charts-yaml";
import {
  distImages,
  dockerAuths,
  findImages,
  manifestDigest,
  RegistryAuths,
  tagOnlyImages
} from "./check-images";
import { ProjectConfig } from "./config";
import { vendorPaths } from "./vendor";

// The images of the manifests pinned by digest: what a node pulls is the image the review of
// its version saw, not what its tag points to when the pod starts (a tag can be pushed again:
// a compromised or republished image). The lock (imagesLockFile, committed) maps each image of
// the manifests to the digest of its manifest; the synth writes <image>@<digest> (CustomApp,
// CapiComponents), offline. `pin-images` adds the digests of the new images, from their
// registries; an image already locked keeps its digest until `pin-images --refresh`.
// A project without the lock file pins nothing (`pin-images --init` creates it).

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
  const images: unknown = parse(fs.readFileSync(file, "utf8"))?.images ?? {};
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
    } else if (
      value &&
      typeof value === "object" &&
      typeof value.repository === "string" &&
      typeof value.tag === "string"
    ) {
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
  return (scope.node.root as { imageLock?: ImageLock }).imageLock;
}

// The images of a YAML text of several documents (vendored manifests: the components of a
// Cluster API provider), CRDs excepted. Variables of clusterctl (${...}) excepted.
export function yamlTextImages(text: string): string[] {
  const found = new Set<string>();
  for (const doc of parseAllDocuments(text)) {
    const obj = doc.toJS();
    if (obj?.kind !== "CustomResourceDefinition") {
      findImages(obj, found);
    }
  }
  return [...found].filter((image) => !image.includes("${")).sort();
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

// The images of the project: those of the synthesized manifests and of the vendored components
// of Cluster API (their ConfigMaps: a text, compressed for the core), sorted
export function projectImages(config: ProjectConfig): string[] {
  const images = new Set(distImages(config.distDir));
  if (fs.existsSync(config.chartsFile)) {
    const paths = vendorPaths(config.vendorDir);
    for (const c of loadChartsYaml(config.chartsFile).capiComponents ?? []) {
      const file = paths.capiComponent(c);
      if (fs.existsSync(file)) {
        yamlTextImages(fs.readFileSync(file, "utf8")).forEach((i) => images.add(i));
      }
    }
  }
  return [...images].sort();
}

// The image of a reference pinned by the lock (<image>@<its digest>), else undefined
function lockedImage(image: string, lock: ImageLock): string | undefined {
  const at = image.indexOf("@");
  const name = at < 0 ? image : image.slice(0, at);
  return at < 0 || lock[name] === image.slice(at + 1) ? name : undefined;
}

// The images the lock must have: each image of the project not pinned, or pinned with the
// digest of the lock (an image pinned by its chart is not)
export function imagesToLock(images: readonly string[], lock: ImageLock): string[] {
  return [
    ...new Set(images.map((i) => lockedImage(i, lock)).filter((i): i is string => !!i))
  ].sort();
}

async function eightAtATime<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += 8) {
    results.push(...(await Promise.all(items.slice(i, i + 8).map(fn))));
  }
  return results;
}

export interface PinImagesOptions {
  // create the lock (the images of the project pinned from now on)
  readonly init?: boolean;
  // resolve the digest of every image again, not only of the new ones
  readonly refresh?: boolean;
}

export interface PinImagesResult {
  readonly ok: boolean;
  // whether the lock file was written (the manifests to synthesize again)
  readonly changed: boolean;
  readonly lines: string[];
}

// Brings the lock up to date with the images of the project (its synthesized manifests: synth
// first): the digests of the new images asked to their registries, the images no longer used
// removed. Nothing written if a registry fails.
export async function pinImages(
  config: ProjectConfig,
  options: PinImagesOptions = {},
  fetchFn: typeof fetch = fetch,
  auths: RegistryAuths = dockerAuths()
): Promise<PinImagesResult> {
  const file = config.imagesLockFile;
  const current = readImageLock(file);
  if (current === undefined && !options.init) {
    return {
      ok: true,
      changed: false,
      lines: [`No ${file}: the images are not pinned (to pin them: cdk8s-gitops pin-images --init)`]
    };
  }
  const old = current ?? {};
  const images = imagesToLock(projectImages(config), old);
  const toResolve = images.filter((i) => options.refresh || old[i] === undefined);
  const results = await eightAtATime(toResolve, (i) => manifestDigest(i, fetchFn, auths));
  const errors = results.flatMap((r) => ("error" in r ? [r.error] : []));
  if (errors.length > 0) {
    return { ok: false, changed: false, lines: errors.map((e) => `ERROR: ${e}`) };
  }
  const resolved = new Map(
    toResolve.map((image, i) => [image, (results[i] as { digest: string }).digest])
  );
  const lock = Object.fromEntries(images.map((i) => [i, resolved.get(i) ?? old[i]]));

  const lines = [
    ...images.filter((i) => old[i] === undefined).map((i) => `  added ${i}`),
    ...images
      .filter((i) => old[i] !== undefined && old[i] !== lock[i])
      .map((i) => `  updated ${i} (its tag points to another image)`),
    ...Object.keys(old)
      .filter((i) => lock[i] === undefined)
      .map((i) => `  removed ${i}`)
  ];
  const text = imageLockText(lock);
  const changed = current === undefined || text !== fs.readFileSync(file, "utf8");
  if (changed) {
    fs.writeFileSync(file, text);
  }
  return {
    ok: true,
    changed,
    lines: [
      changed
        ? `${file}: ${images.length} images`
        : `${file} is up to date (${images.length} images)`,
      ...lines
    ]
  };
}

// The errors of the pinning of the project, offline: an image not pinned (`pin-images` not run
// since it was added), an image without its repository (not pinned), an image of the lock no
// longer used
export function checkPinned(config: ProjectConfig, lock: ImageLock): string[] {
  const images = projectImages(config);
  const dist = new Set(distImages(config.distDir));
  const errors: string[] = [];
  for (const image of images) {
    if (!isPinned(image) && (dist.has(image) || lock[image] === undefined)) {
      errors.push(`${image}: not pinned by a digest (run \`mise pin-images\`)`);
    }
  }
  // a custom resource whose operator chooses the repository: its image is not pinned, silently
  for (const where of tagOnlyImages(config.distDir)) {
    errors.push(
      `${where}: an image without its repository (the default of its operator) cannot be pinned: write its repository`
    );
  }
  const used = new Set(imagesToLock(images, lock));
  for (const image of Object.keys(lock)) {
    if (!used.has(image)) {
      errors.push(
        `${image}: in ${config.imagesLockFile} but no longer used (run \`mise pin-images\`)`
      );
    }
  }
  return errors;
}

export interface ProjectImagesCheck {
  readonly images: string[];
  readonly errors: string[];
  // an image of the lock whose tag points now to another image (a new build of the tag, or a
  // compromise): the lock keeps its digest, a human decides (`pin-images --refresh`)
  readonly warnings: string[];
}

// check-images: every image of the project exists in its registry; with a lock, every image
// pinned (checkPinned), by a digest that exists, and the tags of the lock compared with their
// registry
export async function checkProjectImages(
  config: ProjectConfig,
  fetchFn: typeof fetch = fetch,
  auths: RegistryAuths = dockerAuths()
): Promise<ProjectImagesCheck> {
  const lock = readImageLock(config.imagesLockFile);
  const images = lock
    ? projectImages(config).map((i) => pinImage(i, lock))
    : distImages(config.distDir);
  const missing = await eightAtATime(images, async (i) => {
    const result = await manifestDigest(i, fetchFn, auths);
    return "error" in result ? [result.error] : [];
  });
  const errors = [...(lock ? checkPinned(config, lock) : []), ...missing.flat()];
  const locked = Object.entries(lock ?? {});
  const tags = await eightAtATime(locked, ([image]) => manifestDigest(image, fetchFn, auths));
  const warnings = locked.flatMap(([image, digest], i) => {
    const tag = tags[i];
    if ("error" in tag) {
      return [`${tag.error} (its digest of the lock is used)`];
    }
    return tag.digest === digest
      ? []
      : [
          `${image}: its tag points now to ${tag.digest}, the lock keeps ${digest} (\`mise pin-images --refresh\` to take it)`
        ];
  });
  return { images, errors, warnings };
}

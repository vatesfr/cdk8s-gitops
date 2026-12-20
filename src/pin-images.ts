import * as fs from "fs";
import { loadChartsYaml } from "./charts-yaml";
import { distImages, dockerAuths, findImages, tagOnlyImages } from "./check-images";
import { ProjectConfig, projectPath } from "./config";
import { ImageLock, imageLockText, isPinned, pinImage, readImageLock } from "./image-lock";
import { manifestDigest, RegistryAuths } from "./registry";
import { mapInBatches } from "./util";
import { urlSourcePath } from "./vendor-layout";
import { runShell } from "./process";
import { CONSOLE, Reporter } from "./report";
import { parseYamlDocuments } from "./files";

// The commands of the lock of the images (image-lock.ts): `pin-images` writes it from the
// registries, `check-images` checks the project against it.

// The images of a YAML text of several documents (vendored manifests: the components of a
// Cluster API provider), CRDs excepted. Variables of clusterctl (${...}) excepted.
export function yamlTextImages(text: string, what: string): string[] {
  const found = new Set<string>();
  for (const obj of parseYamlDocuments(text, what) as ({ kind?: unknown } | null)[]) {
    if (obj?.kind !== "CustomResourceDefinition") {
      findImages(obj, found);
    }
  }
  return [...found].filter((image) => !image.includes("${")).sort();
}

// The images of the project: those of the synthesized manifests and of the vendored components
// of Cluster API (their ConfigMaps: a text, compressed for the core), sorted
export function projectImages(config: ProjectConfig): string[] {
  const at = (file: string) => projectPath(config, file);
  const images = new Set(distImages(at(config.distDir)));
  if (fs.existsSync(at(config.chartsFile))) {
    for (const c of loadChartsYaml(at(config.chartsFile)).capiComponents ?? []) {
      const file = urlSourcePath(at(config.vendorDir), "capiComponents", c);
      if (fs.existsSync(file)) {
        yamlTextImages(fs.readFileSync(file, "utf8"), file).forEach((i) => images.add(i));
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
  const lockFile = projectPath(config, file);
  const current = readImageLock(lockFile);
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
  const results = await mapInBatches(toResolve, 8, (i) => manifestDigest(i, fetchFn, auths));
  const errors: string[] = [];
  const resolved = new Map<string, string>();
  results.forEach((r, i) => {
    if ("error" in r) {
      errors.push(r.error);
    } else {
      resolved.set(toResolve[i], r.digest);
    }
  });
  if (errors.length > 0) {
    return { ok: false, changed: false, lines: errors.map((e) => `ERROR: ${e}`) };
  }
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
  const changed = current === undefined || text !== fs.readFileSync(lockFile, "utf8");
  if (changed) {
    fs.writeFileSync(lockFile, text);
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

// `pin-images`: pinImages, its lines printed, then the synth (synthCommand) if the lock changed:
// the manifests with the new digests. Whether it succeeded
export async function pinProjectImages(
  config: ProjectConfig,
  options: PinImagesOptions & { readonly reporter?: Reporter } = {}
): Promise<boolean> {
  const { reporter = CONSOLE, ...pinOptions } = options;
  const { ok, changed, lines } = await pinImages(config, pinOptions);
  lines.forEach((line) => (ok ? reporter.info(line) : reporter.warn(line)));
  if (changed) {
    const synth = runShell(config.synthCommand, {
      cwd: config.root,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit"
    });
    if (synth.status !== 0) {
      throw new Error(`${config.synthCommand} failed (exit ${synth.status})`);
    }
  }
  return ok;
}

// The errors of the pinning of the project, offline: an image not pinned (`pin-images` not run
// since it was added), an image without its repository (not pinned), an image of the lock no
// longer used
export function checkPinned(config: ProjectConfig, lock: ImageLock): string[] {
  const images = projectImages(config);
  const dist = new Set(distImages(projectPath(config, config.distDir)));
  const errors: string[] = [];
  for (const image of images) {
    if (!isPinned(image) && (dist.has(image) || lock[image] === undefined)) {
      errors.push(`${image}: not pinned by a digest (run \`mise pin-images\`)`);
    }
  }
  // a custom resource whose operator chooses the repository: its image is not pinned, silently
  for (const where of tagOnlyImages(projectPath(config, config.distDir))) {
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
  const lock = readImageLock(projectPath(config, config.imagesLockFile));
  const images = lock
    ? projectImages(config).map((i) => pinImage(i, lock))
    : distImages(projectPath(config, config.distDir));
  const missing = await mapInBatches(images, 8, async (i) => {
    const result = await manifestDigest(i, fetchFn, auths);
    return "error" in result ? [result.error] : [];
  });
  const errors = [...(lock ? checkPinned(config, lock) : []), ...missing.flat()];
  const locked = Object.entries(lock ?? {});
  const tags = await mapInBatches(locked, 8, ([image]) => manifestDigest(image, fetchFn, auths));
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

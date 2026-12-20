import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { gunzipSync } from "zlib";
import { ApiObject, Chart, Testing } from "cdk8s";
import { CAPI_COMPRESS_ABOVE, CapiComponents } from "../src/capi";
import { manifestDigest } from "../src/registry";
import { DEFAULT_CONFIG, ProjectConfig } from "../src/config";
import {
  ImageLock,
  imageLockOf,
  imageLockText,
  pinImage,
  pinImagesInText,
  readImageLock
} from "../src/image-lock";
import {
  checkPinned,
  checkProjectImages,
  pinImages,
  pinProjectImages,
  yamlTextImages
} from "../src/pin-images";
import { CustomApp } from "../src/app";
import { tmpDir } from "./helpers";

const digest = (c: string) => `sha256:${c.repeat(64)}`;
const A = digest("a");
const B = digest("b");
const C = digest("c");

const tmp = () => tmpDir("image-lock-");

describe("the lock file", () => {
  test("written sorted, read back", () => {
    const file = path.join(tmp(), "images.lock.yaml");
    fs.writeFileSync(file, imageLockText({ "z:1": A, "ghcr.io/a/b:v1": B }));
    expect(readImageLock(file)).toEqual({ "ghcr.io/a/b:v1": B, "z:1": A });
    expect(fs.readFileSync(file, "utf8")).toMatch(
      /images:\n {2}ghcr\.io\/a\/b:v1: sha256:b+\n {2}z:1: sha256:a+\n$/
    );
  });

  test("no file: undefined (nothing pinned); a digest that is not one: an error", () => {
    const dir = tmp();
    expect(readImageLock(path.join(dir, "none.yaml"))).toBeUndefined();
    fs.writeFileSync(path.join(dir, "bad.yaml"), "images:\n  a:1: latest\n");
    expect(() => readImageLock(path.join(dir, "bad.yaml"))).toThrow(/a:1 is not sha256/);
  });
});

describe("pinImage", () => {
  const lock = { "a:1": A };
  test.each([
    ["a:1", `a:1@${A}`],
    ["a:2", "a:2"],
    [`a:1@${B}`, `a:1@${B}`]
  ])("%s", (image, pinned) => {
    expect(pinImage(image, lock)).toBe(pinned);
  });
});

describe("CustomApp with a lock", () => {
  function synth(imageLock?: ImageLock | null) {
    const app = new CustomApp({ outdir: tmp(), imageLock });
    const chart = new Chart(app, "test");
    new ApiObject(chart, "deployment", {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: "d" },
      spec: {
        template: {
          spec: {
            containers: [
              { name: "a", image: "a:1" },
              { name: "u", image: "unknown:1" }
            ],
            initContainers: [{ name: "p", image: `a:1@${B}` }]
          }
        }
      }
    });
    new ApiObject(chart, "vlagent", {
      apiVersion: "operator.victoriametrics.com/v1",
      kind: "VLAgent",
      metadata: { name: "logs" },
      spec: { image: { repository: "victoriametrics/vlagent", tag: "v1" } }
    });
    new ApiObject(chart, "crd", {
      apiVersion: "apiextensions.k8s.io/v1",
      kind: "CustomResourceDefinition",
      metadata: { name: "x" },
      spec: { image: "a:1" }
    });
    return chart.toJson();
  }

  test("every image of the lock pinned, the others unchanged, CRDs excepted", () => {
    const [deployment, vlagent, crd] = synth({ "a:1": A, "victoriametrics/vlagent:v1": C });
    expect(deployment.spec.template.spec.containers.map((c: any) => c.image)).toEqual([
      `a:1@${A}`,
      "unknown:1"
    ]);
    expect(deployment.spec.template.spec.initContainers[0].image).toBe(`a:1@${B}`);
    expect(vlagent.spec.image).toEqual({ repository: "victoriametrics/vlagent", tag: `v1@${C}` });
    expect(crd.spec.image).toBe("a:1");
  });

  test("imageLock null: nothing pinned", () => {
    expect(synth(null)[0].spec.template.spec.containers[0].image).toBe("a:1");
  });

  // the project of projectDir (cdk8s/ of a project): its lock file, if any
  test("by default, the lock file of the project", () => {
    const dir = tmp();
    expect(new CustomApp({ outdir: dir, projectDir: dir }).imageLock).toBeUndefined();
    fs.writeFileSync(path.join(dir, "images.lock.yaml"), imageLockText({ "a:1": A }));
    const app = new CustomApp({ outdir: dir, projectDir: dir });
    expect(app.imageLock).toEqual({ "a:1": A });
    // what its constructs read (CapiComponents)
    expect(imageLockOf(new Chart(app, "c"))).toEqual({ "a:1": A });
  });
});

const COMPONENTS = `apiVersion: apps/v1
kind: Deployment
spec:
  template:
    spec:
      containers:
        - image: ghcr.io/org/controller:v1
          name: manager
        - name: sidecar
          image: "registry.k8s.io/sidecar:v2"
---
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
spec:
  image: not/an:image
---
kind: Pod
spec:
  containers:
    - image: \${IMAGE:=org/variable:v1}
`;

describe("the components of Cluster API", () => {
  test("their images, CRDs and variables excepted", () => {
    expect(yamlTextImages(COMPONENTS, "components")).toEqual([
      "ghcr.io/org/controller:v1",
      "registry.k8s.io/sidecar:v2"
    ]);
  });

  test("their image lines pinned, the rest of the text unchanged", () => {
    const pinned = pinImagesInText(COMPONENTS, {
      "ghcr.io/org/controller:v1": A,
      "registry.k8s.io/sidecar:v2": B
    });
    expect(pinned).toBe(
      COMPONENTS.replace("controller:v1", `controller:v1@${A}`).replace(
        'sidecar:v2"',
        `sidecar:v2@${B}"`
      )
    );
  });

  function capiConfigMap(components: string, imageLock: ImageLock) {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "c.yaml"), components);
    fs.writeFileSync(path.join(dir, "c.metadata.yaml"), "kind: Metadata\n");
    const chart = new Chart(new CustomApp({ outdir: dir, imageLock }), "test");
    new CapiComponents(chart, "c", {
      name: "c",
      namespace: "ns",
      version: "v1",
      componentsFile: path.join(dir, "c.yaml"),
      metadataFile: path.join(dir, "c.metadata.yaml"),
      selector: { s: "c" }
    });
    return chart.toJson()[0];
  }

  test("CapiComponents: the images of its ConfigMap pinned by the lock of the app", () => {
    const lock = { "ghcr.io/org/controller:v1": A };
    expect(capiConfigMap(COMPONENTS, lock).data.components).toBe(pinImagesInText(COMPONENTS, lock));
    // compressed: pinned before
    const large = COMPONENTS + "# a CRD\n".repeat(CAPI_COMPRESS_ABOVE / 8);
    const configMap = capiConfigMap(large, lock);
    const components = gunzipSync(Buffer.from(configMap.binaryData.components, "base64"));
    expect(components.toString("utf8")).toContain(`controller:v1@${A}`);
  });

  test("Testing.app (not a CustomApp): nothing pinned", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "c.yaml"), COMPONENTS);
    fs.writeFileSync(path.join(dir, "c.metadata.yaml"), "kind: Metadata\n");
    const chart = new Chart(Testing.app(), "test");
    new CapiComponents(chart, "c", {
      name: "c",
      namespace: "ns",
      version: "v1",
      componentsFile: path.join(dir, "c.yaml"),
      metadataFile: path.join(dir, "c.metadata.yaml"),
      selector: { s: "c" }
    });
    expect(Testing.synth(chart)[0].data.components).toBe(COMPONENTS);
  });
});

// A registry answering the digest of the tags of `tags` (HEAD, Docker-Content-Digest), and of
// the digests among them; `calls`: the images asked
function registry(tags: Record<string, string>) {
  const calls: string[] = [];
  const fetchFn = (async (input: string | URL) => {
    const m = /^https:\/\/([^/]+)\/v2\/(.+)\/manifests\/(.+)$/.exec(String(input))!;
    const image = `${m[1]}/${m[2]}${m[3].startsWith("sha256:") ? "@" : ":"}${m[3]}`;
    calls.push(image);
    const found = m[3].startsWith("sha256:")
      ? Object.values(tags).includes(m[3])
        ? m[3]
        : undefined
      : tags[image];
    return found
      ? new Response(null, { status: 200, headers: { "docker-content-digest": found } })
      : new Response(null, { status: 404 });
  }) as typeof fetch;
  return { fetchFn, calls };
}

// A project: its manifests (images), its components of Cluster API
function project(distImages: string[], capiImages: string[] = []): ProjectConfig {
  const dir = tmp();
  const config: ProjectConfig = {
    ...DEFAULT_CONFIG,
    distDir: path.join(dir, "dist"),
    chartsFile: path.join(dir, "charts.yaml"),
    vendorDir: path.join(dir, "vendor"),
    imagesLockFile: path.join(dir, "images.lock.yaml")
  };
  writeDist(config, distImages);
  fs.mkdirSync(path.join(config.vendorDir, "capi"), { recursive: true });
  fs.writeFileSync(
    config.chartsFile,
    "capiComponents:\n  - name: core\n    url: https://github.com/o/r/releases/download/v1/core-components.yaml\n"
  );
  fs.writeFileSync(
    path.join(config.vendorDir, "capi", "core.yaml"),
    capiImages.map((i) => `kind: Deployment\nspec:\n  image: ${i}\n`).join("---\n")
  );
  return config;
}

function writeDist(config: ProjectConfig, images: string[]) {
  const app = path.join(config.distDir, "prod", "app");
  fs.rmSync(config.distDir, { recursive: true, force: true });
  fs.mkdirSync(app, { recursive: true });
  images.forEach((image, i) =>
    fs.writeFileSync(path.join(app, `Pod.p${i}.k8s.yaml`), `kind: Pod\nspec:\n  image: ${image}\n`)
  );
}

describe("pinImages", () => {
  const TAGS = { "r.io/a:1": A, "r.io/b:1": B, "r.io/capi:1": C };

  test("no lock: nothing done, unless --init", async () => {
    const config = project(["r.io/a:1"]);
    const { fetchFn, calls } = registry(TAGS);
    const result = await pinImages(config, {}, fetchFn, {});
    expect(result).toMatchObject({ ok: true, changed: false });
    expect(result.lines[0]).toMatch(/not pinned/);
    expect(calls).toEqual([]);
    expect(fs.existsSync(config.imagesLockFile)).toBe(false);
  });

  test("--init: the images of the manifests and of Cluster API, not those pinned already", async () => {
    const config = project(["r.io/a:1", `quay.io/cilium:1@${B}`], ["r.io/capi:1"]);
    const { fetchFn } = registry(TAGS);
    const result = await pinImages(config, { init: true }, fetchFn, {});
    expect(result).toMatchObject({ ok: true, changed: true });
    expect(result.lines).toContain("  added r.io/capi:1");
    expect(readImageLock(config.imagesLockFile)).toEqual({ "r.io/a:1": A, "r.io/capi:1": C });
  });

  test("an image locked keeps its digest; a new one added, an unused one removed", async () => {
    const config = project([`r.io/a:1@${A}`, "r.io/b:1"]);
    fs.writeFileSync(config.imagesLockFile, imageLockText({ "r.io/a:1": A, "r.io/old:1": C }));
    // the tag a:1 pushed again: the lock does not follow it
    const { fetchFn, calls } = registry({ ...TAGS, "r.io/a:1": C });
    const result = await pinImages(config, {}, fetchFn, {});
    expect(calls).toEqual(["r.io/b:1"]);
    expect(result.lines).toEqual([
      `${config.imagesLockFile}: 2 images`,
      "  added r.io/b:1",
      "  removed r.io/old:1"
    ]);
    expect(readImageLock(config.imagesLockFile)).toEqual({ "r.io/a:1": A, "r.io/b:1": B });

    // --refresh: every tag resolved again
    const refreshed = await pinImages(config, { refresh: true }, fetchFn, {});
    expect(refreshed.lines).toContain("  updated r.io/a:1 (its tag points to another image)");
    expect(readImageLock(config.imagesLockFile)).toEqual({ "r.io/a:1": C, "r.io/b:1": B });
  });

  test("up to date: nothing written", async () => {
    const config = project([`r.io/a:1@${A}`]);
    fs.writeFileSync(config.imagesLockFile, imageLockText({ "r.io/a:1": A }));
    const result = await pinImages(config, {}, registry(TAGS).fetchFn, {});
    expect(result).toMatchObject({ ok: true, changed: false });
  });

  test("an image not found: an error, the lock unchanged", async () => {
    const config = project(["r.io/missing:1"]);
    fs.writeFileSync(config.imagesLockFile, imageLockText({}));
    const result = await pinImages(config, {}, registry(TAGS).fetchFn, {});
    expect(result.ok).toBe(false);
    expect(result.lines[0]).toMatch(/^ERROR: r\.io\/missing:1: not found/);
    expect(readImageLock(config.imagesLockFile)).toEqual({});
  });
});

describe("pinProjectImages", () => {
  test("the synth when the lock changed, in the project", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    // an image pinned by its chart: no registry asked
    const config = project([`quay.io/cilium:1@${B}`]);
    const root = path.dirname(config.distDir);
    const synthesized = path.join(root, "synthesized");
    const synth = { ...config, root, synthCommand: "touch synthesized" };
    expect(await pinProjectImages(synth, { init: true })).toBe(true);
    expect(fs.existsSync(synthesized)).toBe(true);

    fs.rmSync(synthesized);
    expect(await pinProjectImages(synth)).toBe(true);
    expect(fs.existsSync(synthesized)).toBe(false);
    expect(log).toHaveBeenLastCalledWith(`${config.imagesLockFile} is up to date (0 images)`);
    log.mockRestore();
  });
});

describe("checkPinned", () => {
  test("an image not pinned, an image of Cluster API not locked, an image no longer used", () => {
    const config = project([`r.io/a:1@${A}`, "r.io/b:1", `quay.io/c:1@${B}`], ["r.io/capi:1"]);
    expect(checkPinned(config, { "r.io/a:1": A, "r.io/old:1": C })).toEqual([
      "r.io/b:1: not pinned by a digest (run `mise pin-images`)",
      "r.io/capi:1: not pinned by a digest (run `mise pin-images`)",
      `r.io/old:1: in ${config.imagesLockFile} but no longer used (run \`mise pin-images\`)`
    ]);
  });

  // the VMAgent of victoria-metrics-k8s-stack: the chart gives the tag, the operator the
  // repository
  test("an image without its repository: an error, it would not be pinned", () => {
    const config = project([`r.io/a:1@${A}`]);
    fs.writeFileSync(
      path.join(config.distDir, "prod", "app", "VMAgent.metrics.k8s.yaml"),
      "kind: VMAgent\nmetadata:\n  name: metrics\n  namespace: vm\nspec:\n  image:\n    tag: v1.158.0\n"
    );
    expect(checkPinned(config, { "r.io/a:1": A })).toEqual([
      "VMAgent/vm/metrics: v1.158.0: an image without its repository (the default of its operator) cannot be pinned: write its repository"
    ]);
  });

  test("pinned: no error", () => {
    const config = project([`r.io/a:1@${A}`], ["r.io/capi:1"]);
    expect(checkPinned(config, { "r.io/a:1": A, "r.io/capi:1": C })).toEqual([]);
  });
});

describe("checkProjectImages", () => {
  test("with a lock: the digests checked, a tag moved since a warning", async () => {
    const config = project([`r.io/a:1@${A}`], ["r.io/capi:1"]);
    fs.writeFileSync(config.imagesLockFile, imageLockText({ "r.io/a:1": A, "r.io/capi:1": C }));
    const { fetchFn, calls } = registry({ "r.io/a:1": B, "r.io/b:1": A, "r.io/capi:1": C });
    const result = await checkProjectImages(config, fetchFn, {});
    expect(result.images).toEqual([`r.io/a:1@${A}`, `r.io/capi:1@${C}`]);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      `r.io/a:1: its tag points now to ${B}, the lock keeps ${A} (\`mise pin-images --refresh\` to take it)`
    ]);
    expect(calls).toContain(`r.io/capi@${C}`);
  });

  test("without a lock: the images of the manifests only", async () => {
    const config = project(["r.io/a:1"], ["r.io/capi:1"]);
    const result = await checkProjectImages(config, registry({ "r.io/a:1": A }).fetchFn, {});
    expect(result).toEqual({ images: ["r.io/a:1"], errors: [], warnings: [] });
  });
});

describe("manifestDigest", () => {
  test("without Docker-Content-Digest: the sha256 of the manifest", async () => {
    const manifest = '{"schemaVersion":2}';
    const fetchFn = (async (_input: string | URL, init?: RequestInit) =>
      new Response(init?.method === "GET" ? manifest : null, { status: 200 })) as typeof fetch;
    const expected = `sha256:${crypto.createHash("sha256").update(manifest).digest("hex")}`;
    expect(await manifestDigest("r.io/a:1", fetchFn)).toEqual({ digest: expected });
  });
});

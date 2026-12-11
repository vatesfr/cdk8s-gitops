import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Chart, Testing } from "cdk8s";
import { checkPinnedImage, metricsText, pinnedImages } from "../src/pinned-images-exporter-main";
import { PINNED_IMAGES_EXPORTER_IMAGE, PinnedImagesExporter } from "../src/pinned-images-exporter";
import { CustomApp } from "../src/wrapper";

const digest = (c: string) => `sha256:${c.repeat(64)}`;
const A = digest("a");
const B = digest("b");

describe("pinnedImages", () => {
  test("the pinned images of every container of the pods, not excluded, once", () => {
    const pods = [
      {
        spec: {
          containers: [{ image: `r.io/a:1@${A}` }, { image: "r.io/unpinned:1" }],
          initContainers: [{ image: `r.io/init:1@${B}` }]
        }
      },
      {
        spec: {
          containers: [{ image: `r.io/a:1@${A}` }, { image: `private.io/x:1@${B}` }],
          ephemeralContainers: [{ image: `r.io/debug@${B}` }]
        }
      },
      {}
    ];
    expect(pinnedImages(pods, ["private.io/"])).toEqual([
      `r.io/a:1@${A}`,
      `r.io/debug@${B}`,
      `r.io/init:1@${B}`
    ]);
  });
});

describe("checkPinnedImage", () => {
  // A registry: the digests that exist, the tags and their digest (HEAD, Docker-Content-Digest)
  function registry(digests: string[], tags: Record<string, string>, status = 200) {
    return (async (input: string | URL) => {
      const reference = String(input).replace(/^.*\/manifests\//, "");
      const found = reference.startsWith("sha256:")
        ? digests.includes(reference)
          ? reference
          : undefined
        : tags[reference];
      if (status !== 200) {
        return new Response(null, { status });
      }
      return found
        ? new Response(null, { status: 200, headers: { "docker-content-digest": found } })
        : new Response(null, { status: 404 });
    }) as typeof fetch;
  }

  test.each([
    ["the digest exists, the tag points to it", [A], { "1": A }, "ok"],
    ["the tag points to another image", [A, B], { "1": B }, "moved"],
    ["the tag no longer exists", [A], {}, "moved"],
    ["the digest no longer exists", [B], { "1": B }, "missing"]
  ])("%s", async (_what, digests, tags, status) => {
    expect(await checkPinnedImage(`r.io/a:1@${A}`, registry(digests, tags))).toBe(status);
  });

  test("a registry that fails: error", async () => {
    expect(await checkPinnedImage(`r.io/a:1@${A}`, registry([A], { "1": A }, 503))).toBe("error");
  });

  test("pinned without a tag: its digest only", async () => {
    expect(await checkPinnedImage(`r.io:5000/a@${A}`, registry([A], {}))).toBe("ok");
  });
});

describe("metricsText", () => {
  test("a series per image, with its status; the time of the last check", () => {
    const text = metricsText(
      new Map([
        [`r.io/a:1@${A}`, "ok"],
        [`r.io/b:"x"@${B}`, "moved"]
      ]),
      1765440000500,
      true
    );
    expect(text).toContain(`pinned_image_status{image="r.io/a:1@${A}",status="ok"} 1\n`);
    expect(text).toContain(`pinned_image_status{image="r.io/b:\\"x\\"@${B}",status="moved"} 1\n`);
    expect(text).toContain("pinned_images_check_success 1\n");
    expect(text).toContain("pinned_images_last_check_timestamp_seconds 1765440000\n");
  });

  test("before the first check: no time", () => {
    const text = metricsText(new Map(), undefined, false);
    expect(text).toContain("pinned_images_check_success 0\n");
    expect(text).not.toContain("pinned_images_last_check_timestamp_seconds ");
  });
});

describe("PinnedImagesExporter", () => {
  function synth(props: Partial<ConstructorParameters<typeof PinnedImagesExporter>[2]> = {}) {
    const chart = new Chart(Testing.app(), "test");
    new PinnedImagesExporter(chart, "exporter", { namespace: "monitoring", ...props });
    return Testing.synth(chart);
  }

  test("its objects: a ServiceAccount listing the pods only, the program, its scrape", () => {
    const objects = synth({ exclude: ["git.example.com/"] });
    expect(objects.map((o) => o.kind)).toEqual([
      "ServiceAccount",
      "ClusterRole",
      "ClusterRoleBinding",
      "ConfigMap",
      "Deployment",
      "Service",
      "VMServiceScrape"
    ]);
    expect(objects[1].rules).toEqual([{ apiGroups: [""], resources: ["pods"], verbs: ["list"] }]);
    const container = objects[4].spec.template.spec.containers[0];
    expect(container.image).toBe(PINNED_IMAGES_EXPORTER_IMAGE);
    expect(container.env).toContainEqual({ name: "EXCLUDE", value: "git.example.com/" });
    expect(container.securityContext.readOnlyRootFilesystem).toBe(true);
  });

  test("no VMServiceScrape if not wanted", () => {
    expect(synth({ vmServiceScrape: false }).map((o) => o.kind)).not.toContain("VMServiceScrape");
  });

  // what Node runs in the pod: the files of the ConfigMap alone, without this package
  test("the program of the ConfigMap loads on its own", () => {
    const configMap = synth().find((o) => o.kind === "ConfigMap");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exporter-"));
    for (const [file, content] of Object.entries<string>(configMap.data)) {
      fs.writeFileSync(path.join(dir, file), content);
    }
    expect(Object.keys(configMap.data).sort()).toEqual([
      "pinned-images-exporter-main.js",
      "registry.js"
    ]);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const program = require(path.join(dir, "pinned-images-exporter-main.js"));
    expect(program.pinnedImages([{ spec: { containers: [{ image: `a:1@${A}` }] } }])).toEqual([
      `a:1@${A}`
    ]);
  });

  test("its own image pinned by the lock of the app, as the others", () => {
    const chart = new Chart(
      new CustomApp({
        outdir: fs.mkdtempSync(path.join(os.tmpdir(), "exporter-")),
        imageLock: { [PINNED_IMAGES_EXPORTER_IMAGE]: A }
      }),
      "test"
    );
    new PinnedImagesExporter(chart, "exporter", { namespace: "monitoring" });
    const deployment = chart.toJson().find((o: any) => o.kind === "Deployment");
    expect(deployment.spec.template.spec.containers[0].image).toBe(
      `${PINNED_IMAGES_EXPORTER_IMAGE}@${A}`
    );
  });
});

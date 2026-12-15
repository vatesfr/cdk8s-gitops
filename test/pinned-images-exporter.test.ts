import * as fs from "fs";
import * as path from "path";
import { Chart, Testing } from "cdk8s";
import {
  checkPinnedImage,
  checkPinnedImages,
  envNumber,
  metricsText,
  pinnedImages
} from "../src/pinned-images-exporter-main";
import { manifestDigest } from "../src/registry";
import { PINNED_IMAGES_EXPORTER_IMAGE, PinnedImagesExporter } from "../src/pinned-images-exporter";
import { CustomApp } from "../src/app";
import { tmpDir } from "./helpers";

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
    expect((await checkPinnedImage(`r.io/a:1@${A}`, registry(digests, tags))).status).toBe(status);
  });

  test("a registry that fails: error", async () => {
    expect(await checkPinnedImage(`r.io/a:1@${A}`, registry([A], { "1": A }, 503))).toEqual({
      status: "error",
      reason: `r.io/a:1@${A}: r.io answered HTTP 503`
    });
  });

  test("pinned without a tag: its digest only", async () => {
    expect(await checkPinnedImage(`r.io:5000/a@${A}`, registry([A], {}))).toEqual({
      status: "ok"
    });
  });
});

describe("checkPinnedImages", () => {
  // the network down for the first `failures` requests (a new pod), then a registry where
  // every image is ok
  function flaky(failures: number) {
    let calls = 0;
    return (async () => {
      if (calls++ < failures) {
        throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      }
      return new Response(null, { status: 200, headers: { "docker-content-digest": A } });
    }) as unknown as typeof fetch;
  }

  test("an image in error checked again after a while, until it is not", async () => {
    const sleeps: number[] = [];
    const sleep = async (ms: number) => void sleeps.push(ms);
    const images = [`r.io/a:1@${A}`, `r.io/b:1@${A}`];
    const checks = await checkPinnedImages(images, { fetchFn: flaky(1), sleep });
    expect([...checks.values()].map((c) => c.status)).toEqual(["ok", "ok"]);
    expect(sleeps).toEqual([60_000]);
  });

  test("still in error after the attempts: error, with why", async () => {
    const sleep = async () => undefined;
    const checks = await checkPinnedImages([`r.io/a:1@${A}`], {
      fetchFn: flaky(100),
      sleep,
      attempts: 2
    });
    expect(checks.get(`r.io/a:1@${A}`)).toEqual({
      status: "error",
      reason: `r.io/a:1@${A}: cannot reach r.io (fetch failed: ECONNREFUSED)`
    });
  });

  test("ok at once: no wait", async () => {
    const sleeps: number[] = [];
    await checkPinnedImages([`r.io/a:1@${A}`], {
      fetchFn: flaky(0),
      sleep: async (ms: number) => void sleeps.push(ms)
    });
    expect(sleeps).toEqual([]);
  });
});

test("manifestDigest: the network error behind fetch failed", async () => {
  const fetchFn = (async () => {
    throw Object.assign(new Error("fetch failed"), { cause: new Error("connect ETIMEDOUT") });
  }) as unknown as typeof fetch;
  expect(await manifestDigest("r.io/a:1", fetchFn)).toEqual({
    error: "r.io/a:1: cannot reach r.io (fetch failed: connect ETIMEDOUT)"
  });
});

// NaN or 0 as the interval: setInterval runs the check every millisecond
test("envNumber: the default when not set, fails when not a number or too small", () => {
  expect(envNumber("INTERVAL_SECONDS", 21600, 1, {})).toBe(21600);
  expect(envNumber("INTERVAL_SECONDS", 21600, 1, { INTERVAL_SECONDS: " " })).toBe(21600);
  expect(envNumber("INTERVAL_SECONDS", 21600, 1, { INTERVAL_SECONDS: "60" })).toBe(60);
  expect(envNumber("START_DELAY_SECONDS", 10, 0, { START_DELAY_SECONDS: "0" })).toBe(0);
  for (const value of ["6h", "0", "-1", "Infinity"]) {
    expect(() => envNumber("INTERVAL_SECONDS", 21600, 1, { INTERVAL_SECONDS: value })).toThrow(
      `INTERVAL_SECONDS=${value}: a number, at least 1`
    );
  }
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

  test("its objects as properties, for a patch", () => {
    const chart = new Chart(Testing.app(), "test");
    const exporter = new PinnedImagesExporter(chart, "exporter", { namespace: "monitoring" });
    expect(
      [
        exporter.serviceAccount,
        exporter.clusterRole,
        exporter.clusterRoleBinding,
        exporter.configMap,
        exporter.deployment,
        exporter.service,
        exporter.vmServiceScrape
      ].map((o) => o?.kind)
    ).toEqual(synth().map((o) => o.kind));
    const without = new PinnedImagesExporter(chart, "other", {
      namespace: "monitoring",
      name: "other",
      vmServiceScrape: false
    });
    expect(without.vmServiceScrape).toBeUndefined();
  });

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

  test("intervalSeconds: a number of seconds", () => {
    const env = (o: any[]) => o[4].spec.template.spec.containers[0].env;
    expect(env(synth({ intervalSeconds: 3600 }))).toContainEqual({
      name: "INTERVAL_SECONDS",
      value: "3600"
    });
    for (const intervalSeconds of [0, -1, 1.5, NaN]) {
      expect(() => synth({ intervalSeconds })).toThrow(
        `PinnedImagesExporter: intervalSeconds ${intervalSeconds}, a number of seconds`
      );
    }
  });

  test("no VMServiceScrape if not wanted", () => {
    expect(synth({ vmServiceScrape: false }).map((o) => o.kind)).not.toContain("VMServiceScrape");
  });

  // what Node runs in the pod: the files of the ConfigMap alone, without this package
  test("the program of the ConfigMap loads on its own", () => {
    const configMap = synth().find((o) => o.kind === "ConfigMap");
    const dir = tmpDir("exporter-");
    for (const [file, content] of Object.entries<string>(configMap.data)) {
      fs.writeFileSync(path.join(dir, file), content);
    }
    expect(Object.keys(configMap.data).sort()).toEqual([
      "pinned-images-exporter-main.js",
      "registry.js"
    ]);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const program = require(path.join(dir, "pinned-images-exporter-main.js"));
    expect(program.checkPinnedImages).toBeDefined();
    expect(program.pinnedImages([{ spec: { containers: [{ image: `a:1@${A}` }] } }])).toEqual([
      `a:1@${A}`
    ]);
  });

  test("its own image pinned by the lock of the app, as the others", () => {
    const chart = new Chart(
      new CustomApp({
        outdir: tmpDir("exporter-"),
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

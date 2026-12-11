import * as fs from "fs";
import * as http from "http";
import { manifestDigest } from "./registry";

// The program of PinnedImagesExporter (src/pinned-images-exporter.ts), run in the cluster by
// Node from its ConfigMap, with registry.js next to it: no other dependency. It checks the
// images the cluster runs pinned by digest (<image>:<tag>@<digest>, pin-images), every
// INTERVAL_SECONDS, against their registries, and exposes the result as metrics:
//   pinned_image_status{image, status} 1      the current status of each image:
//     ok       the digest exists, the tag points to it
//     moved    the tag points to another image, or no longer exists: a new build of the tag,
//              or a compromise; the cluster keeps the digest (a human decides, pin-images
//              --refresh)
//     missing  the digest no longer exists: a pod on a node without it in cache cannot start
//     error    the registry cannot be asked (network, HTTP 5xx...)
//   pinned_images_last_check_timestamp_seconds  the end of the last check
//   pinned_images_check_success                 1 if the pods could be listed
// The images of the pods (containers, init and ephemeral) of every namespace, but those of
// EXCLUDE (prefixes, comma separated: private registries), anonymously.

export type PinnedImageStatus = "ok" | "moved" | "missing" | "error";

// The pinned images of `pods` (the items of a PodList), not excluded, sorted
export function pinnedImages(pods: readonly any[], exclude: readonly string[] = []): string[] {
  const images = new Set<string>();
  for (const pod of pods) {
    const spec = pod?.spec ?? {};
    for (const c of [
      ...(spec.containers ?? []),
      ...(spec.initContainers ?? []),
      ...(spec.ephemeralContainers ?? [])
    ]) {
      const image: unknown = c?.image;
      if (
        typeof image === "string" &&
        image.includes("@sha256:") &&
        !exclude.some((prefix) => image.startsWith(prefix))
      ) {
        images.add(image);
      }
    }
  }
  return [...images].sort();
}

// The status of a pinned image: its digest asked to the registry, then its tag (if it has one)
export async function checkPinnedImage(
  image: string,
  fetchFn: typeof fetch = fetch
): Promise<PinnedImageStatus> {
  const at = image.indexOf("@");
  const name = image.slice(0, at);
  const digest = image.slice(at + 1);
  const byDigest = await manifestDigest(image, fetchFn);
  if ("error" in byDigest) {
    return byDigest.notFound ? "missing" : "error";
  }
  // <name>@<digest> without a tag (a ":" after the last "/"): nothing more to compare
  if (!/:[^/]+$/.test(name)) {
    return "ok";
  }
  const byTag = await manifestDigest(name, fetchFn);
  if ("error" in byTag) {
    return byTag.notFound ? "moved" : "error";
  }
  return byTag.digest === digest ? "ok" : "moved";
}

const label = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

// The metrics, in the text format of Prometheus
export function metricsText(
  statuses: ReadonlyMap<string, PinnedImageStatus>,
  lastCheck: number | undefined,
  success: boolean
): string {
  const lines = [
    "# HELP pinned_image_status The status of an image pinned by digest: ok, moved (its tag points to another image), missing (its digest no longer exists), error",
    "# TYPE pinned_image_status gauge",
    ...[...statuses].map(
      ([image, status]) => `pinned_image_status{image="${label(image)}",status="${status}"} 1`
    ),
    "# HELP pinned_images_check_success Whether the last check could list the pods",
    "# TYPE pinned_images_check_success gauge",
    `pinned_images_check_success ${success ? 1 : 0}`
  ];
  if (lastCheck !== undefined) {
    lines.push(
      "# HELP pinned_images_last_check_timestamp_seconds The end of the last check",
      "# TYPE pinned_images_last_check_timestamp_seconds gauge",
      `pinned_images_last_check_timestamp_seconds ${Math.floor(lastCheck / 1000)}`
    );
  }
  return lines.join("\n") + "\n";
}

// The pods of every namespace, from the API server, with the token of the ServiceAccount (read
// at each call: it is rotated). Its CA: NODE_EXTRA_CA_CERTS.
async function listPods(fetchFn: typeof fetch = fetch): Promise<any[]> {
  const dir = "/var/run/secrets/kubernetes.io/serviceaccount";
  const token = fs.readFileSync(`${dir}/token`, "utf8").trim();
  const server = `https://${process.env.KUBERNETES_SERVICE_HOST}:${process.env.KUBERNETES_SERVICE_PORT}`;
  const pods: any[] = [];
  let next: string | undefined = "";
  while (next !== undefined) {
    const url = `${server}/api/v1/pods?limit=500${next ? `&continue=${encodeURIComponent(next)}` : ""}`;
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      throw new Error(`list pods: HTTP ${res.status}`);
    }
    const body = (await res.json()) as { items?: any[]; metadata?: { continue?: string } };
    pods.push(...(body.items ?? []));
    next = body.metadata?.continue || undefined;
  }
  return pods;
}

async function main(): Promise<void> {
  const interval = Number(process.env.INTERVAL_SECONDS ?? 21600) * 1000;
  const exclude = (process.env.EXCLUDE ?? "").split(",").filter((p) => p);
  const port = Number(process.env.PORT ?? 8080);

  let statuses = new Map<string, PinnedImageStatus>();
  let lastCheck: number | undefined;
  let success = false;

  let running = false;
  const check = async () => {
    // a check longer than the interval: the next one skipped
    if (running) {
      return;
    }
    running = true;
    try {
      const images = pinnedImages(await listPods(), exclude);
      const next = new Map<string, PinnedImageStatus>();
      // 4 at a time: a few registries, a few dozen images
      for (let i = 0; i < images.length; i += 4) {
        const batch = images.slice(i, i + 4);
        const results = await Promise.all(batch.map((image) => checkPinnedImage(image)));
        batch.forEach((image, j) => next.set(image, results[j]));
      }
      statuses = next;
      success = true;
      lastCheck = Date.now();
      const problems = [...next].filter(([, s]) => s !== "ok");
      console.log(
        `${images.length} pinned images checked` +
          problems.map(([image, s]) => `\n  ${s}: ${image}`).join("")
      );
    } catch (err) {
      // the statuses of the last check kept; lastCheck too: the alert on its age
      success = false;
      console.error(`check failed: ${(err as Error).message}`);
    } finally {
      running = false;
    }
  };

  http
    .createServer((req, res) => {
      if (req.url === "/metrics") {
        res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4" });
        res.end(metricsText(statuses, lastCheck, success));
      } else if (req.url === "/healthz") {
        res.writeHead(200).end("ok\n");
      } else {
        res.writeHead(404).end();
      }
    })
    .listen(port);

  await check();
  setInterval(check, interval);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

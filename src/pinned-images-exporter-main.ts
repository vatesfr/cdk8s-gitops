import * as fs from "fs";
import * as http from "http";
import { manifestDigest, REQUEST_TIMEOUT_MS } from "./registry";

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
// EXCLUDE (prefixes, comma separated: private registries), anonymously. An image in error is
// checked again (checkPinnedImages); the reason of a status not ok is in the log.

export type PinnedImageStatus = "ok" | "moved" | "missing" | "error";

// What is read of a pod of the API server: the images of its containers
interface Container {
  readonly image?: unknown;
}
export interface Pod {
  readonly spec?: {
    readonly containers?: readonly Container[];
    readonly initContainers?: readonly Container[];
    readonly ephemeralContainers?: readonly Container[];
  };
}

// The pinned images of `pods` (the items of a PodList), not excluded, sorted
export function pinnedImages(pods: readonly Pod[], exclude: readonly string[] = []): string[] {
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

// The status of a pinned image, and why when it is not ok: its digest asked to the registry,
// then its tag (if it has one)
export interface PinnedImageCheck {
  readonly status: PinnedImageStatus;
  readonly reason?: string;
}

export async function checkPinnedImage(
  image: string,
  fetchFn: typeof fetch = fetch
): Promise<PinnedImageCheck> {
  const at = image.indexOf("@");
  const name = image.slice(0, at);
  const digest = image.slice(at + 1);
  const byDigest = await manifestDigest(image, fetchFn);
  if ("error" in byDigest) {
    return { status: byDigest.notFound ? "missing" : "error", reason: byDigest.error };
  }
  // <name>@<digest> without a tag (a ":" after the last "/"): nothing more to compare
  if (!/:[^/]+$/.test(name)) {
    return { status: "ok" };
  }
  const byTag = await manifestDigest(name, fetchFn);
  if ("error" in byTag) {
    return { status: byTag.notFound ? "moved" : "error", reason: byTag.error };
  }
  return byTag.digest === digest
    ? { status: "ok" }
    : { status: "moved", reason: `${name} points to ${byTag.digest}` };
}

export interface CheckOptions {
  readonly fetchFn?: typeof fetch;
  // the checks of an image in error, the first one included (default 3)
  readonly attempts?: number;
  // between two of them (default 1 minute)
  readonly retryDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

// The checks of `images`, 4 at a time (a few registries, a few dozen images); those in error
// checked again after a while, a few times: a failure of the network (the first seconds of the
// pod) or of a registry leaves no image without a status until the next check
export async function checkPinnedImages(
  images: readonly string[],
  options: CheckOptions = {}
): Promise<Map<string, PinnedImageCheck>> {
  const attempts = options.attempts ?? 3;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const checks = new Map<string, PinnedImageCheck>();
  let todo = [...images];
  for (let attempt = 1; attempt <= attempts && todo.length > 0; attempt++) {
    if (attempt > 1) {
      await sleep(options.retryDelayMs ?? 60_000);
    }
    for (let i = 0; i < todo.length; i += 4) {
      const batch = todo.slice(i, i + 4);
      const results = await Promise.all(batch.map((x) => checkPinnedImage(x, options.fetchFn)));
      batch.forEach((image, j) => checks.set(image, results[j]));
    }
    todo = todo.filter((image) => checks.get(image)?.status === "error");
  }
  return checks;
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
async function listPods(fetchFn: typeof fetch = fetch): Promise<Pod[]> {
  const dir = "/var/run/secrets/kubernetes.io/serviceaccount";
  const token = fs.readFileSync(`${dir}/token`, "utf8").trim();
  const server = `https://${process.env.KUBERNETES_SERVICE_HOST}:${process.env.KUBERNETES_SERVICE_PORT}`;
  const pods: Pod[] = [];
  let next: string | undefined = "";
  while (next !== undefined) {
    const url = `${server}/api/v1/pods?limit=500${next ? `&continue=${encodeURIComponent(next)}` : ""}`;
    const res = await fetchFn(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (!res.ok) {
      throw new Error(`list pods: HTTP ${res.status}`);
    }
    const body = (await res.json()) as { items?: Pod[]; metadata?: { continue?: string } };
    pods.push(...(body.items ?? []));
    next = body.metadata?.continue || undefined;
  }
  return pods;
}

// The number of the environment variable `name`, `fallback` when not set. Not a number, or less
// than `min`, fails: setInterval runs its function every millisecond with NaN
export function envNumber(
  name: string,
  fallback: number,
  min = 1,
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min) {
    throw new Error(`${name}=${raw}: a number, at least ${min}`);
  }
  return value;
}

async function main(): Promise<void> {
  const interval = envNumber("INTERVAL_SECONDS", 21600) * 1000;
  const exclude = (process.env.EXCLUDE ?? "").split(",").filter((p) => p);
  const port = envNumber("PORT", 8080);
  const startDelay = envNumber("START_DELAY_SECONDS", 10, 0) * 1000;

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
      const checks = await checkPinnedImages(images);
      const next = new Map([...checks].map(([image, c]) => [image, c.status]));
      statuses = next;
      success = true;
      lastCheck = Date.now();
      const problems = [...checks].filter(([, c]) => c.status !== "ok");
      console.log(
        `${images.length} pinned images checked` +
          problems.map(([image, c]) => `\n  ${c.status}: ${image}\n    ${c.reason}`).join("")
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

  // the network of a new pod may not be ready yet (its first requests failed)
  await new Promise((r) => setTimeout(r, startDelay));
  await check();
  setInterval(check, interval);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

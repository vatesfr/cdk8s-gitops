import * as http from "http";
import { checkToken, TokenCheck } from "./api";
import { credentialsOf, parseSecretRefs, secretKey, SecretRef } from "./credentials";
import { getSecret } from "./kube";

// The program of XoTokensExporter (tokens-exporter.ts), run in the cluster by Node from its
// ConfigMap, with the other modules of this directory. Every INTERVAL_SECONDS, it reads the
// Secrets of SECRETS (the Xen Orchestra credentials of the cluster: url, token, insecure) and
// asks Xen Orchestra, with each token, whether it is accepted and when it expires, as metrics:
//   xo_token_valid{namespace, secret}                         1 if Xen Orchestra accepts the
//                                                             token, 0 if it refuses it (HTTP
//                                                             401: expired or revoked)
//   xo_token_expiration_timestamp_seconds{namespace, secret}  its expiration, from the tokens
//                                                             of its user
//   xo_token_check_success{namespace, secret}                 1 if the last check got an answer
//                                                             (the Secret read, Xen Orchestra
//                                                             reached)
//   xo_tokens_last_check_timestamp_seconds                    the end of the last check
// A token is a credential: it is never logged nor exposed.

// What is exposed of a Secret: its last answers, kept when a check fails
export interface SecretStatus {
  readonly valid?: boolean;
  readonly expiration?: number;
  readonly success: boolean;
}

const label = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

// The status of a Secret after a check: the answers of `check`, the previous ones where it has
// none (Xen Orchestra unreachable for a while: the alerts keep their last state)
export function nextStatus(previous: SecretStatus | undefined, check: TokenCheck): SecretStatus {
  return {
    valid: check.valid ?? previous?.valid,
    // a token refused has no expiration to tell: the previous one stays, the alert on validity
    // is the one that matters then
    expiration: check.expiration ?? previous?.expiration,
    success: check.error === undefined
  };
}

// The metrics, in the text format of Prometheus
export function metricsText(
  refs: readonly SecretRef[],
  statuses: ReadonlyMap<string, SecretStatus>,
  lastCheck: number | undefined
): string {
  const series = (metric: string, value: (s: SecretStatus) => number | undefined) =>
    refs.flatMap((ref) => {
      const status = statuses.get(secretKey(ref));
      const v = status && value(status);
      return v === undefined
        ? []
        : [`${metric}{namespace="${label(ref.namespace)}",secret="${label(ref.name)}"} ${v}`];
    });
  const lines = [
    "# HELP xo_token_valid Whether Xen Orchestra accepts the token of the Secret (0: expired or revoked)",
    "# TYPE xo_token_valid gauge",
    ...series("xo_token_valid", (s) => (s.valid === undefined ? undefined : s.valid ? 1 : 0)),
    "# HELP xo_token_expiration_timestamp_seconds The expiration of the token of the Secret",
    "# TYPE xo_token_expiration_timestamp_seconds gauge",
    ...series("xo_token_expiration_timestamp_seconds", (s) =>
      s.expiration === undefined ? undefined : Math.floor(s.expiration / 1000)
    ),
    "# HELP xo_token_check_success Whether the last check of the Secret got its answers",
    "# TYPE xo_token_check_success gauge",
    ...series("xo_token_check_success", (s) => (s.success ? 1 : 0))
  ];
  if (lastCheck !== undefined) {
    lines.push(
      "# HELP xo_tokens_last_check_timestamp_seconds The end of the last check",
      "# TYPE xo_tokens_last_check_timestamp_seconds gauge",
      `xo_tokens_last_check_timestamp_seconds ${Math.floor(lastCheck / 1000)}`
    );
  }
  return lines.join("\n") + "\n";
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
  const refs = parseSecretRefs(process.env.SECRETS ?? "");
  if (refs.length === 0) {
    throw new Error("SECRETS: no Secret to check");
  }
  const interval = envNumber("INTERVAL_SECONDS", 3600) * 1000;
  const port = envNumber("PORT", 8080);
  const startDelay = envNumber("START_DELAY_SECONDS", 10, 0) * 1000;

  const statuses = new Map<string, SecretStatus>();
  let lastCheck: number | undefined;

  let running = false;
  const check = async () => {
    if (running) {
      return;
    }
    running = true;
    try {
      for (const ref of refs) {
        let result: TokenCheck;
        try {
          const data = await getSecret(ref.namespace, ref.name);
          if (data === undefined) {
            throw new Error("the Secret does not exist");
          }
          result = await checkToken(credentialsOf(data, ref.format));
        } catch (err) {
          result = { error: (err as Error).message };
        }
        statuses.set(secretKey(ref), nextStatus(statuses.get(secretKey(ref)), result));
        const state =
          result.valid === undefined
            ? "unknown"
            : result.valid
              ? "valid"
              : "REFUSED (expired or revoked)";
        const expires =
          result.expiration === undefined
            ? ""
            : `, expires ${new Date(result.expiration).toISOString()}`;
        const why = result.error === undefined ? "" : `: ${result.error}`;
        const line = `${secretKey(ref)}: ${state}${expires}${why}`;
        if (result.error !== undefined || result.valid === false) {
          console.error(line);
        } else {
          console.log(line);
        }
      }
      lastCheck = Date.now();
    } finally {
      running = false;
    }
  };

  http
    .createServer((req, res) => {
      if (req.url === "/metrics") {
        res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4" });
        res.end(metricsText(refs, statuses, lastCheck));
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

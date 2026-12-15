import { execFileSync, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as readline from "readline";
import { stringify } from "yaml";
import { KubeObject } from "./files";

// The pre-flight check of the Cilium upgrade guide
// (https://docs.cilium.io/en/stable/operations/upgrade/), to run on a Cilium upgrade PR before
// merging it, against the cluster of the current kubectl context. With the chart of the branch
// and the values of the project, it deploys:
//   - a DaemonSet pulling the new images on every node (no ErrImagePull during the upgrade)
//   - a Deployment validating the CiliumNetworkPolicies against the new version
// waits for them, then deletes them, whatever happens.
//
// The project renders its Cilium chart with CILIUM_PREFLIGHT_VALUES added to its own values
// (Talos, KubePrism...: the validator talks to the API server like Cilium), then passes the
// objects to ciliumPreflightMain, from a script of its own (`mise cilium-preflight`).
//
// The chart renders more than the pre-flight objects (e.g. the GatewayClass `cilium`):
// applying then deleting the whole render, as the guide does, would delete these objects of
// the running Cilium. Only the objects named cilium-pre-flight* are applied, and the render
// must have exactly the expected ones.

// The values turning a render of the Cilium chart into its pre-flight check only. Never
// synthesized into cdk8s-dist/.
export const CILIUM_PREFLIGHT_VALUES = {
  preflight: { enabled: true },
  agent: false,
  operator: { enabled: false }
} as const;

const PREFIX = "cilium-pre-flight";
export const CILIUM_PREFLIGHT_OBJECTS = [
  "ClusterRole/cilium-pre-flight",
  "ClusterRoleBinding/cilium-pre-flight",
  "DaemonSet/cilium-pre-flight-check",
  "Deployment/cilium-pre-flight-check",
  "ServiceAccount/cilium-pre-flight"
];

// The pre-flight objects of a render, refusing a render that differs from
// CILIUM_PREFLIGHT_OBJECTS (a new chart version may rename or add objects: review this module
// then).
export function preflightObjects(objects: readonly KubeObject[]): KubeObject[] {
  const kept = objects.filter((o) => String(o?.metadata?.name ?? "").startsWith(PREFIX));
  const found = kept.map((o) => `${o.kind}/${o.metadata?.name}`).sort();
  if (found.join(",") !== CILIUM_PREFLIGHT_OBJECTS.join(",")) {
    throw new Error(
      `unexpected pre-flight objects in the Cilium chart render: ${found.join(", ")} ` +
        `(expected ${CILIUM_PREFLIGHT_OBJECTS.join(", ")}): review the pre-flight check of ` +
        "@vates/cdk8s-gitops"
    );
  }
  return kept;
}

// What the check reads of the DaemonSet of the render
interface PreflightDaemonSet extends KubeObject {
  readonly spec: {
    readonly template: { readonly spec: { readonly containers: { image: string }[] } };
  };
}

// How the check runs kubectl: `run` shows its output and returns whether it succeeded,
// `output` returns its trimmed stdout (and throws on a failure)
export interface Kubectl {
  run(args: string[]): boolean;
  output(args: string[]): string;
}

export const KUBECTL: Kubectl = {
  run: (args) => spawnSync("kubectl", args, { stdio: "inherit" }).status === 0,
  output: (args) => execFileSync("kubectl", args, { encoding: "utf8" }).trim()
};

export interface CiliumPreflightOptions {
  // the namespace of Cilium (default kube-system), the one of the render
  readonly namespace?: string;
  // no confirmation (--yes)
  readonly yes?: boolean;
  readonly kubectl?: Kubectl;
  readonly confirm?: (question: string) => Promise<boolean>;
}

async function askConfirmation(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => rl.question(question, resolve));
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

// Runs the pre-flight check of a render of the Cilium chart (CILIUM_PREFLIGHT_VALUES).
// "ok": every node pulled the images and the policies are valid; "failed"; "cancelled": not
// confirmed, nothing deployed.
export async function runCiliumPreflight(
  render: readonly KubeObject[],
  options: CiliumPreflightOptions = {}
): Promise<"ok" | "failed" | "cancelled"> {
  const namespace = options.namespace ?? "kube-system";
  const kubectl = options.kubectl ?? KUBECTL;
  const objects = preflightObjects(render);
  // preflightObjects found the DaemonSet of the chart: its image is the new version
  const daemonSet = objects.find((o) => o.kind === "DaemonSet") as PreflightDaemonSet;
  const image = daemonSet.spec.template.spec.containers[0].image;
  const context = kubectl.output(["config", "current-context"]);
  const running = kubectl.output([
    "-n",
    namespace,
    "get",
    "daemonset",
    "cilium",
    "-o",
    "jsonpath={.spec.template.spec.containers[0].image}"
  ]);

  console.log(`Context:    ${context}`);
  console.log(`Running:    ${running}`);
  console.log(`Pre-flight: ${image}`);
  console.log(`Objects:    ${CILIUM_PREFLIGHT_OBJECTS.join(", ")} (namespace ${namespace})`);
  const confirm = options.confirm ?? askConfirmation;
  if (!options.yes && !(await confirm("\nDeploy the pre-flight check? [y/N] "))) {
    return "cancelled";
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cilium-preflight-"));
  const file = path.join(dir, "preflight.yaml");
  fs.writeFileSync(file, objects.map((o) => stringify(o)).join("---\n"));

  let ok: boolean;
  try {
    ok =
      kubectl.run(["apply", "-f", file]) &&
      kubectl.run([
        "-n",
        namespace,
        "rollout",
        "status",
        "daemonset/cilium-pre-flight-check",
        "--timeout=10m"
      ]) &&
      kubectl.run([
        "-n",
        namespace,
        "rollout",
        "status",
        "deployment/cilium-pre-flight-check",
        "--timeout=5m"
      ]);

    if (ok) {
      // The guide: as many ready pre-flight pods as Cilium pods (the images are on every node)
      const ready = (ds: string) =>
        kubectl.output([
          "-n",
          namespace,
          "get",
          "daemonset",
          ds,
          "-o",
          "jsonpath={.status.numberReady}"
        ]);
      const cilium = ready("cilium");
      const preflight = ready("cilium-pre-flight-check");
      console.log(`\nReady: ${preflight} pre-flight pods for ${cilium} Cilium pods`);
      ok = preflight === cilium;
    }

    if (!ok) {
      console.error("\nCiliumNetworkPolicy validation (cnp-validator):");
      kubectl.run([
        "-n",
        namespace,
        "logs",
        "deployment/cilium-pre-flight-check",
        "-c",
        "cnp-validator",
        "--tail=50"
      ]);
    }
  } finally {
    console.log("\nDeleting the pre-flight check");
    kubectl.run(["delete", "-f", file, "--wait=true", "--ignore-not-found"]);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  if (!ok) {
    console.error(
      "\nPre-flight check FAILED: do not merge the upgrade (fix the invalid " +
        "CiliumNetworkPolicies or the image pull, see the Cilium upgrade guide)"
    );
    return "failed";
  }
  console.log("\nPre-flight check OK: the upgrade can be merged");
  return "ok";
}

// The script of a project (`mise cilium-preflight [--yes]`): `render` returns the objects of
// its Cilium chart with CILIUM_PREFLIGHT_VALUES. Exits 1 on a failure.
export function ciliumPreflightMain(
  render: () => readonly KubeObject[],
  args: string[] = process.argv.slice(2),
  options: Omit<CiliumPreflightOptions, "yes"> = {}
): void {
  Promise.resolve()
    .then(() => runCiliumPreflight(render(), { ...options, yes: args.includes("--yes") }))
    .then((result) => {
      if (result === "failed") {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(err.message ?? err);
      process.exit(1);
    });
}

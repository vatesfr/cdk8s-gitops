import * as fs from "fs";
import { KubeObject, readYamlObjects, walkFiles } from "./files";

// The Pod Security Standards (https://kubernetes.io/docs/concepts/security/pod-security-standards/)
// enforced by the Pod Security Admission of the API server, per namespace, by its labels:
//   pod-security.kubernetes.io/<mode>: <level>
// enforce rejects a pod that breaks the level; warn and audit only report it (kubectl
// warning, audit log). A namespace without a label gets the default of the cluster
// (privileged in Kubernetes, baseline on Talos).
export type PodSecurityLevel = "privileged" | "baseline" | "restricted";
export type PodSecurityMode = "enforce" | "warn" | "audit";
export const POD_SECURITY_LABEL_PREFIX = "pod-security.kubernetes.io/";

const LEVELS: readonly PodSecurityLevel[] = ["privileged", "baseline", "restricted"];
const MODES: readonly PodSecurityMode[] = ["enforce", "warn", "audit"];

const isLevel = (value: unknown): value is PodSecurityLevel =>
  (LEVELS as readonly unknown[]).includes(value);

// The labels of a namespace: `enforce` rejects, `target` (enforce by default) is reported by
// warn and audit. Moving a namespace to a stricter level: podSecurityLabels("baseline",
// "restricted") first, the pods that would break it are reported but still run; then
// podSecurityLabels("restricted") once nothing is reported (enforce only checks the new pods:
// a pod breaking it fails at its next creation, a rollout or a restart by its operator).
export function podSecurityLabels(
  enforce: PodSecurityLevel,
  target: PodSecurityLevel = enforce
): Record<string, string> {
  if (LEVELS.indexOf(target) < LEVELS.indexOf(enforce)) {
    throw new Error(`podSecurityLabels: target ${target} is less strict than enforce ${enforce}`);
  }
  return {
    [`${POD_SECURITY_LABEL_PREFIX}enforce`]: enforce,
    [`${POD_SECURITY_LABEL_PREFIX}warn`]: target,
    [`${POD_SECURITY_LABEL_PREFIX}audit`]: target
  };
}

export interface PodSecurityOptions {
  // the level of a namespace without a label, or not in the objects: the default of the
  // cluster (Kubernetes: privileged; Talos: baseline)
  readonly defaultLevel: PodSecurityLevel;
  // namespaces exempted by the admission configuration of the cluster (Talos: kube-system)
  readonly exemptNamespaces?: readonly string[];
}

// Every object of the YAML files of `dir` and its subdirectories (e.g. an environment of the
// synthesized manifests). `any`, not KubeObject: the tests of a project read their fields as
// they are (`o.metadata.name`, the test of init), which KubeObject would refuse to compile
export function readManifests(dir: string): any[] {
  // a test of a directory that does not exist would read no object, and pass
  if (!fs.existsSync(dir)) {
    throw new Error(`${dir}: no such directory`);
  }
  return walkFiles(dir, { ext: ".yaml" }).sort().flatMap(readYamlObjects);
}

// The pods of `objects` (Pod, and the templates of the workloads) breaking the level of their
// namespace: the strictest of its labels (enforce, warn, audit: the target of a namespace
// moving to a stricter level), from its Namespace in `objects`. One line per breach, empty if
// none. Checks what the manifests declare: the pods an operator creates from a custom
// resource are not in them, only the API server sees those (`kubectl label --dry-run=server
// --overwrite ns <namespace> pod-security.kubernetes.io/enforce=<level>` lists the running
// pods that break it).
export function podSecurityProblems(
  objects: readonly KubeObject[],
  options: PodSecurityOptions
): string[] {
  const levels = new Map<string, PodSecurityLevel>();
  for (const o of objects) {
    const name = o?.metadata?.name;
    if (o?.apiVersion === "v1" && o.kind === "Namespace" && name !== undefined) {
      const labels = o.metadata?.labels ?? {};
      const set = MODES.map((mode) => labels[`${POD_SECURITY_LABEL_PREFIX}${mode}`]).filter(
        isLevel
      );
      if (set.length > 0) {
        levels.set(name, set.sort((a, b) => LEVELS.indexOf(b) - LEVELS.indexOf(a))[0]);
      }
    }
  }
  return objects.flatMap((o) => {
    const spec = podSpec(o);
    const namespace = o?.metadata?.namespace ?? "default";
    if (!spec || options.exemptNamespaces?.includes(namespace)) return [];
    const level = levels.get(namespace) ?? options.defaultLevel;
    const breaches = [
      ...(level === "privileged" ? [] : baselineBreaches(spec)),
      ...(level === "restricted" ? restrictedBreaches(spec) : [])
    ];
    return breaches.map((b) => `${namespace}/${o.kind}/${o.metadata?.name} (${level}): ${b}`);
  });
}

const WORKLOADS = [
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "ReplicationController",
  "Job"
];

// The spec of the pod of `o`, as is: the checks below read what it has, untyped
function podSpec(o: KubeObject): any {
  const spec: any = o?.spec;
  if (o?.kind === "Pod") return spec;
  if (WORKLOADS.includes(o?.kind)) return spec?.template?.spec;
  if (o?.kind === "CronJob") return spec?.jobTemplate?.spec?.template?.spec;
  return undefined;
}

function containers(spec: any): any[] {
  return [
    ...(spec.initContainers ?? []),
    ...(spec.containers ?? []),
    ...(spec.ephemeralContainers ?? [])
  ];
}

// The capabilities a baseline container may add
const BASELINE_CAPABILITIES = [
  "AUDIT_WRITE",
  "CHOWN",
  "DAC_OVERRIDE",
  "FOWNER",
  "FSETID",
  "KILL",
  "MKNOD",
  "NET_BIND_SERVICE",
  "SETFCAP",
  "SETGID",
  "SETPCAP",
  "SETUID",
  "SYS_CHROOT"
];
const SAFE_SYSCTLS = [
  "kernel.shm_rmid_forced",
  "net.ipv4.ip_local_port_range",
  "net.ipv4.ip_unprivileged_port_start",
  "net.ipv4.tcp_syncookies",
  "net.ipv4.ping_group_range",
  "net.ipv4.ip_local_reserved_ports",
  "net.ipv4.tcp_keepalive_time",
  "net.ipv4.tcp_fin_timeout",
  "net.ipv4.tcp_keepalive_intvl",
  "net.ipv4.tcp_keepalive_probes"
];
const SELINUX_TYPES = [
  "",
  "container_t",
  "container_init_t",
  "container_kvm_t",
  "container_engine_t"
];
// The volumes a restricted pod may use
const RESTRICTED_VOLUMES = [
  "configMap",
  "csi",
  "downwardAPI",
  "emptyDir",
  "ephemeral",
  "persistentVolumeClaim",
  "projected",
  "secret"
];

function baselineBreaches(spec: any): string[] {
  const out: string[] = [];
  const pod = spec.securityContext ?? {};
  for (const host of ["hostNetwork", "hostPID", "hostIPC"]) {
    if (spec[host]) out.push(`${host}: true`);
  }
  for (const v of spec.volumes ?? []) {
    if (v.hostPath) out.push(`hostPath volume ${v.name}`);
  }
  for (const s of pod.sysctls ?? []) {
    if (!SAFE_SYSCTLS.includes(s.name)) out.push(`sysctl ${s.name}`);
  }
  const contexts = [
    ["pod", pod],
    ...containers(spec).map((c) => [c.name, c.securityContext ?? {}])
  ];
  for (const [name, sc] of contexts) {
    if (sc.seccompProfile?.type === "Unconfined") out.push(`${name}: seccompProfile Unconfined`);
    if (sc.appArmorProfile?.type === "Unconfined") out.push(`${name}: appArmorProfile Unconfined`);
    const se = sc.seLinuxOptions;
    if (se && (!SELINUX_TYPES.includes(se.type ?? "") || se.user || se.role)) {
      out.push(`${name}: seLinuxOptions`);
    }
  }
  for (const c of containers(spec)) {
    const sc = c.securityContext ?? {};
    if (sc.privileged) out.push(`${c.name}: privileged`);
    const added = (sc.capabilities?.add ?? []).filter(
      (x: string) => !BASELINE_CAPABILITIES.includes(x)
    );
    if (added.length > 0) out.push(`${c.name}: capabilities ${added.join(",")}`);
    if (sc.procMount && sc.procMount !== "Default")
      out.push(`${c.name}: procMount ${sc.procMount}`);
    for (const p of c.ports ?? []) {
      if (p.hostPort) out.push(`${c.name}: hostPort ${p.hostPort}`);
    }
  }
  return out;
}

function restrictedBreaches(spec: any): string[] {
  const out: string[] = [];
  const pod = spec.securityContext ?? {};
  for (const v of spec.volumes ?? []) {
    const type = Object.keys(v).find((k) => k !== "name");
    if (type && type !== "hostPath" && !RESTRICTED_VOLUMES.includes(type)) {
      out.push(`${type} volume ${v.name}`);
    }
  }
  if (pod.runAsUser === 0) out.push("pod: runAsUser 0");
  for (const c of containers(spec)) {
    const sc = c.securityContext ?? {};
    if (sc.allowPrivilegeEscalation !== false)
      out.push(`${c.name}: allowPrivilegeEscalation != false`);
    if ((sc.runAsNonRoot ?? pod.runAsNonRoot) !== true) out.push(`${c.name}: runAsNonRoot != true`);
    if (sc.runAsUser === 0) out.push(`${c.name}: runAsUser 0`);
    const seccomp = (sc.seccompProfile ?? pod.seccompProfile)?.type;
    if (seccomp !== "RuntimeDefault" && seccomp !== "Localhost") {
      out.push(`${c.name}: seccompProfile not RuntimeDefault or Localhost`);
    }
    if (!(sc.capabilities?.drop ?? []).includes("ALL"))
      out.push(`${c.name}: capabilities drop != ALL`);
    const added = (sc.capabilities?.add ?? []).filter(
      (x: string) => x !== "NET_BIND_SERVICE" && BASELINE_CAPABILITIES.includes(x)
    );
    if (added.length > 0) out.push(`${c.name}: capabilities ${added.join(",")}`);
  }
  return out;
}

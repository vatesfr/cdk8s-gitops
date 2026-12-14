import * as path from "path";
import { podSecurityLabels, podSecurityProblems, readManifests } from "../src/pod-security";
import { tmpDir, writeFiles } from "./helpers";

const namespace = (name: string, labels?: Record<string, string>) => ({
  apiVersion: "v1",
  kind: "Namespace",
  metadata: { name, labels }
});

// A container meeting restricted
const strict = {
  name: "app",
  securityContext: {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] }
  }
};
const strictPod = {
  securityContext: { runAsNonRoot: true, seccompProfile: { type: "RuntimeDefault" } },
  containers: [strict]
};

const deployment = (ns: string, spec: object) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: ns },
  spec: { template: { spec } }
});

describe("podSecurityLabels", () => {
  test("one level: enforced, warned and audited", () => {
    expect(podSecurityLabels("restricted")).toEqual({
      "pod-security.kubernetes.io/enforce": "restricted",
      "pod-security.kubernetes.io/warn": "restricted",
      "pod-security.kubernetes.io/audit": "restricted"
    });
  });

  test("moving to a stricter level: reported, not enforced yet", () => {
    expect(podSecurityLabels("baseline", "restricted")).toEqual({
      "pod-security.kubernetes.io/enforce": "baseline",
      "pod-security.kubernetes.io/warn": "restricted",
      "pod-security.kubernetes.io/audit": "restricted"
    });
  });

  test("a target less strict than enforce fails", () => {
    expect(() => podSecurityLabels("restricted", "baseline")).toThrow(/less strict/);
  });
});

describe("podSecurityProblems", () => {
  const options = { defaultLevel: "baseline" as const };

  test("a restricted pod in a restricted namespace", () => {
    const objects = [
      namespace("app", podSecurityLabels("restricted")),
      deployment("app", strictPod)
    ];
    expect(podSecurityProblems(objects, options)).toEqual([]);
  });

  test("the target level of a namespace being moved (warn) is the one checked", () => {
    const objects = [
      namespace("app", podSecurityLabels("baseline", "restricted")),
      deployment("app", { containers: [{ name: "app" }] })
    ];
    expect(podSecurityProblems(objects, options)).toEqual([
      "app/Deployment/web (restricted): app: allowPrivilegeEscalation != false",
      "app/Deployment/web (restricted): app: runAsNonRoot != true",
      "app/Deployment/web (restricted): app: seccompProfile not RuntimeDefault or Localhost",
      "app/Deployment/web (restricted): app: capabilities drop != ALL"
    ]);
  });

  test("a namespace without a label, or not in the objects: the default of the cluster", () => {
    const objects = [
      namespace("app"),
      deployment("app", { containers: [{ name: "app" }] }),
      deployment("elsewhere", { hostNetwork: true, containers: [{ name: "app" }] })
    ];
    expect(podSecurityProblems(objects, options)).toEqual([
      "elsewhere/Deployment/web (baseline): hostNetwork: true"
    ]);
  });

  test("privileged and exempted namespaces are not checked", () => {
    const agent = {
      hostPID: true,
      containers: [{ name: "a", securityContext: { privileged: true } }]
    };
    const objects = [
      namespace("agent", { "pod-security.kubernetes.io/enforce": "privileged" }),
      deployment("agent", agent),
      deployment("kube-system", agent)
    ];
    expect(podSecurityProblems(objects, { ...options, exemptNamespaces: ["kube-system"] })).toEqual(
      []
    );
  });

  test("baseline: host namespaces, hostPath, privileged, capabilities, hostPort, sysctls", () => {
    const spec = {
      hostPID: true,
      securityContext: { sysctls: [{ name: "net.core.somaxconn", value: "1024" }] },
      volumes: [{ name: "root", hostPath: { path: "/" } }],
      initContainers: [{ name: "init", securityContext: { privileged: true } }],
      containers: [
        {
          name: "app",
          securityContext: { capabilities: { add: ["CHOWN", "NET_ADMIN"] } },
          ports: [{ containerPort: 80, hostPort: 80 }]
        }
      ]
    };
    expect(podSecurityProblems([deployment("app", spec)], options)).toEqual([
      "app/Deployment/web (baseline): hostPID: true",
      "app/Deployment/web (baseline): hostPath volume root",
      "app/Deployment/web (baseline): sysctl net.core.somaxconn",
      "app/Deployment/web (baseline): init: privileged",
      "app/Deployment/web (baseline): app: capabilities NET_ADMIN",
      "app/Deployment/web (baseline): app: hostPort 80"
    ]);
  });

  test("restricted: the volume types, root, the capabilities added", () => {
    const spec = {
      ...strictPod,
      securityContext: { ...strictPod.securityContext, runAsUser: 0 },
      volumes: [
        { name: "data", persistentVolumeClaim: { claimName: "data" } },
        { name: "share", nfs: { server: "nas", path: "/" } }
      ],
      containers: [
        {
          ...strict,
          securityContext: {
            ...strict.securityContext,
            capabilities: { drop: ["ALL"], add: ["NET_BIND_SERVICE", "CHOWN"] }
          }
        }
      ]
    };
    const objects = [namespace("app", podSecurityLabels("restricted")), deployment("app", spec)];
    expect(podSecurityProblems(objects, options)).toEqual([
      "app/Deployment/web (restricted): nfs volume share",
      "app/Deployment/web (restricted): pod: runAsUser 0",
      "app/Deployment/web (restricted): app: capabilities CHOWN"
    ]);
  });

  test("a container overrides the pod: runAsNonRoot false, seccomp Unconfined", () => {
    const spec = {
      ...strictPod,
      containers: [
        {
          ...strict,
          securityContext: {
            ...strict.securityContext,
            runAsNonRoot: false,
            seccompProfile: { type: "Unconfined" }
          }
        }
      ]
    };
    const objects = [namespace("app", podSecurityLabels("restricted")), deployment("app", spec)];
    expect(podSecurityProblems(objects, options)).toEqual([
      "app/Deployment/web (restricted): app: seccompProfile Unconfined",
      "app/Deployment/web (restricted): app: runAsNonRoot != true",
      "app/Deployment/web (restricted): app: seccompProfile not RuntimeDefault or Localhost"
    ]);
  });

  test("the pods of a CronJob, a Pod; not the other objects", () => {
    const cronJob = {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: { name: "backup", namespace: "app" },
      spec: { jobTemplate: { spec: { template: { spec: { hostIPC: true, containers: [] } } } } }
    };
    const pod = {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: "debug", namespace: "app" },
      spec: { hostNetwork: true, containers: [] }
    };
    const service = {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: "web", namespace: "app" },
      spec: {}
    };
    expect(podSecurityProblems([cronJob, pod, service], options)).toEqual([
      "app/CronJob/backup (baseline): hostIPC: true",
      "app/Pod/debug (baseline): hostNetwork: true"
    ]);
  });
});

test("readManifests: every document of the YAML files, subdirectories included", () => {
  const dir = tmpDir("manifests-");
  writeFiles(dir, {
    "app/a.yaml": "kind: A\n---\nkind: B\n",
    "b.yaml": "kind: C\n",
    "README.md": "kind: D\n"
  });
  expect(readManifests(dir).map((o) => o.kind)).toEqual(["A", "B", "C"]);
});

// a test of the manifests of an environment would read nothing, and pass
test("readManifests: a directory that does not exist fails", () => {
  const missing = path.join(tmpDir("manifests-"), "prod");
  expect(() => readManifests(missing)).toThrow(`${missing}: no such directory`);
});

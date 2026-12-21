import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { ApiObject } from "cdk8s";
import { Construct } from "constructs";

// An exporter of the status of the images the cluster runs pinned by digest (pin-images): every
// few hours, the digest of each one asked to its registry (still there?) and its tag (still
// pointing to it?), as metrics for alerts (src/pinned-images-exporter-main.ts). A tag pushed
// again does not change what the cluster runs (the digest), but a human must know: a new build,
// or a compromise; a digest deleted from its registry stops the next pod on a new node.
// In the cluster, from what it runs: no git, no CI. Node runs its program from a ConfigMap (the
// compiled files of this package, no dependency), on the official image of Node, which the
// lock of the project pins as the others.

// The image it runs on: Node, an exact version (a tag that moves would be reported by the
// exporter itself). A project can give its own (`image`, a version of its versions file).
// the alpine version as the last parts: a new Node comes with the alpine of the day
// renovate: datasource=docker depName=node versioning=regex:^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)-alpine(?<build>\d+)\.(?<revision>\d+)$
export const PINNED_IMAGES_EXPORTER_IMAGE = "node:24.23.0-alpine3.23";

const PROGRAM = "pinned-images-exporter-main";
const FILES = ["registry", PROGRAM];
const PORT = 8080;

export interface PinnedImagesExporterProps {
  readonly namespace: string;
  // the name of its objects (default pinned-images-exporter)
  readonly name?: string;
  readonly image?: string;
  // the prefixes of the images not checked: those of private registries (anonymous requests)
  readonly exclude?: readonly string[];
  // between two checks (default 6 hours)
  readonly intervalSeconds?: number;
  // a VMServiceScrape for the VictoriaMetrics operator (default true)
  readonly vmServiceScrape?: boolean;
}

// The compiled file of `name` (lib/), or, in the tests of this package (src/), its TypeScript
// compiled as the build does (also the programs of src/xo/: `xo/<name>`)
export function programFile(name: string): string {
  const js = path.join(__dirname, `${name}.js`);
  if (fs.existsSync(js)) {
    return fs.readFileSync(js, "utf8");
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ts = require("typescript");
  return ts.transpileModule(fs.readFileSync(path.join(__dirname, `${name}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
}

export class PinnedImagesExporter extends Construct {
  public readonly serviceAccount: ApiObject;
  public readonly clusterRole: ApiObject;
  public readonly clusterRoleBinding: ApiObject;
  // its program
  public readonly configMap: ApiObject;
  public readonly deployment: ApiObject;
  public readonly service: ApiObject;
  // undefined without vmServiceScrape
  public readonly vmServiceScrape?: ApiObject;

  constructor(scope: Construct, id: string, props: PinnedImagesExporterProps) {
    super(scope, id);
    const interval = props.intervalSeconds ?? 21600;
    if (!Number.isInteger(interval) || interval < 1) {
      throw new Error(`PinnedImagesExporter: intervalSeconds ${interval}, a number of seconds`);
    }
    const name = props.name ?? "pinned-images-exporter";
    const namespace = props.namespace;
    const labels = { "app.kubernetes.io/name": name };
    const files = Object.fromEntries(FILES.map((f) => [`${f}.js`, programFile(f)]));

    this.serviceAccount = new ApiObject(this, "service-account", {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: { name, namespace, labels }
    });
    // the pods of every namespace (their images), nothing else
    this.clusterRole = new ApiObject(this, "cluster-role", {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: { name, labels },
      rules: [{ apiGroups: [""], resources: ["pods"], verbs: ["list"] }]
    });
    this.clusterRoleBinding = new ApiObject(this, "cluster-role-binding", {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRoleBinding",
      metadata: { name, labels },
      roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "ClusterRole", name },
      subjects: [{ kind: "ServiceAccount", name, namespace }]
    });
    this.configMap = new ApiObject(this, "config-map", {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name, namespace, labels },
      data: files
    });
    this.deployment = new ApiObject(this, "deployment", {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name, namespace, labels },
      spec: {
        replicas: 1,
        selector: { matchLabels: labels },
        template: {
          metadata: {
            labels,
            // a new program restarts it
            annotations: {
              "checksum/program": crypto
                .createHash("sha256")
                .update(JSON.stringify(files))
                .digest("hex")
            }
          },
          spec: {
            serviceAccountName: name,
            // restricted Pod Security: the user node of the image
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 1000,
              runAsGroup: 1000,
              seccompProfile: { type: "RuntimeDefault" }
            },
            containers: [
              {
                name: "exporter",
                image: props.image ?? PINNED_IMAGES_EXPORTER_IMAGE,
                command: ["node", `/app/${PROGRAM}.js`],
                env: [
                  { name: "INTERVAL_SECONDS", value: String(interval) },
                  { name: "EXCLUDE", value: (props.exclude ?? []).join(",") },
                  { name: "PORT", value: String(PORT) },
                  // the CA of the API server, for fetch
                  {
                    name: "NODE_EXTRA_CA_CERTS",
                    value: "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"
                  }
                ],
                ports: [{ name: "metrics", containerPort: PORT }],
                readinessProbe: { httpGet: { path: "/healthz", port: "metrics" } },
                livenessProbe: { httpGet: { path: "/healthz", port: "metrics" } },
                resources: {
                  requests: { cpu: "10m", memory: "64Mi" },
                  limits: { memory: "128Mi" }
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  readOnlyRootFilesystem: true,
                  capabilities: { drop: ["ALL"] }
                },
                volumeMounts: [{ name: "program", mountPath: "/app", readOnly: true }]
              }
            ],
            volumes: [{ name: "program", configMap: { name } }]
          }
        }
      }
    });
    this.service = new ApiObject(this, "service", {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name, namespace, labels },
      spec: { selector: labels, ports: [{ name: "metrics", port: PORT, targetPort: "metrics" }] }
    });
    if (props.vmServiceScrape ?? true) {
      this.vmServiceScrape = new ApiObject(this, "vm-service-scrape", {
        apiVersion: "operator.victoriametrics.com/v1beta1",
        kind: "VMServiceScrape",
        metadata: { name, namespace, labels },
        spec: { selector: { matchLabels: labels }, endpoints: [{ port: "metrics" }] }
      });
    }
  }
}

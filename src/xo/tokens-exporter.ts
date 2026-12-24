import * as crypto from "crypto";
import { ApiObject } from "cdk8s";
import { Construct } from "constructs";
import { PINNED_IMAGES_EXPORTER_IMAGE } from "../pinned-images-exporter";
import {
  API_SERVER_CA_ENV,
  CONTAINER_SECURITY_CONTEXT,
  POD_SECURITY_CONTEXT,
  PROGRAM_VOLUME_MOUNT,
  programFiles,
  programVolume,
  RESOURCES,
  secretsEnv,
  tokenSecretsByNamespace,
  XoTokenSecret
} from "./common";

// An exporter of the Xen Orchestra tokens of the cluster (the Cluster API provider vates, the
// cloud controller manager, the CSI driver): every hour, whether Xen Orchestra still accepts
// each one and when it expires, as metrics for alerts (tokens-exporter-main.ts). A token expires
// (6 months by default) or is revoked, and nothing says it before its consumer fails: the nodes
// of a rollout never initialized, a volume never attached. Each token stays in its cluster: the
// exporter reads the Secrets named here only (a Role per namespace, get on them), asks Xen
// Orchestra, and exposes no credential. Node runs its program from a ConfigMap, on the image of
// PinnedImagesExporter.

const PROGRAM = "tokens-exporter-main";
const PORT = 8080;

export interface XoTokensExporterProps {
  readonly namespace: string;
  // the Secrets holding a token of Xen Orchestra
  readonly secrets: readonly XoTokenSecret[];
  // the name of its objects (default xo-tokens-exporter)
  readonly name?: string;
  // default PINNED_IMAGES_EXPORTER_IMAGE: one image of Node for both
  readonly image?: string;
  // between two checks (default 1 hour)
  readonly intervalSeconds?: number;
  // a VMServiceScrape for the VictoriaMetrics operator (default true)
  readonly vmServiceScrape?: boolean;
}

export class XoTokensExporter extends Construct {
  public readonly serviceAccount: ApiObject;
  // by namespace of the Secrets: get on them, nothing else
  public readonly roles: ReadonlyMap<string, ApiObject>;
  public readonly roleBindings: ReadonlyMap<string, ApiObject>;
  // its program
  public readonly configMap: ApiObject;
  public readonly deployment: ApiObject;
  public readonly service: ApiObject;
  // undefined without vmServiceScrape
  public readonly vmServiceScrape?: ApiObject;

  constructor(scope: Construct, id: string, props: XoTokensExporterProps) {
    super(scope, id);
    const interval = props.intervalSeconds ?? 3600;
    if (!Number.isInteger(interval) || interval < 1) {
      throw new Error(`XoTokensExporter: intervalSeconds ${interval}, a number of seconds`);
    }
    const byNamespace = tokenSecretsByNamespace("XoTokensExporter", props.secrets);

    const name = props.name ?? "xo-tokens-exporter";
    const namespace = props.namespace;
    const labels = { "app.kubernetes.io/name": name };
    const files = programFiles(PROGRAM);

    this.serviceAccount = new ApiObject(this, "service-account", {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: { name, namespace, labels }
    });
    const roles = new Map<string, ApiObject>();
    const roleBindings = new Map<string, ApiObject>();
    for (const [ns, names] of [...byNamespace].sort(([a], [b]) => a.localeCompare(b))) {
      roles.set(
        ns,
        new ApiObject(this, `role-${ns}`, {
          apiVersion: "rbac.authorization.k8s.io/v1",
          kind: "Role",
          metadata: { name, namespace: ns, labels },
          rules: [
            {
              apiGroups: [""],
              resources: ["secrets"],
              resourceNames: [...names].sort(),
              verbs: ["get"]
            }
          ]
        })
      );
      roleBindings.set(
        ns,
        new ApiObject(this, `role-binding-${ns}`, {
          apiVersion: "rbac.authorization.k8s.io/v1",
          kind: "RoleBinding",
          metadata: { name, namespace: ns, labels },
          roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "Role", name },
          subjects: [{ kind: "ServiceAccount", name, namespace }]
        })
      );
    }
    this.roles = roles;
    this.roleBindings = roleBindings;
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
            securityContext: POD_SECURITY_CONTEXT,
            containers: [
              {
                name: "exporter",
                image: props.image ?? PINNED_IMAGES_EXPORTER_IMAGE,
                command: ["node", `/app/${PROGRAM}.js`],
                env: [
                  secretsEnv(props.secrets),
                  { name: "INTERVAL_SECONDS", value: String(interval) },
                  { name: "PORT", value: String(PORT) },
                  API_SERVER_CA_ENV
                ],
                ports: [{ name: "metrics", containerPort: PORT }],
                readinessProbe: { httpGet: { path: "/healthz", port: "metrics" } },
                livenessProbe: { httpGet: { path: "/healthz", port: "metrics" } },
                resources: RESOURCES,
                securityContext: CONTAINER_SECURITY_CONTEXT,
                volumeMounts: [PROGRAM_VOLUME_MOUNT]
              }
            ],
            volumes: [programVolume(name)]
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
        // honorLabels: the label namespace of the metrics is the one of the Secret, not
        // replaced by the one of the pod (then exported_namespace)
        spec: {
          selector: { matchLabels: labels },
          endpoints: [{ port: "metrics", honorLabels: true }]
        }
      });
    }
  }
}

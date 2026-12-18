import * as fs from "fs";
import * as path from "path";
import { Construct } from "constructs";
import { ApiObject, Helm as BaseHelm, JsonPatch } from "cdk8s";
import { projectPath } from "./config";
import { readYamlObjects, walkFiles } from "./files";
import { projectCharts, projectContext } from "./project";
import { crdsDirOf, crdSources } from "./vendor-layout";

// The namespace of the objects of a Helm chart, which `helm template` leaves out: on the
// namespaced ones only.

// The kinds of the cluster-scoped objects of the APIs of Kubernetes (`kubectl api-resources
// --namespaced=false`), and ClusterPolicy (Kyverno, the NVIDIA GPU operator), whose CRD is
// often outside the project. A custom resource is known from its CRD (crdScopes).
export const CLUSTER_SCOPED_KINDS: ReadonlySet<string> = new Set([
  // core, rbac.authorization, apiextensions, apiregistration
  "Namespace",
  "Node",
  "PersistentVolume",
  "ComponentStatus",
  "ClusterRole",
  "ClusterRoleBinding",
  "CustomResourceDefinition",
  "APIService",
  // admissionregistration
  "MutatingWebhookConfiguration",
  "ValidatingWebhookConfiguration",
  "MutatingAdmissionPolicy",
  "MutatingAdmissionPolicyBinding",
  "ValidatingAdmissionPolicy",
  "ValidatingAdmissionPolicyBinding",
  // storage, scheduling, node, networking
  "StorageClass",
  "CSIDriver",
  "CSINode",
  "VolumeAttachment",
  "VolumeAttributesClass",
  "PriorityClass",
  "RuntimeClass",
  "IngressClass",
  "IPAddress",
  "ServiceCIDR",
  // gateway.networking.k8s.io: the CRDs of Gateway API, often installed by another project
  "GatewayClass",
  // certificates, flowcontrol, resource, storagemigration, internal.apiserver
  "CertificateSigningRequest",
  "ClusterTrustBundle",
  "FlowSchema",
  "PriorityLevelConfiguration",
  "DeviceClass",
  "DeviceTaintRule",
  "ResourceSlice",
  "StorageVersionMigration",
  "StorageVersion",
  "ClusterPolicy"
]);

// The API group of an apiVersion: "" for the core group (v1)
export const groupOf = (apiVersion: string): string =>
  apiVersion.includes("/") ? apiVersion.split("/")[0] : "";

// The scope of each custom resource whose CRD the app renders, by "<group>/<kind>": true if
// cluster-scoped
function appCrdScopes(scope: Construct): Map<string, boolean> {
  const scopes = new Map<string, boolean>();
  for (const c of scope.node.root.node.findAll()) {
    if (c instanceof ApiObject && c.kind === "CustomResourceDefinition") {
      addScope(scopes, c.toJson());
    }
  }
  return scopes;
}

function addScope(scopes: Map<string, boolean>, crd: unknown): void {
  const spec = (crd as { spec?: { group?: string; scope?: string; names?: { kind?: string } } })
    ?.spec;
  if (spec?.group && spec.names?.kind) {
    scopes.set(`${spec.group}/${spec.names.kind}`, spec.scope === "Cluster");
  }
}

// The scope of the kinds of the CRDs of the project, read once per app: those `vendor` renders
// from its charts and manifests (<source>.crds/), crdImports, capiComponents. The CRDs another
// app of the project deploys, before their synth (cert-manager's ClusterIssuer in podinfo)
function projectCrdScopes(scope: Construct): ReadonlyMap<string, boolean> {
  const project = projectContext(scope);
  if (project.crdScopes === undefined) {
    const { config } = project;
    const at = (file: string) => projectPath(config, file);
    const dirs = [
      // without charts.yaml (an App of a test): none
      ...(fs.existsSync(at(config.chartsFile))
        ? crdSources(projectCharts(scope), config.vendorDir).map((s) => crdsDirOf(s.path))
        : []),
      path.join(config.vendorDir, "crds"),
      path.join(config.vendorDir, "capi")
    ];
    const scopes = new Map<string, boolean>();
    for (const file of dirs.flatMap((dir) => walkFiles(at(dir), { ext: ".yaml" }))) {
      readYamlObjects(file).forEach((o) => addScope(scopes, o));
    }
    project.crdScopes = scopes;
  }
  return project.crdScopes;
}

export interface ChartNamespaceOptions {
  // Kinds of cluster-scoped custom resources whose CRD is not in the project (installed by
  // another project), with clusterScopedKinds of its configuration: their objects get no
  // namespace
  readonly clusterScoped?: readonly string[];
}

// What applyChartNamespace applies to a chart at the synth: the namespace of its last call, the
// kinds of all of them (Helm calls it with its namespace, the code again with clusterScoped)
const CHARTS = new WeakMap<BaseHelm, { namespace: string; clusterScoped: Set<string> }>();

// `helm template` does not set metadata.namespace in the manifests (unlike
// `helm install`). This helper adds it to namespaced resources without one so that
// `kubectl apply -f` works without `-n`; `Helm` calls it with its `namespace`. Cluster-scoped:
// the kinds of the APIs of Kubernetes, the custom resources whose CRD the app renders (its
// scope, wherever the CRD is in the app, even added after this call: read at the synth) or the
// project has (projectCrdScopes), `options.clusterScoped` and clusterScopedKinds of the
// configuration. Any other kind is namespaced.
export function applyChartNamespace(
  helm: BaseHelm,
  namespace: string,
  options: ChartNamespaceOptions = {}
): void {
  const chart = CHARTS.get(helm);
  if (chart !== undefined) {
    chart.namespace = namespace;
    (options.clusterScoped ?? []).forEach((k) => chart.clusterScoped.add(k));
    return;
  }
  const state = { namespace, clusterScoped: new Set(options.clusterScoped ?? []) };
  CHARTS.set(helm, state);
  let applied = false;
  // at the synth (cdk8s validates every construct before writing them), once
  helm.node.addValidation({
    validate: () => {
      if (applied) {
        return [];
      }
      applied = true;
      const crds = new Map([...projectCrdScopes(helm), ...appCrdScopes(helm)]);
      const clusterScoped = new Set([
        ...state.clusterScoped,
        ...projectContext(helm).config.clusterScopedKinds
      ]);
      for (const obj of helm.apiObjects) {
        const crd = crds.get(`${groupOf(obj.apiVersion)}/${obj.kind}`);
        const cluster = crd ?? (CLUSTER_SCOPED_KINDS.has(obj.kind) || clusterScoped.has(obj.kind));
        // the namespace a template sets is kept (cert-manager's leader election in kube-system)
        if (!cluster && !obj.metadata.namespace) {
          obj.addJsonPatch(JsonPatch.add("/metadata/namespace", state.namespace));
        }
      }
      return [];
    }
  });
}

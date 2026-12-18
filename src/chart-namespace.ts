import { Construct } from "constructs";
import { ApiObject, Helm as BaseHelm, JsonPatch } from "cdk8s";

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
function crdScopes(scope: Construct): Map<string, boolean> {
  const scopes = new Map<string, boolean>();
  for (const c of scope.node.root.node.findAll()) {
    if (c instanceof ApiObject && c.kind === "CustomResourceDefinition") {
      const spec = c.toJson().spec as
        { group?: string; scope?: string; names?: { kind?: string } } | undefined;
      if (spec?.group && spec.names?.kind) {
        scopes.set(`${spec.group}/${spec.names.kind}`, spec.scope === "Cluster");
      }
    }
  }
  return scopes;
}

export interface ChartNamespaceOptions {
  // Kinds of cluster-scoped custom resources whose CRD the app does not render (installed by
  // another project): their objects get no namespace
  readonly clusterScoped?: readonly string[];
}

// `helm template` does not set metadata.namespace in the manifests (unlike
// `helm install`). This helper adds it to namespaced resources so that
// `kubectl apply -f` works without `-n`. Cluster-scoped: the kinds of the APIs of Kubernetes,
// the custom resources whose CRD the app renders (its scope, wherever the CRD is in the app,
// even added after this call: read at the synth), and `options.clusterScoped`.
export function applyChartNamespace(
  helm: BaseHelm,
  namespace: string,
  options: ChartNamespaceOptions = {}
): void {
  let applied = false;
  // at the synth (cdk8s validates every construct before writing them), once
  helm.node.addValidation({
    validate: () => {
      if (applied) {
        return [];
      }
      applied = true;
      const crds = crdScopes(helm);
      const clusterScoped = new Set(options.clusterScoped ?? []);
      for (const obj of helm.apiObjects) {
        const crd = crds.get(`${groupOf(obj.apiVersion)}/${obj.kind}`);
        const cluster = crd ?? (CLUSTER_SCOPED_KINDS.has(obj.kind) || clusterScoped.has(obj.kind));
        if (!cluster) {
          obj.addJsonPatch(JsonPatch.add("/metadata/namespace", namespace));
        }
      }
      return [];
    }
  });
}

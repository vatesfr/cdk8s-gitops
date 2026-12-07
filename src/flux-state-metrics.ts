// The state of the Flux resources as metrics, for the alerts of a deployment that fails: the
// controllers of Flux have no metric of the Ready condition anymore, Flux documents
// kube-state-metrics instead (its Custom Resource State metrics,
// https://fluxcd.io/flux/monitoring/metrics/). One series per resource:
//   gotk_resource_info{customresource_kind, namespace, name, ready, reason, suspended}
// ready: the status of its Ready condition ("True", "False", "Unknown"), reason: its reason,
// suspended: its spec.suspend ("true", or no label).

// A kind of Flux resource, at the storage version of its CRD: kube-state-metrics watches this
// version only (fluxResourceProblems checks it with the CRDs of the project)
export interface FluxResource {
  readonly group: string;
  readonly version: string;
  readonly kind: string;
  readonly plural: string;
}

// The kinds of Flux resources, at the storage versions of their CRDs in Flux v2 (checked in a
// project by fluxResourceProblems)
export const FLUX_RESOURCES = {
  Kustomization: {
    group: "kustomize.toolkit.fluxcd.io",
    version: "v1",
    kind: "Kustomization",
    plural: "kustomizations"
  },
  HelmRelease: {
    group: "helm.toolkit.fluxcd.io",
    version: "v2",
    kind: "HelmRelease",
    plural: "helmreleases"
  },
  GitRepository: {
    group: "source.toolkit.fluxcd.io",
    version: "v1",
    kind: "GitRepository",
    plural: "gitrepositories"
  },
  OCIRepository: {
    group: "source.toolkit.fluxcd.io",
    version: "v1",
    kind: "OCIRepository",
    plural: "ocirepositories"
  },
  HelmRepository: {
    group: "source.toolkit.fluxcd.io",
    version: "v1",
    kind: "HelmRepository",
    plural: "helmrepositories"
  },
  HelmChart: {
    group: "source.toolkit.fluxcd.io",
    version: "v1",
    kind: "HelmChart",
    plural: "helmcharts"
  },
  Bucket: { group: "source.toolkit.fluxcd.io", version: "v1", kind: "Bucket", plural: "buckets" }
} as const satisfies Record<string, FluxResource>;

export const FLUX_STATE_METRIC = "gotk_resource_info";

// The values of the kube-state-metrics chart (e.g. the kube-state-metrics key of
// victoria-metrics-k8s-stack or kube-prometheus-stack) adding FLUX_STATE_METRIC for
// `resources`: the kinds the project deploys. Its RBAC lists and watches them.
export function fluxStateMetricsValues(resources: readonly FluxResource[]) {
  if (resources.length === 0) {
    throw new Error("fluxStateMetricsValues: no Flux resource");
  }
  const ready = "[type=Ready]"; // the condition of type Ready
  return {
    rbac: {
      extraRules: [
        {
          apiGroups: [...new Set(resources.map((r) => r.group))],
          resources: resources.map((r) => r.plural),
          verbs: ["list", "watch"]
        }
      ]
    },
    customResourceState: {
      enabled: true,
      config: {
        kind: "CustomResourceStateMetrics",
        spec: {
          resources: resources.map(({ group, version, kind }) => ({
            groupVersionKind: { group, version, kind },
            metricNamePrefix: "gotk",
            metrics: [
              {
                name: FLUX_STATE_METRIC.replace(/^gotk_/, ""),
                help: `The state of a Flux ${kind}`,
                each: { type: "Info", info: { labelsFromPath: { name: ["metadata", "name"] } } },
                labelsFromPath: {
                  // the label of the namespace of the object (the scrape keeps it,
                  // honorLabels), as the metrics of kube-state-metrics
                  namespace: ["metadata", "namespace"],
                  ready: ["status", "conditions", ready, "status"],
                  reason: ["status", "conditions", ready, "reason"],
                  suspended: ["spec", "suspend"]
                }
              }
            ]
          }))
        }
      }
    }
  };
}

// What is wrong with `resources` given the CRDs of the project (the parsed
// CustomResourceDefinitions of its Flux, e.g. cdk8s-dist/prod/fluxcd-crds/): a kind without
// its CRD, another plural, or another storage version (a Flux upgrade moving to a new
// version: kube-state-metrics would silently lose the metrics). Empty if none.
export function fluxResourceProblems(resources: readonly FluxResource[], crds: any[]): string[] {
  return resources.flatMap((r) => {
    const crd = crds.find(
      (c) =>
        c?.kind === "CustomResourceDefinition" &&
        c.spec?.group === r.group &&
        c.spec?.names?.kind === r.kind
    );
    if (!crd) return [`${r.kind}: no CRD of group ${r.group}`];
    const problems: string[] = [];
    if (crd.spec.names.plural !== r.plural) {
      problems.push(`${r.kind}: plural ${r.plural}, the CRD has ${crd.spec.names.plural}`);
    }
    const storage = (crd.spec.versions ?? []).find((v: { storage?: boolean }) => v.storage)?.name;
    if (storage !== r.version) {
      problems.push(
        `${r.kind}: version ${r.version}, the storage version of the CRD is ${storage}`
      );
    }
    return problems;
  });
}

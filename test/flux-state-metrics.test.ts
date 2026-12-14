import {
  FLUX_RESOURCES,
  FLUX_STATE_METRIC,
  fluxResourceProblems,
  fluxStateMetricsValues
} from "../src/flux-state-metrics";

const { Kustomization, GitRepository, HelmRelease } = FLUX_RESOURCES;

const crd = (r: { group: string; kind: string; plural: string }, storage: string) => ({
  apiVersion: "apiextensions.k8s.io/v1",
  kind: "CustomResourceDefinition",
  spec: {
    group: r.group,
    names: { kind: r.kind, plural: r.plural },
    // an older version served, the storage one last
    versions: [
      { name: "v1beta2", storage: false },
      { name: storage, storage: true }
    ]
  }
});

describe("fluxStateMetricsValues", () => {
  const values = fluxStateMetricsValues([Kustomization, GitRepository, HelmRelease]);

  test("RBAC: list and watch the kinds, each group once", () => {
    expect(values.rbac.extraRules).toEqual([
      {
        apiGroups: [
          "kustomize.toolkit.fluxcd.io",
          "source.toolkit.fluxcd.io",
          "helm.toolkit.fluxcd.io"
        ],
        resources: ["kustomizations", "gitrepositories", "helmreleases"],
        verbs: ["list", "watch"]
      }
    ]);
  });

  test("one gotk_resource_info per kind, at its version", () => {
    const { resources } = values.customResourceState.config.spec;
    expect(values.customResourceState.enabled).toBe(true);
    expect(resources.map((r) => r.groupVersionKind)).toEqual([
      { group: "kustomize.toolkit.fluxcd.io", version: "v1", kind: "Kustomization" },
      { group: "source.toolkit.fluxcd.io", version: "v1", kind: "GitRepository" },
      { group: "helm.toolkit.fluxcd.io", version: "v2", kind: "HelmRelease" }
    ]);
    for (const r of resources) {
      const [metric] = r.metrics;
      expect(`${r.metricNamePrefix}_${metric.name}`).toBe(FLUX_STATE_METRIC);
    }
  });

  test("the labels of the alerts: namespace, name, ready, reason, suspended", () => {
    const [metric] = values.customResourceState.config.spec.resources[0].metrics;
    expect(Object.keys(metric.each.info.labelsFromPath)).toEqual(["name"]);
    expect(metric.labelsFromPath).toEqual({
      namespace: ["metadata", "namespace"],
      ready: ["status", "conditions", "[type=Ready]", "status"],
      reason: ["status", "conditions", "[type=Ready]", "reason"],
      suspended: ["spec", "suspend"]
    });
  });

  test("no resource: an error", () => {
    expect(() => fluxStateMetricsValues([])).toThrow(/no Flux resource/);
  });
});

describe("fluxResourceProblems", () => {
  test("none when the CRDs match", () => {
    const crds = [crd(Kustomization, "v1"), crd(HelmRelease, "v2")];
    expect(fluxResourceProblems([Kustomization, HelmRelease], crds)).toEqual([]);
  });

  test("a missing CRD, another storage version, another plural", () => {
    const crds = [
      crd(HelmRelease, "v3"),
      crd({ ...GitRepository, plural: "gitrepos" }, "v1"),
      { apiVersion: "v1", kind: "ConfigMap" }
    ];
    expect(fluxResourceProblems([Kustomization, HelmRelease, GitRepository], crds)).toEqual([
      "Kustomization: no CRD of group kustomize.toolkit.fluxcd.io",
      "HelmRelease: version v2, the storage version of the CRD is v3",
      "GitRepository: plural gitrepositories, the CRD has gitrepos"
    ]);
  });
});

import { checkNamespaces, kindScope } from "../src/check-namespaces";
import { DEFAULT_CONFIG } from "../src/config";
import { tmpDir, writeFiles } from "./helpers";

const crd = (group: string, kind: string, scope: string) =>
  JSON.stringify({
    apiVersion: "apiextensions.k8s.io/v1",
    kind: "CustomResourceDefinition",
    metadata: { name: `${kind.toLowerCase()}s.${group}` },
    spec: { group, scope, names: { kind, plural: `${kind.toLowerCase()}s` } }
  });

const object = (apiVersion: string, kind: string, namespace?: string) =>
  JSON.stringify({ apiVersion, kind, metadata: { name: "x", ...(namespace && { namespace }) } });

describe("kindScope", () => {
  const crds = new Map([
    ["example.com/Widget", true],
    ["example.com/Gadget", false]
  ]);
  test("the APIs of Kubernetes, the CRDs of the project, clusterScopedKinds", () => {
    expect(kindScope({ apiVersion: "v1", kind: "ServiceAccount" }, crds)).toBe(false);
    expect(kindScope({ apiVersion: "apps/v1", kind: "Deployment" }, crds)).toBe(false);
    expect(kindScope({ apiVersion: "networking.k8s.io/v1", kind: "IngressClass" }, crds)).toBe(
      true
    );
    expect(kindScope({ apiVersion: "example.com/v1", kind: "Widget" }, crds)).toBe(true);
    expect(kindScope({ apiVersion: "example.com/v1", kind: "Gadget" }, crds)).toBe(false);
    expect(kindScope({ apiVersion: "cert-manager.io/v1", kind: "ClusterIssuer" }, crds)).toBe(
      undefined
    );
    expect(
      kindScope({ apiVersion: "cert-manager.io/v1", kind: "ClusterIssuer" }, crds, [
        "ClusterIssuer"
      ])
    ).toBe(true);
  });
});

describe("checkNamespaces", () => {
  function check(files: Record<string, string>, clusterScopedKinds: string[] = []): string[] {
    const root = tmpDir("check-namespaces-test-");
    writeFiles(root, { "charts.yaml": "k8sApiVersion: 1.37.0\n", ...files });
    return checkNamespaces({
      ...DEFAULT_CONFIG,
      root,
      distDir: "dist",
      crdSourceDir: "dist/prod",
      clusterScopedKinds
    });
  }

  test("a namespaced object without a namespace, an unknown kind without one", () => {
    expect(
      check({
        "dist/prod/app-crds/a.yaml": `${crd("example.com", "Widget", "Cluster")}\n---\n${crd(
          "example.com",
          "Gadget",
          "Namespaced"
        )}`,
        "dist/prod/app/ok.yaml": [
          object("v1", "ServiceAccount", "app"),
          object("v1", "Namespace"),
          object("rbac.authorization.k8s.io/v1", "ClusterRole"),
          object("example.com/v1", "Widget")
        ].join("\n---\n"),
        "dist/prod/app/sa.yaml": object("v1", "ServiceAccount"),
        "dist/prod/app/gadget.yaml": object("example.com/v1", "Gadget"),
        "dist/prod/app/issuer.yaml": object("cert-manager.io/v1", "ClusterIssuer")
      })
    ).toEqual([
      "dist/prod/app/gadget.yaml: Gadget x has no metadata.namespace",
      "dist/prod/app/issuer.yaml: ClusterIssuer x has no metadata.namespace, and the scope of " +
        "cert-manager.io/v1 ClusterIssuer is unknown (its CRD is not in the project)",
      "dist/prod/app/sa.yaml: ServiceAccount x has no metadata.namespace"
    ]);
  });

  test("the CRDs vendor renders, clusterScopedKinds", () => {
    expect(
      check(
        {
          "charts.yaml":
            "k8sApiVersion: 1.37.0\nhelmCharts:\n  - repo: https://example.com/charts\n" +
            "    name: app\n    revision: 1.0.0\n",
          "vendor/example.com/charts/app@1.0.0.crds/widgets.example.com.yaml": crd(
            "example.com",
            "Widget",
            "Cluster"
          ),
          "dist/prod/app/widget.yaml": object("example.com/v1", "Widget"),
          "dist/prod/app/issuer.yaml": object("cert-manager.io/v1", "ClusterIssuer")
        },
        ["ClusterIssuer"]
      )
    ).toEqual([]);
  });

  test("no distDir: nothing", () => {
    expect(checkNamespaces({ ...DEFAULT_CONFIG, root: tmpDir(), distDir: "missing" })).toEqual([]);
  });
});

import { Testing } from "cdk8s";
import { Namespaces, NamespacesProps } from "../src/namespaces";

const NAMESPACES = { fluxcd: "flux-system", podinfo: "podinfo" };
const PREFIX = "pod-security.kubernetes.io/";
const labels = (enforce: string, target = enforce) => ({
  [`${PREFIX}enforce`]: enforce,
  [`${PREFIX}warn`]: target,
  [`${PREFIX}audit`]: target
});

// the labels of each Namespace synthesized, by name
function namespaces(props: Partial<NamespacesProps<keyof typeof NAMESPACES>> = {}) {
  const objects = Testing.synth(
    new Namespaces(Testing.app(), "ns", { namespaces: NAMESPACES, ...props })
  );
  return Object.fromEntries(objects.map((o) => [o.metadata.name, o.metadata.labels]));
}

describe("Namespaces", () => {
  test("one Namespace per namespace, restricted enforced by default", () => {
    expect(namespaces()).toEqual({
      "flux-system": labels("restricted"),
      podinfo: labels("restricted")
    });
  });

  test("the level of a namespace, [enforce, target]", () => {
    expect(namespaces({ podSecurity: { fluxcd: ["baseline", "restricted"] } })).toEqual({
      "flux-system": labels("baseline", "restricted"),
      podinfo: labels("restricted")
    });
  });

  test("another default level, or none: the default of the cluster", () => {
    expect(namespaces({ defaultPodSecurity: ["baseline"] }).podinfo).toEqual(labels("baseline"));
    expect(
      namespaces({ defaultPodSecurity: false, podSecurity: { podinfo: ["restricted"] } })
    ).toEqual({ "flux-system": undefined, podinfo: labels("restricted") });
  });

  test("a namespace only on its clusters, the others on every cluster", () => {
    const clusters = { podinfo: ["dev"] };
    expect(Object.keys(namespaces({ clusters, cluster: "prod" }))).toEqual(["flux-system"]);
    expect(Object.keys(namespaces({ clusters, cluster: "dev" }))).toEqual([
      "flux-system",
      "podinfo"
    ]);
    expect(() => namespaces({ clusters })).toThrow("`clusters` needs `cluster`");
  });

  test("the plain Namespace of the Kubernetes API", () => {
    const [ns] = Testing.synth(
      new Namespaces(Testing.app(), "ns", { namespaces: { a: "a" }, defaultPodSecurity: false })
    );
    expect(ns).toEqual({ apiVersion: "v1", kind: "Namespace", metadata: { name: "a" } });
  });
});

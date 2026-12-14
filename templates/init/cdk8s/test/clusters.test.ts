import { podSecurityProblems, readManifests } from "@vates/cdk8s-gitops";
import { DIST_DIR, ENVIRONMENTS } from "../src/environments";

// The namespaces every cluster has
const BUILTIN_NAMESPACES = ["default", "kube-system", "kube-public", "kube-node-lease"];

describe.each(Object.values(ENVIRONMENTS))("$name", (env) => {
  const objects = readManifests(`${DIST_DIR}/${env.name}`);

  // The level of a namespace without a label is the default of the cluster: baseline on Talos
  // (privileged in Kubernetes itself)
  test("every pod meets the Pod Security level of its namespace", () => {
    expect(
      podSecurityProblems(objects, { defaultLevel: "baseline", exemptNamespaces: ["kube-system"] })
    ).toEqual([]);
  });

  // an app on a cluster without its namespace (NAMESPACE_CLUSTERS of src/config.ts) would fail
  test("every object is in a namespace of the cluster", () => {
    const namespaces = new Set([
      ...BUILTIN_NAMESPACES,
      ...objects.filter((o) => o.kind === "Namespace").map((o) => o.metadata.name)
    ]);
    const outside = objects
      .filter((o) => o.metadata?.namespace && !namespaces.has(o.metadata.namespace))
      .map((o) => `${o.kind} ${o.metadata.namespace}/${o.metadata.name}`);
    expect(outside).toEqual([]);
  });
});

import { PodSecurity } from "@vates/cdk8s-gitops";
import { EnvironmentName } from "./environments";

// The namespace of each app (`mise new <name>` adds its own), created by the namespaces app
export const NAMESPACES = {
  fluxcd: "flux-system"
};

// The clusters of a namespace, the ones of its apps (their `clusters` in APPS); a namespace not
// in it: on every cluster. test/clusters.test.ts checks that each cluster has the namespaces of
// its apps
export const NAMESPACE_CLUSTERS: Partial<Record<keyof typeof NAMESPACES, EnvironmentName[]>> = {};

// The Pod Security Standards level of a namespace, [enforce, target] (Namespaces of
// @vates/cdk8s-gitops): enforce rejects a pod breaking it; target (enforce if absent) is only
// reported (warn, audit), and test/clusters.test.ts checks the manifests with it. A namespace
// not in it: restricted. "privileged" only for node agents (CNI, log collectors...), alone in
// their namespace.
export const POD_SECURITY: Partial<Record<keyof typeof NAMESPACES, PodSecurity>> = {};
{{secrets}}

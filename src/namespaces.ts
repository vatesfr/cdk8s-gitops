import { ApiObject, ChartProps } from "cdk8s";
import { Construct } from "constructs";
import { PodSecurityLevel, podSecurityLabels } from "./pod-security";
import { Chart } from "./wrapper";

// The Pod Security level of a namespace, [enforce, target]: enforce rejects a pod breaking it;
// target (enforce if absent) is only reported (warn, audit), see podSecurityLabels. "privileged"
// only for node agents (CNI, log collectors...), alone in their namespace.
export type PodSecurity = readonly [enforce: PodSecurityLevel, target?: PodSecurityLevel];

// The level of a namespace not in `podSecurity`
export const DEFAULT_POD_SECURITY: PodSecurity = ["restricted"];

export interface NamespacesProps<K extends string = string> extends ChartProps {
  // The namespace of each app, by key (the NAMESPACES of a project)
  readonly namespaces: Readonly<Record<K, string>>;
  // The Pod Security level of a namespace, by key
  readonly podSecurity?: Partial<Record<K, PodSecurity>>;
  // The level of a namespace not in podSecurity (default DEFAULT_POD_SECURITY); false: no
  // label, the default of the cluster (Kubernetes: privileged; Talos: baseline)
  readonly defaultPodSecurity?: PodSecurity | false;
  // The clusters of a namespace, by key; a namespace not in it is on every cluster
  readonly clusters?: Partial<Record<K, readonly string[]>>;
  // The cluster synthesized: required with `clusters`
  readonly cluster?: string;
}

// The Namespaces of the apps, on the cluster `cluster` (`clusters`), labeled with their Pod
// Security level
export class Namespaces<K extends string = string> extends Chart {
  constructor(scope: Construct, id: string, props: NamespacesProps<K>) {
    super(scope, id, props);
    const { cluster } = props;
    const clusters: Partial<Record<K, readonly string[]>> = props.clusters ?? {};
    const podSecurity: Partial<Record<K, PodSecurity>> = props.podSecurity ?? {};
    const defaultPodSecurity = props.defaultPodSecurity ?? DEFAULT_POD_SECURITY;
    if (cluster === undefined && Object.keys(clusters).length > 0) {
      throw new Error("Namespaces: `clusters` needs `cluster`, the one synthesized");
    }

    for (const [key, namespace] of Object.entries(props.namespaces) as [K, string][]) {
      const on = clusters[key];
      if (on !== undefined && !on.includes(cluster as string)) {
        continue;
      }
      const level = podSecurity[key] ?? defaultPodSecurity;
      new ApiObject(this, `${id}-${namespace}`, {
        apiVersion: "v1",
        kind: "Namespace",
        metadata: {
          name: namespace,
          ...(level ? { labels: podSecurityLabels(level[0], level[1]) } : {})
        }
      });
    }
  }
}

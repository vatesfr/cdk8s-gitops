# Pod Security

The API server enforces the [Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)
per namespace, from its labels (`pod-security.kubernetes.io/<mode>: <level>`). There are three
levels:

- `privileged`: nothing is checked;
- `baseline`: no host namespaces, no `hostPath`, no privileged container, no capability added
  outside a short list...;
- `restricted`: `baseline`, plus non-root, no privilege escalation, `seccompProfile`
  `RuntimeDefault`, every capability dropped, and a few volume types only.

A namespace without a label gets the default level of the cluster: `privileged` in Kubernetes,
`baseline` on Talos (where `kube-system` is exempted).

## Labels and test

`podSecurityLabels(enforce, target = enforce)` returns the labels of a namespace: `enforce`
rejects a pod that breaks it, while `warn` and `audit` (at `target`) only report it.

`podSecurityProblems(objects, { defaultLevel, exemptNamespaces })` lists the pods of the
manifests (Pods, and the pod templates of the workloads) that break the level of their
namespace: the strictest of its labels, read from its `Namespace` in the manifests. Use it in a
test of the project, on an environment of the synthesized manifests (`readManifests`):

```ts
import { podSecurityProblems, readManifests } from "@vates/cdk8s-gitops";

test("every pod meets the Pod Security level of its namespace", () => {
  const objects = readManifests("../cdk8s-dist/prod");
  expect(podSecurityProblems(objects, { defaultLevel: "baseline", exemptNamespaces: ["kube-system"] })).toEqual([]);
});
```

## Moving a namespace to a stricter level

To raise the level without breaking anything:

1. Ask the API server which running pods would break it; nothing is changed:
   `kubectl label --dry-run=server --overwrite ns <namespace> pod-security.kubernetes.io/enforce=<level>`.
   It also sees the pods that an operator creates from a custom resource, which are not in the
   manifests, so `podSecurityProblems` cannot check them.
2. Set `podSecurityLabels(<current>, <level>)`: the test now checks the new level, so fix what it
   lists, and the API server warns about the other pods.
3. Once the dry-run reports nothing, set `podSecurityLabels(<level>)`. Note that `enforce` only
   checks the pods created afterwards: a pod breaking it fails at its next creation (a rollout, a
   restart by its operator), not right away.

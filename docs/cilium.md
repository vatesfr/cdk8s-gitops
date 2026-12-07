# Cilium upgrades

The [Cilium upgrade guide](https://docs.cilium.io/en/stable/operations/upgrade/) runs a
pre-flight check before an upgrade:

- a DaemonSet pulls the images of the new version on every node, so that no node is left
  without an agent by an `ErrImagePull` in the middle of the rollout;
- a Deployment validates the CiliumNetworkPolicies against the new version.

`ciliumPreflightMain` runs this check on the upgrade pull request, against the cluster of the
current kubectl context. It shows the context and the two versions and asks for a confirmation
(unless `--yes`). Then it applies the pre-flight objects, waits for them (as many ready
pre-flight pods as Cilium pods), and deletes them whatever happens. It exits with 1 on a
failure: do not merge.

The project renders its own Cilium chart, with its own values (Talos, KubePrism...) plus
`CILIUM_PREFLIGHT_VALUES`. Only the objects named `cilium-pre-flight*` are applied. The chart
renders other objects whatever the values (a `GatewayClass`...), and the guide's "apply, then
delete the whole render" would delete them from the running Cilium. A render with other
pre-flight objects than expected (a new chart version) is refused.

```ts
// src/charts/cilium.ts: a `preflight` prop adding CILIUM_PREFLIGHT_VALUES to the values, never synthesized
// src/tools/cilium-preflight.ts
import { App } from "cdk8s";
import { ciliumPreflightMain } from "@vates/cdk8s-gitops";
import { Cilium } from "../charts/cilium";

if (require.main === module) {
  ciliumPreflightMain(() => new Cilium(new App(), "cilium-preflight", { preflight: true }).toJson());
}
```

```toml
# mise.toml
[tasks.cilium-preflight]
description = "Cilium upgrade pre-flight check on the cluster of the current kubectl context, before merging the upgrade PR (--yes)"
run = "npm run build && node lib/tools/cilium-preflight.js"
```

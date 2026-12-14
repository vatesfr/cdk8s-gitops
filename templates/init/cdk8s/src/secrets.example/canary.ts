// Example: the smallest secret, to test the whole chain (mise sops -> Flux -> cluster). Copy it
// to src/secrets/ to use it. Each src/secrets/<app>.ts is an app of cdk8s-secrets/<env>/.
import { Construct } from "constructs";
import { Chart } from "@vates/cdk8s-gitops";
import * as k8s from "../imports/k8s";

export default class Canary extends Chart {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    new k8s.KubeSecret(this, "canary", {
      // `default` exists in every cluster: a Secret in a missing namespace would block the
      // reconciliation of the whole Kustomization
      metadata: { name: "example-canary", namespace: "default" },
      stringData: { message: "sops works" }
    });
  }
}

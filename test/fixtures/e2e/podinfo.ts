import { Construct } from "constructs";
import { applyChartNamespace, Chart, DeepPartial, Helm } from "@vates/cdk8s-gitops";
import { NAMESPACES } from "../config";
import { PODINFO_CHART_DIR } from "../config-vendor";
import { PodinfoValues } from "../imports/helm-values/podinfo";
import { PodSecurityContext, SecurityContext } from "../imports/k8s";

// The chart passes its security contexts through without listing their keys (`{}` in its
// values.yaml): typed here with the ones of the Kubernetes API
type Values = DeepPartial<PodinfoValues> & {
  podSecurityContext?: PodSecurityContext;
  securityContext?: SecurityContext;
};

export class Podinfo extends Chart {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    const helm = new Helm<Values>(this, "podinfo", {
      chart: PODINFO_CHART_DIR,
      releaseName: "podinfo",
      namespace: NAMESPACES.podinfo,
      values: {
        replicaCount: 2,
        ui: { message: "end-to-end test of cdk8s-gitops" },
        // the Pod Security level restricted of its namespace (config.ts)
        podSecurityContext: {
          runAsNonRoot: true,
          // the image runs as a named user: a uid, for the kubelet to check it is not root
          runAsUser: 65534,
          seccompProfile: { type: "RuntimeDefault" }
        },
        securityContext: {
          allowPrivilegeEscalation: false,
          capabilities: { drop: ["ALL"] },
          readOnlyRootFilesystem: true
        }
      }
    });
    // helm template leaves the namespace out of the objects
    applyChartNamespace(helm, NAMESPACES.podinfo);
  }
}

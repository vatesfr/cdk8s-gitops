import * as fs from "fs";
import * as path from "path";
import { CLUSTER_SCOPED_KINDS } from "./chart-namespace";
import { ProjectConfig, projectPath } from "./config";
import { crdFiles } from "./crd-schemas";
import { KubeObject, readYamlObjects, walkFiles } from "./files";
import { groupOf } from "./util";

// The namespaced objects of the synthesized manifests without a metadata.namespace: `helm
// template` leaves it out of the templates of a chart that forget it (the ServiceAccount of
// podinfo), and nothing else fails. The scope of a kind: the kinds of the APIs of Kubernetes
// (CLUSTER_SCOPED_KINDS), the CRDs of the project (crdFiles: deployed or vendored), and
// clusterScopedKinds of the configuration (CRDs installed by another project).

// A group of the APIs of Kubernetes: the core group, a group without a dot (apps, batch,
// policy...), or *.k8s.io. The others are those of CRDs
const isKubernetesGroup = (group: string): boolean =>
  !group.includes(".") || group.endsWith(".k8s.io");

// The scope of the kinds of the CRDs of the project, by "<group>/<kind>": true if cluster-scoped
function crdScopes(config: ProjectConfig): Map<string, boolean> {
  const scopes = new Map<string, boolean>();
  for (const file of crdFiles(config)) {
    for (const crd of readYamlObjects(file)) {
      const spec = crd?.spec as
        { group?: string; scope?: string; names?: { kind?: string } } | undefined;
      if (crd?.kind === "CustomResourceDefinition" && spec?.group && spec.names?.kind) {
        scopes.set(`${spec.group}/${spec.names.kind}`, spec.scope === "Cluster");
      }
    }
  }
  return scopes;
}

// true: cluster-scoped, false: namespaced, undefined: unknown (a CRD outside the project)
export function kindScope(
  obj: Pick<KubeObject, "apiVersion" | "kind">,
  crds: ReadonlyMap<string, boolean>,
  clusterScopedKinds: readonly string[] = []
): boolean | undefined {
  const group = groupOf(obj.apiVersion);
  const crd = crds.get(`${group}/${obj.kind}`);
  if (crd !== undefined) {
    return crd;
  }
  if (CLUSTER_SCOPED_KINDS.has(obj.kind) || clusterScopedKinds.includes(obj.kind)) {
    return true;
  }
  return isKubernetesGroup(group) ? false : undefined;
}

// The errors: each namespaced object without a namespace, each object of an unknown kind
// without one, in the manifests of distDir (the CRDs apart: <app>-crds/)
export function checkNamespaces(config: ProjectConfig): string[] {
  const distDir = projectPath(config, config.distDir);
  if (!fs.existsSync(distDir)) {
    return [];
  }
  const crds = crdScopes(config);
  const errors: string[] = [];
  const files = walkFiles(distDir, { ext: ".yaml", enter: (name) => !name.endsWith("-crds") });
  for (const file of files.sort()) {
    const where = path.join(config.distDir, path.relative(distDir, file));
    for (const obj of readYamlObjects(file)) {
      if (!obj?.kind || obj.metadata?.namespace) {
        continue;
      }
      const what = `${obj.kind} ${obj.metadata?.name ?? ""}`;
      const scope = kindScope(obj, crds, config.clusterScopedKinds);
      if (scope === false) {
        errors.push(`${where}: ${what} has no metadata.namespace`);
      } else if (scope === undefined) {
        errors.push(
          `${where}: ${what} has no metadata.namespace, and the scope of ${obj.apiVersion} ` +
            `${obj.kind} is unknown (its CRD is not in the project)`
        );
      }
    }
  }
  return errors;
}

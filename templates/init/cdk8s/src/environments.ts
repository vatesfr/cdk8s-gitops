import { GitRef } from "@vates/cdk8s-gitops";

// The clusters deployed from this repository: each gets its manifests in cdk8s-dist/<name>/,
// its Secrets in cdk8s-secrets/<name>/, and its Flux follows `gitRef`
export type EnvironmentName = {{environmentNames}};

export interface Environment {
  readonly name: EnvironmentName;
  readonly gitRef: GitRef;
}

export const ENVIRONMENTS: Record<EnvironmentName, Environment> = {
{{environments}}
};

export const DIST_DIR = "{{distDir}}";

// Output directory of `app` in `env`, e.g. {{distDir}}/{{cluster}}/namespaces
export function distDir(env: Environment, app: string): string {
  return `${DIST_DIR}/${env.name}/${app}`;
}

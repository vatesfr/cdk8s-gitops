import { Construct } from "constructs";
import { ChartsConfig, loadChartsYaml } from "./charts-yaml";
import { loadConfig, ProjectConfig, projectPath } from "./config";
import type { ImageLock } from "./image-lock";

// What the constructs of an app read of its cdk8s project, once per app: its configuration
// (package.json, its root), the lock of its images, the target Kubernetes version. A CustomApp
// sets it from its `projectDir`; another App (Testing.app()...) gets the one of the working
// directory, nothing pinned.
export interface ProjectContext {
  readonly config: ProjectConfig;
  // the digests its images are pinned with, undefined: none
  readonly imageLock?: ImageLock;
  // its charts.yaml, read at the first Helm chart
  charts?: ChartsConfig;
  // the scope of the kinds of its CRDs, read at the first chart applying its namespace
  crdScopes?: ReadonlyMap<string, boolean>;
}

const PROJECTS = new WeakMap<Construct, ProjectContext>();

// The project of the app of `scope`
export function projectContext(scope: Construct): ProjectContext {
  const app = scope.node.root;
  let project = PROJECTS.get(app);
  if (project === undefined) {
    project = { config: loadConfig() };
    PROJECTS.set(app, project);
  }
  return project;
}

// The charts.yaml of the project of `scope`, read once per app
export function projectCharts(scope: Construct): ChartsConfig {
  const project = projectContext(scope);
  project.charts ??= loadChartsYaml(projectPath(project.config, project.config.chartsFile));
  return project.charts;
}

// The project of `app`, before any of its constructs reads it
export function setProjectContext(app: Construct, project: ProjectContext): void {
  PROJECTS.set(app, project);
}

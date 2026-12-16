import {
  CustomApp,
  FluxKustomizations,
  Namespaces,
  ObjectKind,
  disablePrune,
  fluxApps,
  forceJobs
} from "@vates/cdk8s-gitops";
import { NAMESPACE_CLUSTERS, NAMESPACES, POD_SECURITY } from "./config";
import { DIST_DIR, distDir, Environment, EnvironmentName, ENVIRONMENTS } from "./environments";

interface AppDefinition {
  // Output directory, in cdk8s-dist/<environment>/
  dir: string;
  name: string;
  // `env` is only needed by the charts whose values differ between environments
  build: (app: CustomApp, name: string, env: Environment) => void;
  // Flux deploys each dir with its own Kustomization: the ones that must be ready first
  // (other app dirs). Namespaces and the app's own CRDs always come first{{secretsFirst}}.
  dependsOn?: string[];
  // Whether Flux deletes what is removed from the dir (default true)
  prune?: boolean;
  // How long Flux waits for the dir to be ready (default 5m0s)
  timeout?: string;
  // The clusters it goes on (default: every one). Its namespace: NAMESPACE_CLUSTERS (config.ts)
  clusters?: EnvironmentName[];
}

// The apps: `mise new <name>` adds one first
const APPS: AppDefinition[] = [
  {
    dir: "namespaces",
    name: "ns",
    build: (app, name, env) =>
      new Namespaces(app, name, {
        namespaces: NAMESPACES,
        podSecurity: POD_SECURITY,
        clusters: NAMESPACE_CLUSTERS,
        cluster: env.name
      }),
    // deleting a Namespace deletes everything in it (flux-system included): a namespace
    // removed from NAMESPACES is deleted by hand
    prune: false
  }
];

// The objects Flux never deletes, in every app, whatever the prune of its Kustomization: what
// holds data or whose deletion cascades. Deleting one is done by hand.
const KEPT_KINDS: ObjectKind[] = [{ group: "", kind: "PersistentVolumeClaim" }];

// The directory of the Flux Kustomizations in cdk8s-dist/<env>/, applied by the root
const FLUX_DIR = "fluxcd-git";

for (const env of Object.values(ENVIRONMENTS)) {
  const apps = APPS.filter((a) => a.clusters === undefined || a.clusters.includes(env.name));
  for (const { dir, name, build } of apps) {
    const app = new CustomApp({ outdir: distDir(env, dir) });
    build(app, name, env);
    disablePrune(app, KEPT_KINDS);
    // a Job is immutable: Flux recreates one a new version changes
    forceJobs(app);
    app.synth();
  }

  // Last: the Flux of the cluster, one Kustomization per dir above (fluxApps finds the
  // <dir>-crds directories their synth produced{{secretsFound}}). Its credentials ({{gitSecret}})
  // are created by hand (README.md, Flux)
  const app = new CustomApp({ outdir: distDir(env, FLUX_DIR) });
  new FluxKustomizations(app, "flux", {
    name: "fluxcd-config",
    namespace: NAMESPACES.fluxcd,
    url: {{gitUrl}},
    ref: env.gitRef,
    secretRef: "{{gitSecret}}",
    distPath: `cdk8s-dist/${env.name}`,
{{secretsPath}}
    fluxDir: FLUX_DIR,
    apps: fluxApps(`${DIST_DIR}/${env.name}`, apps{{secretsDir}})
  });
  app.synth();
}
